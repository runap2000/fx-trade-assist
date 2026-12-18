import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { HubConnectionBuilder, HttpTransportType, LogLevel } from '@microsoft/signalr';
import webpush from 'web-push';
const ROOT=path.dirname(fileURLToPath(import.meta.url));
const PORT=Number(process.env.PORT||8080),DATA_DIR=process.env.DATA_DIR||'/data',SUB_FILE=path.join(DATA_DIR,'subscriptions.json'),JOURNAL_FILE=path.join(DATA_DIR,'signal-journal.json'),POSITION_FILE=path.join(DATA_DIR,'position.json'),FORECAST_FILE=path.join(DATA_DIR,'forecast-history.json');
const VAPID_PUBLIC_KEY=process.env.VAPID_PUBLIC_KEY||'',VAPID_PRIVATE_KEY=process.env.VAPID_PRIVATE_KEY||'',VAPID_SUBJECT=process.env.VAPID_SUBJECT||'mailto:admin@example.com';
const clients=new Set();let subscriptions=[],journal=[],forecastHistory=[],position={side:'none'},latestTick=null,feedState='connecting',lastSignal='様子見',lastTrendBias='neutral',lastReversalWarning='変化なし',lastPositionWarning='',lastEarlySignal='様子見',lastProfitWarning='変化なし',lastFibonacciAlert='',tickAnalyzeAt=0,tickPriceHistory=[],calendarItems=[],nextEconomicEvent=null,eventAlertKeys=new Set(),postEventUntil=0,eventRisk={level:'none',message:'経済指標リスクを確認中',event:null};
let serverStartedAt=Date.now(),lastAnalysisSuccessAt=null,analysisRunCount=0,analysisErrorCount=0,feedRestartCount=0,feedRestartTimer=null,feedConnection=null;
let analysis={status:'starting',signal:'判定準備中',reason:'サーバー分析を起動しています',updatedAt:null};
let newsCache={items:[],updatedAt:null,error:null};
if(VAPID_PUBLIC_KEY&&VAPID_PRIVATE_KEY)webpush.setVapidDetails(VAPID_SUBJECT,VAPID_PUBLIC_KEY,VAPID_PRIVATE_KEY);
await fs.mkdir(DATA_DIR,{recursive:true});try{subscriptions=JSON.parse(await fs.readFile(SUB_FILE,'utf8'));if(!Array.isArray(subscriptions))subscriptions=[]}catch{subscriptions=[]}try{journal=JSON.parse(await fs.readFile(JOURNAL_FILE,'utf8'));if(!Array.isArray(journal))journal=[]}catch{journal=[]}try{position=JSON.parse(await fs.readFile(POSITION_FILE,'utf8'))||{side:'none'}}catch{position={side:'none'}}try{forecastHistory=JSON.parse(await fs.readFile(FORECAST_FILE,'utf8'));if(!Array.isArray(forecastHistory))forecastHistory=[]}catch{forecastHistory=[]}
const saveSubs=async()=>fs.writeFile(SUB_FILE,JSON.stringify(subscriptions),'utf8');const saveJournal=async()=>fs.writeFile(JOURNAL_FILE,JSON.stringify(journal.slice(0,500)),'utf8');const savePosition=async()=>fs.writeFile(POSITION_FILE,JSON.stringify(position),'utf8');const saveForecasts=async()=>fs.writeFile(FORECAST_FILE,JSON.stringify(forecastHistory.slice(0,1000)),'utf8');
const json=(res,status,data)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(data))};
const readBody=req=>new Promise((resolve,reject)=>{let s='';req.on('data',c=>{s+=c;if(s.length>100000)reject(Error('payload too large'))});req.on('end',()=>{try{resolve(JSON.parse(s||'{}'))}catch{reject(Error('invalid JSON'))}});req.on('error',reject)});
const broadcast=data=>{const s=JSON.stringify(data);for(const c of clients)if(c.readyState===WebSocket.OPEN)c.send(s)};
const num=x=>Number(x),ms=v=>{const n=typeof v==='number'?v:Date.parse(v);return Number.isFinite(n)?(n<1e12?n*1000:n):NaN};
const ema=(a,n)=>{if(a.length<n)return NaN;const k=2/(n+1);let v=a.slice(0,n).reduce((s,x)=>s+x,0)/n;for(const x of a.slice(n))v=x*k+v*(1-k);return v};
const rsi=(a,n)=>{if(a.length<n+1)return NaN;let g=0,l=0;for(let i=1;i<=n;i++){const d=a[i]-a[i-1];g+=Math.max(d,0);l+=Math.max(-d,0)}let ag=g/n,al=l/n;for(let i=n+1;i<a.length;i++){const d=a[i]-a[i-1];ag=(ag*(n-1)+Math.max(d,0))/n;al=(al*(n-1)+Math.max(-d,0))/n}return al===0?(ag===0?50:100):ag===0?0:100-100/(1+ag/al)};
const direction=bars=>{const a=bars.map(x=>num(x.close));if(a.length<55)return'不足';const e20=ema(a,20),e50=ema(a,50);return a.at(-1)>e20&&e20>e50?'上向き':a.at(-1)<e20&&e20<e50?'下向き':'横ばい'};
function stoch(bars){const raw=[];for(let i=8;i<bars.length;i++){const w=bars.slice(i-8,i+1),hi=Math.max(...w.map(x=>num(x.high))),lo=Math.min(...w.map(x=>num(x.low)));raw.push(hi===lo?50:(num(bars[i].close)-lo)/(hi-lo)*100)}const k=raw.map((v,i)=>i<2?null:(raw[i]+raw[i-1]+raw[i-2])/3),d=k.map((v,i)=>i<4||v===null||k[i-1]===null||k[i-2]===null?null:(k[i]+k[i-1]+k[i-2])/3);let j=k.length-1;while(j>=0&&(k[j]===null||d[j]===null))j--;return{k:k[j],d:d[j],pk:k[j-1],pd:d[j-1]}}
function atr(bars,n=14){if(bars.length<n+1)return NaN;const tr=[];for(let i=1;i<bars.length;i++){const h=num(bars[i].high),l=num(bars[i].low),pc=num(bars[i-1].close);tr.push(Math.max(h-l,Math.abs(h-pc),Math.abs(l-pc)))}let v=tr.slice(0,n).reduce((s,x)=>s+x,0)/n;for(const x of tr.slice(n))v=(v*(n-1)+x)/n;return v}
async function getQuote(){const r=await fetch('https://biquote.io/api/USDJPY',{cache:'no-store'});if(!r.ok)throw Error('価格API HTTP '+r.status);const q=await r.json();const t=ms(q.timestamp??q.lastQuoteAt),age=(Date.now()-t)/1000,mid=num(q.mid);if(q.marketState!=='open')throw Error(q.marketState==='closed'?'外国為替市場は休場中です':'市場状態を確認できません');if(q.stale===true||!Number.isFinite(mid)||!Number.isFinite(t)||age>90||age< -60||(Number.isFinite(num(q.quoteAgeSeconds))&&num(q.quoteAgeSeconds)>90))throw Error('価格データが古い、または不正です');return q}
async function getBars(tf,intervalMs){const r=await fetch(`https://biquote.io/api/USDJPY/ohlc?interval=${tf}&limit=200`,{cache:'no-store'});if(!r.ok)throw Error(`${tf} OHLC HTTP ${r.status}`);const d=await r.json();if(!Array.isArray(d.bars))throw Error(`${tf} OHLC応答不正`);const b=d.bars.filter(x=>x?.isOpen!==true).sort((x,y)=>ms(x.openTime)-ms(y.openTime));if(b.length<60)throw Error(`${tf}足データ不足`);const age=Date.now()-ms(b.at(-1).openTime);if(!Number.isFinite(age)||age>intervalMs*3.5+120000||age< -intervalMs)throw Error(`${tf}足データが古い`);return b}
async function sendPush(payload){if(!VAPID_PUBLIC_KEY||!VAPID_PRIVATE_KEY||!subscriptions.length)return;const dead=[];await Promise.all(subscriptions.map(async item=>{const pref=item.preferences||{buy:true,sell:true,trend:true};if(payload.kind!=='test'&&(payload.kind==='buy'&&!pref.buy||payload.kind==='sell'&&!pref.sell||payload.kind==='trend'&&!pref.trend||payload.kind==='event'&&pref.event===false||payload.kind==='reversal'&&pref.reversal===false))return;try{await webpush.sendNotification(item.subscription||item,JSON.stringify(payload),{TTL:120,urgency:'high'})}catch(e){if(e.statusCode===404||e.statusCode===410)dead.push((item.subscription||item).endpoint);else console.error('push error',e.message)}}));if(dead.length){subscriptions=subscriptions.filter(x=>!dead.includes((x.subscription||x).endpoint));await saveSubs()}}

function signalId(signal,at){return `${signal}-${at}`;}
async function recordAutoSignal(a){
 const p=a.tradePlan||{};if(!['買い候補','売り候補'].includes(a.signal)||!Number.isFinite(p.entry)||!Number.isFinite(p.stopLoss)||!Number.isFinite(p.takeProfit1))return;
 const key=a.signal+'|'+Math.floor(Date.now()/600000);
 if(journal.some(x=>x.dedupeKey===key))return;
 journal.unshift({id:signalId(a.signal,Date.now()),dedupeKey:key,time:a.updatedAt||new Date().toISOString(),signal:a.signal,side:a.signal==='買い候補'?'buy':'sell',entry:p.entry,stopLoss:p.stopLoss,takeProfit1:p.takeProfit1,takeProfit2:p.takeProfit2,reason:a.reason||'',result:'監視中',resultType:'自動価格判定',exitPrice:null,closedAt:null});
 journal=journal.slice(0,500);await saveJournal();broadcast({type:'journal',data:journal.slice(0,30)});
}
async function evaluateJournal(tick){
 const bid=Number(tick.bid),ask=Number(tick.ask),mid=Number(tick.mid??((bid+ask)/2));
 if(!Number.isFinite(mid))return;
 let changed=false;
 for(const x of journal){
  if(x.result!=='監視中')continue;
  const px=x.side==='buy'?(Number.isFinite(bid)?bid:mid):(Number.isFinite(ask)?ask:mid);
  const sl=Number(x.stopLoss),tp=Number(x.takeProfit1);
  const hitSL=x.side==='buy'?px<=sl:px>=sl,hitTP=x.side==='buy'?px>=tp:px<=tp;
  if(hitSL||hitTP){
   x.result=hitSL&&hitTP?'判定保留':(hitTP?'勝ち':'負け');x.exitPrice=px;x.closedAt=new Date().toISOString();x.resultReason=hitSL&&hitTP?'同一ティックでTP1・SL双方に到達。順序を特定できないため勝敗集計から除外':(hitTP?'TP1到達':'SL到達');changed=true;
  }
 }
 if(changed){await saveJournal();broadcast({type:'journal',data:journal.slice(0,30)});}
}

const NEWS_FEEDS=[
 {name:'FXStreet',url:'https://www.fxstreet.com/rss/news'},
 {name:'Investing.com',url:'https://www.investing.com/rss/news_1.rss'}
];
function decodeXml(s=''){return String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/<[^>]*>/g,' ').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n))).replace(/\s+/g,' ').trim();}
function scoreNewsTitle(title){
 const t=title.toLowerCase();let score=0;
 if(/usd|dollar|u\\.s\\.|fed|federal reserve|treasury|yield|payroll|inflation|cpi|ppi|pce|fomc/.test(t))score+=1;
 if(/jpy|yen|boj|bank of japan|japan/.test(t))score+=1;
 if(/hawkish|rate hike|higher rates|stronger dollar|dollar rises|yen weak|yen falls/.test(t))score+=1;
 if(/dovish|rate cut|lower rates|weaker dollar|dollar falls|yen strengthens|yen rises/.test(t))score-=1;
 return Math.max(-2,Math.min(2,score));
}
async function fetchNewsFeed(feed){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
 try{
  const r=await fetch(feed.url,{signal:controller.signal,headers:{'user-agent':'FX-TRADE-ASSIST/4.2.2'}});
  if(!r.ok)throw Error(`${feed.name} RSS HTTP ${r.status}`);
  const xml=await r.text(),items=[];
  const blocks=[...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map(m=>m[1]);
  for(const block of blocks){
   const field=(tag)=>{const m=block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`,'i'));return m?decodeXml(m[1]):'';};
   const title=field('title'),link=field('link'),date=field('pubDate')||field('dc:date'),publishedAt=date&&Number.isFinite(Date.parse(date))?new Date(date).toISOString():null;
   if(!title)continue;
   if(!/usd|jpy|yen|dollar|boj|bank of japan|fed|federal reserve|treasury|inflation|payroll|fomc|interest rate/i.test(title))continue;
   if(publishedAt&&Date.now()-Date.parse(publishedAt)>72*3600000)continue;
   items.push({source:feed.name,title,url:link,publishedAt,score:scoreNewsTitle(title)});
  }
  return items;
 }finally{clearTimeout(timer);}
}
async function translateHeadlineToJapanese(title){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),7000);
 try{
  const endpoint='https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ja&dt=t&q='+encodeURIComponent(title);
  const r=await fetch(endpoint,{signal:controller.signal,headers:{'user-agent':'Mozilla/5.0 FX-TRADE-ASSIST/4.2.2'}});
  if(!r.ok)throw Error(`翻訳HTTP ${r.status}`);
  const data=await r.json();
  const translated=Array.isArray(data?.[0])?data[0].map(x=>x?.[0]||'').join('').trim():'';
  if(!translated)throw Error('翻訳結果が空です');
  return translated;
 }finally{clearTimeout(timer);}
}
async function translateNewsItems(items){
 const translated=await Promise.all(items.map(async item=>{
  try{return {...item,titleOriginal:item.title,titleJa:await translateHeadlineToJapanese(item.title),translationStatus:'translated'};}
  catch{return {...item,titleOriginal:item.title,titleJa:item.title,translationStatus:'original'};}
 }));
 return translated;
}
async function refreshNews(){
 const results=await Promise.allSettled(NEWS_FEEDS.map(fetchNewsFeed));
 const items=results.flatMap(x=>x.status==='fulfilled'?x.value:[]);
 const errors=results.filter(x=>x.status==='rejected').map(x=>x.reason?.message||'RSS取得失敗');
 const unique=[...new Map(items.map(x=>[x.url||x.title,x])).values()].sort((a,b)=>(Date.parse(b.publishedAt||0)||0)-(Date.parse(a.publishedAt||0)||0));
 const translated=await translateNewsItems(unique.slice(0,30));
 const newsSummary=summarizeNews(translated);
 newsCache={items:newsSummary.items,score:newsSummary.score,highCount:newsSummary.highCount,updatedAt:new Date().toISOString(),error:errors.length===NEWS_FEEDS.length?errors.join(' / '):errors.length?errors.join(' / '):null,translationNote:'見出しを日本語に機械翻訳しています。翻訳に失敗した場合は原文を表示します。'};
 broadcast({type:'news',data:newsCache});
}



function candlePattern(bars){
 if(!Array.isArray(bars)||bars.length<3)return 'データ不足';
 const a=bars.at(-2),b=bars.at(-1);
 const o=num(b.open),c=num(b.close),h=num(b.high),l=num(b.low);
 const po=num(a.open),pc=num(a.close);
 if(![o,c,h,l,po,pc].every(Number.isFinite))return 'データ不足';
 const body=Math.abs(c-o),range=Math.max(h-l,1e-9),upper=h-Math.max(o,c),lower=Math.min(o,c)-l;
 const prevBody=Math.abs(pc-po);
 if(c>o&&pc<po&&o<=pc&&c>=po&&body>=prevBody*.8)return '強気包み足';
 if(c<o&&pc>po&&o>=pc&&c<=po&&body>=prevBody*.8)return '弱気包み足';
 if(lower>body*2&&upper<body*1.2&&c>=o)return '下ヒゲ反発';
 if(upper>body*2&&lower<body*1.2&&c<=o)return '上ヒゲ反落';
 if(body/range<.12)return '十字線';
 return c>o?'陽線':'陰線';
}

function classifyNewsImpact(item,now=Date.now()){
 const title=String(item.titleOriginal||item.title||'').toLowerCase();
 const ageHours=item.publishedAt?Math.max(0,(now-Date.parse(item.publishedAt))/3600000):72;
 const fresh=ageHours<=3?'新着':ageHours<=12?'直近':ageHours<=24?'当日':'参考';
 const high=/fomc|federal reserve|fed decision|rate decision|boj|bank of japan|intervention|payroll|nonfarm|cpi|inflation|pce/.test(title);
 const medium=/treasury|yield|employment|jobs|wage|interest rate|hawkish|dovish|monetary policy|gdp/.test(title);
 const usdUp=/dollar (rises|gains|strengthens)|usd (rises|gains|strengthens)|yields (rise|climb|higher)|hawkish|rate hike/.test(title);
 const usdDown=/dollar (falls|drops|retreats|weakens)|usd (falls|drops|weakens)|yields (fall|decline|lower)|dovish|rate cut/.test(title);
 const jpyUp=/yen (rises|gains|strengthens)|jpy (rises|gains|strengthens)|boj (hike|tighten)|intervention/.test(title);
 const jpyDown=/yen (falls|drops|weakens)|jpy (falls|drops|weakens)|boj (dovish|ease)/.test(title);
 let direction='中立',score=0;
 if(usdUp&&!usdDown)score+=1;
 if(usdDown&&!usdUp)score-=1;
 if(jpyUp&&!jpyDown)score-=1;
 if(jpyDown&&!jpyUp)score+=1;
 if(score>0)direction='ドル高・円安要因';
 else if(score<0)direction='ドル安・円高要因';
 const importance=high?'高':medium?'中':'低';
 const freshnessFactor=ageHours<=3?1:ageHours<=12?.7:ageHours<=24?.4:.15;
 return {...item,importance,freshness:fresh,direction,impactScore:score*freshnessFactor,ageHours:Number(ageHours.toFixed(1))};
}
function summarizeNews(items,now=Date.now()){
 const enriched=items.map(x=>classifyNewsImpact(x,now));
 const seen=new Set(),dedup=[];
 for(const n of enriched){const k=String(n.titleOriginal||n.title).toLowerCase().replace(/[^a-z0-9]/g,'').slice(0,90);if(seen.has(k))continue;seen.add(k);dedup.push(n);}
 const score=dedup.reduce((a,n)=>a+n.impactScore*(n.importance==='高'?1.5:n.importance==='中'?1:0.5),0);
 const high=dedup.filter(n=>n.importance==='高'&&n.ageHours<=12);
 return {items:dedup,score:Math.max(-3,Math.min(3,score)),highCount:high.length,latestHours:dedup.length?Math.min(...dedup.map(n=>n.ageHours)):null};
}
function marketRegime(bars,atrValue){
 const closes=bars.slice(-80).map(x=>num(x.close)).filter(Number.isFinite);
 if(closes.length<55||!Number.isFinite(atrValue)||atrValue<=0)return {type:'判定保留',reason:'EMA50を含む判定データ不足'};
 const e20=ema(closes,20),e50=ema(closes,50);
 const changes=closes.slice(1).map((x,i)=>Math.abs(x-closes[i]));
 const avg=changes.reduce((a,b)=>a+b,0)/changes.length;
 const range=Math.max(...closes)-Math.min(...closes);
 const slope=e20-e50;
 const volRatio=avg>0?atrValue/avg:1;
 if(volRatio>3.2)return {type:'急変動',reason:'ATRと平均変動幅が拡大',volatility:volRatio};
 if(Math.abs(slope)>atrValue*.35&&range>atrValue*2.5)return {type:slope>0?'上昇トレンド':'下降トレンド',reason:'EMA傾きと値幅が同方向',volatility:volRatio};
 if(range<atrValue*2)return {type:'レンジ',reason:'直近値幅がATR比で小さい',volatility:volRatio};
 return {type:'方向混在',reason:'トレンド条件が揃っていない',volatility:volRatio};
}
function detectRsiDivergence(bars,period=14){
 const closes=bars.map(x=>num(x.close)),rsis=[];
 for(let i=0;i<closes.length;i++)rsis.push(i>=period?rsi(closes.slice(0,i+1),period):NaN);
 const pivots=[];
 for(let i=Math.max(period+2,closes.length-18);i<closes.length-2;i++){
  if(closes[i]<closes[i-1]&&closes[i]<closes[i+1]&&Number.isFinite(rsis[i]))pivots.push({type:'low',price:closes[i],rsi:rsis[i]});
  if(closes[i]>closes[i-1]&&closes[i]>closes[i+1]&&Number.isFinite(rsis[i]))pivots.push({type:'high',price:closes[i],rsi:rsis[i]});
 }
 const lows=pivots.filter(x=>x.type==='low'),highs=pivots.filter(x=>x.type==='high');
 if(lows.length>=2){const a=lows.at(-2),b=lows.at(-1);if(b.price<a.price&&b.rsi>a.rsi+2)return {type:'強気ダイバージェンス',detail:'価格安値は更新、RSI安値は切り上げ',direction:'up'};}
 if(highs.length>=2){const a=highs.at(-2),b=highs.at(-1);if(b.price>a.price&&b.rsi<a.rsi-2)return {type:'弱気ダイバージェンス',detail:'価格高値は更新、RSI高値は切り下げ',direction:'down'};}
 return {type:'検出なし',detail:'確定的なRSIダイバージェンスは未検出',direction:'neutral'};
}
function enhancedLevels(bars){
 const data=bars.slice(-60),levels=[];
 for(let i=2;i<data.length-2;i++){
  const hi=num(data[i].high),lo=num(data[i].low);
  if(hi>num(data[i-1].high)&&hi>num(data[i+1].high)&&hi>num(data[i-2].high)&&hi>num(data[i+2].high))levels.push({price:hi,type:'resistance'});
  if(lo<num(data[i-1].low)&&lo<num(data[i+1].low)&&lo<num(data[i-2].low)&&lo<num(data[i+2].low))levels.push({price:lo,type:'support'});
 }
 const merge=(type)=>{const xs=levels.filter(x=>x.type===type).map(x=>x.price).sort((a,b)=>a-b),out=[];for(const x of xs){const last=out.at(-1);if(last&&Math.abs(last.price-x)<.025){last.price=(last.price*last.touches+x)/(last.touches+1);last.touches++;}else out.push({price:x,touches:1});}return out.sort((a,b)=>b.touches-a.touches).slice(0,3);};
 return {supports:merge('support'),resistances:merge('resistance')};
}

function marketSessionJST(now=Date.now()){
 const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Tokyo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(now));
 const h=Number(parts.find(x=>x.type==='hour')?.value||0),m=Number(parts.find(x=>x.type==='minute')?.value||0),t=h*60+m;
 const inRange=(a,b)=>t>=a&&t<b;
 const active=[];if(inRange(9*60,15*60))active.push('東京');if(inRange(16*60,24*60)||inRange(0,1*60))active.push('ロンドン（概算）');if(inRange(21*60,24*60)||inRange(0,6*60))active.push('NY（概算）');
 return {time:`${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`,active,overlap:active.length>=2,label:active.length?active.join('・'):'主要市場の通常時間外',note:'市場時間は日本時間の概算区分。祝日・短縮取引・夏時間の境界は別途確認が必要'};
}
function volumeParticipation(bars){
 const key=['tickVolume','tick_volume','volume','vol'].find(k=>bars.some(b=>Number.isFinite(Number(b?.[k]))));
 if(!key)return {available:false,state:'データなし',ratio:null,detail:'価格配信に出来高フィールドがないため判定不可。FX全市場の出来高ではありません'};
 const xs=bars.slice(-21).map(b=>Number(b?.[key])).filter(Number.isFinite);if(xs.length<10)return {available:false,state:'データ不足',ratio:null,detail:'出来高サンプル不足'};
 const cur=xs.at(-1),avg=xs.slice(0,-1).reduce((a,b)=>a+b,0)/(xs.length-1),ratio=avg>0?cur/avg:null;
 return {available:true,state:ratio>=1.5?'出来高増加':ratio<=.65?'出来高低下':'通常',ratio:ratio===null?null:Number(ratio.toFixed(2)),detail:`直近足 ${cur} / 過去20本平均 ${avg.toFixed(1)}（配信元のティック出来高等）`};
}
const FORECAST_HORIZONS=[{key:'15m',ms:15*60000},{key:'1h',ms:60*60000},{key:'4h',ms:4*60*60000}];
async function evaluateForecasts(tick){const px=Number(tick.mid);if(!Number.isFinite(px))return;let changed=false;const now=Date.now();for(const f of forecastHistory){for(const h of FORECAST_HORIZONS){const slot=f.outcomes?.[h.key];if(!slot||slot.status!=='pending'||now<f.createdAt+h.ms)continue;const tickAt=Date.parse(tick.receivedAt||'')||now;if(tickAt< f.createdAt+h.ms)continue;if(tickAt>f.createdAt+h.ms+5*60000){slot.status='missed';slot.reason='目標時刻から5分以内に有効ティックを取得できませんでした';changed=true;continue;}const move=px-f.price,actual=Math.abs(move)<0.02?'neutral':move>0?'up':'down';slot.status='done';slot.actual=actual;slot.move=Number(move.toFixed(3));slot.evaluatedAt=new Date(tickAt).toISOString();slot.delayMs=tickAt-(f.createdAt+h.ms);slot.correct=f.direction==='neutral'?actual==='neutral':f.direction===actual;changed=true;}}if(changed){forecastHistory=forecastHistory.slice(0,1000);await saveForecasts();broadcast({type:'forecastStats',data:forecastStats()});}}
function forecastStats(){const out={};for(const h of FORECAST_HORIZONS){const done=forecastHistory.filter(f=>f.outcomes?.[h.key]?.status==='done'),directional=done.filter(f=>f.direction!=='neutral'),wins=directional.filter(f=>f.outcomes[h.key].correct).length;out[h.key]={count:done.length,directional:directional.length,correct:wins,accuracy:directional.length?Math.round(wins/directional.length*100):null,pending:forecastHistory.filter(f=>f.outcomes?.[h.key]?.status==='pending').length,missed:forecastHistory.filter(f=>f.outcomes?.[h.key]?.status==='missed').length};}return {horizons:out,total:forecastHistory.length,updatedAt:new Date().toISOString(),method:'各時間の目標時刻から5分以内の最初の有効ティックで評価。2pips未満は横ばい。時間軸が重複する予測は独立試行ではありません。'};}
async function recordForecast(a,bar){const key=String(bar?.openTime??'');if(!key||!a?.forecast?.direction||!Number.isFinite(Number(a.currentPrice)))return;if(forecastHistory.some(x=>x.key===key))return;const createdAt=Date.now();forecastHistory.unshift({key,createdAt,createdAtISO:new Date(createdAt).toISOString(),price:Number(a.currentPrice),direction:a.forecast.direction,score:a.forecast.score,outcomes:Object.fromEntries(FORECAST_HORIZONS.map(h=>[h.key,{status:'pending'}]))});forecastHistory=forecastHistory.slice(0,1000);await saveForecasts();broadcast({type:'forecastStats',data:forecastStats()});}
function advancedMarketStructure(bars,price,atrValue){
 const data=bars.slice(-100),highs=[],lows=[];
 for(let i=2;i<data.length-2;i++){
  const h=num(data[i].high),l=num(data[i].low);
  if(h>num(data[i-1].high)&&h>num(data[i+1].high)&&h>num(data[i-2].high)&&h>num(data[i+2].high))highs.push({price:h,index:i});
  if(l<num(data[i-1].low)&&l<num(data[i+1].low)&&l<num(data[i-2].low)&&l<num(data[i+2].low))lows.push({price:l,index:i});
 }
 const lastHigh=highs.at(-1),prevHigh=highs.at(-2),lastLow=lows.at(-1),prevLow=lows.at(-2);
 if(!lastHigh||!prevHigh||!lastLow||!prevLow||!Number.isFinite(atrValue)||atrValue<=0)return {bias:'neutral',event:'判定保留',detail:'確定したスイング高値・安値が不足しています',lastHigh:lastHigh?.price??null,lastLow:lastLow?.price??null};
 const higherHigh=lastHigh.price>prevHigh.price,higherLow=lastLow.price>prevLow.price,lowerHigh=lastHigh.price<prevHigh.price,lowerLow=lastLow.price<prevLow.price;
 const buffer=Math.max(atrValue*.08,.003),bullBreak=price>lastHigh.price+buffer,bearBreak=price<lastLow.price-buffer;
 let bias='neutral',event='レンジ・構造混在',detail='高値・安値の方向が一致していません';
 if(higherHigh&&higherLow){bias='bull';event='高値・安値切り上げ';detail='スイング高値・安値がともに切り上がっています'}
 else if(lowerHigh&&lowerLow){bias='bear';event='高値・安値切り下げ';detail='スイング高値・安値がともに切り下がっています'}
 if(bullBreak){event=bias==='bear'?'CHoCH上方向（構造転換候補）':'BOS上方向';detail=`確定スイング高値 ${lastHigh.price.toFixed(3)} を上抜け。足確定・リテストを確認してください`;bias='bull'}
 else if(bearBreak){event=bias==='bull'?'CHoCH下方向（構造転換候補）':'BOS下方向';detail=`確定スイング安値 ${lastLow.price.toFixed(3)} を下抜け。足確定・リテストを確認してください`;bias='bear'}
 const lastBar=data.at(-1),close=num(lastBar?.close),confirmedBreak=(bullBreak&&Number.isFinite(close)&&close>lastHigh.price+buffer)||(bearBreak&&Number.isFinite(close)&&close<lastLow.price-buffer);return {bias,event,detail,lastHigh:lastHigh.price,lastLow:lastLow.price,previousHigh:prevHigh.price,previousLow:prevLow.price,higherHigh,higherLow,lowerHigh,lowerLow,buffer:Number(buffer.toFixed(3)),confirmedBreak,breakStatus:(bullBreak||bearBreak)?(confirmedBreak?'足終値で突破':'ティック上の一時突破・足確定待ち'):'ブレイクなし'};
}
function marketStructure(bars,price,atrValue){const recent=bars.slice(-40),highs=recent.map(x=>num(x.high)).filter(Number.isFinite),lows=recent.map(x=>num(x.low)).filter(Number.isFinite);const resistance=Math.max(...highs),support=Math.min(...lows),buffer=Math.max(atrValue*.08,.005);let state='レンジ内',detail='直近40本の15分足高値・安値の範囲内';if(price>resistance+buffer){state='上方ブレイク';detail='直近高値をATR基準で上抜け。確定足での定着確認が必要';}else if(price<support-buffer){state='下方ブレイク';detail='直近安値をATR基準で下抜け。確定足での定着確認が必要';}else if(Math.abs(price-resistance)<=atrValue*.2){state='高値付近';detail='直近高値に接近。上抜け失敗・反落に注意';}else if(Math.abs(price-support)<=atrValue*.2){state='安値付近';detail='直近安値に接近。下抜け失敗・反発に注意';}return {support,resistance,state,detail};}
function eventTime(e){
 if(!e||typeof e!=='object')return NaN;
 const raw=e.time??e.timestamp??e.date??e.datetime??e.releaseTime??e.release_time??e.utcDate??e.eventTime??e.event_time;
 if(raw===null||raw===undefined||raw==='')return NaN;
 if(typeof raw==='number'||/^\\d{10,13}$/.test(String(raw).trim())){
  const n=Number(raw);return Number.isFinite(n)?(n<1e12?n*1000:n):NaN;
 }
 const parsed=Date.parse(String(raw));return Number.isFinite(parsed)?parsed:NaN;
}
async function refreshCalendar(){
 try{
  const r=await fetch('https://biquote.io/api/calendar/upcoming?limit=50&countries=US,JP',{cache:'no-store'});
  if(!r.ok)throw Error('calendar upstream HTTP '+r.status);
  const d=await r.json();const rows=Array.isArray(d)?d:(Array.isArray(d?.events)?d.events:Array.isArray(d?.data)?d.data:Array.isArray(d?.items)?d.items:[]);calendarItems=rows.filter(x=>x&&typeof x==='object'&&Number.isFinite(eventTime(x)));
 }catch(e){console.error('calendar refresh:',e.message)}
}
async function checkEconomicAlerts(){
 const now=Date.now();let nearest=null;
 for(const e of calendarItems){
  const t=eventTime(e);if(!Number.isFinite(t))continue;
  const mins=(t-now)/60000;if(mins>=0&&(!nearest||t<eventTime(nearest)))nearest=e;
  const name=e.name||'経済指標',key=String(e.id||name)+'|'+t;
  const importance=String(e.importance||e.impact||'').toLowerCase();
  const label=/high|高/.test(importance)?'高':/medium|中/.test(importance)?'中':/low|低/.test(importance)?'低':'未確認';
  if(mins<=30&&mins>5&&!eventAlertKeys.has(key+'-30')){
   eventAlertKeys.add(key+'-30');await sendPush({kind:'event',title:'経済指標まで30分',body:`${name}（${label}） 発表時刻 ${new Date(t).toLocaleString('ja-JP')}`,url:'/'});
  }
  if(mins<=5&&mins>0&&!eventAlertKeys.has(key+'-5')){
   eventAlertKeys.add(key+'-5');postEventUntil=Math.max(postEventUntil,t+15*60000);eventRisk={level:'high',message:`まもなく発表：${name}`,event:e};
   await sendPush({kind:'event',title:'経済指標まで5分・強警戒',body:`${name}（${label}）。新規エントリーは控えてください。`,url:'/'});
  }
  if(now>=t&&now<=t+15*60000){postEventUntil=Math.max(postEventUntil,t+15*60000);eventRisk={level:'high',message:`発表後15分監視中：${name}`,event:e};}
 }
 if(now>postEventUntil&&eventRisk.level==='high')eventRisk={level:'none',message:'直近の発表後警戒時間は終了しました',event:null};
 nextEconomicEvent=nearest;
 if(analysis&&typeof analysis==='object')analysis.nextEconomicEvent=nextEconomicEvent;
 if(nearest&&((eventTime(nearest)-now)/60000)<=30&&eventRisk.level!=='high')eventRisk={level:'warning',message:`経済指標が近づいています：${nearest.name||'経済指標'}`,event:nearest};
 if(!nearest&&eventRisk.level!=='high')eventRisk={level:'none',message:'直近の経済指標はありません',event:null};
 broadcast({type:'eventRisk',data:eventRisk,nextEconomicEvent});
}

function fibonacciRetracement(bars,price,atrValue){
 const data=bars.slice(-100),pivots=[];
 for(let i=2;i<data.length-2;i++){
  const hi=num(data[i].high),lo=num(data[i].low);
  const isHigh=hi>num(data[i-1].high)&&hi>num(data[i+1].high)&&hi>num(data[i-2].high)&&hi>num(data[i+2].high);
  const isLow=lo<num(data[i-1].low)&&lo<num(data[i+1].low)&&lo<num(data[i-2].low)&&lo<num(data[i+2].low);
  if(isHigh&&!isLow)pivots.push({type:'high',price:hi,index:i});
  else if(isLow&&!isHigh)pivots.push({type:'low',price:lo,index:i});
 }
 if(pivots.length<2)return {status:'insufficient',direction:'neutral',levels:[],nearKeyLevel:false,confirmed:null,signal:'スイング検出待ち',detail:'確定した高値・安値の組み合わせを待っています'};
 const end=pivots.at(-1);let start=null;
 for(let i=pivots.length-2;i>=0;i--){if(pivots[i].type!==end.type&&end.index-pivots[i].index>=4){start=pivots[i];break;}}
 if(!start)return {status:'insufficient',direction:'neutral',levels:[],nearKeyLevel:false,confirmed:null,signal:'スイング検出待ち',detail:'反対側のスイング起点が不足しています'};
 const low=start.type==='low'?start.price:end.price,high=start.type==='high'?start.price:end.price,range=high-low;
 if(!(range>0)||!Number.isFinite(atrValue)||range<atrValue*1.5)return {status:'insufficient',direction:'neutral',levels:[],nearKeyLevel:false,confirmed:null,signal:'値幅不足',detail:'直近スイングの値幅がATRの1.5倍未満です'};
 const direction=start.type==='low'&&end.type==='high'?'up':'down';
 const ratios=[0,.236,.382,.5,.618,.786,1];
 const levels=ratios.map(r=>({ratio:r,label:(r*100).toFixed(1)+'%',price:Number((direction==='up'?high-range*r:low+range*r).toFixed(3))}));
 const keys=levels.filter(x=>[.382,.5,.618].includes(x.ratio));
 const nearest=keys.reduce((best,x)=>!best||Math.abs(price-x.price)<Math.abs(price-best.price)?x:best,null);
 const distance=Number.isFinite(Number(price))?Math.abs(Number(price)-nearest.price):null;
 const retracement=direction==='up'?(high-Number(price))/range:(Number(price)-low)/range;
 const depth=Number.isFinite(retracement)?Math.max(0,retracement):0;
 let rating;if(depth>=.893)rating={stars:1,label:'起点まで戻った状態'};else if(depth>=.559)rating={stars:5,label:'重要な反転候補'};else if(depth>=.441)rating={stars:4,label:'半値戻し'};else if(depth>=.309)rating={stars:3,label:direction==='up'?'押し目候補':'戻り売り候補'};else rating={stars:2,label:direction==='up'?'浅い押し目':'浅い戻り'};
 const tolerance=Math.max(atrValue*.18,.008),nearKeyLevel=distance!==null&&distance<=tolerance;
 return {status:'ready',direction,swingLow:Number(low.toFixed(3)),swingHigh:Number(high.toFixed(3)),range:Number(range.toFixed(3)),startIndex:start.index,endIndex:end.index,levels,nearest:{...nearest,distance:Number(distance.toFixed(3))},nearKeyLevel,tolerance:Number(tolerance.toFixed(3)),retracement:Number((depth*100).toFixed(1)),rating,confirmed:null,signal:`${direction==='up'?'買い目線':'売り目線'}：${direction==='up'?'買いの':'売りの'}${rating.label}　${'★'.repeat(rating.stars)}${'☆'.repeat(5-rating.stars)}`,detail:`${direction==='up'?'上昇スイングの押し目':'下降スイングの戻り'} ${ (depth*100).toFixed(1)}%｜${rating.label}｜直近スイング ${low.toFixed(3)}～${high.toFixed(3)}`};
}

async function analyze(){analysisRunCount++;try{const q=await getQuote();const [b5,b15,b1]=await Promise.all([getBars('5m',300000),getBars('15m',900000),getBars('1h',3600000)]);const d5=direction(b5),d15=direction(b15),d60=direction(b1),v=b15.map(x=>num(x.close)),e20=ema(v,20),e50=ema(v,50),r7=rsi(v,7),r14=rsi(v,14),r42=rsi(v,42),st=stoch(b15),a=atr(b15,14);if(![e20,e50,r7,r14,r42,st.k,st.d,st.pk,st.pd,a].every(Number.isFinite))throw Error('テクニカル指標を計算できません');let buy=0,sell=0,why=[];const eu=v.at(-1)>e20&&e20>e50,ed=v.at(-1)<e20&&e20<e50,gc=st.pk<=st.pd&&st.k>st.d,dc=st.pk>=st.pd&&st.k<st.d,up=[d5,d15,d60].filter(x=>x==='上向き').length,dn=[d5,d15,d60].filter(x=>x==='下向き').length;const fibonacci=fibonacciRetracement(b15,num(q.mid),a);const fibBar=b15.at(-1);const fibBullReaction=num(fibBar.close)>num(fibBar.open)&&st.k>st.d&&num(q.mid)>=e20&&d15!=='下向き'&&d5!=='下向き';const fibBearReaction=num(fibBar.close)<num(fibBar.open)&&st.k<st.d&&num(q.mid)<=e20&&d15!=='上向き'&&d5!=='上向き';if(fibonacci.nearKeyLevel&&fibonacci.direction==='up'&&fibBullReaction){buy++;fibonacci.confirmed='buy';fibonacci.signal='フィボナッチ押し目反発を確認';why.push('フィボナッチ押し目反発（補助加点）')}else if(fibonacci.nearKeyLevel&&fibonacci.direction==='down'&&fibBearReaction){sell++;fibonacci.confirmed='sell';fibonacci.signal='フィボナッチ戻り売り反落を確認';why.push('フィボナッチ戻り売り反落（補助加点）')}if(eu){buy+=2;why.push('15分足EMA上昇配列')}else if(ed){sell+=2;why.push('15分足EMA下降配列')}if(up>=2){buy+=2;why.push('複数時間足上向き')}if(dn>=2){sell+=2;why.push('複数時間足下向き')}if(gc&&st.k<35){buy+=2;why.push('ストキャスGC')}else if(dc&&st.k>65){sell+=2;why.push('ストキャスDC')}if(r14>50&&r14<70)buy++;else if(r14<50&&r14>30)sell++;if(r42>50)buy++;else if(r42<50)sell++;if(r7>75)sell++;else if(r7<25)buy++;// Balanced entry model: keep early detection separate from confirmed entry.
 let signal='様子見';
 const buyLead=buy-sell,sellLead=sell-buy;
 const buyTrendOK=d15!=='下向き'&&d5!=='下向き';
 const sellTrendOK=d15!=='上向き'&&d5!=='上向き';
 if(buy>=4&&buyLead>=2&&buyTrendOK)signal='買い候補';
 else if(sell>=4&&sellLead>=2&&sellTrendOK)signal='売り候補';
 const rawSignal=signal;
 const trendBias=up>=2?'bull':dn>=2?'bear':'neutral';
 // Entry-quality gate: avoid chasing an already extended move.
 const quoteMid=num(q.mid),emaDistance=Number.isFinite(quoteMid)&&Number.isFinite(e20)?Math.abs(quoteMid-e20):NaN;
 let entryQuality='通常',entryQualityBlocked=false,entryQualityReason='';
 if(rawSignal==='買い候補'&&(quoteMid<e20||emaDistance>a*1.2||r7>=82||st.k>=90)){
  entryQualityBlocked=true;entryQuality='追い買い警戒';entryQualityReason=quoteMid<e20?'価格が15分EMA20下':emaDistance>a*1.2?'EMA20からATR比で乖離':'短期指標が過熱';
 }else if(rawSignal==='売り候補'&&(quoteMid>e20||emaDistance>a*1.2||r7<=18||st.k<=10)){
  entryQualityBlocked=true;entryQuality='追い売り警戒';entryQualityReason=quoteMid>e20?'価格が15分EMA20上':emaDistance>a*1.2?'EMA20からATR比で乖離':'短期指標が過熱';
 }
 if(entryQualityBlocked){signal='様子見';why.push('エントリー位置警戒：'+entryQualityReason);}

 const prevClose=num(b15.at(-2).close),lastClose=num(b15.at(-1).close),prevRsi=rsi(v.slice(0,-1),14);const tickMid=num(q.mid),prev5=num(b5.at(-1).close),tickMove=Number.isFinite(tickMid)&&Number.isFinite(prev5)?tickMid-prev5:0;const earlyBuy=buy>=3&&buyLead>=1&&d15!=='下向き'&&(d5==='上向き'||eu||tickMove>a*.10)&&r14>=48&&st.k>=st.d;const earlySell=sell>=3&&sellLead>=1&&d15!=='上向き'&&(d5==='下向き'||ed||tickMove< -a*.10)&&r14<=52&&st.k<=st.d;let earlySignal=earlyBuy&&!earlySell?'買い準備':earlySell&&!earlyBuy?'売り準備':'様子見';
 const bullHints=(lastClose>prevClose?1:0)+(st.k>st.d?1:0)+(r14>prevRsi?1:0)+(lastClose>e20?1:0);
 const bearHints=(lastClose<prevClose?1:0)+(st.k<st.d?1:0)+(r14<prevRsi?1:0)+(lastClose<e20?1:0);
 let reversalWarning='変化なし';
 if(trendBias==='bull'&&bearHints>=3)reversalWarning='売り方向への転換の兆しあり';
 else if(trendBias==='bear'&&bullHints>=3)reversalWarning='買い方向への転換の兆しあり';
 else if(trendBias==='neutral'&&bullHints>=3&&bullHints>bearHints)reversalWarning='買い方向への転換の兆しあり';
 else if(trendBias==='neutral'&&bearHints>=3&&bearHints>bullHints)reversalWarning='売り方向への転換の兆しあり';
 else if(trendBias==='neutral'&&Math.max(bullHints,bearHints)>=3&&bullHints===bearHints)reversalWarning='転換方向を判定中';let profitWarning='変化なし';const bullExhaust=(r7>=78||st.k>=85&&st.k<st.pd||bearHints>=2),bearExhaust=(r7<=22||st.k<=15&&st.k>st.pd||bullHints>=2);if(trendBias==='bull'&&bullExhaust)profitWarning='上昇勢い鈍化・買い保有は利確警戒';else if(trendBias==='bear'&&bearExhaust)profitWarning='下降勢い鈍化・売り保有は利確警戒';else if(trendBias==='neutral'&&bullHints>=3)profitWarning='買い方向への反発・売り保有は警戒';else if(trendBias==='neutral'&&bearHints>=3)profitWarning='売り方向への反発・買い保有は警戒';
 let trendChange='変化なし',trendEvent=false;if(lastTrendBias!=='neutral'&&trendBias!=='neutral'&&trendBias!==lastTrendBias){trendChange=trendBias==='bull'?'上昇トレンドへ転換':'下降トレンドへ転換';trendEvent=true;reversalWarning=trendBias==='bull'?'買い方向へトレンド転換':'売り方向へトレンド転換'}if(trendBias!=='neutral')lastTrendBias=trendBias;const patternText=candlePattern(b15),newsSummary=summarizeNews(newsCache.items||[]),newsScore=newsSummary.score,techScore=buy-sell+up-dn,combined=techScore+Math.max(-2,Math.min(2,newsScore)),patternBull=/強気包み足|下ヒゲ反発/.test(patternText),patternBear=/弱気包み足|上ヒゲ反落/.test(patternText),regime=marketRegime(b15,a),divergence=detectRsiDivergence(b15,14),levels=enhancedLevels(b15);const structureAdvanced=advancedMarketStructure(b15,num(q.mid),a);const sessionInfo=marketSessionJST();const volumeInfo=volumeParticipation(b15);const spreadNow=Number.isFinite(num(q.ask)-num(q.bid))?num(q.ask)-num(q.bid):null;const maxSpread=Number(process.env.MAX_SPREAD_JPY||0.03);const spreadBlocked=spreadNow!==null&&spreadNow>maxSpread;const reversalBlocksSignal=reversalWarning==='転換方向を判定中'||(rawSignal==='買い候補'&&reversalWarning.includes('売り方向'))||(rawSignal==='売り候補'&&reversalWarning.includes('買い方向'));const newsOpposes=(rawSignal==='買い候補'&&newsScore<=-1.5)||(rawSignal==='売り候補'&&newsScore>=1.5);const regimeBlocks=(regime.type==='急変動'||regime.type==='レンジ');const structureOpposes=(rawSignal==='買い候補'&&structureAdvanced.bias==='bear')||(rawSignal==='売り候補'&&structureAdvanced.bias==='bull');const entryBlocked=rawSignal!=='様子見'&&(reversalBlocksSignal||eventRisk.level!=='none'||newsOpposes||regimeBlocks||structureOpposes||spreadBlocked);if(entryBlocked){signal='様子見';const reasons=[];if(reversalBlocksSignal)reasons.push('売買方向と反対のトレンド転換警戒');if(eventRisk.level!=='none')reasons.push('経済指標リスク');if(newsOpposes)reasons.push('重要ニュース方向と不一致');if(regimeBlocks)reasons.push(regime.type+'のため条件確認待ち');if(structureOpposes)reasons.push('高値・安値構造が売買方向と逆');if(spreadBlocked)reasons.push(`スプレッド拡大 ${spreadNow.toFixed(3)}円（上限 ${maxSpread.toFixed(3)}円）`);why.push('新規エントリー見送り：'+reasons.join('・'));}const mid=num(q.mid),side=signal==='買い候補'?'buy':signal==='売り候補'?'sell':null;let tradePlan={side:null,atr:a};let rrBlocked=false,rrDetail='売買候補なし';if(side){const multSL=1.5,baseRisk=a*multSL,stop=side==='buy'?mid-baseRisk:mid+baseRisk;const targets=side==='buy'?(levels.resistances||[]).map(x=>x.price).filter(x=>x>mid).sort((x,y)=>x-y):(levels.supports||[]).map(x=>x.price).filter(x=>x<mid).sort((x,y)=>y-x);const structuralTarget=targets[0]??null;const atrTarget=side==='buy'?mid+a*2:mid-a*2;const tp1=structuralTarget!==null?(side==='buy'?Math.min(atrTarget,structuralTarget):Math.max(atrTarget,structuralTarget)):atrTarget;const tp2=side==='buy'?mid+a*3:mid-a*3;const reward=Math.abs(tp1-mid),rr=baseRisk>0?reward/baseRisk:0;rrBlocked=rr<1.2;rrDetail=`損切り幅 ${baseRisk.toFixed(3)}円｜TP1まで ${reward.toFixed(3)}円｜RR 1:${rr.toFixed(2)}${structuralTarget!==null?'｜直近支持抵抗を反映':'｜構造目標なし・ATR目標'}`;tradePlan={side:signal,atr:a,entry:mid,stopLoss:stop,takeProfit1:tp1,takeProfit2:tp2,riskReward1:Number(rr.toFixed(2)),riskReward2:Number((Math.abs(tp2-mid)/baseRisk).toFixed(2)),structuralTarget,rrDetail};if(rrBlocked){signal='様子見';tradePlan={side:null,atr:a};why.push('リスクリワード不足：'+rrDetail)}}const entryStage=['買い候補','売り候補'].includes(signal)?'エントリー候補':earlySignal!=='様子見'?'準備検知':entryQualityBlocked?'押し目・戻り待ち':'様子見';const reason=why.join('・')|| (earlySignal!=='様子見'?'初動を検知。価格位置と反発確認を監視中':'方向・勢い・タイミングを監視中');let forecastDirection=combined>=2&&!patternBear?'up':combined<=-2&&!patternBull?'down':'neutral';if((forecastDirection==='up'&&divergence.direction==='down')||(forecastDirection==='down'&&divergence.direction==='up'))forecastDirection='neutral';if(regime.type==='急変動'||regime.type==='レンジ')forecastDirection='neutral';const structure=marketStructure(b15,mid,a);const reversalStage=trendChange.includes('転換')?'転換確認':reversalWarning.includes('兆しあり')?'転換の兆しあり':'変化なし';const structureText=structure.state==='上方ブレイク'?'ブレイク後の押し目を監視':structure.state==='下方ブレイク'?'ブレイク後の戻りを監視':structure.state==='高値付近'?'高値での反落・上抜け定着を確認':structure.state==='安値付近'?'安値での反発・下抜け定着を確認':'レンジ内。支持・抵抗付近まで待機';const forecast={direction:forecastDirection,score:combined,short:combined>=2&&!patternBear?'上昇を試す可能性':combined<=-2&&!patternBull?'下落を試す可能性':'方向感が弱く様子見優先',medium:up>=2&&newsScore>=0?'上昇優勢（条件付き）':dn>=2&&newsScore<=0?'下落優勢（条件付き）':'方向感が揃わず判定保留',patterns:patternText,summary:`テクニカル差 ${techScore}｜ニュース方向スコア ${newsScore}｜統合評価 ${combined}（確率ではありません）`,risk:`${(combined>0&&newsScore<0)||(combined<0&&newsScore>0)?'ニュースとテクニカルが逆方向。':'明確な逆方向材料は未検出。'} ローソク足確定後に再評価。重要指標前後・価格配信停止時は予測無効。`,structure,structureAdvanced,reversalStage,structureText,regime,divergence,levels,fibonacci,news:{score:newsScore,highCount:newsSummary.highCount,items:newsSummary.items.slice(0,5).map(n=>({title:n.titleJa||n.title,importance:n.importance,direction:n.direction,freshness:n.freshness}))}};
if(['buy','sell'].includes(position.side)&&Number.isFinite(Number(position.entry))&&(!Number.isFinite(Number(position.atrAtEntry))||Number(position.atrAtEntry)<=0)&&Number.isFinite(a)&&a>0){
 const dir=position.side==='buy'?1:-1;position={...position,atrAtEntry:a,stopLoss:Number(position.entry)-dir*a*1.5,takeProfit1:Number(position.entry)+dir*a*2,takeProfit2:Number(position.entry)+dir*a*3,atrPending:false,levelsUpdatedAt:new Date().toISOString()};
 savePosition().then(()=>broadcast({type:'position',data:position})).catch(e=>console.error('position ATR update:',e.message));
}
const indicatorDecisions=(()=>{const row=(name,value,decision,reason,group='direction')=>({name,value,decision,reason,group});const dirDecision=x=>x==='上向き'?'買い':x==='下向き'?'売り':'中立';const rows=[];rows.push(row('EMA20 / EMA50',`${e20.toFixed(3)} / ${e50.toFixed(3)}`,eu?'買い':ed?'売り':'中立',eu?'価格 > EMA20 > EMA50 の上昇配列':ed?'価格 < EMA20 < EMA50 の下降配列':'明確な上昇・下降配列ではありません'));rows.push(row('RSI 7',r7.toFixed(1),r7<25?'買い':r7>75?'売り':'中立',r7<25?'25未満：短期的な売られ過ぎ':r7>75?'75超：短期的な買われ過ぎ':'25～75の範囲：単独方向シグナルなし'));rows.push(row('RSI 14',r14.toFixed(1),r14>50&&r14<70?'買い':r14<50&&r14>30?'売り':'中立',r14>50&&r14<70?'50超～70未満：上方向の勢い':r14<50&&r14>30?'30超～50未満：下方向の勢い':r14>=70?'70以上：買われ過ぎ警戒':r14<=30?'30以下：売られ過ぎ警戒':'50付近：方向感が弱い'));rows.push(row('RSI 42',r42.toFixed(1),r42>50?'買い':r42<50?'売り':'中立',r42>50?'50超：中期モメンタム上向き':r42<50?'50未満：中期モメンタム下向き':'50：中立'));rows.push(row('ストキャスティクス',`%K ${st.k.toFixed(1)} / %D ${st.d.toFixed(1)}`,gc&&st.k<35?'買い':dc&&st.k>65?'売り':st.k>st.d?'買い優勢':st.k<st.d?'売り優勢':'中立',gc&&st.k<35?'35未満でゴールデンクロス':dc&&st.k>65?'65超でデッドクロス':st.k>st.d?'KがDより上。ただし確定GC条件外':st.k<st.d?'KがDより下。ただし確定DC条件外':'KとDが同水準'));rows.push(row('5分足方向',d5,dirDecision(d5),'短期足の方向判定'));rows.push(row('15分足方向',d15,dirDecision(d15),'主軸時間足の方向判定'));rows.push(row('1時間足方向',d60,dirDecision(d60),'上位足の方向判定'));rows.push(row('価格構造（15分）',structureAdvanced.event,structureAdvanced.bias==='bull'?'買い':structureAdvanced.bias==='bear'?'売り':'中立',structureAdvanced.detail));rows.push(row('フィボナッチ',fibonacci.nearest?`${fibonacci.nearest.label} / 距離 ${Number(fibonacci.nearest.distance).toFixed(3)}`:'有効水準なし',fibonacci.confirmed==='buy'?'買い':fibonacci.confirmed==='sell'?'売り':'中立',fibonacci.confirmed==='buy'?'主要戻し水準で押し目反発を確認':fibonacci.confirmed==='sell'?'主要戻し水準で戻り売り反落を確認':fibonacci.nearKeyLevel?'主要水準に接近。反応確認待ち':'売買反応は未確認'));rows.push(row('ATR 14',a.toFixed(3),'方向判定なし','値動きの大きさを測定。売買方向ではなくSL・利確幅に使用','volatility'));const scored=rows.filter(x=>x.group!=='volatility');return {items:rows,counts:{buy:scored.filter(x=>['買い','買い優勢'].includes(x.decision)).length,sell:scored.filter(x=>['売り','売り優勢'].includes(x.decision)).length,neutral:scored.filter(x=>x.decision==='中立').length,total:scored.length},note:'買い優勢は買い、売り優勢は売りに合算。中立は中立のみを集計します。ATRなど方向判定なしは集計対象外です。'};})();
const positionWarning=position.side==='buy'&&(trendBias==='bear'||profitWarning.includes('買い保有は警戒'))?'買い保有中：反転・勢い鈍化を検知。利益保護・SLを確認してください':position.side==='sell'&&(trendBias==='bull'||profitWarning.includes('売り保有は警戒'))?'売り保有中：反転・勢い鈍化を検知。利益保護・SLを確認してください':'保有ポジションに対する強い逆方向警戒なし';const positionPlan=(()=>{if(!['buy','sell'].includes(position.side)||!Number.isFinite(Number(position.entry)))return null;const entry=Number(position.entry),cur=position.side==='buy'?(Number.isFinite(num(q.bid))?num(q.bid):mid):(Number.isFinite(num(q.ask))?num(q.ask):mid),sgn=position.side==='buy'?1:-1,qty=Number(position.quantity||1);const openMove=(cur-entry)*sgn;let action='保有継続',detail='相場方向と保有方向を監視中';if((position.stopLoss!=null&&((sgn===1&&cur<=position.stopLoss)||(sgn===-1&&cur>=position.stopLoss)))){action='損切り価格到達';detail='登録した損切り価格に到達。手動決済を検討';}else if((position.takeProfit2!=null&&((sgn===1&&cur>=position.takeProfit2)||(sgn===-1&&cur<=position.takeProfit2)))){action='利確目標2到達';detail='登録した利確2価格に到達。決済判断を確認';}else if((position.takeProfit1!=null&&((sgn===1&&cur>=position.takeProfit1)||(sgn===-1&&cur<=position.takeProfit1)))){action='利確目標1到達';detail='部分利確またはSL引き上げを検討';}else if((sgn===1&&trendBias==='bear')||(sgn===-1&&trendBias==='bull')||reversalWarning.includes('転換の兆し')){action='反転警戒';detail='保有方向に逆行する相場兆候。利益保護・撤退判断を確認';}let protect=null;if(openMove>0&&Number.isFinite(a)){protect=entry+sgn*Math.max(0,openMove-a*.65);}let dynamicStop=null,stopAdvice='';const terminalAction=['損切り価格到達','利確目標1到達','利確目標2到達'].includes(action);if(!terminalAction&&openMove<0&&Number.isFinite(a)&&a>0){const oppositeTrend=(sgn===1&&trendBias==='bear')||(sgn===-1&&trendBias==='bull');const buffer=a*(oppositeTrend?.25:.55);dynamicStop=cur-sgn*buffer;stopAdvice=oppositeTrend?'逆方向の時間足傾向を確認。撤退を優先検討':'逆行中。ATR幅を考慮した撤退価格候補';action=oppositeTrend?'含み損・逆方向トレンド警戒':'含み損・損切り価格再評価';detail=stopAdvice+'。推奨価格は再評価値であり、確定指示ではありません';}return {side:position.side,entry,quantity:qty,current:cur,openMovePrice:openMove,action,detail,protectLine:protect,dynamicStopLoss:dynamicStop,stopAdvice,stopLoss:position.stopLoss,takeProfit1:position.takeProfit1,takeProfit2:position.takeProfit2};})();lastAnalysisSuccessAt=new Date().toISOString();analysis={status:'ready',signal,rawSignal,earlySignal,entryStage,profitWarning,entryBlocked,entryQuality,entryQualityBlocked,entryQualityReason,reason,updatedAt:new Date().toISOString(),dataQuality:{quoteTimestamp:q.timestamp??q.lastQuoteAt??null,quoteAgeSeconds:Number.isFinite((Date.now()-ms(q.timestamp??q.lastQuoteAt))/1000)?Math.max(0,Math.round((Date.now()-ms(q.timestamp??q.lastQuoteAt))/1000)):null,spread:Number.isFinite(num(q.ask)-num(q.bid))?Number((num(q.ask)-num(q.bid)).toFixed(3)):null,completeTimeframes:true},reversalWarning,eventRisk,nextEconomicEvent,position,positionWarning,timeframes:{'5m':d5,'15m':d15,'1h':d60},trendBias,trendChange,indicators:{ema20:e20,ema50:e50,rsi7:r7,rsi14:r14,rsi42:r42,stochK:st.k,stochD:st.d},indicatorDecisions,score:{buy,sell},atr:a,currentPrice:mid,tradePlan,executionChecks:{session:sessionInfo,spread:{value:spreadNow,max:maxSpread,blocked:spreadBlocked},volume:volumeInfo,structureBreak:structureAdvanced.breakStatus,rr:{blocked:rrBlocked,detail:rrDetail},note:'出来高は配信元のティック出来高等であり、FX市場全体の集中出来高ではありません。市場時間は概算です。'},positionPlan,forecast,regime,divergence,levels,fibonacci,newsScore};broadcast({type:'analysis',data:analysis});const fibAlertKey=fibonacci.nearKeyLevel?`${fibonacci.direction}:${fibonacci.swingLow}:${fibonacci.swingHigh}:${fibonacci.confirmed||'approach'}`:'';if(fibAlertKey&&fibAlertKey!==lastFibonacciAlert){await sendPush({kind:'trend',title:'フィボナッチ水準アラート',body:fibonacci.signal+'：'+fibonacci.detail,url:'/'});}lastFibonacciAlert=fibAlertKey;recordForecast(analysis,b15.at(-1)).catch(e=>console.error('forecast record:',e.message));if(positionWarning!==lastPositionWarning&&position.side!=='none'&&positionWarning!=='保有ポジションに対する強い逆方向警戒なし'){await sendPush({kind:'reversal',title:'保有ポジション警戒',body:positionWarning,url:'/'});}lastPositionWarning=positionWarning;if(profitWarning!=='変化なし'&&profitWarning!==lastProfitWarning){await sendPush({kind:'reversal',title:'利益確定・利益保護警戒',body:profitWarning,url:'/'});}lastProfitWarning=profitWarning;if(earlySignal!==lastEarlySignal&&earlySignal!=='様子見'){await sendPush({kind:earlySignal==='買い準備'?'buy':'sell',title:'早期検知・準備シグナル',body:earlySignal+'：確定候補前の監視段階です',url:'/'});}lastEarlySignal=earlySignal;if(reversalWarning!=='変化なし'&&reversalWarning!==lastReversalWarning&&!trendEvent){await sendPush({kind:'reversal',title:'トレンド転換警戒',body:reversalWarning+'：新規エントリーは控えてください',url:'/'});}lastReversalWarning=reversalWarning;if(signal!==lastSignal&&signal!=='様子見'&&reversalWarning==='変化なし'&&eventRisk.level==='none'){await sendPush({kind:side,title:'FX TRADE ASSIST',body:`${signal}：${reason}`,url:'/'});}if(trendEvent)await sendPush({kind:'trend',title:'FX TRADE ASSIST・トレンド転換',body:trendChange,url:'/'});if(signal!==lastSignal&&signal!=='様子見')await recordAutoSignal(analysis);lastSignal=signal}catch(e){analysis={status:'stopped',signal:'判定停止',reason:e.message,updatedAt:new Date().toISOString()};broadcast({type:'analysis',data:analysis});analysisErrorCount++;console.error('analysis stopped:',e.message)}}
async function startFeed(){
 if(feedConnection)return;
 const conn=new HubConnectionBuilder().withUrl('https://biquote.io/hubs/tick',{transport:HttpTransportType.WebSockets,skipNegotiation:true}).withAutomaticReconnect([0,2000,5000,10000,30000]).configureLogging(LogLevel.Warning).build();feedConnection=conn;
 const scheduleRestart=(delay)=>{if(feedRestartTimer||feedConnection!==conn)return;feedRestartTimer=setTimeout(()=>{feedRestartTimer=null;if(feedConnection===conn)feedConnection=null;feedRestartCount++;startFeed()},delay)};
 conn.on('ReceiveTick',tick=>{if(!tick||tick.symbol!=='USDJPY')return;latestTick={...tick,receivedAt:new Date().toISOString()};broadcast({type:'tick',data:latestTick});tickPriceHistory.push(num(tick.mid));if(tickPriceHistory.length>12)tickPriceHistory.shift();evaluateJournal(latestTick).catch(e=>console.error('journal evaluation:',e.message));evaluateForecasts(latestTick).catch(e=>console.error('forecast evaluation:',e.message));if(Date.now()-tickAnalyzeAt>=15000){tickAnalyzeAt=Date.now();analyze().catch(e=>console.error('tick analysis:',e.message))}});
 conn.onreconnecting(()=>{feedState='reconnecting';broadcast({type:'state',data:{feed:feedState}})});
 conn.onreconnected(async()=>{try{await conn.invoke('Subscribe',['USDJPY']);feedState='connected';broadcast({type:'state',data:{feed:feedState}})}catch(e){console.error('resubscribe:',e.message);scheduleRestart(5000)}});
 conn.onclose(()=>{feedState='disconnected';broadcast({type:'state',data:{feed:feedState}});scheduleRestart(5000)});
 try{await conn.start();await conn.invoke('Subscribe',['USDJPY']);feedState='connected';broadcast({type:'state',data:{feed:feedState}})}catch(e){feedState='disconnected';console.error('SignalR connect failed:',e.message);scheduleRestart(10000)}
}

const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.webmanifest':'application/manifest+json','.svg':'image/svg+xml'};
const server=http.createServer(async(req,res)=>{const u=new URL(req.url,'http://localhost');if(req.method==='GET'&&u.pathname==='/health')return json(res,200,{ok:true,feed:feedState,analysis,clients:clients.size,subscriptions:subscriptions.length,latestTickAt:latestTick?.receivedAt||null,monitor:{uptimeSeconds:Math.floor((Date.now()-serverStartedAt)/1000),lastAnalysisSuccessAt,analysisRunCount,analysisErrorCount,feedRestartCount,serverTime:new Date().toISOString(),backgroundMonitoring:true}});if(req.method==='GET'&&u.pathname==='/api/config')return json(res,200,{vapidPublicKey:VAPID_PUBLIC_KEY});if(req.method==='POST'&&u.pathname==='/api/push-test'){if(!VAPID_PUBLIC_KEY||!VAPID_PRIVATE_KEY)return json(res,503,{error:'VAPIDキー未設定'});if(!subscriptions.length)return json(res,400,{error:'通知登録端末がありません'});await sendPush({kind:'test',title:'FX TRADE ASSIST 通知テスト',body:'スマホへのプッシュ通知テストです。受信できれば設定完了です。',url:'/'});return json(res,200,{ok:true})};if(req.method==='GET'&&u.pathname==='/api/news')return json(res,200,newsCache);if(req.method==='GET'&&u.pathname==='/api/forecast-stats')return json(res,200,forecastStats());if(req.method==='GET'&&u.pathname==='/api/state')return json(res,200,{feed:feedState,tick:latestTick,analysis,eventRisk,journal:journal.slice(0,30),position});if(req.method==='GET'&&u.pathname==='/api/journal')return json(res,200,{items:journal.slice(0,100)});if(req.method==='POST'&&u.pathname==='/api/position'){try{const b=await readBody(req);if(!['none','buy','sell'].includes(b.side))return json(res,400,{error:'invalid side'});if(b.side==='none'){position={side:'none',updatedAt:new Date().toISOString()};}else{const entry=Number(b.entry),qty=Number(b.quantity),atrNow=Number(analysis?.atr);if(!Number.isFinite(entry)||entry<=0||!Number.isFinite(qty)||qty<=0)return json(res,400,{error:'約定価格と数量を正しく入力してください'});const dir=b.side==='buy'?1:-1;if(Number.isFinite(atrNow)&&atrNow>0){position={side:b.side,entry,quantity:qty,atrAtEntry:atrNow,stopLoss:entry-dir*atrNow*1.5,takeProfit1:entry+dir*atrNow*2,takeProfit2:entry+dir*atrNow*3,atrPending:false,updatedAt:new Date().toISOString()};}else{position={side:b.side,entry,quantity:qty,atrAtEntry:null,stopLoss:null,takeProfit1:null,takeProfit2:null,atrPending:true,updatedAt:new Date().toISOString()};}}await savePosition();broadcast({type:'position',data:position});return json(res,200,{ok:true,position})}catch(e){return json(res,400,{error:e.message})}}if(req.method==='GET'&&u.pathname==='/api/calendar'){try{const r=await fetch('https://biquote.io/api/calendar/upcoming?limit=50&countries=US,JP',{cache:'no-store'});if(!r.ok)return json(res,502,{error:'calendar upstream HTTP '+r.status});const d=await r.json();const rows=Array.isArray(d)?d:(Array.isArray(d?.events)?d.events:Array.isArray(d?.data)?d.data:Array.isArray(d?.items)?d.items:[]);calendarItems=rows.filter(x=>x&&typeof x==='object'&&Number.isFinite(eventTime(x)));return json(res,200,d)}catch(e){return json(res,502,{error:e.message})}}if(req.method==='POST'&&u.pathname==='/api/subscribe'){try{const b=await readBody(req);if(!b.subscription?.endpoint||!b.subscription?.keys)return json(res,400,{error:'invalid subscription'});subscriptions=subscriptions.filter(x=>(x.subscription||x).endpoint!==b.subscription.endpoint);subscriptions.push({subscription:b.subscription,preferences:b.preferences||{buy:true,sell:true,trend:true}});await saveSubs();return json(res,201,{ok:true})}catch(e){return json(res,400,{error:e.message})}}if(req.method==='POST'&&u.pathname==='/api/unsubscribe'){try{const b=await readBody(req);subscriptions=subscriptions.filter(x=>(x.subscription||x).endpoint!==b.endpoint);await saveSubs();return json(res,200,{ok:true})}catch(e){return json(res,400,{error:e.message})}}if(req.method==='GET'){let p=decodeURIComponent(u.pathname==='/'?'/index.html':u.pathname);if(p.includes('..'))return json(res,400,{error:'bad path'});const file=path.join(ROOT,p);try{const data=await fs.readFile(file);res.writeHead(200,{'content-type':mime[path.extname(file)]||'application/octet-stream','cache-control':p==='/sw.js'?'no-cache':'public, max-age=60'});return res.end(data)}catch{return json(res,404,{error:'not found'})}}return json(res,404,{error:'not found'})});
const wss=new WebSocketServer({noServer:true});server.on('upgrade',(req,socket,head)=>{const u=new URL(req.url,'http://localhost');if(u.pathname!=='/stream'){socket.destroy();return}wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req))});wss.on('connection',ws=>{clients.add(ws);ws.send(JSON.stringify({type:'state',data:{feed:feedState}}));if(latestTick)ws.send(JSON.stringify({type:'tick',data:latestTick}));ws.send(JSON.stringify({type:'analysis',data:{...analysis,nextEconomicEvent}}));ws.send(JSON.stringify({type:'eventRisk',data:eventRisk,nextEconomicEvent}));ws.on('close',()=>clients.delete(ws))});
server.listen(PORT,'0.0.0.0',()=>console.log(`FX TRADE ASSIST v5.0.5 INDIVIDUAL INDICATOR DECISIONS listening on ${PORT}`));startFeed();analyze();refreshCalendar().then(checkEconomicAlerts);refreshNews().catch(e=>console.error('news refresh:',e.message));setInterval(refreshNews,600000);setInterval(analyze,30000);setInterval(refreshCalendar,900000);setInterval(checkEconomicAlerts,30000);let watchdogBusy=false;setInterval(async()=>{const last=latestTick?.receivedAt?Date.parse(latestTick.receivedAt):serverStartedAt;const staleMs=Date.now()-last;if(staleMs>45000&&!watchdogBusy){watchdogBusy=true;console.warn('Tick watchdog: stale tick detected, restarting feed',Math.floor(staleMs/1000),'sec');feedState='stale';broadcast({type:'state',data:{feed:feedState,staleSeconds:Math.floor(staleMs/1000)}});const old=feedConnection;feedConnection=null;feedRestartCount++;try{if(old)await old.stop()}catch(e){console.warn('watchdog stop:',e.message)}finally{startFeed();watchdogBusy=false}}},20000);
