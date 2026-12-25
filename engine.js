import {verifiedPause} from './session-gaps.js';
/** Pure, deterministic market analysis; no API or order execution. All prices JPY. */
export const VERSION='6.5.0';
export const PIP=.01;
export const TF={'5m':300000,'15m':900000,'1h':3600000};
export const DEFAULTS={balance:50000,available:50000,limit:500,minTarget:30,maxTarget:50,maxSpread:.03,slippage:.01,marginReserve:.5};
export const finite=v=>v!==null&&v!==undefined&&v!==''&&typeof v!=='boolean'&&Number.isFinite(Number(v));
export const price=v=>finite(v)&&Number(v)>0;
export const timestamp=v=>{if(v===null||v===undefined||v==='')return NaN;const n=typeof v==='number'||/^\d{10,13}$/.test(String(v).trim())?Number(v):Date.parse(v);return Number.isFinite(n)?(n<1e12?n*1000:n):NaN};
export const round=(x,n=3)=>Number(x.toFixed(n));
export const clamp=(x,min,max)=>Math.max(min,Math.min(max,x));
export const average=a=>a.reduce((s,v)=>s+v,0)/a.length;
export function validQuote(q,now=Date.now(),{requireMarket=false,maxAge=45000}={}){
 if(!q||(q.symbol!=null&&q.symbol!=='USDJPY')||!price(q.bid)||!price(q.ask)||Number(q.ask)<Number(q.bid)||q.stale===true||(requireMarket?q.marketState!=='open':q.marketState&&q.marketState!=='open'))return null;
 const bid=Number(q.bid),ask=Number(q.ask),raw=q.timestamp??q.lastQuoteAt??q.receivedAt;
 const time=timestamp(raw);
 if(!Number.isFinite(time)||time>now+5000||now-time>maxAge||(finite(q.quoteAgeSeconds)&&Number(q.quoteAgeSeconds)*1000>maxAge))return null;
 const mid=(bid+ask)/2;
 if(q.mid!=null&&(!price(q.mid)||Math.abs(q.mid-mid)>.02))return null;
 return {symbol:'USDJPY',bid,ask,mid,spread:round(ask-bid,10),time,receivedAt:new Date(now).toISOString()};
}
const nyClock=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export function weekendClosed(now=Date.now()){
 const p=Object.fromEntries(nyClock.formatToParts(new Date(now)).map(x=>[x.type,x.value])),m=Number(p.hour)*60+Number(p.minute);
 return p.weekday==='Sat'||p.weekday==='Fri'&&m>=1020||p.weekday==='Sun'&&m<1020;
}
function scheduledGap(from,to,interval){
 const count=Math.round((to-from)/interval)-1;
 if(count<1||count>1000||Math.abs((to-from)/interval-Math.round((to-from)/interval))>1e-6)return false;
 for(let t=from+interval;t<to;t+=interval)if(!weekendClosed(t)||!weekendClosed(t+interval-1))return false;
 return true;
}
export function barsCurrent(bars,now=Date.now(),grace=60000){
 return Object.entries(TF).every(([k,interval])=>{
  const last=bars?.[k]?.at(-1)?.time;
  return Number.isFinite(last)&&last+interval<=now&&now-last<2*interval+grace;
 });
}
// The standard cleaner never uses a parent candle to authorise an entry.
// A separate simulation can verify the observed M5 bars against one closed
// M15 candle during the New York rollover. No price or tick is filled in.
function matchingRollover(raw,from,to,now){
 const step=TF['5m'],block=TF['15m'],begin=from+step,base=Math.floor(begin/block)*block;
 if(begin%step||to%step||to<=begin||to>=base+block||now<base+block||weekendClosed(base))return false;
 const parts=Object.fromEntries(nyClock.formatToParts(new Date(base)).map(x=>[x.type,x.value]));
 if(parts.hour!=='17'||parts.minute!=='00')return false;
 const time=r=>timestamp(r?.openTime??r?.timestamp);
 const inBlock=r=>time(r)>=base&&time(r)<base+block;
 const parents=raw['15m'].filter(inBlock),children=raw['5m'].filter(inBlock).sort((a,b)=>time(a)-time(b));
 const valid=r=>r.isOpen===false&&Number.isSafeInteger(r.tickVolume)&&r.tickVolume>0&&
  [r.open,r.high,r.low,r.close].every(v=>Number.isFinite(v)&&v>0)&&
  r.high>=Math.max(r.open,r.close)&&r.low<=Math.min(r.open,r.close);
 if(parents.length!==1||time(parents[0])!==base||!valid(parents[0])||
   !children.length||children.length>2||children.some(r=>!valid(r)||time(r)%step)||
   new Set(children.map(time)).size!==children.length)return false;
 const parent=parents[0];
 return children[0].open===parent.open&&children.at(-1).close===parent.close&&
  Math.max(...children.map(r=>r.high))===parent.high&&Math.min(...children.map(r=>r.low))===parent.low&&
  children.reduce((n,r)=>n+r.tickVolume,0)===parent.tickVolume;
}
export function paperRolloverBars(raw,now,closures=[]){
 const bars={};
 for(const k of ['15m','1h'])bars[k]=cleanBars(raw[k],TF[k],now,closures);
 let matched=false;
 bars['5m']=checkedBars(raw['5m'],TF['5m'],now,closures,(from,to)=>{
  if(!matchingRollover(raw,from,to,now))return false;
  matched=true;return true;
 });
 return matched&&barsCurrent(bars,now,0)?bars:null;
}
export function cleanBars(input,interval,now=Date.now(),closures=[]){
 return checkedBars(input,interval,now,closures);
}
function checkedBars(input,interval,now,closures,paperMatch=null){
 if(!Array.isArray(input))throw Error('ローソク足データ形式が不正');
 const map=new Map();
 for(const b of input){
  const t=timestamp(b?.openTime??b?.timestamp);
  if(!Number.isFinite(t)||b.isOpen===true||t+interval>now||![b.open,b.high,b.low,b.close].every(price))continue;
  const [o,h,l,c]=[b.open,b.high,b.low,b.close].map(Number);
  if(h<Math.max(o,c)||l>Math.min(o,c)||h<l)continue;
  const rawVolume=b.tickVolume??b.tick_volume??b.volume??b.vol;
  map.set(t,{time:t,open:o,high:h,low:l,close:c,volume:finite(rawVolume)&&Number(rawVolume)>=0?Number(rawVolume):null});
 }
 const bars=[...map.values()].sort((a,b)=>a.time-b.time).slice(-200);
 if(bars.length<60)throw Error('確定ローソク足の本数不足');
 if(now-bars.at(-1).time>interval*2.5+60000)throw Error('確定ローソク足の更新が停止');
 // Use only the uninterrupted tail. A scheduled weekend does not split it.
 for(let i=bars.length-1;i>0;i--){
  const from=bars[i-1].time,to=bars[i].time;
  if(to-from===interval||scheduledGap(from,to,interval))continue;
  if((verifiedPause(closures,from,to,interval)||paperMatch?.(from,to))&&!input.some(row=>{
   const time=timestamp(row?.openTime??row?.timestamp);return time>from&&time<to;
  }))continue;
  if(bars.length-i<60)throw Error('直近ローソク足に欠落または時刻ずれ');
  return bars.slice(i);
 }
 return bars;
}
export function ema(a,n){if(a.length<n)return NaN;let v=average(a.slice(0,n));const k=2/(n+1);for(const x of a.slice(n))v=x*k+v*(1-k);return v}
export function rsi(a,n){if(a.length<n+1)return NaN;let g=0,l=0;for(let i=1;i<=n;i++){let d=a[i]-a[i-1];g+=Math.max(d,0);l+=Math.max(-d,0)}g/=n;l/=n;for(let i=n+1;i<a.length;i++){let d=a[i]-a[i-1];g=(g*(n-1)+Math.max(d,0))/n;l=(l*(n-1)+Math.max(-d,0))/n}return l===0?(g===0?50:100):g===0?0:100-100/(1+g/l)}
export function atr(b,n=14){if(b.length<n+1)return NaN;const tr=b.slice(1).map((x,i)=>Math.max(x.high-x.low,Math.abs(x.high-b[i].close),Math.abs(x.low-b[i].close)));let v=average(tr.slice(0,n));for(const x of tr.slice(n))v=(v*(n-1)+x)/n;return v}
export function stoch(b){const raw=b.slice(8).map((x,i)=>{const w=b.slice(i,i+9),hi=Math.max(...w.map(v=>v.high)),lo=Math.min(...w.map(v=>v.low));return hi===lo?50:100*(x.close-lo)/(hi-lo)});const k=raw.slice(2).map((_,i)=>average(raw.slice(i,i+3)));const d=k.slice(2).map((_,i)=>average(k.slice(i,i+3)));return {k:k.at(-1),d:d.at(-1),pk:k.at(-2),pd:d.at(-2)}}
function trend(b){const c=b.map(x=>x.close),e20=ema(c,20),e50=ema(c,50),prev=ema(c.slice(0,-3),20);return {direction:c.at(-1)>e20&&e20>e50&&e20>prev?'buy':c.at(-1)<e20&&e20<e50&&e20<prev?'sell':'neutral',e20,e50}}
export function pivots(b){const out=[];for(let i=Math.max(2,b.length-100);i<b.length-2;i++){const x=b[i],peers=[b[i-2],b[i-1],b[i+1],b[i+2]],h=peers.every(y=>x.high>y.high),l=peers.every(y=>x.low<y.low);if(h&&!l)out.push({type:'high',value:x.high,i,time:x.time});if(l&&!h)out.push({type:'low',value:x.low,i,time:x.time})}return out}
export function fibonacci(b,q,a){
 const ps=pivots(b),end=ps.at(-1),start=end&&ps.slice(0,-1).reverse().find(p=>p.type!==end.type&&end.i-p.i>=4);
 if(!start||!end)return {status:'insufficient',direction:'neutral',levels:[],label:'スイング不足'};
 const lo=Math.min(start.value,end.value),hi=Math.max(start.value,end.value),range=hi-lo,dir=end.type==='high'?'buy':'sell';
 if(range<=0||range<a*1.5||(dir==='buy'?end.value<=start.value:end.value>=start.value))return {status:'insufficient',direction:'neutral',levels:[],label:'スイング値幅不足'};
 const depth=dir==='buy'?(hi-q)/range:(q-lo)/range;
 const levels=[0,.236,.382,.5,.618,.786,1].map(r=>({ratio:r,price:round(dir==='buy'?hi-r*range:lo+r*range)}));
 const nearest=levels.reduce((p,x)=>Math.abs(q-x.price)<Math.abs(q-p.price)?x:p);
 const near= Math.abs(q-nearest.price)<=Math.max(a*.18,.008);
 const later=b.slice(end.i+1);
 const lost=depth>=1||later.some(x=>dir==='buy'?x.low<=lo:x.high>=hi);
 const extended=depth<0||later.some(x=>dir==='buy'?x.high>hi:x.low<lo);
 if(lost||extended)return {status:'invalid',direction:'neutral',originalDirection:dir,lo,hi,depth:round(depth*100,1),levels:[],nearest:null,label:!lost?'スイング先端突破・再計算待ち':'起点到達／突破・旧スイング無効',stars:0,confirmed:false};
 const stars=depth>=.893?1:depth>=.559?5:depth>=.441?4:depth>=.309?3:2;
 const action=dir==='buy'?'買いの押し目':'売りの戻り';
 const label=stars===1?'起点付近・警戒':stars===2?'浅い'+action:stars===3?action+'候補':stars===4?action+'・半値戻し':action+'・重要水準';
 // Confirm a completed candle touching a key level and closing back on the correct side.
 const last=b.at(-1),tol=Math.max(a*.18,.008);
 const confirmed=[.382,.5,.618,.786].includes(nearest.ratio)&&near&&(dir==='buy'?last.low<=nearest.price+tol&&last.close>nearest.price&&last.close>last.open:last.high>=nearest.price-tol&&last.close<nearest.price&&last.close<last.open);
 return {status:'ready',direction:dir,lo,hi,depth:round(depth*100,1),levels,nearest,near,stars,label,confirmed};
}
export function structure(b,q,a){
 const p=pivots(b),h=p.filter(x=>x.type==='high'),l=p.filter(x=>x.type==='low'),hh=h.at(-1),hl=h.at(-2),ll=l.at(-1),lh=l.at(-2),buf=Math.max(a*.08,.003);
 let direction='neutral',label='構造混在／不足';
 if(hh&&hl&&ll&&lh){if(hh.value>hl.value&&ll.value>lh.value){direction='buy';label='高値・安値切り上げ'}else if(hh.value<hl.value&&ll.value<lh.value){direction='sell';label='高値・安値切り下げ'}}
 let breakout='なし';const last=b.at(-1);
 if(hh&&q>hh.value+buf)breakout=last.close>hh.value+buf?'上抜け・終値確認':'上抜け・確定待ち';
 if(ll&&q<ll.value-buf)breakout=last.close<ll.value-buf?'下抜け・終値確認':'下抜け・確定待ち';
 return {direction,label,breakout,high:hh?.value??null,low:ll?.value??null,resistances:h.map(x=>x.value).filter(x=>x>q).sort((a,b)=>a-b),supports:l.map(x=>x.value).filter(x=>x<q).sort((a,b)=>b-a)};
}
export function volume(b){const xs=b.slice(-21).map(x=>x.volume);if(xs.length!==21||xs.some(x=>!finite(x)||x<0))return {label:'データなし',ratio:null};const avg=average(xs.slice(0,-1));if(avg<=0)return {label:'比較不能',ratio:null};const ratio=xs.at(-1)/avg;return {label:ratio>=1.5?'増加':ratio<=.65?'低下':'通常',ratio:round(ratio,2)}}
export function normalizeSettings(s={}){
 const raw={...DEFAULTS,...s};
 const out={};for(const k of Object.keys(DEFAULTS)){if(!finite(raw[k]))throw Error('設定に不正な数値があります');out[k]=Number(raw[k])}
 if(out.balance<1000||out.available<0||out.available>out.balance||out.limit<100||out.limit>out.balance||out.minTarget<5||out.maxTarget<out.minTarget||out.maxTarget>200||out.maxSpread<=0||out.maxSpread>.2||out.slippage<0||out.slippage>.2||out.marginReserve<.1||out.marginReserve>.9)throw Error('資金・目標・上限の設定範囲を確認してください');
 return out;
}
export function sizing(entry,stop,s){
 if(!price(entry)||!price(stop))return null;
 const risk=round(Math.abs(entry-stop)+s.slippage,10),perUnitMargin=round(entry*.04,10);if(!Number.isFinite(risk)||risk<=0)return {units:0,lot:0,loss:0,margin:0,riskPips:0,marginCap:0,riskCap:0};
 const maxRisk=Math.floor((s.limit+1e-8)/(risk*1000))*1000,maxMargin=Math.floor((s.available*(1-s.marginReserve)+1e-8)/(perUnitMargin*1000))*1000;
 const units=Math.max(0,Math.min(maxRisk,maxMargin));
 return {units,lot:units/10000,loss:Math.ceil(round(units*risk,8)),margin:Math.ceil(round(units*perUnitMargin,8)),riskPips:round(risk/PIP,1),marginCap:maxMargin,riskCap:maxRisk};
}
export function tradePlan(side,q,a,st,s,{hourAtr=null,hourStructure=null,aligned=false}={}){
 const sg=side==='buy'?1:-1,entry=side==='buy'?q.ask:q.bid,exit=side==='buy'?q.bid:q.ask;
 // A short entry can be held for minutes to hours. Use the wider confirmed hourly range
 // only on aligned timeframes, never manufacture the configured minimum or cross a barrier.
 const hourly=aligned&&finite(hourAtr)&&hourAtr>0?hourAtr*1.5:0;
 const atrCap=Math.max(a*2.5,hourly),horizon=hourly>a*2.5?'1h':'15m';
 const levels=side==='buy'?'resistances':'supports';
 const barriers=[...(st[levels]||[]),...(horizon==='1h'?hourStructure?.[levels]||[]:[])].filter(p=>price(p)&&(p-exit)*sg>0);
 const structural=barriers.length?(side==='buy'?Math.min(...barriers):Math.max(...barriers)):null;
 const structureCap=structural===null?Infinity:Math.max(0,(structural-entry)*sg);
 const cap=Math.min(atrCap,s.maxTarget*PIP,structureCap);
 // Round targets toward entry, and stops away from entry to avoid exceeding constraints.
 const toward=x=>sg===1?Math.floor((x+1e-9)*1000)/1000:Math.ceil((x-1e-9)*1000)/1000;
 const away=x=>sg===1?Math.floor((x+1e-9)*1000)/1000:Math.ceil((x-1e-9)*1000)/1000;
 const sl=away(exit-sg*a*1.5),tp1=toward(entry+sg*cap);
 // A TP2 extension must also respect H1 levels even when TP1 uses the 15m cap.
 const hourWalls=aligned?(hourStructure?.[levels]||[]).filter(p=>price(p)&&(p-exit)*sg>0):[];
 const extensionCap=Math.min(structureCap,...hourWalls.map(p=>(p-entry)*sg));
 const extra=Math.min(Math.max(atrCap,a*3.5,aligned&&finite(hourAtr)?hourAtr*2:0),s.maxTarget*PIP,extensionCap);
 const tp2=extra>cap?toward(entry+sg*extra):tp1;
 const risk=round((entry-sl)*sg+s.slippage,10),reward=round((tp1-entry)*sg-s.slippage,10),rr=risk>0?reward/risk:0;
 const rrOK=risk>0&&reward>0&&round(reward*10-risk*13,10)>=0;
 const pips=(tp1-entry)*sg/PIP,quantity=sizing(entry,sl,s);
 const valid=price(sl)&&price(tp1)&&risk>0&&reward>0&&rrOK&&pips+1e-6>=s.minTarget&&quantity.units>=1000&&tp1*sg>entry*sg&&sl*sg<entry*sg;
 const bottleneck=structureCap<=atrCap&&structureCap<=s.maxTarget*PIP?'支持・抵抗':atrCap<=s.maxTarget*PIP?'ATR値幅':'最大目標';
 return {entry,sl,tp1,tp2,rr:round(rr,2),pips:round(Math.max(0,pips),1),riskPips:round(risk/PIP,1),quantity,valid,horizon,atrCapPips:round(atrCap/PIP,1),structural,structureCapPips:Number.isFinite(structureCap)?round(structureCap/PIP,1):null,bottleneck,checks:{rr:rrOK,target:pips+1e-6>=s.minTarget,quantity:quantity.units>=1000}};
}
export function eventTime(e){return timestamp(e?.time??e?.timestamp??e?.date??e?.datetime??e?.releaseTime??e?.release_time??e?.utcDate??e?.eventTime??e?.event_time)}
export function eventState(events,updatedAt,now=Date.now(),error=null){
 const known=!error&&Number.isFinite(updatedAt)&&now-updatedAt<20*60000;
 const sorted=events.filter(e=>Number.isFinite(eventTime(e))).sort((a,b)=>eventTime(a)-eventTime(b));
 const active=sorted.filter(e=>eventTime(e)>=now-15*60000&&eventTime(e)<=now+30*60000).sort((a,b)=>Number(eventTime(b)<=now+5*60000)-Number(eventTime(a)<=now+5*60000)||Math.abs(eventTime(a)-now)-Math.abs(eventTime(b)-now))[0];
 const next=sorted.find(e=>eventTime(e)>now);
 if(!known)return {level:'unknown',label:'経済指標を確認できません',next:next??null};
 if(active){const t=eventTime(active),name=active.name??active.title??'経済指標';return {level:t<=now+5*60000?'high':'warning',label:t<=now?'発表後15分の警戒：'+name:'発表前の警戒：'+name,next:next??null,event:active}}
 return {level:'none',label:'直近の警戒対象なし',next:next??null};
}
export function classifyNews(title){
 const t=String(title).toLowerCase(),us=/\bfed\b|federal reserve|u\.s\.|\bus\b|dollar|\busd\b|treasury/.test(t),jp=/\bboj\b|bank of japan|japan|yen|\bjpy\b/.test(t);
 const hawk=/hawkish|rate hike|raises rates|tighten|higher rates/.test(t),dove=/dovish|rate cut|cuts rates|easing|lower rates/.test(t);
 // Ambiguous/negated headlines cannot substantiate a directional veto.
 if(/\b(?:no|not|never|unlikely|denies|rejects|dismisses|rules? out|ruled out|doubts?|won't|doesn't|isn't)\b|[?？]/.test(t))return 0;
 let s=0;
 if(!jp&&us){if(hawk&&!dove)s++;if(dove&&!hawk)s--}
 if(!us&&jp){if(hawk&&!dove)s--;if(dove&&!hawk)s++}
 if(/(?:dollar|usd) (?:rises|gains|strengthens)/.test(t))s++;
 if(/(?:dollar|usd) (?:falls|drops|weakens)/.test(t))s--;
 if(/(?:yen|jpy) (?:rises|gains|strengthens)/.test(t))s--;
 if(/(?:yen|jpy) (?:falls|drops|weakens)/.test(t))s++;
 return clamp(s,-2,2);
}
const directionJa=d=>d==='buy'?'上向き':d==='sell'?'下向き':'横ばい';
export function newsAllowsDirection(news,direction){return !!news?.known&&!(direction==='buy'&&news.score<=-1.5||direction==='sell'&&news.score>=1.5)}
export function analyzeMarket({bars,quote,settings=DEFAULTS,event,news={known:false,score:0},now=Date.now(),priceLive=true,dataDetail=null}){
 const b=bars['15m'],ts=Object.fromEntries(Object.keys(TF).map(k=>[k,trend(bars[k])])),a=atr(b),c=b.map(x=>x.close),r7=rsi(c,7),r14=rsi(c,14),r42=rsi(c,42),st=stoch(b),q=quote;
 if(!q||![a,r7,r14,r42,st.k,st.d,st.pk,st.pd].every(Number.isFinite)||a<=0)throw Error('分析データ不足');
 const dirs=Object.values(ts).map(t=>t.direction),side=dirs.every(d=>d==='buy')?'buy':dirs.every(d=>d==='sell')?'sell':'neutral';
 const fib=fibonacci(b,q.mid,a),struct=structure(b,q.mid,a),vol=volume(b),e=ts['15m'],last=b.at(-1),prev=b.at(-2);
 const rows=[];const add=(name,value,direction,points,detail)=>rows.push({name,value,direction,points,detail});
 add('EMA20 / 50',round(e.e20)+' / '+round(e.e50),e.direction,2,'15分足の価格・平均線・傾き');
 const tfBuy=dirs.filter(x=>x==='buy').length,tfSell=dirs.filter(x=>x==='sell').length;
 for(const [k,t] of Object.entries(ts))add(k==='1h'?'1時間足':k.replace('m','分足'),t.direction,t.direction,1,'確定足のトレンド');
 add('RSI 7',round(r7,1),r7<25?'buy':r7>75?'sell':'neutral',1,'短期過熱・逆方向の警戒');
 add('RSI 14',round(r14,1),r14>50&&r14<70?'buy':r14<50&&r14>30?'sell':'neutral',1,'中期の勢い');
 add('RSI 42',round(r42,1),r42>50?'buy':r42<50?'sell':'neutral',1,'長期の勢い');
 add('ストキャス',round(st.k,1)+' / '+round(st.d,1),st.k>st.d?'buy':st.k<st.d?'sell':'neutral',1,'KとDの方向（確定足）');
 add('価格構造',struct.label,struct.direction,1,'確定した高値・安値');
 add('フィボナッチ',fib.label,fib.confirmed?fib.direction:'neutral',1,'主要水準で確定足の反応');
 const count={buy:rows.filter(x=>x.direction==='buy').length,sell:rows.filter(x=>x.direction==='sell').length,neutral:rows.filter(x=>x.direction==='neutral').length};
 const score={buy:rows.filter(x=>x.direction==='buy').reduce((v,x)=>v+x.points,0),sell:rows.filter(x=>x.direction==='sell').reduce((v,x)=>v+x.points,0)};
 const direction=side==='neutral'?(score.buy>score.sell?'buy':score.sell>score.buy?'sell':'neutral'):side;
 const opposite=direction==='buy'?'sell':'buy';
 const regRatio=a/Math.max(.000001,average(b.slice(-21).slice(1).map((x,i)=>Math.abs(x.close-b.slice(-21)[i].close))));
 const atrSeries=atr(b.slice(0,-5)),shock=a>atrSeries*1.8||last.high-last.low>a*2.5;
 const range=Math.abs(e.e20-e.e50)<a*.25;
 const regime=shock?'急変動':range?'レンジ':'トレンド';
 const reversal=direction==='buy'&&((last.close<prev.close&&st.k<st.d)||r7>75||struct.direction==='sell')?'売り方向への警戒':direction==='sell'&&((last.close>prev.close&&st.k>st.d)||r7<25||struct.direction==='buy')?'買い方向への警戒':'変化なし';
 const aligned=direction==='buy'?tfBuy:direction==='sell'?tfSell:0;
 const location=direction==='buy'?q.mid>=e.e20&&q.mid-e.e20<=a*1.2:direction==='sell'?q.mid<=e.e20&&e.e20-q.mid<=a*1.2:false;
 const distanceAtr=(q.mid-e.e20)/a;
 const atrLabel=distanceAtr===0?'0':Math.abs(distanceAtr)<.0005?(distanceAtr<0?'−0.0005超〜0未満':'0超〜0.0005未満'):String(round(distanceAtr,3));
 const trigger=direction==='buy'?last.close>last.open&&st.k>st.d&&(last.low<=e.e20+a*.55||fib.confirmed&&fib.direction==='buy'):direction==='sell'?last.close<last.open&&st.k<st.d&&(last.high>=e.e20-a*.55||fib.confirmed&&fib.direction==='sell'):false;
 const hourAtr=atr(bars['1h']);
 const plan=direction==='neutral'?null:tradePlan(direction,q,a,struct,settings,{hourAtr,hourStructure:structure(bars['1h'],q.mid,hourAtr),aligned:side!=='neutral'});
 const checks=[
 {id:'data',label:'価格・確定足が有効',pass:!!priceLive,detail:priceLive?'有効なライブ価格・確定足':dataDetail||'ライブ価格の鮮度不足・復旧待ち'},
 {id:'trend',label:'3つの時間足が一致',pass:side!=='neutral',detail:side!=='neutral'?'5分・15分・1時間が'+(side==='buy'?'上向き':'下向き'):'5分 '+directionJa(dirs[0])+' / 15分 '+directionJa(dirs[1])+' / 1時間 '+directionJa(dirs[2])+'（不一致）'},
 {id:'ema',label:'EMAと同じ方向',pass:direction!=='neutral'&&e.direction===direction,detail:'15分足 '+directionJa(e.direction)+' / 参考方向 '+directionJa(direction)},
 {id:'score',label:'同方向5点以上・反対側0点',pass:direction!=='neutral'&&score[opposite]===0&&score[direction]>=5,detail:'買い '+score.buy+' / 売り '+score.sell+'（同方向5点以上・反対0点が必要）'},
 {id:'reversal',label:'反転警戒なし・トレンド・突破待ちなし',pass:reversal==='変化なし'&&regime==='トレンド'&&!struct.breakout.includes('確定待ち'),detail:[reversal,regime,struct.breakout.includes('確定待ち')?struct.breakout:''].filter(Boolean).join('／')},
 {id:'event',label:'経済指標を回避',pass:event?.level==='none',detail:event?.label??'未確認'},
 {id:'news',label:'重大な逆方向ニュースなし',pass:newsAllowsDirection(news,direction),detail:news.known?'見出し参考評価 '+round(news.score,2):'ニュース取得未確認'},
 {id:'spread',label:'スプレッド上限内',pass:finite(q.spread)&&q.spread>=0&&q.spread<=settings.maxSpread+1e-10,detail:round(q.spread)+'円 / 上限 '+settings.maxSpread+'円'},
 {id:'location',label:'追い買い・追い売り回避',pass:location,detail:direction==='neutral'?'参考方向なし':'現在 '+atrLabel+' ATR（買い 0〜1.2、売り −1.2〜0）'},
 {id:'trigger',label:'押し目・戻りの反応',pass:trigger,detail:'確定足の反発・反落とストキャス方向'},
 {id:'reward',label:'目標値幅とRRを確保',pass:!!plan?.checks.rr&&!!plan?.checks.target,detail:plan?plan.pips+'pips / '+(plan.rr>0?'RR 1:'+plan.rr+(!plan.checks.rr?'・RR不足':''):'コスト差引後の利幅なし・RR未達')+'（必要 '+settings.minTarget+'pips・1:1.3以上） / 制約：'+plan.bottleneck+' / '+plan.horizon+' ATR上限 '+plan.atrCapPips+'pips':'計算保留'},
 {id:'risk',label:'資金・許容損失内',pass:!!plan?.checks.quantity,detail:plan?plan.quantity.units+'通貨（参考上限）':'計算保留'}
 ];
 // Never show a preparation recommendation through a safety failure. All entry gates must pass.
 const safetyIds=['data','reversal','event','news','spread','risk'];
 const safetyBlocked=checks.some(x=>safetyIds.includes(x.id)&&!x.pass);
 const ready=checks.every(x=>x.pass);
 const state=ready?direction:safetyBlocked?'blocked':direction!=='neutral'&&aligned===3?'watch':'wait';
 const reasons=checks.filter(x=>!x.pass).map(x=>'未成立：'+x.label+' — '+x.detail);
 return {version:VERSION,state,signal:ready?(direction==='buy'?'買い候補':'売り候補'):state==='blocked'?'新規見送り':state==='watch'?(direction==='buy'?'買い準備・条件待ち':'売り準備・条件待ち'):'様子見',direction:ready||state==='watch'?direction:'neutral',bias:direction,ready,score,count,rows,checks,reasons,trend:ts,aligned,regime,volatility:round(regRatio,2),reversal,atr:a,ema20:e.e20,ema50:e.e50,stoch:st,rsi:{r7,r14,r42},fib,zone:side==='neutral'?null:{direction:side,low:round(e.e20-a*.25),high:round(e.e20+a*.25)},structure:struct,volume:vol,plan:ready?plan:null,previewPlan:plan,quote,event,news,forecast:ready?direction:'neutral',barKey:String(b.at(-1).time),chart:b.slice(-36).map(x=>({t:x.time,o:x.open,h:x.high,l:x.low,c:x.close})),updatedAt:now,method:'厳格条件全一致方式'};
}
export function evaluateTrade(row,q,now=Date.now()){
 if(row.result!=='監視中'||!q||!price(q.bid)||!price(q.ask)||Number(q.ask)<Number(q.bid)||!Number.isFinite(q.time)||!price(row.stopLoss)||!price(row.takeProfit1)||!price(row.entry)||!['buy','sell'].includes(row.side))return null;
 // Compare provider timestamps with each other. A later quote can reach the
 // server before its source clock passes the wall time at which we recorded it.
 const t=Number.isSafeInteger(row.entryTick)?row.entryTick:timestamp(row.time);
 if(!Number.isFinite(t)||q.time<t)return null;
 // An outage makes the ordering of TP/SL unknowable; do not guess.
 if(q.time-t>24*3600000)return {result:'判定保留',resultReason:'24時間以内に判定できませんでした',closedAt:new Date(now).toISOString()};
 const p=Number(row.side==='buy'?q.bid:q.ask),sl=row.side==='buy'?p<=row.stopLoss:p>=row.stopLoss,tp=row.side==='buy'?p>=row.takeProfit1:p<=row.takeProfit1;
 if(!(sl||tp))return null;
 return {result:sl&&tp?'判定保留':tp?'勝ち':'負け',resultReason:sl&&tp?'価格順序不明':tp?'TP1到達':'SL到達',exitPrice:p,closedAt:new Date(now).toISOString(),pips:round((p-row.entry)*(row.side==='buy'?1:-1)/PIP,1)};
}
// Apply one observed quote in feed order. If the same provider time later
// shows the opposite exit as well, withdraw the provisional win/loss.
export function settleTrade(row,q,previousTick,now=Date.now(),verifiedPaperHistory=false){
 const active=row.result==='監視中';
 if(!active&&(row.settledTick!==q.time||!['勝ち','負け'].includes(row.result)))return false;
 const start=row.entryTick??timestamp(row.time);
 if(!Number.isFinite(start)||q.time<start||q.time<previousTick)return false;
 const gap=q.time-Math.max(start,previousTick||0)>45000&&!(verifiedPaperHistory&&['selected','aligned','reversal'].includes(row.rule));
 const update=active&&gap
  ?{result:'判定保留',resultReason:'価格監視の中断・順序未確認',closedAt:new Date(now).toISOString()}
  :evaluateTrade(active?row:{...row,result:'監視中'},q,now);
 if(!update||!active&&update.result===row.result)return false;
 if(!active)Object.assign(row,{result:'判定保留',resultReason:'同一時刻にTPとSLの両方に到達',pips:null,exitPrice:null});
 else Object.assign(row,update,{settledTick:q.time});
 return true;
}
export function stats(items){const w=items.filter(x=>x.result==='勝ち'),l=items.filter(x=>x.result==='負け'),pending=items.filter(x=>x.result==='監視中').length,excluded=items.filter(x=>x.result==='判定保留').length,n=w.length+l.length;
 const gains=w.reduce((v,x)=>v+(finite(x.pips)?Number(x.pips):0),0),loss=l.reduce((v,x)=>v+(finite(x.pips)?Math.abs(Number(x.pips)):0),0);
 const completePips=[...w,...l].every(x=>finite(x.pips));
 const z=1.96,p=n?w.length/n:0,den=1+z*z/n,center=(p+z*z/(2*n))/den,half=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/den;
 return {total:items.length,wins:w.length,losses:l.length,pending,excluded,closed:n,winRate:n?round(p*100,1):null,interval:n?[round(100*Math.max(0,center-half),1),round(100*Math.min(1,center+half),1)]:null,netPips:n&&completePips?round(gains-loss,1):null,profitFactor:loss>0&&completePips?round(gains/loss,2):null};
}
