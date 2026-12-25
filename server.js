import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHmac,timingSafeEqual,randomUUID,createHash} from 'node:crypto';
import {WebSocketServer,WebSocket} from 'ws';
import {HubConnectionBuilder,HttpTransportType,LogLevel} from '@microsoft/signalr';
import webpush from 'web-push';
import {VERSION,TF,DEFAULTS,finite,price,timestamp,round,validQuote,cleanBars,paperRolloverBars,normalizeSettings,eventTime,eventState,classifyNews,analyzeMarket,settleTrade,stats,atr,barsCurrent,weekendClosed,newsAllowsDirection} from './engine.js';
import {displayQuote,liveReady,shouldFetchReference,shouldRecoverFeed,createTrailingPublisher} from './quote-flow.js';
import {jstDay,sampleDecision,recordCandidate} from './diagnostics.js';
import {marketWatch,reversalWatch,reversalNotifier} from './market-watch.js';
import {LeadStudy,INTERVAL as LEAD_INTERVAL} from './lead-study.js';
import {closureTracker} from './session-gaps.js';
import {addComparison,replayRules,DirectionReview} from './comparison.js';
import {TurnReview} from './turn-review.js';
import {ReversalStudy} from './reversal-score.js';
import {PaperTrades} from './paper-trades.js';
import {PaperContinuity} from './paper-continuity.js';
import {makeMap,ZoneStudy,usableMap,eligibleForZoneAlert} from './chappy.js';
const notifyReversal=reversalNotifier();
const ROOT=path.dirname(fileURLToPath(import.meta.url)),DIR=process.env.DATA_DIR||'/data',PORT=Number(process.env.PORT||8080);
const PASSWORD=process.env.APP_PASSWORD||'',authReady=PASSWORD.length>=12;
const VAPID={public:process.env.VAPID_PUBLIC_KEY||'',private:process.env.VAPID_PRIVATE_KEY||'',subject:process.env.VAPID_SUBJECT||'mailto:admin@example.com'};
let pushReady=false;
if(VAPID.public&&VAPID.private)try{webpush.setVapidDetails(VAPID.subject,VAPID.public,VAPID.private);pushReady=true}catch(e){console.error('VAPID configuration invalid')}
await fs.mkdir(DIR,{recursive:true});
const pendingWrites=new Map();
async function read(file,fallback){try{return JSON.parse(await fs.readFile(path.join(DIR,file),'utf8'))}catch(e){if(e.code!=='ENOENT')console.error('Read failed:',file,e.message);return fallback}}
async function write(file,value){
 const content=JSON.stringify(value),target=path.join(DIR,file),prev=pendingWrites.get(file)||Promise.resolve();
 const task=prev.catch(()=>{}).then(async()=>{const tmp=target+'.'+randomUUID()+'.tmp';try{await fs.writeFile(tmp,content,{mode:0o600});await fs.rename(tmp,target)}finally{await fs.rm(tmp,{force:true}).catch(()=>{})}});
 pendingWrites.set(file,task);try{await task}finally{if(pendingWrites.get(file)===task)pendingWrites.delete(file)}
}
const arr=x=>Array.isArray(x)?x:[];
let settings,settingsFault='';
try{
 const saved=JSON.parse(await fs.readFile(path.join(DIR,'settings-v6.json'),'utf8'));
 if(!saved||!Object.keys(DEFAULTS).every(k=>Object.hasOwn(saved,k)))throw Error('Incomplete settings');
 settings=normalizeSettings(saved);
}catch(e){
 settings={...DEFAULTS};
 if(e.code!=='ENOENT'){
  settingsFault='資金設定を読み込めません。初期値を表示中です。設定を確認して保存するまで判定を停止します。';
  console.error('Read failed: settings-v6.json');
 }
}
let journal=arr(await read('signal-journal.json',[])).slice(0,500),position=await read('position.json',{side:'none'}),forecasts=arr(await read('forecast-history.json',[])).slice(0,1000),subscriptions=arr(await read('subscriptions.json',[]));
if(!position||!['buy','sell','none'].includes(position.side))position={side:'none'};
// Previous rules are not directly comparable; preserve historical results and exclude any unobserved open simulation.
const sameRules=x=>['6.0.2','6.0.3','6.1.0','6.2.0','6.3.0','6.3.1','6.3.2','6.4.0',VERSION].includes(x.version);
let migration=false;
for(const row of journal)if(row.result==='監視中'){Object.assign(row,{result:'判定保留',resultReason:'サーバー再起動／更新中の価格順序が不明',closedAt:new Date().toISOString()});migration=true}
if(migration)await write('signal-journal.json',journal);
let forecastMigration=false;for(const f of forecasts)if(!sameRules(f))for(const o of Object.values(f.outcomes||{}))if(o.status==='pending'){Object.assign(o,{status:'missed',reason:'判定ルール更新・旧版の未確定予測'});forecastMigration=true}
if(forecastMigration)await write('forecast-history.json',forecasts);
let diagnosticDays=await read('decision-diagnostics-v601.json',{});if(!diagnosticDays||typeof diagnosticDays!=='object'||Array.isArray(diagnosticDays))diagnosticDays={};
let lastDiagnosticSave=0;
function saveDiagnostics(){
 lastDiagnosticSave=Date.now();
 void write('decision-diagnostics-v601.json',diagnosticDays).catch(e=>{lastDiagnosticSave=0;console.error('Diagnostic save:',e.message)});
}
// Paper results stay independent of the strict journal, signals and order hints.
const paperFile='paper-trades-v1.json';
const paper=new PaperTrades(await fs.readFile(path.join(DIR,paperFile),'utf8').then(JSON.parse).catch(e=>e.code==='ENOENT'?[]:null));
let paperRevision=0,paperSaveError=false,paperSaving=false,paperRetry=0,paperDirty=paper.changed;
paper.changed=false;
function savePaper(){
 if(!paperDirty||paper.error||paperSaving||Date.now()<paperRetry)return;
 paperDirty=false;paperSaving=true;
 void write(paperFile,paper.rows).then(()=>{
  if(paperSaveError){paperSaveError=false;broadcastState()}
 }).catch(()=>{
  paperDirty=true;paperRetry=Date.now()+15000;
  if(!paperSaveError){paperSaveError=true;console.warn('Paper trade save failed');broadcastState()}
 }).finally(()=>{paperSaving=false;if(paperDirty)savePaper()});
}
function updatePaper(action,notify=true){
 try{
  action();
  if(!paper.changed)return;
  paper.changed=false;paperDirty=true;paperRevision++;
  savePaper();
  if(notify)broadcastState();
 }catch(e){console.warn('Paper trade update failed',e.message)}
}
if(paper.error)console.warn('Saved paper history unreadable; preserving source file');
// Forecast outcomes and their associated paper trades share one atomic file.
const reversalFile='reversal-scores-v1.json';
const reversalStudy=new ReversalStudy(await fs.readFile(path.join(DIR,reversalFile),'utf8')
 .then(JSON.parse).catch(e=>e.code==='ENOENT'?undefined:null));
let reversalSaveError=false,reversalSaving=false,reversalRetry=0;
if(reversalStudy.error)console.warn('Saved reversal scores unreadable; preserving source file');
for(const [side,tracker] of Object.entries(reversalStudy.stages)){
 if(tracker.error)console.warn('Saved '+side+' stages unreadable; preserving original records');
}
function saveReversal(){
 if(!reversalStudy.changed||reversalStudy.error||reversalSaving||Date.now()<reversalRetry)return;
 reversalStudy.changed=false;reversalSaving=true;
 void write(reversalFile,reversalStudy.data).then(()=>{
  if(reversalSaveError){reversalSaveError=false;broadcastState()}
 }).catch(()=>{
  reversalStudy.changed=true;reversalRetry=Date.now()+15000;
  if(!reversalSaveError){reversalSaveError=true;console.warn('Reversal score save failed');broadcastState()}
 }).finally(()=>{reversalSaving=false;if(reversalStudy.changed)saveReversal()});
}
function updateReversal(action,notify=false){
 const revision=reversalStudy.revision;
 try{
  action();saveReversal();
  if(notify&&revision!==reversalStudy.revision)broadcastState();
 }catch{metrics.reversalErrors=(metrics.reversalErrors||0)+1;console.warn('Reversal simulation update failed')}
}
const turns=new TurnReview();
let pastTurns=null;
const reviewFile='direction-review-v1.json';
let storedReview;
try{storedReview=JSON.parse(await fs.readFile(path.join(DIR,reviewFile),'utf8'))}
catch(e){storedReview=e.code==='ENOENT'?[]:null}
const review=new DirectionReview(storedReview);
let reviewSaveError=false,reviewRevision=0;
function flushReview(){
 if(!review.changed||review.error)return;
 review.changed=false;reviewRevision++;
 void write(reviewFile,review.rows).then(()=>{reviewSaveError=false}).catch(()=>{
  review.changed=true;reviewSaveError=true;console.warn('Direction review save failed');
 });
}
function reviewOutcome(q,t,closed=false){
 try{review.advance(q,t,closed);flushReview()}catch{metrics.comparisonErrors=(metrics.comparisonErrors||0)+1}
}
function recordDiagnostic(a){
 const t=Date.now();
 if(market!=='open'||!sampleDecision(diagnosticDays,a,t))return;
 const d=diagnosticDays[jstDay(t)];
 if(a.checks?.some(c=>c.id==='data'&&c.pass)){
  try{
   addComparison(d.compare603??={},a,barCache,settings);
   review.capture(a,t);flushReview();
   turns.observe(a,barCache,t);
  }
  catch{metrics.comparisonErrors=(metrics.comparisonErrors||0)+1}
 }
 if(t-lastDiagnosticSave>=60000)saveDiagnostics();
 if(d.samples%10===1)console.info('Decision diagnostics:',JSON.stringify(d));
}
let state={version:VERSION,state:'wait',signal:'データ確認中',ready:false,reasons:['価格・ローソク足・経済指標を確認中'],updatedAt:Date.now()},quote=null,feed='starting',market='unknown',feedReceived=0,lastStreamAt=0,journalRevision=0,lastEvaluated=0,lastAnalysisAt=0,lastAnalysisError='',lastSignalKey='',lastPrep='',oldTrend='',analysisBusy=false,rerun=false,calendarBusy=false,newsBusy=false,feedBusy=false,feedConn=null,restQuoteAt=0,settingsRevision=0,lastAnalysisKey='',lastRecordKey='',lastPositionAlert='',lastFibAlert='',lastValidTick=0,calendar={events:[],updatedAt:null,error:'未取得'},news={items:[],updatedAt:null,error:'未取得',score:0},barCache=null,barFetched=0,alertKeys=new Set(),metrics={analysis:0,errors:0,errorTypes:{},requests:0,restarts:0},pushErrors=[],started=Date.now(),lastFeedAttempt=0;
let resumePending=false,referenceQuote=null,referenceInFlight=null,lastReferenceAttempt=0,referenceRetryAt=0;
const cachedCalendar=await read('calendar-recent.json',null);
if(Array.isArray(cachedCalendar?.events)&&Number.isFinite(cachedCalendar.updatedAt)&&Date.now()>=cachedCalendar.updatedAt&&Date.now()-cachedCalendar.updatedAt<=20*60000){
 calendar.events=cachedCalendar.events.filter(e=>Number.isFinite(eventTime(e))&&eventTime(e)>=Date.now()-15*60000);
}
const clients=new Set(),horizons=[['15m',900000],['1h',3600000],['4h',14400000]];
const getJSON=async(url,timeout=10000)=>{metrics.requests++;const r=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(timeout)});if(!r.ok)throw Error('配信サービス HTTP '+r.status);return r.json()};
const paperContinuity=new PaperContinuity(
 ()=>getJSON('https://biquote.io/api/USDJPY/history?count=300',8000),
 row=>{
  if(row.rule==='reversal')updateReversal(()=>reversalStudy.touch(),true);
  else updatePaper(()=>{paper.changed=true});
 });
paper.continuity=paperContinuity;
reversalStudy.continuity=paperContinuity;
const closures=closureTracker(await read('provider-closures-v603.json',[]));
// Independent observational study. No new market requests or credentials.
const zoneFile='zone-study-v1.json';
let savedStudy;
try{savedStudy=JSON.parse(await fs.readFile(path.join(DIR,zoneFile),'utf8'))??{}}
catch(e){if(e.code!=='ENOENT')savedStudy={}}
const zones=new ZoneStudy(savedStudy);
let zoneMap=null,zoneSaveError=false;
function flushZones(){
 if(!zones.changed||zones.error)return;
 zones.changed=false;
 void write(zoneFile,zones.data).then(()=>{zoneSaveError=false}).catch(()=>{
  zones.changed=true;zoneSaveError=true;console.warn('Zone study save failed');
 });
}
flushZones();
function zoneSummary(){
 const summary=zones.summary();
 if(zoneSaveError)summary.error='反応記録の保存を再試行中';
 return summary;
}
function updateZoneMap(a,now){
 if(usableMap(zoneMap,now))return;
 try{zoneMap=makeMap(barCache,a,zoneMap)}
 catch{zoneMap=null;metrics.zoneErrors=(metrics.zoneErrors||0)+1}
}
function observeZones(q,now){
 if(!liveQuoteReady(now)||q.time>now||q.spread>settings.maxSpread||settingsFault){zones.previous=null;return}
 try{
  const current=analysisCurrent(now)&&usableMap(zoneMap,now)&&usableMap(zoneMap,q.time)?zoneMap:null;
  const notify=!!current&&pushReady&&subscriptions.some(s=>s.preferences?.zone===true)&&eligibleForZoneAlert(state,currentEvent(),newsState());
  const m=zones.observe(q,current,{notify});
  flushZones();
  if(m){
   const side=m.side==='support'?'反発候補':'反落候補';
   const band=m.low.toFixed(3)+'〜'+m.high.toFixed(3)+'円';
   void push('zone','チャッピーの見解 ｜ '+side+(m.inside?'に到達':'に接近'),'USD/JPY '+band+'。価格帯の監視用です。売買条件の成立は別途ご確認ください。').catch(()=>console.warn('Zone alert failed'));
  }
 }catch{metrics.zoneErrors=(metrics.zoneErrors||0)+1}
}
let replayInput=[],ruleReplay=null;
const leadStudy=await LeadStudy.open(DIR,r=>{
 if(r.t>=started-86400000&&r.t<=started)replayInput.push({t:r.t,q:r.q[0]});
});
if(settingsFault||!replayInput.length)replayInput=null;
function scheduleReplay(raw){
 if(!replayInput||settingsFault)return;
 const rows=replayInput;replayInput=null;
 const replayTurns=new TurnReview();
 void replayRules(raw,rows,{...settings},closures.history.map(c=>({...c})),replayTurns).then(report=>{
  pastTurns=replayTurns.report();
  const stamp=t=>new Date(t+9*3600000).toISOString().slice(5,19);
  const brief=p=>p&&[stamp(p.t),p.reasons.length];
  // Aggregate diagnostics only. No credentials, positions or raw quotes.
  for(const key of ['market','15m','5m']){
   const events=pastTurns.turns.filter(x=>x.key===key).slice(0,8);
   console.info('Turn replay:',key,JSON.stringify(events.map(x=>[stamp(x.time),x.side,brief(x.first),brief(x.peak),x.indicators,x.priorTime?stamp(x.priorTime):null])));
  }
  console.info('Trend replay:',JSON.stringify(replayTurns.frames.map(x=>[stamp(x.t),x.directions.join('/'),x.sell])));
  console.info('Warning replay:',JSON.stringify(pastTurns.warnings.slice(0,20).map(x=>[stamp(x.t),x.side,x.reasons.length,x.change??null])));

  ruleReplay=report;broadcastState();
  console.info('Rule replay:',JSON.stringify(report));
 }).catch(()=>console.warn('Rule replay failed'));
}
// Capture the current advisory ranges alongside the batch quote. No new fetches.
function leadZones(row){
 const t=row.t;
 if(!row.q[0]||!state.trend||!analysisCurrent(t)||quote.spread>settings.maxSpread)return null;
 const [mid,ts,,bid,ask]=row.q[0];
 if(!barsCurrent(barCache,ts,0))return null;
 if(state.barKey!==String(barCache['15m'].at(-1).time))return null;
 const z=marketWatch(barCache,state.trend,state.structure,{mid,spread:round(ask-bid,10)},{maxSpread:settings.maxSpread}).zones;
 if(!z)return null;
 row.zoneSource=[z.buy?.source??null,z.sell?.source??null];
 return [z.buy?[z.buy.low,z.buy.high]:null,z.sell?[z.sell.low,z.sell.high]:null];
}
const sampleLead=()=>leadStudy.sample(getJSON,()=>market==='open'&&!weekend(),Date.now,leadZones).catch(e=>console.error('Lead study unexpected:',e.message));
const getText=async(url,timeout=10000)=>{metrics.requests++;const r=await fetch(url,{signal:AbortSignal.timeout(timeout),headers:{'user-agent':'FX-TRADE-ASSIST/6.5.0'}});if(!r.ok)throw Error('ニュース HTTP '+r.status);return r.text()};
const nyParts=(now=Date.now())=>Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(now)).map(p=>[p.type,p.value]));
const weekend=weekendClosed;
function sessions(now=Date.now()){return [['東京','Asia/Tokyo',9,18],['シドニー','Australia/Sydney',8,17],['ロンドン','Europe/London',8,17],['ニューヨーク','America/New_York',8,17]].map(([name,tz,open,close])=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:tz,weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(now)).map(p=>[p.type,p.value]));return {name,open:!weekend(now)&&!['Sat','Sun'].includes(p.weekday)&&Number(p.hour)>=open&&Number(p.hour)<close,local:p.hour+':'+p.minute}})}
function newsState(){return {known:!news.error&&Number.isFinite(news.updatedAt)&&Date.now()-news.updatedAt<20*60000,score:news.score,error:news.error,partial:!!news.partial,updatedAt:news.updatedAt}}
function currentEvent(){return eventState(calendar.events,calendar.updatedAt,Date.now(),calendar.error)}
let positionQueue=Promise.resolve();
function commitPosition(next,expected){
 const result=positionQueue.then(async()=>{
  if(expected&&position!==expected)return position;
  await write('position.json',next);position=next;return position;
 });
 positionQueue=result.catch(()=>{});return result;
}
function positionView(){
 if(position.side==='none')return null;
 const p={...position};if(!quote||!liveQuoteReady())return {...p,action:'価格未確認・取引アプリで確認',current:null};
 const current=p.side==='buy'?quote.bid:quote.ask,sg=p.side==='buy'?1:-1,move=(current-p.entry)*sg;
 let action='保有状況を監視';
 const recent=analysisCurrent()&&quote.spread<=settings.maxSpread;
 if(p.stopLoss!=null&&(current-p.stopLoss)*sg<=0)action='登録SL到達・取引アプリで確認';
 else if(p.takeProfit2!=null&&(current-p.takeProfit2)*sg>=0)action='登録TP2到達・取引アプリで確認';
 else if(p.takeProfit1!=null&&(current-p.takeProfit1)*sg>=0)action='登録TP1到達・取引アプリで確認';
 else if(recent&&((snapshotReady()&&state.direction!==p.side)||state.reversal?.includes(p.side==='buy'?'売り方向':'買い方向')||(state.earlyReversal?.level>0&&state.earlyReversal.direction!==p.side)))action='逆行／反転警戒';
 // Never move a registered stop in the loss-increasing direction.
 const protect=recent&&price(p.stopLoss)&&finite(state.atr)&&move>0?round(p.side==='buy'?Math.max(p.stopLoss,p.entry,current-state.atr*.65):Math.min(p.stopLoss,p.entry,current+state.atr*.65)):null;
 return {...p,current,pips:round(move/.01,1),estimatedPnl:finite(p.quantity)?Math.round(move*p.quantity*10000):null,protect,action};
}
function forecastStats(){return Object.fromEntries(horizons.map(([key])=>{const rows=forecasts.filter(x=>sameRules(x)),done=rows.filter(x=>x.outcomes?.[key]?.status==='done'),correct=done.filter(x=>x.outcomes[key].correct).length;return [key,{count:done.length,correct,pending:rows.filter(x=>x.outcomes?.[key]?.status==='pending').length,missed:rows.filter(x=>x.outcomes?.[key]?.status==='missed').length,accuracy:done.length?round(correct/done.length*100,1):null}]}))}
function snapshot(){
 const now=Date.now(),fresh=quote&&now-quote.time<=45000&&market==='open'&&now-lastStreamAt<=45000,ev=currentEvent(),ns=newsState();
 let a=state;
 if(!fresh||now-state.updatedAt>90000)a={...state,ready:false,state:market==='closed'?'closed':'blocked',signal:market==='closed'?'市場休場':'新規見送り',direction:'neutral',aligned:0,plan:null,previewPlan:null,rows:[],checks:[],score:null,count:null,trend:null,fib:null,zone:null,structure:null,earlyReversal:null,marketWatch:null,chart:[],reasons:[market==='closed'?'外国為替市場は休場中':!fresh?'有効なリアルタイム価格を確認できません':'分析更新が停止しています']};
 else if(a.checks?.length&&(!liveQuoteReady(now)||!barsCurrent(barCache,now,0)||!a.checks.some(c=>c.id==='data'&&c.pass))){
  const live=liveQuoteReady(now);
  a={...a,ready:false,state:'blocked',direction:'neutral',forecast:'neutral',signal:live?'再判定待ち':'価格待ち',
   plan:null,previewPlan:null,zone:null,checks:[],reasons:[live?'最新の確定足と判定結果を確認中です。':'ライブ価格の更新待ちです。新しい価格で再判定します。']};
 }
 else if((a.ready||a.state==='watch')&&!currentCandidate(now)){
  const reason=!liveQuoteReady(now)?'ライブ価格の復旧待ち':ev.level!=='none'?ev.label:!newsAllowsDirection(ns,a.direction)?'逆方向ニュースまたは取得未確認':quote.spread>settings.maxSpread?'スプレッド上限超過':'価格・確定足の変化により再分析待ち';
  const id=ev.level!=='none'?'event':!newsAllowsDirection(ns,a.direction)?'news':quote.spread>settings.maxSpread?'spread':'data';
  a={...a,ready:false,state:'blocked',direction:'neutral',forecast:'neutral',signal:'新規見送り',plan:null,previewPlan:null,zone:null,checks:(a.checks||[]).map(c=>{
   if(c.id==='spread'&&quote.spread>settings.maxSpread)return {...c,pass:false,detail:'スプレッド上限超過'};
   if(c.id==='news'&&!newsAllowsDirection(ns,state.direction))return {...c,pass:false,detail:'ニュースを再確認中'};
   return c.id===id?{...c,pass:false,detail:reason}:c;
  }),reasons:[reason]};
 }
 if(!analysisCurrent(now)||quote?.spread>settings.maxSpread)a={...a,zone:null,earlyReversal:null,marketWatch:a.marketWatch?{...a.marketWatch,zones:null,overlap:null,reason:'最新価格・確定足またはスプレッド確認中'}:null};
 if(settingsFault)a={state:'blocked',signal:'設定確認待ち',ready:false,reasons:[settingsFault],updatedAt:now};
 const freshAnalysis=!!fresh&&analysisCurrent(now);
 const insight=freshAnalysis&&quote.time<=now&&quote.spread<=settings.maxSpread&&usableMap(zoneMap,quote.time)&&usableMap(zoneMap,now)?zoneMap:null;
 const paperOnly=paperWindowLive(now);
 const reversal={...reversalStudy.summary(now,paperOnly||freshAnalysis&&quote.spread<=settings.maxSpread),paperOnly,saveError:reversalSaveError};
 return {version:VERSION,reversal,paper:{...paper.summary(),revision:paperRevision,saveError:paperSaveError},directionReview:{...review.summary(),saveError:reviewSaveError},insight,zoneStudy:zoneSummary(),analysis:a,quote:displayQuote(quote,referenceQuote,market,now),lastQuoteAt:displayQuote(quote,referenceQuote,market,now)?.time??null,feed,market,event:ev,news:{...news,...ns,items:news.items.slice(0,8)},position:positionView(),settings,leadStudy:leadStudy.summary(),diagnostics:diagnosticDays[jstDay(now)]??null,diagnosticHistory:Object.values(diagnosticDays).sort((a,b)=>b.date.localeCompare(a.date)),stats:stats(journal.filter(x=>sameRules(x))),legacyStats:stats(journal.filter(x=>!sameRules(x))),forecastStats:forecastStats(),journalRevision,sessions:sessions(now),monitor:{...metrics,ruleReplay,settingsFault,studyErrors:leadStudy.errors,pushErrors:pushErrors.length,analysisAge:lastAnalysisAt?now-lastAnalysisAt:null,lastError:settingsFault||lastAnalysisError,uptime:Math.floor((now-started)/1000),freshAnalysis,liveTickAge:quote?Math.max(0,now-quote.time):null,lastStreamReceiveAge:lastStreamAt?now-lastStreamAt:null,referenceAge:referenceQuote?Math.max(0,now-referenceQuote.time):null,quoteSource:displayQuote(quote,referenceQuote,market,now)?.source??null,background:true,pushReady,subscriptions:subscriptions.length},serverTime:now};
}
function send(ws,msg){if(ws.readyState===WebSocket.OPEN&&ws.bufferedAmount<500000)ws.send(JSON.stringify(msg))}
function broadcastState(){const d={type:'snapshot',data:snapshot()};for(const ws of clients)send(ws,d)}
function broadcastTick(){
 const now=Date.now();
 // Recheck a changing candidate locally, without a second request to the provider.
 if(!analysisBusy&&!evaluationBusy&&!settingsFault&&!refreshBlocked&&liveQuoteReady(now)&&barsCurrent(barCache,now,0)
    &&(resumePending||!analysisCurrent(now)||(state.ready||state.state==='watch'||state.aligned===3)&&!sameQuote()))void evaluateCached();
 const data={type:'tick',quote:displayQuote(quote,referenceQuote,market,now),market,feed,position:positionView(),serverTime:now,analysisAt:state.updatedAt,valid:snapshotReady(now),watchSide:state.state==='watch'&&currentCandidate(now)?state.direction:null,contextValid:analysisCurrent(now)&&quote.spread<=settings.maxSpread};
 for(const ws of clients)send(ws,data);
}
const tickPublisher=createTrailingPublisher(broadcastTick);
function liveQuoteReady(now=Date.now()){return liveReady(quote,referenceQuote,market,feed,lastStreamAt,now)&&now-restQuoteAt<=120000}
function sameQuote(){
 return !!quote&&state.quote?.bid===quote.bid&&state.quote?.ask===quote.ask;
}
function analysisCurrent(now=Date.now()){
 return !settingsFault&&!refreshBlocked&&liveQuoteReady(now)&&barsCurrent(barCache,now,0)&&now>=state.updatedAt&&now-state.updatedAt<=15000&&state.checks?.some(c=>c.id==='data'&&c.pass)===true;
}
function currentCandidate(now=Date.now()){
 return analysisCurrent(now)&&sameQuote()&&currentEvent().level==='none'&&newsAllowsDirection(newsState(),state.direction)&&quote.spread<=settings.maxSpread;
}
function snapshotReady(now=Date.now()){
 return !!(state.ready&&state.plan&&currentCandidate(now));
}
function invalidate(reason,kind='blocked'){notifyReversal(null);lastEvaluationSignature='';state={version:VERSION,state:kind,signal:kind==='closed'?'市場休場':'新規見送り',ready:false,reasons:[reason],updatedAt:Date.now()};lastSignalKey='';broadcastState()}
const pushEndpointOk=url=>{try{const u=new URL(url);return u.protocol==='https:'&&!u.username&&!u.password&&(!u.port||u.port==='443')&&(/(^|\.)googleapis\.com$|(^|\.)push\.mozilla\.com$|(^|\.)push\.apple\.com$|(^|\.)notify\.windows\.com$/.test(u.hostname))}catch{return false}};
async function push(kind,title,body,only=null){
 if(!pushReady)return {sent:0,failed:0,reason:'VAPID未設定'};
 let sent=0,failed=0,dead=[];
 for(const item of subscriptions){const sub=item.subscription??item;if(only&&sub.endpoint!==only||!pushEndpointOk(sub.endpoint))continue;const pref=item.preferences??{};if(kind==='zone'?pref.zone!==true:kind!=='test'&&pref[kind]===false)continue;
 try{await webpush.sendNotification(sub,JSON.stringify({kind,title,body,url:'/'}),{TTL:kind==='zone'?15:120,urgency:'normal',timeout:8000});sent++}catch(e){failed++;if([404,410].includes(e.statusCode))dead.push(sub.endpoint);else {pushErrors.push(String(e.statusCode||e.message).slice(0,80));if(pushErrors.length>100)pushErrors.shift()}}
 }
 if(dead.length){subscriptions=subscriptions.filter(x=>!dead.includes((x.subscription??x).endpoint));await write('subscriptions.json',subscriptions)}
 return {sent,failed};
}
function decode(s=''){return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/<[^>]*>/g,' ').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/\s+/g,' ').trim()}
const feeds=[['FXStreet','https://www.fxstreet.com/rss/news'],['Investing.com','https://www.investing.com/rss/news_1.rss']];
const translationCache=new Map();
async function translate(title){if(translationCache.has(title))return translationCache.get(title);try{const d=await getJSON('https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ja&dt=t&q='+encodeURIComponent(title),7000);const ja=d?.[0]?.map(x=>x[0]).join('');if(ja){translationCache.set(title,ja);if(translationCache.size>150)translationCache.delete(translationCache.keys().next().value);return ja}}catch{}return title}
async function refreshNews(){
 if(newsBusy)return;newsBusy=true;
 try{
 const result=await Promise.allSettled(feeds.map(async([source,url])=>{const xml=await getText(url);if(!/<(?:rss|channel|item)\b/i.test(xml)||!/<item\b[^>]*>[\s\S]*?<\/item>/i.test(xml)||!/<\/channel\s*>/i.test(xml))throw Error('RSS形式不正');return [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map(m=>{const field=tag=>decode(m[1].match(new RegExp('<'+tag+'\\b[^>]*>([\\s\\S]*?)<\\/'+tag+'>','i'))?.[1]||'');return {source,title:field('title'),url:field('link'),time:Date.parse(field('pubDate'))}}).filter(x=>/usd|jpy|yen|dollar|\bfed\b|federal reserve|boj|bank of japan|treasury|inflation|jobs|payroll|rate decision/i.test(x.title)&&Number.isFinite(x.time)&&x.time<=Date.now()+60000&&x.time>Date.now()-24*3600000)}));
 const failed=result.filter(x=>x.status==='rejected').length,items=[...new Map(result.flatMap(x=>x.status==='fulfilled'?x.value:[]).map(x=>[x.title.toLowerCase().replace(/\W/g,''),x])).values()].sort((a,b)=>b.time-a.time).slice(0,20);
 let score=0;for(const x of items){x.direction=classifyNews(x.title);score+=x.direction*(Date.now()-x.time<3*3600000?1:.25)}
 await Promise.all(items.slice(0,8).map(async x=>{x.titleJa=await translate(x.title)}));
 news={items,updatedAt:Date.now(),error:failed===feeds.length?'全RSS取得失敗':null,partial:failed>0&&failed<feeds.length,score:Math.max(-3,Math.min(3,score))};
 }catch(e){news={...news,error:e.message}}finally{newsBusy=false;broadcastState()}
}
async function refreshCalendar(){
 if(calendarBusy)return;calendarBusy=true;
 try{const d=await getJSON('https://biquote.io/api/calendar/upcoming?limit=50&countries=US,JP');const rows=Array.isArray(d)?d:d?.events??d?.data??d?.items;if(!Array.isArray(rows))throw Error('カレンダー応答形式不正');
 const parsed=rows.filter(x=>Number.isFinite(eventTime(x)));if(rows.length&&!parsed.length)throw Error('指標の時刻を解析できません');
 // retain recent events, even if the upstream "upcoming" list removes them after release.
 const old=calendar.events.filter(x=>eventTime(x)>=Date.now()-15*60000&&eventTime(x)<=Date.now()+30*60000);
 const map=new Map([...old,...parsed].map(x=>[String(x.id??x.name??x.title)+'|'+eventTime(x),x]));
 calendar={events:[...map.values()],updatedAt:Date.now(),error:null};
 await write('calendar-recent.json',calendar).catch(()=>{metrics.storageErrors=(metrics.storageErrors||0)+1;console.error('Calendar cache save failed')});
 }catch(e){calendar={...calendar,error:e.message}}finally{calendarBusy=false;broadcastState();await checkAlerts().catch(console.error)}
}
async function checkAlerts(){
 const now=Date.now();for(const e of calendar.events){const t=eventTime(e),mins=(t-now)/60000,name=e.name??e.title??'経済指標';if(mins>0&&mins<=30){const step=mins<=5?'5':'30',key=String(e.id??name)+'|'+t+'|'+step;if(!alertKeys.has(key)){alertKeys.add(key);if(alertKeys.size>250)alertKeys.delete(alertKeys.values().next().value);void push('event','経済指標 '+step+'分前',name+' / '+new Date(t).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})).catch(console.error)}}}
}
function interruptJournal(reason,t){
 let changed=false;
 for(const row of journal){
  if(row.result!=='監視中')continue;
  if(!reason&&t-Math.max(lastValidTick,row.entryTick??timestamp(row.time))<=45000)continue;
  Object.assign(row,{result:'判定保留',resultReason:reason||'価格が45秒超途切れたため順序不明',closedAt:new Date(t).toISOString()});
  changed=true;
 }
 if(!changed)return;
 journalRevision++;
 void write('signal-journal.json',journal).catch(e=>console.error('journal:',e.message));
 broadcastState();
}
async function updateJournal(q){
 const now=Date.now();
 const changed=journal.filter(row=>settleTrade(row,q,lastValidTick,now));
 lastValidTick=Math.max(lastValidTick,q.time);
 let fchanged=false;
 for(const f of forecasts){if(!sameRules(f))continue;for(const [key,h] of horizons){const o=f.outcomes?.[key];if(!o||o.status!=='pending'||q.time<(f.createdAt??0)+h)continue;if(q.time>f.createdAt+h+5*60000){Object.assign(o,{status:'missed',reason:'目標時刻付近の有効価格なし'});fchanged=true;continue}const move=round(q.mid-f.price,10),actual=Math.abs(move)<.02?'neutral':move>0?'buy':'sell';Object.assign(o,{status:'done',actual,correct:f.direction===actual,move:round(move,3),evaluatedAt:q.time});fchanged=true}}
 if(changed.length){journalRevision++;await write('signal-journal.json',journal)}
 if(fchanged)await write('forecast-history.json',forecasts);
 if(changed.length||fchanged)broadcastState();
}
// Only confirmed live ticks affect analysis, position alerts or journal outcomes.
function acceptStreamQuote(q){
 if(!q||quote&&q.time<quote.time)return;
 const distinct=!quote||quote.time!==q.time||quote.bid!==q.bid||quote.ask!==q.ask;
 const now=Date.now();
 if(!liveQuoteReady(now)&&q.time>=now-5000)resumePending=true;
 feedReceived=now;lastStreamAt=now;feed='connected';quote=q;
 if(distinct){
  updatePaper(()=>paper.advance(q,now));
  updateReversal(()=>reversalStudy.advance(q,now),true);
  if(!analysisBusy&&paperWindow&&now-reversalStudy.lastMinute>=60000)samplePaperWindow();
  observeZones(q,now);
  if(liveQuoteReady(now)&&q.spread<=settings.maxSpread){reviewOutcome(q,now);turns.advance(q,now)}
 }
 if(distinct&&q.time>=lastEvaluated){lastEvaluated=q.time;void updateJournal(q).catch(e=>console.error('journal:',e.message));const p=positionView(),key=p?.action?.includes('到達')?String(p.updatedAt)+'|'+p.action:'';if(key&&key!==lastPositionAlert){lastPositionAlert=key;void push('position','保有ポジションの参考価格到達',p.action).catch(console.error)}}
 tickPublisher.schedule();
}
async function closeMarket(reason){
 paperWindow=null;
 reviewOutcome(null,Date.now(),true);
 updatePaper(()=>paper.interrupt('市場休場',Date.now()),false);
 updateReversal(()=>reversalStudy.interrupt('市場休場',Date.now()));
 interruptJournal('市場休場',Date.now());
 zones.interrupt('休場');flushZones();zoneMap=null;
 market='closed';feed='休場';quote=null;referenceQuote=null;lastStreamAt=0;
 if(feedConn)await stopFeed();
 feed='休場';if(state.state!=='closed')invalidate(reason,'closed');else tickPublisher.schedule();
}
async function refreshReference(){
 if(referenceInFlight)return referenceInFlight;
 if(Date.now()<referenceRetryAt)throw Error('価格配信元の再試行待ち');
 if(Date.now()-lastReferenceAttempt<4000&&market==='open'&&referenceQuote&&Date.now()-referenceQuote.time<=45000)return referenceQuote;
 lastReferenceAttempt=Date.now();
 referenceInFlight=(async()=>{
  try{
   const raw=await getJSON('https://biquote.io/api/USDJPY',5000);
   const lastTick=timestamp(raw.lastQuoteAt??raw.timestamp);
   if(closures.observe(raw,lastTick,Date.now())){
    void write('provider-closures-v603.json',closures.history).catch(()=>console.warn('Closure history write failed'));
   }
   if(weekend()||raw.marketState==='closed'){await closeMarket('配信元が休場を通知');return null}
   if(raw.marketState!=='open'){market='unknown';throw Error('市場状態を確認できません')}
   const q=validQuote(raw,Date.now(),{requireMarket:true});
   if(!q)throw Error('Bid・Ask・市場状態・価格時刻を確認できません');
   market='open';restQuoteAt=Date.now();
   if(!referenceQuote||q.time>=referenceQuote.time)referenceQuote=q;
   tickPublisher.schedule();return q;
  }catch(e){
   closures.reset();
   if(String(e.message).includes('HTTP 429'))referenceRetryAt=Date.now()+60000;
   throw e;
  }finally{referenceInFlight=null}
 })();
 return referenceInFlight;
}
async function refreshFallback(){
 if(weekend()||!shouldFetchReference(quote,referenceQuote,market,feed,lastStreamAt,lastReferenceAttempt,referenceRetryAt))return;
 try{const q=await refreshReference();if(q&&referenceBlocked&&!analysisBusy)void analyze()}catch(e){if(Date.now()-restQuoteAt>120000)market='unknown';tickPublisher.schedule()}
}
const lastLegacyAt=new Map();
let evaluationBusy=false,refreshBlocked=false,referenceBlocked=false,lastEvaluationBroadcast=0,lastEvaluationSignature='';
function publishEvaluation(a){const key=JSON.stringify([reversalStudy.revision,paperRevision,reviewRevision,reviewSaveError,zoneMap?.start,zoneSaveError,zones.data.active.length,zones.data.rows[0]?.time,a.state,a.signal,a.barKey,a.bias,a.score,a.regime,a.reversal,a.earlyReversal?.level,a.earlyReversal?.direction,a.earlyReversal?.reasons,a.marketWatch?.label,Object.values(a.marketWatch?.zones||{}).map(z=>z?[z.low,z.high,z.status,z.source]:null),a.checks?.map(c=>c.pass),a.ready?[a.plan,a.updatedAt]:null,a.fib?.status,a.fib?.confirmed,a.fib?.nearest?.ratio]);if(key!==lastEvaluationSignature||Date.now()-lastEvaluationBroadcast>=30000){lastEvaluationSignature=key;lastEvaluationBroadcast=Date.now();broadcastState()}}
const reported=new Map();
function reportFailure(error,phase){
 const msg=String(error?.message||'');
 const kind=msg.includes('欠落')?'足の欠落・時刻ずれ':msg.includes('本数不足')?'確定足不足':msg.includes('更新が停止')?'確定足停止':msg.includes('HTTP 429')?'取得制限':/timeout|timed out/i.test(msg)?'タイムアウト':phase;
 const key=(msg.match(/^(5m|15m|1h) /)?.[0]||'')+kind;
 metrics.errors++;metrics.errorTypes[key]=(metrics.errorTypes[key]||0)+1;
 lastAnalysisError=msg;
 if(!reported.has(key)||Date.now()-reported.get(key)>=300000){
  reported.set(key,Date.now());console.warn('Analysis failure:',key,metrics.errorTypes[key]);
 }
 invalidate(msg);recordDiagnostic(state);
}
// This cache cannot reach the strict state, real positions, journal or push.
let paperWindow=null;
function paperWindowLive(now){
 return !!paperWindow&&refreshBlocked&&!settingsFault&&liveQuoteReady(now)&&quote.time<=now&&
  now>=paperWindow.t&&now-paperWindow.t<45000&&barsCurrent(paperWindow.bars,now,0)&&quote.spread<=settings.maxSpread;
}
function samplePaperWindow(){
 const now=Date.now();
 if(!paperWindowLive(now))return;
 try{
  const bars=paperWindow.bars;
  const a=analyzeMarket({bars,quote,settings,event:currentEvent(),news:newsState(),now,priceLive:true});
  updatePaper(()=>paper.capture(a,now));
  updateReversal(()=>reversalStudy.observe(a,bars,now),true);
 }catch{metrics.reversalErrors=(metrics.reversalErrors||0)+1}
}
async function analyze(){
 if(analysisBusy)return;analysisBusy=true;const revision=settingsRevision;let phase='価格取得',raw;
 try{
 if(weekend()){await closeMarket('週末休場（NY時間基準）');return}
 const q=await refreshReference();if(!q)return;
 phase='確定足取得';
 const now=Date.now();
 if(!barCache||now-barFetched>=90000||!barsCurrent(barCache,now,0)){
  raw=Object.fromEntries(await Promise.all(Object.keys(TF).map(async k=>{
   const url='https://biquote.io/api/USDJPY/ohlc?interval='+k+'&limit=';
   const extra=k==='5m'&&!!replayInput;
   let d;
   try{d=await getJSON(url+(extra?288:200))}
   catch(e){
    if(!extra||!/HTTP 4(00|22)$/.test(e.message))throw e;
    d=await getJSON(url+200);
   }
   return [k,d.bars];
  })));
  scheduleReplay(raw);
  const fetched=Object.entries(TF).map(([k,interval])=>{
   try{
    const rows=raw[k];
    const latest=Array.isArray(rows)&&rows.length>200?rows.slice().sort((a,b)=>timestamp(b?.openTime??b?.timestamp)-timestamp(a?.openTime??a?.timestamp)).slice(0,200):rows;
    return [k,cleanBars(latest,interval,Date.now(),closures.history)];
   }catch(e){throw Error(k+' '+e.message)}
  });
  barCache=Object.fromEntries(fetched);barFetched=Date.now();
 }
 paperWindow=null;refreshBlocked=false;referenceBlocked=false;
 if(settingsRevision!==revision)rerun=true;
 await evaluateCached();
 }catch(e){
  refreshBlocked=true;referenceBlocked=phase==='価格取得';paperWindow=null;
  if(raw&&e.message?.startsWith('5m ')&&e.message.includes('欠落')){
   try{
    const t=Date.now(),bars=paperRolloverBars(raw,t,closures.history);
    if(bars)paperWindow={bars,t};
   }catch{/* an unverified gap still blocks all new observations */}
  }
  reportFailure(e,phase);
  if(paperWindow)samplePaperWindow();
 }
 finally{analysisBusy=false;if(rerun){rerun=false;void analyze()}}
}
async function evaluateCached(){
 if(refreshBlocked){if(!analysisBusy)samplePaperWindow();return}
 if(evaluationBusy||market!=='open'||!barCache)return;
 if(settingsFault){if(state.reasons?.[0]!==settingsFault)invalidate(settingsFault);return}
 evaluationBusy=true;
 try{
 const now=Date.now(),latest=quote;
 if(!barsCurrent(barCache,now)||now-barFetched>180000||!latest||now-lastStreamAt>45000||now-latest.time>45000||now-restQuoteAt>120000){
  const message=!barsCurrent(barCache,now)||now-barFetched>180000?'最新の確定足を確認中':'有効なライブ価格の復旧待ち';
  if(state.reasons?.[0]!==message)invalidate(message);
  recordDiagnostic(state);return;
 }
 const ev=currentEvent(),ns=newsState(),fresh=liveQuoteReady(now)&&barsCurrent(barCache,now,0);
 const a=analyzeMarket({bars:barCache,quote:latest,settings,event:ev,news:ns,now,priceLive:fresh,dataDetail:!barsCurrent(barCache,now,0)?'最新確定足の反映待ち':null});
 a.earlyReversal=reversalWatch(barCache,a.trend,latest,{live:fresh,maxSpread:settings.maxSpread});
 a.marketWatch=marketWatch(barCache,a.trend,a.structure,latest,{live:fresh,maxSpread:settings.maxSpread});
 if(fresh)updateZoneMap(a,now);
 if(resumePending&&fresh){lastEvaluationSignature='';resumePending=false}
 state=a;lastAnalysisAt=now;lastAnalysisError='';metrics.analysis++;
 recordDiagnostic(a);
 if(fresh){
  updatePaper(()=>paper.capture(a,now),false);
  updateReversal(()=>reversalStudy.observe(a,barCache,now));
 }
 // initialize levels only if an older position had none.
 if(fresh&&position.side!=='none'&&price(position.entry)&&(!price(position.stopLoss)||!price(position.takeProfit1)||!price(position.takeProfit2))){
  const sg=position.side==='buy'?1:-1,p={...position};if(!price(p.stopLoss))p.stopLoss=round(p.entry-sg*a.atr*1.5);
  if(!price(p.takeProfit1)){const x=round(p.entry+sg*a.atr*2);if(!price(p.takeProfit2)||(p.takeProfit2-x)*sg>=0)p.takeProfit1=x}
  if(!price(p.takeProfit2)){const x=round(p.entry+sg*a.atr*3);if(!price(p.takeProfit1)||(x-p.takeProfit1)*sg>=0)p.takeProfit2=x}
  if(['stopLoss','takeProfit1','takeProfit2'].some(k=>p[k]!==position[k])){await commitPosition({...p,atrAtEntry:a.atr,atrPending:!price(p.stopLoss)||!price(p.takeProfit1)||!price(p.takeProfit2)},position)}
 }
 if(a===state&&a.ready&&snapshotReady()){
  const key=a.direction+'|'+a.barKey;
  if(recordCandidate(diagnosticDays,a,Date.now()))saveDiagnostics();
  if(key!==lastSignalKey){lastSignalKey=key;void push(a.direction,'FX TRADE ASSIST '+a.signal,'条件全一致。参考価格 '+a.plan.entry.toFixed(3)+' / '+a.plan.pips+'pips目標。実際の価格を確認してください。').catch(console.error)}
  // One active simulation at a time; one per confirmed 15m bar. No overlapping win-rate trials.
  if(!journal.some(x=>sameRules(x)&&x.barKey===a.barKey)&&!journal.some(x=>x.result==='監視中')){
   journal.unshift({id:randomUUID(),version:VERSION,barKey:a.barKey,time:new Date(now).toISOString(),entryTick:latest.time,signal:a.signal,side:a.direction,entry:a.plan.entry,stopLoss:a.plan.sl,takeProfit1:a.plan.tp1,takeProfit2:a.plan.tp2,result:'監視中',reason:'厳格条件全一致',settings:{...settings},rr:a.plan.rr});
   journal=journal.slice(0,500);journalRevision++;await write('signal-journal.json',journal);
  }
  if(!forecasts.some(x=>sameRules(x)&&x.key===a.barKey)){forecasts.unshift({version:VERSION,key:a.barKey,createdAt:Date.now(),price:latest.mid,direction:a.direction,outcomes:Object.fromEntries(horizons.map(([k])=>[k,{status:'pending'}]))});forecasts=forecasts.slice(0,1000);await write('forecast-history.json',forecasts)}
 }
 const alertLive=fresh&&a===state&&liveQuoteReady()&&sameQuote()&&latest.spread<=settings.maxSpread;
 const fibKey=a.zone&&a.fib.status==='ready'&&a.fib.near&&a.fib.direction===a.zone.direction?a.fib.direction+'|'+a.fib.lo+'|'+a.fib.hi+'|'+a.fib.nearest.ratio+'|'+a.fib.confirmed:'';if(alertLive&&fibKey&&fibKey!==lastFibAlert&&currentEvent().level==='none'&&newsState().known){lastFibAlert=fibKey;void push('trend','フィボナッチ水準監視',a.fib.label+(a.fib.confirmed?'・確定足反応あり':'・反応確認待ち')+'。売買候補とは別です。').catch(console.error)}
 if(alertLive&&a.marketWatch.direction!=='neutral'){if(oldTrend&&oldTrend!==a.marketWatch.direction)void push('trend','市場方向の変化','USD/JPY：'+a.marketWatch.label+'。売買候補とは別です。').catch(console.error);oldTrend=a.marketWatch.direction}
 if(alertLive&&Date.now()-a.updatedAt<=15000&&notifyReversal(a.earlyReversal,Date.now())){
  const w=a.earlyReversal;void push('reversal','FX TRADE ASSIST '+w.label,w.reasons.slice(0,3).join(' / ')+'。売買候補ではありません。').catch(console.error);
  console.info('Early reversal:',w.label,w.reasons.join(' / '));
 }else if(!alertLive)notifyReversal(null);
 if(alertLive&&!a.earlyReversal.level&&a.reversal!=='変化なし'&&a.reversal!==lastPrep&&Date.now()-(lastLegacyAt.get(a.reversal)??0)>=900000){lastLegacyAt.set(a.reversal,Date.now());void push('reversal','反転警戒',a.reversal+'。売買候補ではありません。').catch(console.error)}lastPrep=alertLive?a.reversal:'';
 publishEvaluation(a);
 }catch(e){reportFailure(e,'分析処理')}finally{evaluationBusy=false}
}
async function stopFeed(){const old=feedConn;feedConn=null;lastStreamAt=0;if(market!=='closed')feed='disconnected';if(old)try{await old.stop()}catch{}}
async function startFeed(){
 if(feedBusy||feedConn||market==='closed'||weekend()||Date.now()-lastFeedAttempt<30000)return;feedBusy=true;lastFeedAttempt=Date.now();
 const conn=new HubConnectionBuilder().withUrl('https://biquote.io/hubs/tick',{transport:HttpTransportType.WebSockets,skipNegotiation:true}).withAutomaticReconnect([2000,5000,15000,30000]).configureLogging(LogLevel.Warning).build();feedConn=conn;
 conn.on('ReceiveSubscriptionState',()=>{});
 conn.on('ReceiveTick',raw=>{if(feedConn!==conn||raw?.symbol!=='USDJPY'||market!=='open'||Date.now()-restQuoteAt>120000||raw.timestamp==null&&raw.lastQuoteAt==null)return;const q=validQuote(raw,Date.now());if(q){q.provider=raw.source;acceptStreamQuote(q)}});
 conn.onreconnecting(()=>{if(feedConn===conn){feed='reconnecting';lastStreamAt=0;broadcastState()}});
 conn.onreconnected(async()=>{if(feedConn!==conn)return;lastFeedAttempt=Date.now();feed='subscribed';try{await conn.invoke('Subscribe',['USDJPY']);broadcastState()}catch{if(feedConn===conn)await stopFeed()}});
 conn.onclose(()=>{if(feedConn===conn){feedConn=null;feed='disconnected';lastStreamAt=0;broadcastState()}});
 try{await conn.start();if(feedConn!==conn)return;feed='subscribed';await conn.invoke('Subscribe',['USDJPY']);metrics.restarts++;broadcastState()}catch(e){feed='disconnected';if(feedConn===conn)await stopFeed();console.error('Feed:',e.message)}finally{feedBusy=false}
}
function paperCounts(){
 const {selected,aligned}=paper.summary();
 const counts=({wins,losses,pending,excluded})=>({wins,losses,pending,excluded});
 return {selected:counts(selected),aligned:counts(aligned)};
}
// Aggregate simulation data only. No account details, prices or order levels.
function simulationResults(){
 const {selected,aligned}=paper.summary(),r=reversalStudy.summary(Date.now(),false);
 const result=({total,wins,losses,pending,excluded,netPips,reasons,verifiedTrades,verifiedGaps})=>
  ({total,wins,losses,pending,excluded,netPips,reasons,verifiedTrades,verifiedGaps});
 return {version:VERSION,selected:result(selected),aligned:result(aligned),reversal:result(r.paper),
  forecast:r.forecasts,buy:r.buy,sell:r.sell,bands:r.bands,predictionOnly:r.predictionOnly,
  buyStages:r.buyStages,sellStages:r.sellStages,
  continuity:{...paperContinuity.counts},readError:paper.error||reversalStudy.error,
  writeError:paperSaveError||reversalSaveError};
}
let lastSimulationReport='',lastStudyReport='';
function reportSimulations(){
 const result=JSON.stringify(simulationResults());
 if(result!==lastSimulationReport){console.info('Simulation results:',result);lastSimulationReport=result}
 // Same feature order as the score panel. Only resolved trials enter these counts.
 const totals=JSON.stringify(Object.fromEntries(['buy','sell'].map(side=>[side,
  reversalStudy.data.study[side].map(x=>[x.hits,x.n,x.hits?round(x.lead/x.hits,1):null])])));
 if(totals!==lastStudyReport){console.info('Reversal factors:',totals);lastStudyReport=totals}
}
let watchdogBusy=false,lastFeedDiagnostic=0;
async function watchdog(){if(watchdogBusy)return;watchdogBusy=true;try{
 reviewOutcome(null,Date.now());
 updatePaper(()=>paper.expire(Date.now()));savePaper();
 updateReversal(()=>reversalStudy.expire(Date.now()),true);
 interruptJournal(null,Date.now());
 zones.expire(Date.now());flushZones();
 if(weekend()){if(market!=='closed'||feedConn)await closeMarket('週末休場（NY時間基準）');if(clients.size)tickPublisher.schedule();return}
 if(feedConn&&!feedBusy&&shouldRecoverFeed(quote,referenceQuote,feedReceived,lastFeedAttempt)){await stopFeed();feed='stale';broadcastState()}
 void refreshFallback();
 // Send a small status heartbeat even if the upstream quote is unchanged.
 if(clients.size)tickPublisher.schedule();
 if(!feedConn&&market!=='closed')void startFeed();
 const now=Date.now();
 if(now-lastFeedDiagnostic>=60000){lastFeedDiagnostic=now;reportSimulations();const shown=displayQuote(quote,referenceQuote,market,now);const age=q=>q?Math.max(0,Math.floor((now-q.time)/1000)):null;console.info('Price feed:',JSON.stringify({market,feed,source:shown?.source??null,displayAgeSeconds:age(shown),streamAgeSeconds:age(quote),referenceAgeSeconds:age(referenceQuote),live:liveQuoteReady(now),zoneLevels:analysisCurrent(now)&&quote.spread<=settings.maxSpread&&usableMap(zoneMap,now)?[zoneMap.support.length,zoneMap.resistance.length]:null,zoneActive:zones.data.active.length,zoneDone:zones.data.rows.length,zoneErrors:metrics.zoneErrors||0,zoneStorage:!zoneSaveError&&!zones.error,strict:stats(journal.filter(sameRules)).total,paper:paperCounts(),paperOnlyWindow:!!paperWindow,reversalSamples:reversalStudy.data.recent.length,reversalLast:reversalStudy.sample?.t??null,reversalPredictions:reversalStudy.rows.length,reversalStorage:!reversalStudy.error&&!reversalSaveError,reversalErrors:metrics.reversalErrors||0,paperStorage:!paper.error&&!paperSaveError,reviewTotals:review.rows.length,reviewStorage:!review.error&&!reviewSaveError}))}
 if(market==='open'&&(!quote||Date.now()-quote.time>45000)&&state.ready)invalidate('リアルタイム価格更新が停止');
 await checkAlerts();
 }finally{watchdogBusy=false}
}
// Auth: single-user private deployment, cookie signed from password; no API credentials in the frontend.
const digest=s=>createHash('sha256').update(String(s)).digest();
const equal=(a,b)=>timingSafeEqual(digest(a),digest(b));
const sign=s=>createHmac('sha256',PASSWORD).update(s).digest('base64url');
const issue=()=>{const p=String(Date.now()+7*86400000)+'.'+randomUUID();return p+'.'+sign(p)};
function authorized(req){if(!authReady)return false;const cookie=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('fx_session='))?.slice(11);if(!cookie)return false;const p=cookie.split('.');return p.length===3&&Number(p[0])>Date.now()&&equal(p[2],sign(p.slice(0,2).join('.')))}
function sameOrigin(req){const origin=req.headers.origin,site=req.headers['sec-fetch-site'];if(site==='cross-site')return false;if(!origin)return !site||site==='same-origin'||site==='none';if(origin==='null')return site==='same-origin';try{return new URL(origin).host===req.headers.host}catch{return false}}
const secure=req=>req.socket.encrypted||String(req.headers['x-forwarded-proto']).split(',')[0]==='https';
const cookie=(req,value,maxAge)=>'fx_session='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+maxAge+(secure(req)?'; Secure':'');
const headers={'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'same-origin','x-frame-options':'DENY','content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' wss: ws:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"};
function respond(res,status,data,type='application/json; charset=utf-8',extra={}){res.writeHead(status,{...headers,'content-type':type,...extra});res.end(type.startsWith('application/json')?JSON.stringify(data):data)}
function fail(res,status,error){respond(res,status,{error})}
async function body(req,form=false){let s='';for await(const chunk of req){s+=chunk;if(Buffer.byteLength(s)>100000)throw Error('入力が大きすぎます')}return form?Object.fromEntries(new URLSearchParams(s)):JSON.parse(s||'{}')}
const loginHtml=message=>'<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>FX TRADE ASSIST ログイン</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#091521;color:#edf6ff;font:16px system-ui}main{width:min(85%,380px);padding:24px;background:#152636;border:1px solid #2e4355;border-radius:20px}input,button{display:block;box-sizing:border-box;width:100%;padding:13px;font:inherit;margin-top:14px;border-radius:10px;border:1px solid #496075}button{background:#53d8b7;color:#092720;font-weight:700}p{color:#b8cbd9;line-height:1.6}</style><main><small>FX TRADE ASSIST / v'+VERSION+'</small><h1>専用ダッシュボード</h1><p>'+message+'</p>'+(authReady?'<form method="post" action="/login"><label>アクセスパスワード<input name="password" type="password" required autocomplete="current-password"></label><button>ログイン</button></form>':'<p>Railway Variables で APP_PASSWORD（12文字以上）を設定し、再デプロイしてください。</p>')+'</main></html>';
let failedLogin=0,loginWindow=0;
const publicAssets={'/style.css':'text/css; charset=utf-8','/app.js':'text/javascript; charset=utf-8','/sw.js':'text/javascript; charset=utf-8','/manifest.webmanifest':'application/manifest+json','/icon.png':'image/png','/icon-512.png':'image/png','/icon-maskable.png':'image/png'};
const server=http.createServer(async(req,res)=>{
 try{
 const u=new URL(req.url,'http://localhost'),route=u.pathname;
 if(req.method==='GET'&&publicAssets[route])return respond(res,200,await fs.readFile(path.join(ROOT,route.slice(1))),publicAssets[route]);
 if(req.method==='GET'&&route==='/login')return respond(res,200,loginHtml(authReady?'本人専用の分析・記録にアクセスします。':'初期設定が必要です。'),'text/html; charset=utf-8');
 if(req.method==='POST'&&route==='/login'){
  if(!sameOrigin(req))return fail(res,403,'アクセス拒否');
  if(Date.now()-loginWindow>600000){loginWindow=Date.now();failedLogin=0}
  if(failedLogin>=15)return respond(res,429,loginHtml('試行回数の上限です。10分後に再試行してください。'),'text/html; charset=utf-8');
  const b=await body(req,true);if(!authReady||!equal(b.password,PASSWORD)){failedLogin++;return respond(res,401,loginHtml('パスワードを確認してください。'),'text/html; charset=utf-8')}
  failedLogin=0;return respond(res,303,'','text/plain',{'location':'/','set-cookie':cookie(req,issue(),604800)});
 }
 if(req.method==='GET'&&route==='/health')return respond(res,200,{ok:true,version:VERSION,ready:authReady,market,analysisReady:snapshotReady()});
 if(!authorized(req)){if(route==='/'||route==='/index.html')return respond(res,303,'','text/plain',{'location':'/login'});return fail(res,401,'ログインが必要です')}
 if(req.method==='POST'&&!sameOrigin(req))return fail(res,403,'アクセス拒否');
 if(req.method==='GET'&&(route==='/'||route==='/index.html'))return respond(res,200,await fs.readFile(path.join(ROOT,'index.html')),'text/html; charset=utf-8');
 if(req.method==='GET'&&route==='/api/state')return respond(res,200,snapshot());
 if(req.method==='GET'&&route==='/api/lead-study')return respond(res,200,leadStudy.report());
 if(req.method==='GET'&&route==='/api/zone-history')return respond(res,200,{rows:zones.data.rows.slice(0,20),active:zones.data.active,summary:zoneSummary()});
 if(req.method==='GET'&&route==='/api/turn-review')return respond(res,200,{live:turns.report(),saved:pastTurns});
 if(req.method==='GET'&&route==='/api/reversal-study'){
  const view=u.searchParams.get('view'),{rows,study,recent}=reversalStudy.data;
  const stageView=/^(buy|sell)-(stages|export)$/.exec(view);
  if(stageView){
   const [,side,scope]=stageView,stages=reversalStudy.stages[side];
   return respond(res,200,{side,rows:scope==='stages'?stages.rows.slice(0,50):stages.rows,total:stages.rows.length,
    error:reversalStudy.error||stages.error,saveError:reversalSaveError});
  }
  return respond(res,200,{rows:view==='study'?[]:view==='history'?rows.slice(0,50):rows,study,recent:view?undefined:recent,total:rows.length,
   revision:reversalStudy.revision,error:reversalStudy.error,saveError:reversalSaveError});
 }
 if(req.method==='GET'&&route==='/api/paper-trades')return respond(res,200,{items:paper.rows,revision:paperRevision,error:paper.error,saveError:paperSaveError});
 if(req.method==='GET'&&route==='/api/journal')return respond(res,200,{items:journal,stats:stats(journal.filter(x=>sameRules(x)))});
 if(req.method==='GET'&&route==='/api/config')return respond(res,200,{vapidPublicKey:pushReady?VAPID.public:null});
 if(req.method==='POST'&&route==='/api/logout')return respond(res,200,{ok:true},'application/json; charset=utf-8',{'set-cookie':cookie(req,'',0)});
 if(req.method==='POST'&&route==='/api/settings'){const b=await body(req);const s=normalizeSettings(b);await write('settings-v6.json',s);settings=s;settingsFault="";settingsRevision++;invalidate('資金・目標設定を変更しました。再分析待ち');if(process.env.FX_OFFLINE_TEST!=='1'){if(analysisBusy)rerun=true;else void analyze()}return respond(res,200,{ok:true,settings})}
 if(req.method==='POST'&&route==='/api/position'){
  const b=await body(req);
  if(!['buy','sell','none'].includes(b.side))return fail(res,400,'方向が不正');
  let nextPosition;
  if(b.side==='none')nextPosition={side:'none',updatedAt:new Date().toISOString()};
  else{
   if(!price(b.entry)||!finite(b.quantity)||Number(b.quantity)<.1||Math.abs(Number(b.quantity)*10-Math.round(Number(b.quantity)*10))>1e-6)return fail(res,400,'数量は0.1Lot以上・0.1刻み。価格も確認してください');
   if(['stopLoss','takeProfit1','takeProfit2'].some(k=>b[k]!=null&&b[k]!==''&&!price(b[k])))return fail(res,400,'価格は正の数値を入力してください');
   const entry=Number(b.entry),sg=b.side==='buy'?1:-1,a=state.atr,validATR=finite(a)&&a>0&&analysisCurrent();
   const sl=price(b.stopLoss)?Number(b.stopLoss):validATR?round(entry-sg*a*1.5):null;
   let tp1=price(b.takeProfit1)?Number(b.takeProfit1):validATR?round(entry+sg*a*2):null;
   let tp2=price(b.takeProfit2)?Number(b.takeProfit2):validATR?round(entry+sg*a*3):null;
   if(tp1!=null&&tp2!=null&&(tp2-tp1)*sg<0){
    if(!price(b.takeProfit1))tp1=null;
    else if(!price(b.takeProfit2))tp2=null;
   }
   // A manual stop may protect profit, but only below a live bid / above a live ask.
   const exit=b.side==='buy'?quote?.bid:quote?.ask;
   const invalidStop=sl!=null&&(sl-entry)*sg>=0&&(!liveQuoteReady()||!price(exit)||(exit-sl)*sg<=0);
   if(invalidStop||tp1!=null&&(tp1-entry)*sg<=0||tp2!=null&&(tp2-entry)*sg<=0||tp1!=null&&tp2!=null&&(tp2-tp1)*sg<0)return fail(res,400,'SL・利確価格の方向を確認してください');
   nextPosition={side:b.side,entry,quantity:Number(b.quantity),stopLoss:sl,takeProfit1:tp1,takeProfit2:tp2,atrAtEntry:validATR?a:null,atrPending:sl===null||tp1===null||tp2===null,updatedAt:new Date().toISOString()};
  }
  await commitPosition(nextPosition);broadcastState();return respond(res,200,{ok:true,position:positionView()});
 }
 if(req.method==='POST'&&route==='/api/journal/clear'){const b=await body(req);if(b.confirm!=='CLEAR')return fail(res,400,'確認が必要');const keep=b.scope==='all'?[]:journal.filter(x=>!sameRules(x));await write('signal-journal.json',keep);journal=keep;journalRevision++;broadcastState();return respond(res,200,{ok:true})}
 if(req.method==='POST'&&route==='/api/reconnect'){if(feedBusy||Date.now()-lastFeedAttempt<15000)return fail(res,429,'しばらくお待ちください');await stopFeed();lastFeedAttempt=0;if(process.env.FX_OFFLINE_TEST!=='1'){void startFeed();void analyze()}return respond(res,200,{ok:true})}
 if(req.method==='POST'&&route==='/api/subscribe'){const b=await body(req),sub=b.subscription;if(!pushEndpointOk(sub?.endpoint)||!sub?.keys?.p256dh||!sub?.keys?.auth)return fail(res,400,'通知登録が不正');
  const endpoint=x=>(x.subscription??x).endpoint;
  const prior=subscriptions.find(x=>endpoint(x)===sub.endpoint)?.preferences||{};
  const preferences={...prior,...b.preferences,zone:b.preferences?.zone===undefined?prior.zone===true:b.preferences.zone===true};
  const next=subscriptions.filter(x=>endpoint(x)!==sub.endpoint);
  next.push({subscription:sub,preferences});await write('subscriptions.json',next);subscriptions=next;
  return respond(res,201,{ok:true,zone:preferences.zone})}
 if(req.method==='POST'&&route==='/api/unsubscribe'){const b=await body(req);const next=subscriptions.filter(x=>(x.subscription??x).endpoint!==b.endpoint);await write('subscriptions.json',next);subscriptions=next;return respond(res,200,{ok:true})}
 if(req.method==='POST'&&route==='/api/push-test'){const b=await body(req);if(!b.endpoint)return fail(res,400,'端末を指定してください');const r=await push('test','FX TRADE ASSIST','テスト通知です',b.endpoint);return respond(res,r.sent?200:503,r.sent?r:{...r,error:'通知を送信できませんでした'})}
 return fail(res,404,'ページが見つかりません');
 }catch(e){if(!res.headersSent)fail(res,400,e.message);else res.end()}
});
const wss=new WebSocketServer({noServer:true,maxPayload:4096});
server.on('upgrade',(req,socket,head)=>{if(req.url!=='/stream'||!authorized(req)||!sameOrigin(req)){socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');return socket.destroy()}wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req))});
wss.on('connection',ws=>{clients.add(ws);send(ws,{type:'snapshot',data:snapshot()});ws.on('error',()=>clients.delete(ws));ws.on('close',()=>clients.delete(ws));});
savePaper();saveReversal();
reportSimulations();
server.listen(PORT,'0.0.0.0',()=>console.log('FX TRADE ASSIST v'+VERSION+' listening on '+PORT+(authReady?'':'; APP_PASSWORD required')));
if(process.env.FX_OFFLINE_TEST!=='1'){
 void refreshCalendar();void refreshNews();void analyze();void startFeed();
 setInterval(()=>void analyze(),30000);
 setInterval(()=>void sampleLead(),LEAD_INTERVAL);
 setInterval(()=>{
  if(analysisBusy)return;
  const t=Date.now();
  if(market==='open'&&barCache&&!barsCurrent(barCache,t,0)&&t-barFetched>=10000&&!refreshBlocked)void analyze();
  else void evaluateCached();
 },5000);
 setInterval(()=>{if(!weekend())void refreshCalendar()},300000);
 setInterval(()=>{if(!weekend())void refreshNews()},600000);
 setInterval(()=>void watchdog().catch(console.error),5000);
}
