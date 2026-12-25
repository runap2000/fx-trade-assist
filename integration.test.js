import fs from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('.',import.meta.url)), mod=f=>import(pathToFileURL(join(root,f)));
const E=await mod('engine.js');
const {TF,DEFAULTS,validQuote,analyzeMarket}=E;
const now=Date.UTC(2026,11,22,1,0,4), base=now-4000;

const source=await fs.readFile(join(root,'engine.test.js'),'utf8');
const fstart=source.indexOf('function fixtures('),fend=source.indexOf("test('strict candidate");
assert(fstart>0&&fend>fstart);
const fixtures=Function('TF','DEFAULTS','now',source.slice(fstart,fend)+';return fixtures')(TF,DEFAULTS,base);
const q=(bid,ask=+(bid+.007).toFixed(3),t=now)=>validQuote({bid,ask,marketState:'open',timestamp:t},t);
const f=fixtures(449);f.now=now;f.quote.time=now;
const A=analyzeMarket(f);assert(A.ready);
const at=(quote,opts={})=>analyzeMarket({...f,quote,...opts});
const checks=(a,id)=>a.checks.find(c=>c.id===id);
test('offline server, journal and persistent settings',async t=>{
// Instrument a disposable copy, use a local-only HTTP listener and an isolated data directory.
const tmp=await fs.mkdtemp(join(tmpdir(),'trade-check-')),dir=join(tmp,'isolated');
const trueNow=Date.now, offlineFetch=globalThis.fetch;
const msg=[], warn=console.warn, log=console.log,err=console.error;
let S;
try{
await fs.mkdir(dir);
for(const file of ['engine.js','reversal-score.js','sell-stages.js','paper-trades.js','paper-continuity.js','turn-review.js','market-watch.js','chappy.js','diagnostics.js','quote-flow.js','lead-study.js','session-gaps.js','comparison.js','package.json'])await fs.copyFile(join(root,file),join(tmp,file));
await fs.symlink(await fs.realpath(join(root,'node_modules')),join(tmp,'node_modules'),'junction');
Object.assign(process.env,{FX_OFFLINE_TEST:'1',DATA_DIR:dir,VAPID_PRIVATE_KEY:'',VAPID_PUBLIC_KEY:'',PORT:'0',APP_PASSWORD:'offline-local-fixture'});
let serverCode=await fs.readFile(join(root,'server.js'),'utf8');
const n=serverCode.indexOf('server.listen(PORT');assert(n>0);
serverCode=serverCode.slice(0,n).replace('async function push(kind,title,body,only=null){','async function push(kind,title,body,only=null){ captures.push({kind,title,body});')+`
export const captures=[];
export async function flushWrites(){while(pendingWrites.size||paperSaving||reversalSaving){await Promise.all([...pendingWrites.values()]);await new Promise(resolve=>setImmediate(resolve))}}
export function injectZonePush(m){
 const sent=[];
 const item=(path,zone)=>({subscription:{endpoint:'https://fcm.googleapis.com/'+path},preferences:{zone}});
 subscriptions=[item('off',false),item('legacy',undefined),item('on',true)];
 pushReady=true;zoneMap=m;zones.previous=null;
 const original=webpush.sendNotification;
 webpush.sendNotification=async(sub,payload,opts)=>sent.push([sub.endpoint,JSON.parse(payload),opts.TTL]);
 return {sent,reset(){webpush.sendNotification=original;pushReady=false;subscriptions=[]},flush(){return Promise.all([...pendingWrites.values()])}};
}
export function setup(d){
state=d.a; quote=d.q; barCache=d.bars; barFetched=d.barFetched??Date.now(); market="open";feed="connected";lastStreamAt=restQuoteAt=Date.now();referenceQuote=d.ref??null;calendar={events:d.events||[],updatedAt:Date.now(),error:null};news={items:[],updatedAt:Date.now(),score:0,error:null};if(d.pos)position=d.pos;if(d.journal)journal=d.journal;
}
export function readBack(){return {journal,position,settings,state,metrics,forecasts}}
export function setForecasts(a){forecasts=a}
export {simulationResults,reportSimulations};
export function close(){tickPublisher.cancel();server.closeAllConnections();server.close()}
export {server,snapshot,snapshotReady,broadcastTick,refreshFallback,leadZones,acceptStreamQuote,evaluateCached,refreshCalendar,refreshNews,currentEvent,positionView,analyze,newsState,updateJournal};
`;
await fs.writeFile(join(tmp,'local.mjs'),serverCode);
await fs.writeFile(join(dir,'settings-v6.json'),'{"limit":');
let clock=now;Date.now=()=>clock;
console.warn=(...x)=>msg.push(x.join(' '));console.error=console.warn;console.info=console.warn;
globalThis.fetch=async()=>{throw Error('No external connections in fixtures')};
S=await import(pathToFileURL(join(tmp,'local.mjs')));
await t.test('corrupt settings are visible and block decisions',()=>{
 assert.match(S.snapshot().monitor.settingsFault,/設定/);assert.equal(S.snapshot().analysis.ready,false)
});
await new Promise(r=>S.server.listen(0,'127.0.0.1',r));
const url='http://127.0.0.1:'+S.server.address().port;
const login=await offlineFetch(url+'/login',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'password=offline-local-fixture',redirect:'manual'});
assert.equal(login.status,303);
const cookie=login.headers.get('set-cookie').split(';')[0];
const post=async(route,b)=>{const r=await offlineFetch(url+route,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify(b)});return {status:r.status,data:await r.json()}};
assert.equal((await post('/api/settings',DEFAULTS)).status,200);
const q1=q(160.836,160.846),q2=q(160.836,160.861),first=at(q1),next=at(q2);
const setup=(a,qt,more={})=>S.setup({a,q:qt,bars:f.bars,...more});
setup(first,q2);
const cached=S.snapshot().analysis;
await t.test('stale entry or unsafe spread cannot keep a valid trade or preparation',()=>{
 assert(first.ready);assert.equal(next.state,'watch');assert.equal(cached.ready,false);assert.equal(cached.plan,null);
 assert.equal(next.previewPlan.rr,1.27);
 setup(next,q(160.836,160.889),{events:[{name:'sample',time:now+60000}]});
 const a=S.snapshot().analysis;assert.equal(a.state,'blocked');assert(!checks(a,'event').pass);assert(!checks(a,'spread').pass);
});
const pos={side:'buy',entry:160,stopLoss:159.9,takeProfit1:160.3,takeProfit2:160.5,quantity:.1,updatedAt:new Date(now-20000).toISOString()};
const row={version:E.VERSION,...pos,result:'監視中',time:pos.updatedAt};
setup(first,null,{pos,journal:[row]});
S.acceptStreamQuote(q(160));S.acceptStreamQuote(q(159.89));
const view=S.positionView();clock+=1000;S.acceptStreamQuote(q(160,160.007,clock));clock=now;
await t.test('same-time SL tick is observed and dispatched once',()=>{
 assert.match(view.action,/SL/);assert.equal(row.result,'負け');assert.equal(S.captures.length,1);
});
await t.test('both levels in the same millisecond are excluded',async()=>{
 const r={...pos,version:E.VERSION,result:'監視中',time:pos.updatedAt};
 setup(first,null,{journal:[r]});
 await S.updateJournal(q(160.4,160.407,now+2000));await S.updateJournal(q(159.88,159.9,now+2000));
 assert.equal(r.result,'判定保留');assert.equal(r.pips,null);
});
await t.test('manual TP, protected stop and failed writes are consistent',async()=>{
setup({...first,atr:.068},q1,{journal:[],pos:{side:'none'}});
const manual=await post('/api/position',{side:'buy',entry:160,quantity:.1,takeProfit1:160.3});
assert.equal(manual.status,200);assert.equal(manual.data.position.takeProfit2,null);
const storeGood=await post('/api/position',pos);assert.equal(storeGood.status,200);
const protect=S.positionView().protect;const locking=await post('/api/position',{...pos,stopLoss:protect});
assert.equal(locking.status,200);assert(protect>=160);
const path=join(dir,'position.json');await fs.rename(path,path+'.bak');await fs.mkdir(path);
const failure=await post('/api/position',{side:'none'});
assert(failure.status>=400);assert.equal(S.readBack().position.side,'buy');
await fs.rmdir(path);await fs.rename(path+'.bak',path);
setup({...first,updatedAt:now-180000,direction:'sell'},q(160.1),{pos});
const stale=S.snapshot();
assert.equal(stale.position.protect,null);assert.doesNotMatch(stale.position.action,/反転/);
});
await t.test('stale wait is cleared on the server, fresh same-price tick re-evaluates and records no phantom candidate',async()=>{
 const safe=q(160.836,160.861);
 const sideways=structuredClone(f.bars);sideways['1h']=sideways['1h'].map(x=>({...x,close:160,open:160,high:160.1,low:159.9}));
 const a=analyzeMarket({...f,bars:sideways,quote:safe});assert(!a.ready);
 setup(a,safe,{bars:sideways,pos:{side:'none'},journal:[]});
 clock=now+6000;
 assert.equal(S.snapshot().insight,null);
 assert.equal(S.snapshot().analysis.signal,'価格待ち');assert.deepEqual(S.snapshot().analysis.checks,[]);
 const before=S.readBack().metrics.analysis;
 S.acceptStreamQuote({...safe,time:clock});S.broadcastTick();
 assert(S.readBack().metrics.analysis>before);
 const intro=S.snapshot().insight;assert(intro);assert.equal(intro.start,base);
 assert(intro.support.length+intro.resistance.length>0);
 assert.equal(S.snapshot().zoneStudy.n,0);
 assert.equal(S.snapshot().analysis.checks.length,12);assert.equal(S.snapshot().analysis.ready,false);
 assert.equal(S.readBack().journal.length,0);assert(S.snapshot().diagnostics.compare603.valid>0);
 clock=now;
});
await t.test('failed price reference recovers with live tick and fallback without waiting a full analysis cycle',async()=>{
 const v=q(160.836,160.861);
 const a=at(v);setup(a,v,{pos:{side:'none'},journal:[]});
 globalThis.fetch=async()=>{throw Error('timeout')};
 await S.analyze();assert(S.snapshot().monitor.errorTypes['タイムアウト']>=1);
 clock=now+7000;
 globalThis.fetch=async()=>Response.json({...v,timestamp:clock,symbol:'USDJPY',marketState:'open'});
 await S.refreshFallback();await new Promise(r=>setImmediate(r));
 assert(!S.snapshot().analysis.ready);
 S.acceptStreamQuote({...v,time:clock});S.broadcastTick();
 assert.equal(S.snapshot().analysis.checks.length,12);assert.equal(S.snapshot().monitor.lastError,'');
 assert(!S.readBack().journal.length);clock=now;
});
await t.test('a real stream callback routes opt-in approach to just one mock and persists touches separately',async()=>{
 const v=q(160.836,160.861),a=at(v);
 setup(a,v,{pos:{side:'none'},journal:[]});
 const m={start:base,atr:.06,near:.01,support:[{low:160.76,high:160.78,sources:['15分EMA20']}],resistance:[]};
 const mock=S.injectZonePush(m);
 try{
  for(const bid of [160.821,160.785,160.768]){
   clock+=1000;S.acceptStreamQuote(q(bid,+(bid+.006).toFixed(3),clock));
  }
  assert.equal(mock.sent.length,1);const [endpoint,payload,ttl]=mock.sent[0];
  assert.equal(endpoint,'https://fcm.googleapis.com/on');assert.equal(payload.kind,'zone');
  assert.match(payload.body,/160.760〜160.780/);assert.equal(ttl,15);
  assert.equal(S.snapshot().zoneStudy.active,1);assert.equal(S.readBack().journal.length,0);
  assert.equal(S.snapshot().analysis.plan,null);await mock.flush();
  const saved=JSON.parse(await fs.readFile(join(dir,'zone-study-v1.json'),'utf8'));
  assert.equal(saved.active.length,1);assert.equal(saved.active[0].low,160.76);
 }finally{mock.reset();clock=now}
});
await t.test('unmet reward gate starts paper tracking only, distinct stream tick persists TP and restores it',async()=>{
 const dir2=await fs.mkdtemp(join(tmp,'paper-'));process.env.DATA_DIR=dir2;
 let live,after;
 try{
  live=await import(pathToFileURL(join(tmp,'local.mjs'))+'?paper');
  live.setup({a:next,q:q2,bars:f.bars});await live.evaluateCached();
  let snap=live.snapshot();assert.equal(snap.stats.total,0);
  assert.equal(snap.paper.selected.pending,1);assert.equal(snap.paper.aligned.pending,1);
  assert.equal(snap.analysis.ready,false);assert.equal(snap.analysis.plan,null);
  assert(!live.captures.some(x=>['buy','sell'].includes(x.kind)));
  const tp=snap.paper.selected.latest.takeProfit1;
  clock=now+1000;live.acceptStreamQuote(q(tp,tp+.01,clock));
  snap=live.snapshot();assert.equal(snap.paper.selected.wins,1);assert.equal(snap.stats.wins,0);
  assert.equal(live.readBack().journal.length,0);
  await live.flushWrites();
  const records=JSON.parse(await fs.readFile(join(dir2,'paper-trades-v1.json'),'utf8'));
  assert.equal(records.length,2);assert(records.every(x=>x.result==='勝ち'));
  after=await import(pathToFileURL(join(tmp,'local.mjs'))+'?after-paper');
  assert.equal(after.snapshot().paper.selected.wins,1);
  assert.equal(after.snapshot().stats.total,0);
 }finally{clock=now;process.env.DATA_DIR=dir;live?.close();after?.close()}
});
await t.test('gap recovery runs only for paper trades, persists a historical loss and logs aggregates only',async()=>{
 const folder=await fs.mkdtemp(join(tmp,'paper-gap-'));process.env.DATA_DIR=folder;
 const prior=globalThis.fetch;let live,after;
 try{
  clock=now;
  live=await import(pathToFileURL(join(tmp,'local.mjs'))+'?paper-gap');
  const stream={...q2,provider:'example'};
  live.setup({a:next,q:stream,bars:f.bars});
  await live.evaluateCached();
  const start=live.snapshot().paper.selected.latest;
  assert.equal(start.result,'監視中');
  const stop=q(start.stopLoss-.01,start.stopLoss,clock+48000);
  const resumed=q(start.takeProfit1,start.takeProfit1+.01,clock+65000);
  let calls=0;
  globalThis.fetch=async url=>{
   calls++;
   assert.match(url,/USDJPY\/history\?count=300$/);
   return Response.json([stream,stop,resumed].map(x=>({
    symbol:'USDJPY',source:'example',timestamp:x.time,bid:x.bid,ask:x.ask
   })));
  };
  clock=resumed.time;
  live.acceptStreamQuote({...resumed,provider:'example'});
  assert.equal(live.snapshot().paper.selected.latest.reviewing,'配信履歴を照合中');
  await new Promise(r=>setImmediate(r));await live.flushWrites();
  const d=live.simulationResults();assert.equal(calls,1);assert.equal(d.selected.losses,1);
  assert.equal(d.aligned.verifiedGaps,1);assert.equal(d.continuity.verified,2);
  assert.equal(live.readBack().journal.length,0);assert.equal(live.snapshot().stats.total,0);
  assert.deepEqual(live.captures,[]);assert.equal(live.snapshot().analysis.plan,null);
  live.reportSimulations();
  const line=msg.findLast(x=>x.startsWith('Simulation results:'));
  assert.deepEqual(JSON.parse(line.slice(line.indexOf('{'))),d);
  assert.doesNotMatch(line,/entry|bid|ask|stopLoss|takeProfit|password|position|subscription|provider|price|token/i);
  after=await import(pathToFileURL(join(tmp,'local.mjs'))+'?paper-gap-restore');
  const restored=after.snapshot().paper.aligned;
  assert.equal(restored.losses,1);assert.equal(restored.latest.exitPrice,stop.bid);
  assert.equal(restored.latest.verifiedGaps,1);
 }finally{clock=now;globalThis.fetch=prior;process.env.DATA_DIR=dir;live?.close();after?.close()}
});
await t.test('live score opens an independent sell, stores both outcomes and reloads the history safely',async()=>{
 const folder=await fs.mkdtemp(join(tmp,'reverse-'));process.env.DATA_DIR=folder;
 let live,restored;
 try{
  clock=now;
  live=await import(pathToFileURL(join(tmp,'local.mjs'))+'?rs');
  const bars=Object.fromEntries(Object.entries(TF).map(([tf,dt])=>[tf,Array.from({length:105},(_,i)=>{
   const c=159+i*.01;return {time:base-dt*(105-i),open:c-.01,high:c+.008,low:c-.015,close:c};
  })]));
  Object.assign(bars['5m'].at(-1),{close:159.98,low:159.975});
  const qt=q(159.977,159.983,clock);
  live.setup({a:next,q:qt,bars});await live.evaluateCached();
  const d=live.snapshot(),rs=d.reversal;
  assert.equal(rs.current.sell.score,79);assert.equal(rs.latest.side,'sell');
  assert.equal(rs.forecasts.pending,1);assert.equal(rs.paper.pending,1);
  assert.equal(d.analysis.plan,null);assert.equal(d.stats.total,0);
  assert(!live.captures.some(x=>['buy','sell'].includes(x.kind)));
  const tp=rs.paper.latest.takeProfit1;clock+=1500;
  live.acceptStreamQuote(q(tp-.006,tp,clock));await live.flushWrites();
  const file=join(folder,'reversal-scores-v1.json'),saved=JSON.parse(await fs.readFile(file,'utf8'));
  assert.equal(saved.rows[0].trade.result,'勝ち');assert.equal(saved.rows[0].forecast,'確認中');
  assert.equal(live.snapshot().stats.wins,0);assert.equal(saved.recent.length,1);
  restored=await import(pathToFileURL(join(tmp,'local.mjs'))+'?rs2');
  const r=restored.snapshot().reversal;
  assert.equal(r.forecasts.excluded,1);assert.equal(r.paper.wins,1);assert.equal(r.current,null);
  await restored.flushWrites();assert.equal(JSON.parse(await fs.readFile(file,'utf8')).rows[0].forecast,'集計外');
 }finally{clock=now;process.env.DATA_DIR=dir;live?.close();restored?.close()}
});
for(const side of ['buy','sell'])await t.test(side+' watch persists independently, preserves prior journal totals and never adds an order',async()=>{
 const up=side==='buy',other=up?'sell':'buy',sign=up?-1:1,store=side+'Windows';
 const folder=await fs.mkdtemp(join(tmp,'stages-'));process.env.DATA_DIR=folder;
 let live,restored;
 try{
  clock=now;
  live=await import(pathToFileURL(join(tmp,'local.mjs'))+'?stages-'+side);
  const bars=Object.fromEntries(Object.entries(TF).map(([tf,dt])=>[tf,Array.from({length:105},(_,i)=>{
   const c=160+sign*i*.0005;return {time:base-dt*(105-i),open:c-sign*.0005,high:c+(up?.015:.008),low:c-(up?.008:.015),close:c};
  })]));
  const b=bars['5m'],c=b.at(-1).close,prior={...row,version:up?'6.4.0':'6.3.2',result:'勝ち',pips:2};
  live.setup({a:next,q:q(c-.003,c+.003,clock),bars,journal:[prior]});
  await live.evaluateCached();
  clock+=TF['5m'];const close=c-sign*.04;
  b.push({time:base,open:c,high:c+(up?.045:.008),low:c-(up?.008:.045),close});
  live.setup({a:next,q:q(close-.003,close+.003,clock),bars});
  await live.evaluateCached();await live.flushWrites();
  const d=live.snapshot();
  const watch=d.reversal.current[side+'Watch'],stats=d.reversal[side+'Stages'];
  assert.equal(watch.level,3);assert.equal(watch.window.redAt,watch.window.t);
  assert.equal(stats.red.pending,1);assert.equal(stats.initialRed.pending,1);assert.equal(stats.laterRed.pending,0);
  assert.equal(d.reversal.current[other+'Watch'].level,0);assert.equal(d.reversal[other+'Stages'].yellow.pending,0);
  assert.equal(d.analysis.plan,null);assert.equal(d.stats.wins,1);assert.equal(d.legacyStats.total,0);
  // Same two advisory alerts as v6.3.2. The new red stage must not add a third.
  assert.deepEqual(live.captures.map(x=>[x.kind,x.title]),[
   ['reversal','反転警戒'],['reversal','FX TRADE ASSIST '+(up?'上昇':'下降')+'反転警戒強化']
  ]);
  const file=join(folder,'reversal-scores-v1.json');
  assert.equal(JSON.parse(await fs.readFile(file,'utf8'))[store][0].red.t,clock);
  restored=await import(pathToFileURL(join(tmp,'local.mjs'))+'?stages2-'+side);
  const saved=restored.snapshot().reversal[side+'Stages'];
  assert.equal(saved.red.excluded,1);assert.equal(saved.initialRed.excluded,1);assert.equal(saved.yellow.closed,0);
  await restored.flushWrites();assert.equal(JSON.parse(await fs.readFile(file,'utf8'))[store][0].forecast,'集計外');
 }finally{clock=now;process.env.DATA_DIR=dir;live?.close();restored?.close()}
});
await t.test('matched rollover on a live stream starts paper scoring while strict judgment, notices and journal stay disabled',async()=>{
 const folder=await fs.mkdtemp(join(tmp,'rollover-'));process.env.DATA_DIR=folder;
 const prior=globalThis.fetch;
 let live;
 try{
  clock=now;
  const roll=base-3*TF['1h'];
  const raw=Object.fromEntries(Object.entries(f.bars).map(([k,b])=>[k,b.map(x=>({...x,openTime:x.time,tickVolume:8,isOpen:false}))]));
  raw['5m']=raw['5m'].filter(r=>r.time!==roll&&r.time!==roll+TF['5m']);
  const child=raw['5m'].find(r=>r.time===roll+2*TF['5m']),parent=raw['15m'].find(r=>r.time===roll);
  for(const k of ['open','high','low','close'])parent[k]=child[k];
  let calls=0;
  globalThis.fetch=async url=>{
   calls++;
   const k=new URL(url).searchParams.get('interval');
   return Response.json(k?{bars:raw[k]}:{...f.quote,symbol:'USDJPY',timestamp:clock,marketState:'open'});
  };
  live=await import(pathToFileURL(join(tmp,'local.mjs'))+'?rollover');
  live.setup({a:A,q:f.quote,bars:null});await live.analyze();
  let d=live.snapshot();
  assert.equal(calls,4);assert.equal(d.reversal.paperOnly,true);
  assert.equal(d.reversal.current.t,clock);assert.equal(d.paper.aligned.pending,1);
  assert.equal(d.analysis.ready,false);assert(!d.analysis.plan);assert.equal(d.monitor.freshAnalysis,false);
  assert.equal(d.stats.total,0);assert.deepEqual(live.captures,[]);
  await live.flushWrites();
  const file=join(folder,'reversal-scores-v1.json');
  assert.equal(JSON.parse(await fs.readFile(file)).recent.length,1);
  clock+=6000;assert.equal(live.snapshot().reversal.current,null);
  clock=now+60000;parent.tickVolume++;
  live.setup({a:A,q:{...f.quote,time:clock},bars:null});await live.analyze();await live.evaluateCached();
  d=live.snapshot();assert.equal(d.reversal.current,null);assert(!d.reversal.paperOnly);
  assert(!d.analysis.ready);assert.deepEqual(live.captures,[]);
  await live.flushWrites();assert.equal(JSON.parse(await fs.readFile(file)).recent.length,1);
 }finally{clock=now;globalThis.fetch=prior;process.env.DATA_DIR=dir;live?.close()}
});
await t.test('strict journal keeps v6.1.0 results and new ticks with a delayed source clock settle correctly',async()=>{
 const dir2=await fs.mkdtemp(join(tmp,'strict-'));process.env.DATA_DIR=dir2;
 let live;
 try{
  await fs.writeFile(join(dir2,'signal-journal.json'),JSON.stringify([{version:'6.1.0',result:'負け',pips:-2.1}]));
  live=await import(pathToFileURL(join(tmp,'local.mjs'))+'?strict');
  clock=now+900;
  live.setup({a:first,q:q1,bars:f.bars});await live.evaluateCached();
  let snap=live.snapshot();assert.equal(snap.stats.losses,1);assert.equal(snap.stats.pending,1);
  assert.equal(snap.analysis.ready,true);
  const tp=live.readBack().journal[0].takeProfit1;
  clock+=200;live.acceptStreamQuote(q(tp,tp+.008,now+300));
  snap=live.snapshot();assert.equal(snap.stats.wins,1);assert.equal(snap.stats.winRate,50);
  await live.flushWrites();
  const journal=JSON.parse(await fs.readFile(join(dir2,'signal-journal.json'),'utf8'));
  assert.equal(journal[0].result,'勝ち');assert.equal(journal[0].exitPrice,tp);
 }finally{clock=now;process.env.DATA_DIR=dir;live?.close()}
});
await t.test('cold restart retains recent releases missing from upcoming events',async()=>{
 const e={id:'release',time:now-240000};
 globalThis.fetch=async()=>Response.json({events:[]});
 setup(first,q1,{events:[e],pos:{side:'none'}});await S.refreshCalendar();assert.equal(S.currentEvent().level,'high');
 const copy=await import(pathToFileURL(join(tmp,'local.mjs'))+'?restart');
 try{await copy.refreshCalendar();assert.equal(copy.currentEvent().level,'high')}finally{copy.close()}
 globalThis.fetch=async()=>new Response('<rss><channel><item><title>incomplete');await S.refreshNews();assert.equal(S.newsState().known,false);
});
}finally{Date.now=trueNow;console.error=err;console.warn=warn;console.info=log;globalThis.fetch=offlineFetch;if(S)S.close();await fs.rm(tmp,{recursive:true,force:true})}
});

const {addComparison,compareRules,remainingLevels,replayRules}=await mod('comparison.js');
test('both sides of comparison are isolated from live thresholds, alerts and the plan',()=>{
 const before=structuredClone({a:A,f});
 const b=compareRules(A,f.bars,DEFAULTS);
 assert(b.strict&&b.lower&&b.two&&b.levels&&b.both);
 assert.deepEqual({a:A,f},before);
 const s={...DEFAULTS,minTarget:90,maxTarget:100};
 const blocked=analyzeMarket({...f,settings:s});
 assert(!blocked.ready);assert.equal(blocked.plan,null);
 const comp=compareRules(blocked,f.bars,s);
 assert(!comp.strict);assert(comp.lower);
 const inverse=p=>320-p;
 const mirrored=Object.fromEntries(Object.entries(f.bars).map(([tf,bars])=>[tf,bars.map(x=>({...x,high:inverse(x.low),low:inverse(x.high),open:inverse(x.open),close:inverse(x.close)}))]));
 const sell=analyzeMarket({...f,bars:mirrored,quote:q(inverse(f.quote.ask),inverse(f.quote.bid))});
 assert.equal(sell.direction,'sell');assert(sell.ready);
 const d={};
 for(const a of [A,A,sell,sell])addComparison(d,a,a===A?f.bars:mirrored,DEFAULTS);
 assert.equal(d.valid,4);assert.equal(d.counts.strict,2);assert.equal(d.counts.both,2);
 assert.equal(s.minTarget,90);assert.equal(DEFAULTS.minTarget,30);
});
test('no proposal bypasses spread, score, risk, trigger, reversal, news or stale data; H1 cannot oppose',()=>{
 for(const id of ['data','risk','score','event','news','spread','location','trigger','ema','reversal']){
  const a=structuredClone(A);a.ready=false;checks(a,id).pass=false;
  assert(Object.values(compareRules(a,f.bars,DEFAULTS)).every(x=>!x),id);
 }
 const wrong=structuredClone(A);wrong.ready=false;checks(wrong,'trend').pass=false;
 wrong.trend['1h'].direction='sell';
 assert(Object.values(compareRules(wrong,f.bars,DEFAULTS)).every(x=>!x));
 wrong.trend['1h'].direction='neutral';
 const variants=compareRules(wrong,f.bars,DEFAULTS);assert(variants.two);assert(!variants.lower);
 const far=at(q(160.836,160.861));assert(!far.previewPlan.checks.rr);
 assert(!compareRules(far,f.bars,DEFAULTS).lower);
});
test('only a confirmed close removes an old pivot in the comparison',()=>{
 const bars=[2,3,6,3,2,3,6.2].map((high,i)=>({time:i,high,low:1,close:high-.5}));
 assert.deepEqual(remainingLevels(bars,5,1).resistances,[6]);
 bars.at(-1).close=6.1;
 assert.deepEqual(remainingLevels(bars,5,1).resistances,[]);
 const flip=bars.map(x=>({...x,high:10-x.low,low:10-x.high,close:10-x.close}));
 assert.deepEqual(remainingLevels(flip,5,1).supports,[]);
 flip.at(-1).close=4;
 assert.deepEqual(remainingLevels(flip,5,1).supports,[4]);
});
test('replay excludes future bars, stale/future/missing quotes and incomplete histories; deduplicates 15m',async()=>{
 const raw=Object.fromEntries(Object.entries(f.bars).map(([tf,b])=>[tf,b.map(x=>({...x,openTime:x.time}))]));
 const row=(t,ts=t)=>({t,q:[f.quote.mid,ts,'test',f.quote.bid,f.quote.ask]});
 const input=[row(now),row(now+30000),row(now+60000,now),row(now+90000,now+90001),{t:now+120000,q:null}];
 const report=await replayRules(raw,input,DEFAULTS);
 assert.equal(report.valid,2);assert.equal(report.skipQuote,3);assert.equal(report.counts.strict,1);
 assert(!('last'in report));assert(!('plan'in report));
 raw['5m'].push({openTime:base,open:1,high:500,low:1,close:1});
 assert.deepEqual(await replayRules(raw,input,DEFAULTS),report);
 raw['5m'].splice(-4,1);
 const blocked=await replayRules(raw,input,DEFAULTS);assert.equal(blocked.valid,0);assert.equal(blocked.skipBars,2);
});

test('cold startup replays saved observations with only the usual quote and candle requests and does not create orders',async()=>{
 const tmp=await fs.mkdtemp(join(tmpdir(),'fx-replay-')),dir=join(tmp,'isolated');
 const oldNow=Date.now,priorFetch=globalThis.fetch,info=console.info,original={...process.env};
 let S;
 try{
  await fs.mkdir(dir);
  for(const file of ['engine.js','reversal-score.js','sell-stages.js','paper-trades.js','paper-continuity.js','turn-review.js','market-watch.js','chappy.js','diagnostics.js','quote-flow.js','lead-study.js','comparison.js','session-gaps.js','package.json'])await fs.copyFile(join(root,file),join(tmp,file));
  await fs.symlink(await fs.realpath(join(root,'node_modules')),join(tmp,'node_modules'),'junction');
  Object.assign(process.env,{FX_OFFLINE_TEST:'1',DATA_DIR:dir,VAPID_PRIVATE_KEY:'',VAPID_PUBLIC_KEY:'',PORT:'0',APP_PASSWORD:'offline-compare-fixture'});
  const src=await fs.readFile(join(root,'server.js'),'utf8');
  await fs.writeFile(join(tmp,'local.mjs'),src.slice(0,src.indexOf('server.listen(PORT'))+'export {snapshot,analyze,server,tickPublisher,journal};');
  const saved=JSON.stringify({slot:Math.floor(now/30000),t:now,q:[[f.quote.mid,now,'test',f.quote.bid,f.quote.ask],...Array(9).fill(null)]})+'\n';
  await fs.writeFile(join(dir,'lead-study-v1.jsonl'),saved);
  const calls=[],logged=[];Date.now=()=>now+1500;console.info=(...x)=>logged.push(x);
  globalThis.fetch=async url=>{
   calls.push(url);
   const u=new URL(url),tf=u.searchParams.get('interval');
   if(!tf)return Response.json({...f.quote,marketState:'open',timestamp:now,symbol:'USDJPY'});
   return Response.json({bars:f.bars[tf].map(x=>({...x,openTime:x.time})).reverse()});
  };
  S=await import(pathToFileURL(join(tmp,'local.mjs')));
  await S.analyze();await new Promise(r=>setImmediate(r));
  assert.equal(calls.length,4);assert.equal(logged.filter(x=>x[0]==='Rule replay:').length,1);
  const d=S.snapshot();assert.equal(d.monitor.ruleReplay.counts.strict,1);assert.equal(d.leadStudy.samples,1);
  assert.equal(d.analysis.ready,false);assert.deepEqual(S.journal,[]);assert.equal(d.settings.minTarget,30);
  assert.equal(await fs.readFile(join(dir,'lead-study-v1.jsonl'),'utf8'),saved);
 }finally{
  if(S){S.tickPublisher.cancel();S.server.close()}
  Date.now=oldNow;console.info=info;globalThis.fetch=priorFetch;
  for(const k of Object.keys(process.env))if(!Object.hasOwn(original,k))delete process.env[k];
  Object.assign(process.env,original);
  await fs.rm(tmp,{recursive:true,force:true});
 }
});

const {DirectionReview}=await mod('comparison.js');
test('15-minute data separate agreement from stricter directions, without mutating the candidate',()=>{
 const a=structuredClone(A);a.ready=false;a.plan=null;
 for(const key of ['trigger','location','reward'])checks(a,key).pass=false;
 const saved=structuredClone(a),s=new DirectionReview();
 s.capture(a,now);s.capture(a,now+1000);assert.equal(s.rows.length,2);
 assert.deepEqual(a,saved);
 const due=now+900000;
 const atTime=(time,change)=>({time,mid:a.quote.mid+change});
 s.advance(atTime(due-1,.08),due);
 assert.equal(s.summary().aligned.pending,1);
 const restored=new DirectionReview(JSON.parse(JSON.stringify(s.rows)));
 restored.advance(atTime(due,.02),due+1);restored.advance(atTime(due+10,-.1),due+10);
 for(const x of [restored.summary().aligned,restored.summary().selected]){
  assert.equal(x.n,1);assert.equal(x.same,1);assert.equal(x.latest.pips,2);assert.equal(x.pending,0)
 }
 assert(!new DirectionReview(restored.rows).error);
});
test('no synthetic wins on missing end quotes and no selected sample during event risk',()=>{
 const a=structuredClone(A);checks(a,'event').pass=false;
 const s=new DirectionReview();s.capture(a,now);assert.equal(s.rows.length,1);
 assert.equal(s.summary().selected.pending,0);
 s.advance({time:now+901000,mid:a.quote.mid+.06},now+910000);assert.equal(s.summary().aligned.pending,1);
 s.advance(null,now+960001);assert.equal(s.summary().aligned.missed,1);assert.equal(s.summary().aligned.n,0);
 for(const key of ['trend','spread','data']){
  const b=structuredClone(a),r=new DirectionReview();checks(b,key).pass=false;r.capture(b,now);assert.equal(r.rows.length,0);
 }
 assert.equal(new DirectionReview([null]).error,true);
});
test('downside forecast signs, neutral count and adverse movement are scored consistently',()=>{
 for(const [dy,status] of [[-.02,'same'],[.019,'flat'],[.02,'opposite']]){
  const s=new DirectionReview(),a={...A,bias:'sell'};s.capture(a,now);
  s.advance({time:now+905000,mid:a.quote.mid+dy},now+905000);
  const x=s.summary().selected;assert.equal(x[status],1);assert.equal(x.n,1);
 }
});
test('a saved 15m outcome uses only quotes at or after its deadline, even if newer OHLC is unavailable',async()=>{
 const raw=Object.fromEntries(Object.entries(f.bars).map(([tf,b])=>[tf,b.map(x=>({...x,openTime:x.time}))]));
 const row=(ms,move)=>({t:now+ms,q:[f.quote.mid+move,now+ms,'fixture',f.quote.bid+move,f.quote.ask+move]});
 const replay=await replayRules(raw,[row(0,0),row(899000,.1),row(902000,-.04),row(932000,.07)],DEFAULTS);
 assert.equal(replay.directionReview.aligned.n,1);assert.equal(replay.directionReview.selected.opposite,1);
 assert.equal(replay.directionReview.selected.latest.pips,-4);assert.equal(replay.counts.directionOnly,1);
});
