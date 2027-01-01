"""
Monthly momentum signal job. Runs on GitHub; no laptop needed.

Rule (unchanged from the sector runner): rank NIFTY 500 stocks by blended
3/6/9/12-month momentum, keep a stock only if its own sector index is at or
above its 10-month average, at most 5 per sector and 2 per business group,
hold the top 20. Sectors with no index data use the NIFTY check.

Writes docs/data/signals.json and docs/data/prices.json. It never sees your
holdings or trades. It is a decision aid, not advice.
"""
import io, json, os, sys, time, warnings
from pathlib import Path
import numpy as np
import pandas as pd
import requests
import yfinance as yf
warnings.filterwarnings("ignore")

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "docs" / "data"
UNIVERSE = ROOT / "job" / "ind_nifty500list.csv"
ALERT = ROOT / "alert.json"            # read by the workflow, never committed

N_HOLD, LOOKBACKS, TREND_MA = 20, [3, 6, 9, 12], 10
MAX_PER_GROUP, MAX_PER_SECTOR = 2, 5
MIN_COVERAGE, PASSES, START = 0.98, 4, "2007-01-01"
GROUPS = ["ADANI", "TATA", "BAJAJ", "BIRLA", "JINDAL", "VEDANTA",
          "RELIANCE", "MAHINDRA", "GODREJ", "HERO"]
SECTOR_INDEX = {     # index, then ETF used if the index has no data
    "Financial Services": ["^NSEBANK", "BANKBEES.NS"],
    "Healthcare": ["^CNXPHARMA", "PHARMABEES.NS"],
    "Information Technology": ["^CNXIT", "ITBEES.NS"],
    "Automobile and Auto Components": ["^CNXAUTO", "AUTOBEES.NS"],
    "Fast Moving Consumer Goods": ["^CNXFMCG", "FMCGIETF.NS"],
    "Metals & Mining": ["^CNXMETAL", "METALIETF.NS"],
    "Oil Gas & Consumable Fuels": ["^CNXENERGY", "OILIETF.NS"],
    "Realty": ["^CNXREALTY"],
    "Media Entertainment & Publication": ["^CNXMEDIA"],
}
NSE_URLS = ["https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv",
            "https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv"]


class NotReady(Exception):
    """A safety check failed, so no signal is published."""


def today():
    return pd.Timestamp.now(tz="Asia/Kolkata").tz_localize(None)


def read(name, default):
    f = DATA / name
    return json.loads(f.read_text(encoding="utf-8")) if f.exists() else default


def write(name, obj):
    (DATA / name).write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding="utf-8")


def download(tickers, interval, start):
    """{ticker: close series} with retries; failed symbols are simply absent."""
    out, left = {}, list(tickers)
    for p in range(PASSES):
        if not left:
            break
        if p:
            time.sleep(15 * p)
        failed = []
        for k in range(0, len(left), 40):
            b = left[k:k + 40]
            try:
                raw = yf.download(b, start=start, interval=interval, group_by="ticker",
                                  auto_adjust=True, progress=False, threads=True)
            except Exception:
                failed += b
                time.sleep(5)
                continue
            for t in b:
                try:
                    c = raw[t]["Close"].dropna()
                    i = pd.DatetimeIndex(c.index)
                    c.index = i.tz_localize(None) if i.tz is not None else i
                    if c.empty:
                        failed.append(t)
                    else:
                        out[t] = c
                except Exception:
                    failed.append(t)
            time.sleep(1)
        left = failed
    return out


def refresh_universe():
    """Use a fresh NSE list if NSE answers; otherwise keep the saved one."""
    for url in NSE_URLS:
        try:
            r = requests.get(url, timeout=30, headers={"User-Agent": "Mozilla/5.0"})
            df = pd.read_csv(io.StringIO(r.text))
            if r.ok and {"Symbol", "Industry"} <= set(df.columns) and 490 <= len(df) <= 510:
                UNIVERSE.write_text(r.text, encoding="utf-8")
                print("NIFTY 500 list refreshed from NSE")
                return True
        except Exception as e:
            print("NSE list not available:", type(e).__name__)
    return False


def universe():
    df = pd.read_csv(UNIVERSE)
    s = df["Symbol"].astype(str).str.strip() + ".NS"
    return s.tolist(), dict(zip(s, df["Industry"].astype(str).str.strip()))


def to_month(c, period):
    c = c.copy()
    c.index = c.index.to_period("M")
    c = c[~c.index.duplicated(keep="last")]
    return c[c.index <= period]


def last_day(daily, period, now):
    """Date of the month's last trading day, or NotReady if Yahoo lags."""
    n = daily.get("^NSEI")
    if n is None or n[n.index.to_period("M") == period].empty:
        raise NotReady("Yahoo has no NIFTY prices for the month yet.")
    day = n[n.index.to_period("M") == period].index[-1].normalize()
    want = pd.bdate_range(period.to_timestamp(), period.to_timestamp(how="end"))[-1].normalize()
    later = n[(n.index.to_period("M") > period) & (n.index.normalize() < now.normalize())]
    # If the last weekday was a holiday, wait until the 3rd to be sure.
    if day != want and not (now.day >= 3 and len(later)):
        raise NotReady(f"Yahoo's last NIFTY close is {day:%d %b}, not {want:%d %b}.")
    return day


def fix_last(c, d, period, day):
    """Replace a day-old month-end price with the real daily close."""
    if d is None:
        return None
    d = d[d.index.to_period("M") == period]
    if d.empty or d.index[-1].normalize() != day:
        return None
    v, real = c.get(period, np.nan), float(d.iloc[-1])
    if np.isfinite(v) and abs(v / real - 1) > 0.25:
        return None
    c = c.copy()
    c.loc[period] = real
    return c


def above_average(c, period):
    c = c[c.index <= period]
    return bool(c.iloc[-1] >= c.iloc[-TREND_MA:].mean())


def compute(period, now):
    tickers, sector = universe()
    raw = download(tickers, "1mo", START)
    if len(raw) < MIN_COVERAGE * len(tickers):
        raise NotReady(f"Yahoo returned only {len(raw)} of {len(tickers)} stocks.")
    idx = ["^NSEI"] + [t for v in SECTOR_INDEX.values() for t in v]
    raw_i = download(idx, "1mo", START)
    monthly = {t: to_month(c, period) for t, c in raw.items()}
    monthly = {t: c for t, c in monthly.items() if len(c) >= max(LOOKBACKS) + 2}
    daily = download(idx + list(monthly), "1d", period.to_timestamp().strftime("%Y-%m-%d"))
    day = last_day(daily, period, now)

    good = {t: fix_last(c, daily.get(t), period, day) for t, c in monthly.items()}
    bad = [t for t, c in good.items() if c is None]
    if len(bad) > (1 - MIN_COVERAGE) * len(good):
        raise NotReady(f"{len(bad)} stocks have no {day:%d %b} close on Yahoo yet.")
    px = pd.DataFrame({t: c for t, c in good.items() if c is not None}).sort_index()

    def trend(names):
        for t in names:
            if t not in raw_i:
                continue
            c = to_month(raw_i[t], period)
            if len(c) < 30 or c.index[-1] != period:
                continue
            c = fix_last(c, daily.get(t), period, day)
            if c is not None:
                return above_average(c, period)
        return None

    nifty_up = trend(["^NSEI"])
    if nifty_up is None:
        raise NotReady("NIFTY monthly prices are not ready on Yahoo.")
    up = {k: trend(v) for k, v in SECTOR_INDEX.items()}

    parts = []
    for lb in LOOKBACKS:
        m = px.iloc[-1] / px.iloc[-1 - lb] - 1
        parts.append((m - m.mean()) / (m.std() + 1e-9))
    score = pd.concat(parts, axis=1).dropna().mean(axis=1).sort_values(ascending=False)

    picked, gc, sc = [], {}, {}
    for t in score.index:
        if len(picked) >= N_HOLD:
            break
        k = sector.get(t)
        gate = up.get(k)
        if not (nifty_up if gate is None else gate):
            continue
        g = next((g for g in GROUPS if t.startswith(g)), None)
        if (g and gc.get(g, 0) >= MAX_PER_GROUP) or (k and sc.get(k, 0) >= MAX_PER_SECTOR):
            continue
        picked.append({"s": t[:-3], "sector": k, "score": round(float(score[t]), 2)})
        gc[g] = gc.get(g, 0) + 1
        sc[k] = sc.get(k, 0) + 1
    return {"month": str(period + 1), "asof": f"{day:%Y-%m-%d}", "nifty_up": nifty_up,
            "slots": N_HOLD, "stocks": picked}


def update_prices(signals):
    tickers, _ = universe()
    extra = [x["s"] + ".NS" for s in signals for x in s["stocks"]]
    d = download(sorted(set(tickers + extra)), "1d",
                 (today() - pd.Timedelta(days=10)).strftime("%Y-%m-%d"))
    if len(d) < 400:
        print("Prices not updated: Yahoo returned too few stocks")
        return
    newest = max(c.index[-1] for c in d.values()).normalize()
    now = today()
    during = newest == now.normalize() and now.hour * 60 + now.minute < 15 * 60 + 45
    prev = {t[:-3]: round(float(c.iloc[-2]), 2) for t, c in sorted(d.items())
            if len(c) > 1 and c.index[-1].normalize() == newest}
    write("prices.json", {"date": f"{newest:%Y-%m-%d}",
                          "time": now.strftime("%H:%M") if during else None,
                          "prev": prev,
                          "close": {t[:-3]: round(float(c.iloc[-1]), 2) for t, c in sorted(d.items())}})
    print(f"Prices updated: {len(d)} stocks, {newest:%d %b %Y}")


def alert(title, body):
    ALERT.write_text(json.dumps({"title": title, "body": body}), encoding="utf-8")


def main():
    now = today()
    month = now.to_period("M")
    name = now.strftime("%B %Y")
    signals = read("signals.json", [])
    status = read("status.json", {})
    status["checked"] = now.strftime("%Y-%m-%dT%H:%M")
    if not any(s["month"] == str(month) for s in signals):
        status["list_fresh"] = refresh_universe()
        try:
            new = compute(month - 1, now)
            old = {x["s"] for x in signals[-1]["stocks"]} if signals else set()
            names = [x["s"] for x in new["stocks"]]
            signals.append(new)
            write("signals.json", signals)
            status.pop("waiting", None)
            left = ", ".join(sorted(old - set(names))) or "none"
            came = ", ".join(n for n in names if n not in old) or "none"
            note = "" if status["list_fresh"] else (
                "\n\nNSE did not give a fresh NIFTY 500 list, so the saved one was used.")
            alert(f"{name} signal is ready",
                  f"**Left the list:** {left}\n\n**Joined the list:** {came}\n\n"
                  f"Open the app to see what to sell, buy and hold.{note}")
            print("Signal:", names)
        except NotReady as e:
            status["waiting"] = str(e)
            print("NOT READY:", e)
            if now.day >= 4 and status.get("warned") != str(month):
                status["warned"] = str(month)
                alert(f"{name} signal is not ready",
                      f"{e}\n\nDo not trade on last month's list. The job keeps trying every day.")
    try:
        update_prices(signals)
    except Exception as e:
        print("Prices not updated:", e)
    write("status.json", status)


if __name__ == "__main__":
    main()
