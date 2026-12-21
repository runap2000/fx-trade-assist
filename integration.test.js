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
for(const file of ['engine.js','market-watch.js','diagnostics.js','quote-flow.js','lead-study.js','package.json'])await fs.copyFile(join(root,file),join(tmp,file));
await fs.symlink(await fs.realpath(join(root,'node_modules')),join(tmp,'node_modules'),'junction');
Object.assign(process.env,{FX_OFFLINE_TEST:'1',DATA_DIR:dir,VAPID_PRIVATE_KEY:'',VAPID_PUBLIC_KEY:'',PORT:'0',APP_PASSWORD:'offline-local-fixture'});
let serverCode=await fs.readFile(join(root,'server.js'),'utf8');
const n=serverCode.indexOf('server.listen(PORT');assert(n>0);
serverCode=serverCode.slice(0,n).replace('async function push(kind,title,body,only=null){','async function push(kind,title,body,only=null){ captures.push({kind,title,body});')+`
export const captures=[];
export function setup(d){
state=d.a; quote=d.q; barCache=d.bars; barFetched=d.barFetched??Date.now(); market="open";feed="connected";lastStreamAt=restQuoteAt=Date.now();referenceQuote=d.ref??null;calendar={events:d.events||[],updatedAt:Date.now(),error:null};news={items:[],updatedAt:Date.now(),score:0,error:null};if(d.pos)position=d.pos;if(d.journal)journal=d.journal;
}
export function readBack(){return {journal,position,settings,state,metrics,forecasts}}
export function setForecasts(a){forecasts=a}
export function close(){tickPublisher.cancel();server.closeAllConnections();server.close()}
export {server,snapshot,snapshotReady,leadZones,acceptStreamQuote,evaluateCached,refreshCalendar,refreshNews,currentEvent,positionView,analyze,newsState,updateJournal};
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
