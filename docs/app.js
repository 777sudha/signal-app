'use strict';
const KEY='momentum-trades-v1';
const $=s=>document.querySelector(s);
const view=$('#view'),sheet=$('#sheet');
let signals=[],prices={date:null,close:{}},status={},trades=[],tab='signal',saved=true;

/* ---------- small helpers ---------- */
function el(tag,props={},...kids){
  const n=document.createElement(tag);
  for(const[k,v]of Object.entries(props)){
    if(k==='class')n.className=v;
    else if(k.startsWith('on'))n.addEventListener(k.slice(2),v);
    else if(v===true)n.setAttribute(k,'');
    else if(v!==false&&v!=null)n.setAttribute(k,v);
  }
  n.append(...kids.flat().filter(k=>k!=null&&k!==false));
  return n;
}
const rs=n=>(n<0?'−':'')+'₹'+Math.abs(Math.round(n)).toLocaleString('en-IN');
const gain=n=>(n>0?'+':'')+rs(n);
const pct=n=>(n>0?'+':n<0?'−':'')+Math.abs(n*100).toFixed(1)+'%';
const px=n=>'₹'+n.toLocaleString('en-IN',{maximumFractionDigits:2});
const clock=t=>{const[h,m]=t.split(':').map(Number);return`${h%12||12}:${String(m).padStart(2,'0')} ${h<12?'am':'pm'}`};
const priceNote=()=>!prices.date?'':prices.time?`Prices at ${clock(prices.time)}, ${day(prices.date)}. `:`Closing prices of ${day(prices.date)}. `;
const tone=n=>n>0?'buy':n<0?'sell':'';
const localDate=()=>{const d=new Date();return new Date(d-d.getTimezoneOffset()*6e4).toISOString().slice(0,10)};
const day=s=>s?new Date(s+'T12:00').toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'}):'';
const monthName=m=>new Date(m+'-15T12:00').toLocaleDateString('en-IN',{month:'long',year:'numeric'});
const uid=()=>'t'+Date.now().toString(36)+Math.random().toString(36).slice(2,7);
function toast(t){const n=$('#toast');n.textContent=t;n.classList.add('on');clearTimeout(toast.t);toast.t=setTimeout(()=>n.classList.remove('on'),2600)}

/* ---------- trades: stored only on this device ---------- */
function load(){try{trades=JSON.parse(localStorage.getItem(KEY))||[]}catch{trades=[]}}
function save(){try{localStorage.setItem(KEY,JSON.stringify(trades));saved=true}catch{saved=false}
  if(navigator.storage&&navigator.storage.persist)navigator.storage.persist().catch(()=>{})}
const open=()=>trades.filter(t=>t.sell==null);
function holdings(){
  const h=new Map();
  for(const t of open()){const x=h.get(t.stock)||{stock:t.stock,qty:0,cost:0};x.qty+=t.qty;x.cost+=t.qty*t.buy;h.set(t.stock,x)}
  return[...h.values()].sort((a,b)=>a.stock.localeCompare(b.stock));
}
function validTrade(t){
  const num=x=>typeof x==='number'&&isFinite(x)&&x>0,date=x=>/^\d{4}-\d\d-\d\d$/.test(x||'');
  return t&&typeof t.stock==='string'&&/^[A-Z0-9&-]{1,20}$/.test(t.stock)&&Number.isInteger(t.qty)&&t.qty>0&&num(t.buy)&&date(t.buyDate)&&(t.sell==null||(num(t.sell)&&date(t.sellDate)));
}
function sellShares(stock,qty,price,date){           // oldest shares first
  for(const t of open().filter(t=>t.stock===stock).sort((a,b)=>a.buyDate.localeCompare(b.buyDate))){
    if(!qty)break;
    if(t.qty<=qty){qty-=t.qty;t.sell=price;t.sellDate=date}
    else{trades.push({...t,id:uid(),qty,sell:price,sellDate:date});t.qty-=qty;qty=0}
  }
}

/* ---------- screens ---------- */
function leaf(title,cls,count,body){
  return el('section',{class:'leaf '},el('div',{class:'leafhead '+cls},el('h2',{},title),el('span',{class:'count'},String(count))),body);
}
function signalView(){
  const s=signals[signals.length-1];
  if(!s)return[el('h1',{},'Signal'),el('p',{},'The signal could not be loaded. Check your internet connection and open the app again.')];
  const now=localDate().slice(0,7),old=s.month<now,out=[el('h1',{},monthName(s.month)),el('p',{class:'soft'},'Based on closing prices of '+day(s.asof))];
  if(old){
    out.push(el('div',{class:'note'},el('p',{},el('strong',{},monthName(now)+' signal is not ready yet.')),
      el('p',{},'Do not trade on the list below. '+(status.waiting||'The job checks again during the day.'))));
  }
  if(s.note)out.push(el('p',{class:'small soft'},s.note));
  const held=new Set(holdings().map(h=>h.stock)),tgt=s.stocks.map(x=>x.s);
  if(!held.size){
    out.push(el('div',{class:'note'},el('p',{},'Your journal is empty, so the app cannot tell what you already hold.'),
      el('button',{class:'quiet',onclick:restore},'Restore from a backup file')));
  }
  const sell=[...held].filter(x=>!tgt.includes(x)).sort(),buy=tgt.filter(x=>!held.has(x)),hold=tgt.filter(x=>held.has(x)).sort();
  const rows=(names,cls,label,fn)=>names.length?el('ul',{class:'big'},names.map(n=>el('li',{class:'row'},el('span',{class:'name'},n,
      el('span',{class:'sub'},(s.stocks.find(x=>x.s===n)||{}).sector||'Not in this month’s list')),
      old?null:el('button',{class:'act '+cls,onclick:()=>fn(n),'aria-label':label+' '+n},label)))):el('p',{class:'soft',style:'padding:12px 0 4px'},'None');
  out.push(leaf('Sell','sell',sell.length,rows(sell,'sell','Sold',n=>sellForm(n))));
  out.push(leaf('Buy','buy',buy.length,rows(buy,'buy','Bought',n=>buyForm(n))));
  out.push(leaf('Hold','',hold.length,hold.length?el('ul',{class:'holdgrid'},hold.map(n=>el('li',{},n))):el('p',{class:'soft',style:'padding:12px 0 4px'},'None')));
  if(tgt.length<s.slots)out.push(el('p',{class:'note'},`Only ${tgt.length} stocks passed this month. Keep the other ${s.slots-tgt.length} of ${s.slots} places in cash.`));
  out.push(el('p',{class:'small soft',style:'margin-top:20px'},'This list follows your momentum rule. It is not advice, and the app never places orders.'));
  return out;
}
function journalView(){
  const h=holdings(),closed=trades.filter(t=>t.sell!=null).sort((a,b)=>b.sellDate.localeCompare(a.sellDate));
  const done=closed.reduce((a,t)=>a+(t.sell-t.buy)*t.qty,0),wins=closed.filter(t=>t.sell>t.buy).length;
  let inv=0,val=0,missing=0,today=0,known=0;
  for(const x of h){const p=prices.close[x.stock];inv+=x.cost;if(p==null){missing++;val+=x.cost}else val+=p*x.qty;const q=(prices.prev||{})[x.stock];if(p!=null&&q){known++;today+=(p-q)*x.qty}}
  const out=[el('h1',{},'Journal')];
  if(!saved)out.push(el('p',{class:'note'},'This browser is not saving your trades. Turn off private browsing, then try again.'));
  out.push(el('dl',{class:'totals'},
    el('div',{},el('dt',{},'Invested now'),el('dd',{},rs(inv))),
    el('div',{},el('dt',{},'Value now'),el('dd',{},rs(val))),
    el('div',{},el('dt',{},'Open profit or loss'),el('dd',{class:tone(val-inv)},gain(val-inv))),
    el('div',{},el('dt',{},'Closed profit or loss'),el('dd',{class:tone(done)},gain(done))),
    known?el('div',{},el('dt',{},prices.date===localDate()?'Change today':'Change on '+day(prices.date)),el('dd',{class:tone(today)},gain(today))):null));
  out.push(el('p',{class:'small soft'},priceNote()+(missing?missing+' without a price, counted at cost. ':'')+'Before charges and tax.'));
  out.push(el('button',{class:'act main',onclick:()=>buyForm('')},'Add a purchase'));
  out.push(leaf('Holding','',h.length,h.length?el('ul',{},h.map(x=>{const p=prices.close[x.stock],g=p==null?null:p*x.qty-x.cost,q=(prices.prev||{})[x.stock];
    return el('li',{class:'row'},el('button',{class:'rowbtn',onclick:()=>stockSheet(x.stock)},
      el('span',{class:'name'},x.stock,el('span',{class:'sub'},`${x.qty} at ${px(x.cost/x.qty)}`),
        p==null?null:el('span',{class:'sub'},`Now ${px(p)}`,q?el('span',{class:tone(p-q)},` ${pct(p/q-1)}`):null)),
      el('span',{class:'right'},g==null?el('span',{class:'soft'},'No price'):[el('span',{class:'name '+tone(g)},gain(g)),el('span',{class:'sub'},pct(g/x.cost))])))})):el('p',{class:'soft',style:'padding:12px 0 4px'},'No shares yet. Add a purchase or restore a backup.')));
  out.push(leaf('Closed','',closed.length,closed.length?[el('p',{class:'small soft',style:'padding-top:10px'},`${wins} of ${closed.length} made a profit`),
    el('ul',{},closed.map(t=>{const g=(t.sell-t.buy)*t.qty;return el('li',{class:'row'},el('button',{class:'rowbtn',onclick:()=>tradeSheet(t)},
      el('span',{class:'name'},t.stock,el('span',{class:'sub'},`${t.qty} sold ${day(t.sellDate)}`)),
      el('span',{class:'right'},el('span',{class:'name '+tone(g)},gain(g)),el('span',{class:'sub'},pct(t.sell/t.buy-1)))))}))]:el('p',{class:'soft',style:'padding:12px 0 4px'},'None')));
  out.push(el('section',{style:'margin-top:24px'},el('h2',{},'Backup'),
    el('p',{class:'soft',style:'margin-top:6px'},'Your trades are kept only on this device. Save a backup after each rebalance, and use it to move them to another device.'),
    el('div',{class:'btns'},el('button',{class:'quiet',onclick:backup},'Save a backup'),el('button',{class:'quiet',onclick:restore},'Restore a backup'))));
  return out;
}
function pastView(){
  const out=[el('h1',{},'Past signals'),el('p',{class:'soft'},'Each month’s list, newest first.')];
  const box=el('section',{class:'leaf'});
  for(let i=signals.length-1;i>=0;i--){
    const s=signals[i],n=s.stocks.map(x=>x.s),p=i?signals[i-1].stocks.map(x=>x.s):null;
    const came=p?n.filter(x=>!p.includes(x)):[],left=p?p.filter(x=>!n.includes(x)):[];
    box.append(el('details',{},el('summary',{},monthName(s.month),el('span',{class:'sub'},n.length+' stocks'+(p?`, ${came.length} joined, ${left.length} left`:''))),
      s.note?el('p',{class:'small soft'},s.note):null,
      p?el('p',{},el('strong',{class:'buy'},'Joined: '),came.join(', ')||'none'):null,
      p?el('p',{},el('strong',{class:'sell'},'Left: '),left.join(', ')||'none'):null,
      el('p',{},el('strong',{},'Full list: '),n.join(', '))));
  }
  out.push(box);return out;
}
function render(keep){
  const y=scrollY;
  view.replaceChildren(...({signal:signalView,journal:journalView,past:pastView})[tab]());
  document.querySelectorAll('nav button').forEach(b=>b.dataset.tab===tab?b.setAttribute('aria-current','page'):b.removeAttribute('aria-current'));
  scrollTo(0,keep?y:0);
}

/* ---------- forms ---------- */
function show(...kids){sheet.replaceChildren(...kids);if(!sheet.open)sheet.showModal()}
const close=()=>sheet.close();
function field(label,name,attrs){return el('label',{},label,el('input',{name,required:true,autocomplete:'off',...attrs}))}
function form(title,sub,fields,button,submit){
  const err=el('p',{class:'err',role:'alert'});
  const f=el('form',{novalidate:true,onsubmit:e=>{e.preventDefault();const d=Object.fromEntries(new FormData(f)),m=submit(d);if(m)err.textContent=m;else{save();close();render(true)}}},
    el('h2',{},title),sub?el('p',{class:'soft',style:'margin-top:6px'},sub):null,...fields,err,
    el('button',{class:'act main'},button),el('div',{class:'btns'},el('button',{type:'button',class:'quiet',onclick:close},'Cancel')));
  show(f);
}
const numIn={inputmode:'decimal',type:'text'},intIn={inputmode:'numeric',type:'text'};
const toNum=s=>{const n=Number(String(s).replace(/[,₹\s]/g,''));return isFinite(n)&&n>0?n:null};
const whole=n=>n!=null&&Number.isInteger(n);
function check(d){
  if(!whole(toNum(d.qty)))return'Enter the quantity as a whole number.';
  if(toNum(d.price)==null)return'Enter the price for one share.';
  if(!/^\d{4}-\d\d-\d\d$/.test(d.date))return'Choose the date.';
  if(d.date>localDate())return'The date cannot be in the future.';
}
function buyForm(stock){
  form(stock?'Bought '+stock:'Add a purchase',null,[
    stock?null:field('NSE symbol','stock',{autocapitalize:'characters',placeholder:'For example, COFORGE'}),
    el('div',{class:'two'},field('Quantity','qty',intIn),field('Price per share','price',numIn)),
    field('Date','date',{type:'date',value:localDate(),max:localDate()})],'Save purchase',d=>{
      const s=(stock||d.stock||'').trim().toUpperCase().replace(/\.NS$/,'');
      if(!/^[A-Z0-9&-]{1,20}$/.test(s))return'Enter the NSE symbol, for example COFORGE.';
      const m=check(d);if(m)return m;
      trades.push({id:uid(),stock:s,qty:toNum(d.qty),buy:toNum(d.price),buyDate:d.date,sell:null,sellDate:null});toast('Purchase saved');
    });
}
function sellForm(stock){
  const x=holdings().find(h=>h.stock===stock);if(!x)return;
  form('Sold '+stock,`You hold ${x.qty} at an average of ${px(x.cost/x.qty)}.`,[
    el('div',{class:'two'},field('Quantity','qty',{...intIn,value:x.qty}),field('Price per share','price',numIn)),
    field('Date','date',{type:'date',value:localDate(),max:localDate()})],'Save sale',d=>{
      const m=check(d);if(m)return m;
      const q=toNum(d.qty);if(q>x.qty)return`You hold only ${x.qty} shares.`;
      const first=open().filter(t=>t.stock===stock).map(t=>t.buyDate).sort()[0];
      if(d.date<first)return'The sale date is before you bought these shares.';
      sellShares(stock,q,toNum(d.price),d.date);toast('Sale saved');
    });
}
function removeBtn(t){let armed=false;const b=el('button',{class:'quiet sell',onclick:()=>{if(!armed){armed=true;b.textContent='Tap again to delete';return}trades=trades.filter(x=>x.id!==t.id);save();close();render(true);toast('Entry deleted')}},'Delete');return b}
function stockSheet(stock){
  const lots=open().filter(t=>t.stock===stock).sort((a,b)=>a.buyDate.localeCompare(b.buyDate));
  show(el('h2',{},stock),el('ul',{style:'margin-top:8px'},lots.map(t=>el('li',{class:'row'},el('span',{class:'name'},`${t.qty} at ${px(t.buy)}`,el('span',{class:'sub'},'Bought '+day(t.buyDate))),removeBtn(t)))),
    el('button',{class:'act main',onclick:()=>sellForm(stock)},'Record a sale'),el('button',{class:'act main',style:'background:none;color:inherit',onclick:()=>buyForm(stock)},'Add more shares'),
    el('div',{class:'btns'},el('button',{class:'quiet',onclick:close},'Close')));
}
function tradeSheet(t){
  const g=(t.sell-t.buy)*t.qty;
  show(el('h2',{},t.stock),el('p',{style:'margin-top:8px'},`${t.qty} shares bought at ${px(t.buy)} on ${day(t.buyDate)}, sold at ${px(t.sell)} on ${day(t.sellDate)}.`),
    el('p',{class:'name '+tone(g)},`${gain(g)} (${pct(t.sell/t.buy-1)})`),el('div',{class:'btns'},removeBtn(t),el('button',{class:'quiet',onclick:close},'Close')));
}

/* ---------- backup ---------- */
async function backup(){
  const name=`momentum_trades_backup_${localDate()}.json`,file=new File([JSON.stringify({app:'momentum-signal',version:1,trades},null,1)],name,{type:'application/json'});
  if(navigator.canShare&&navigator.canShare({files:[file]})&&/iPhone|iPad|Android/.test(navigator.userAgent)){
    try{await navigator.share({files:[file]});return}catch(e){if(e.name==='AbortError')return}
  }
  const a=el('a',{href:URL.createObjectURL(file),download:name});a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);toast('Backup saved');
}
function restore(){
  const i=el('input',{type:'file',accept:'.json,application/json,text/plain',onchange:async()=>{
    let d;try{d=JSON.parse(await i.files[0].text())}catch{toast('That file is not a backup from this app');return}
    if(!Array.isArray(d.trades)||!d.trades.length||!d.trades.every(validTrade)){toast('That file is not a backup from this app');return}
    const put=()=>{trades=d.trades.map(t=>({id:uid(),stock:t.stock,qty:t.qty,buy:t.buy,buyDate:t.buyDate,sell:t.sell??null,sellDate:t.sellDate??null}));save();if(sheet.open)close();render();toast(trades.length+' trades restored')};
    if(!trades.length){put();return}
    show(el('h2',{},'Replace your journal?'),el('p',{style:'margin-top:8px'},`The backup has ${d.trades.length} trades. They will replace the ${trades.length} on this device.`),
      el('button',{class:'act main',onclick:put},'Replace'),el('div',{class:'btns'},el('button',{class:'quiet',onclick:close},'Cancel')));
  }});
  i.click();
}

/* ---------- start ---------- */
async function get(f,d){try{const r=await fetch('data/'+f,{cache:'no-cache'});if(!r.ok)throw 0;return await r.json()}catch{return d}}
async function refresh(){
  [signals,prices,status]=await Promise.all([get('signals.json',signals),get('prices.json',prices),get('status.json',status)]);
  if(!sheet.open)render(true);
}
document.querySelectorAll('nav button').forEach(b=>b.addEventListener('click',()=>{tab=b.dataset.tab;render()}));
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
setInterval(()=>{if(!document.hidden)refresh()},3e5);
load();refresh();
if('serviceWorker'in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
