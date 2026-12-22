import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import path from 'node:path';
import {zoneOverlap} from './market-watch.js';

export const SYMBOLS=['USDJPY','EURUSD','GBPUSD','USDCHF','AUDUSD','NZDUSD','USDCAD','DXY','US500','XAUUSD'];
export const INTERVAL=30000,MAX_ROWS=40320,MAX_AGE=14*86400000;
export const URL='https://biquote.io/api/latest?'+new URLSearchParams(SYMBOLS.map(s=>['symbols',s]));
const HORIZONS={'30s':1,'1m':2,'5m':10,'15m':30};
const FX_SIGNS=[-1,-1,1,-1,-1,1];
const MODELS=['USD-exJPY',...SYMBOLS.slice(1,8),'US500+','US500-','XAUUSD+','XAUUSD-'];
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const validPrice=x=>finite(x)&&x>0;
const sign=(x,limit)=>Math.abs(x)+1e-10>=limit?Math.sign(x):0;
const day=t=>new Date(t+9*3600000).toISOString().slice(0,10);
function quote(raw,symbol,t){
 if(raw?.symbol!==symbol||raw.marketState!=='open'||raw.stale!==false||!finite(raw.quoteAgeSeconds)||raw.quoteAgeSeconds<0||raw.quoteAgeSeconds>10)return null;
 const {bid,ask,mid,source}=raw,ts=Date.parse(raw.timestamp);
 if(!validPrice(bid)||!validPrice(ask)||!validPrice(mid)||ask<bid||Math.abs(mid-(bid+ask)/2)>mid*1e-7||!finite(ts)||t-ts>10000||ts-t>2000)return null;
 if(ask-bid>(symbol==='USDJPY'?.03+1e-10:mid*.002)||typeof source!=='string'||!source||source.length>100)return null;
 return [mid,ts,source,bid,ask];
}
export function observation(raw,t){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('先行市場応答形式不正');
 return {slot:Math.floor(t/INTERVAL),t,q:SYMBOLS.map(s=>quote(raw[s],s,t))};
}
const validRow=r=>r&&Number.isSafeInteger(r.slot)&&Number.isSafeInteger(r.t)&&r.slot===Math.floor(r.t/INTERVAL)&&Array.isArray(r.q)&&r.q.length===SYMBOLS.length&&r.q.every(q=>q===null||Array.isArray(q)&&q.length===5&&validPrice(q[0])&&Number.isSafeInteger(q[1])&&typeof q[2]==='string'&&validPrice(q[3])&&validPrice(q[4]));
function consecutive(a,b,i){
 const x=a?.q[i],y=b?.q[i];
 return !!(x&&y&&b.slot===a.slot+1&&b.t-a.t>=20000&&b.t-a.t<=40000&&y[2]===x[2]&&y[1]>x[1]);
}
function models(a,b){
 // Do not use data from after the USD/JPY quote as input for its subsequent move.
 const synchronous=r=>i=>r.q[i]&&r.q[0]&&r.q[i][1]<=r.q[0][1]&&r.q[0][1]-r.q[i][1]<=2000;
 const move=i=>consecutive(a,b,i)&&synchronous(a)(i)&&synchronous(b)(i)?Math.log(b.q[i][0]/a.q[i][0])*10000:null;
 const fx=FX_SIGNS.map((s,i)=>{const x=move(i+1);return x===null?null:x*s});
 const dxy=move(7),us=move(8),gold=move(9);
 return Object.fromEntries(MODELS.map((s,i)=>[s,[fx.every(x=>x!==null)?fx.reduce((a,b)=>a+b,0)/6:null,...fx,dxy,us,us===null?null:-us,gold,gold===null?null:-gold][i]]));
}
const counts=()=>({eligible:0,actualMoved:0,predicted:0,directionN:0,directionHit:0,noMove:0,baselineN:0,baselineHit:0,matchedHit:0,actualReversal:0,reversalPredicted:0,reversalHit:0,reversalFalse:0});
// New optional per-row metadata. Old observations remain valid but are not
// counted as overlap observations. Classify only when the sampled USD/JPY is valid.
const validRange=z=>z===null||Array.isArray(z)&&z.length===2&&z.every(validPrice)&&z[0]<=z[1];
export function classifyZone(r){
 if(!Object.hasOwn(r,'z'))return 'legacy';
 if(!r.q[0]||!Array.isArray(r.z)||r.z.length!==2||!r.z.every(validRange))return 'unavailable';
 const [b,s]=r.z;
 if(!b&&!s)return 'none';
 if(!b||!s)return 'one';
 const overlap=zoneOverlap({buy:{low:b[0],high:b[1]},sell:{low:s[0],high:s[1]}});
 if(!overlap)return 'disjoint';
 return r.q[0][0]>=overlap.low&&r.q[0][0]<=overlap.high?'inside':'overlapOutside';
}
const zoneCounts=()=>({samples:0,unavailable:0,none:0,one:0,disjoint:0,overlapOutside:0,inside:0});
const zoneOutcome=()=>({n:0,up:0,down:0,flat:0,reversal:0,reversalN:0});
export class LeadStudy{
 constructor(dir){
  this.file=path.join(dir,'lead-study-v1.jsonl');this.rows=0;this.complete=0;this.valid=SYMBOLS.map(()=>0);this.first=null;this.last=null;this.lastSlot=-1;this.window=new Map();this.daily={};this.state='waiting';this.lastError=null;this.failures=0;this.busy=false;this.retry=0;this.bytes=0;
  this.sharedEMA=0;this.sourceKnown=0;this.errors=0;this.zoneStudy=zoneCounts();this.zoneDaily={};this.zoneResults=Object.fromEntries(Object.keys(HORIZONS).map(h=>[h,Object.fromEntries(['inside','overlapOutside','disjoint'].map(k=>[k,zoneOutcome()]))]));
  this.results=Object.fromEntries(Object.keys(HORIZONS).map(h=>[h,Object.fromEntries(MODELS.map(m=>[m,counts()]))]));
 }
 static async open(dir,onLoad=null){
  const s=new LeadStudy(dir);
  try{
   const stat=await fs.stat(s.file);s.bytes=stat.size;
   if(stat.size>40*1024*1024)throw Error('検証ファイルが上限を超過');
   const lines=createInterface({input:createReadStream(s.file,{encoding:'utf8'}),crlfDelay:Infinity});
   for await(const line of lines){
    if(!line.trim())continue;
    let row;try{row=JSON.parse(line)}catch{continue}
    if(validRow(row)&&row.slot>s.lastSlot&&s.rows<MAX_ROWS){s.ingest(row);onLoad?.(row)}
   }
   if(s.rows===0&&stat.size>0)throw Error('保存済み検証データを読み取れません');
  }catch(e){if(e.code!=='ENOENT'){s.state='storage-error';s.lastError='保存データの読み込み失敗';console.error('Lead study storage:',e.message)}}
  return s;
 }
 ingest(r){
  this.rows++;this.first??=r.t;this.last=r.t;this.lastSlot=r.slot;
  for(let i=0;i<SYMBOLS.length;i++)if(r.q[i])this.valid[i]++;
  const d=this.daily[day(r.t)]??={samples:0,usd:0,complete:0};d.samples++;if(r.q[0])d.usd++;
  if(r.q.every(Boolean)){this.complete++;d.complete++}
  const zoneClass=classifyZone(r);
  if(zoneClass!=='legacy'){const z=this.zoneDaily[day(r.t)]??=zoneCounts();for(const c of [this.zoneStudy,z]){c.samples++;c[zoneClass]++}}
  if(Array.isArray(r.zoneSource)&&r.zoneSource.length===2&&r.zoneSource.every(x=>typeof x==='string')&&['inside','overlapOutside','disjoint'].includes(zoneClass)){
   this.sourceKnown++;
   if(r.zoneSource[0]===r.zoneSource[1]&&r.zoneSource[0].includes('EMA'))this.sharedEMA++;
  }
  this.window.set(r.slot,r);for(const k of this.window.keys())if(k<r.slot-31)this.window.delete(k);
  if(!r.q[0])return;
  for(const [label,h] of Object.entries(HORIZONS)){
   const baseSlot=r.slot-h;
   const base=this.window.get(baseSlot),prev=this.window.get(baseSlot-1);
   if(!consecutive(prev,base,0))continue;
   // The first 30s of a new 5m bar can be waiting for the OHLC update.
   // The phase is fixed in advance, independent of price or outcome.
   const modelDue=baseSlot%h===0;
   const phase=base.zoneSchema===2&&h>=10?1:0;
   const zoneDue=baseSlot%h===phase&&base.zoneSchema===r.zoneSchema;
   if(!modelDue&&!zoneDue)continue;
   let intact=true;
   for(let k=baseSlot+1;k<=r.slot;k++)if(!consecutive(this.window.get(k-1),this.window.get(k),0)){intact=false;break}
   if(!intact)continue;
   const prior=sign(base.q[0][0]-prev.q[0][0],.01),actual=sign(r.q[0][0]-base.q[0][0],.01);
   const z=zoneDue&&this.zoneResults[label][classifyZone(base)];
   if(z){z.n++;z[actual>0?'up':actual<0?'down':'flat']++;if(prior){z.reversalN++;if(actual===-prior)z.reversal++}}
   if(!modelDue)continue;
   for(const [model,x] of Object.entries(models(prev,base))){
    if(x===null)continue;
    const c=this.results[label][model],pred=sign(x,.5);c.eligible++;
    if(actual)c.actualMoved++;
    if(prior&&actual===-prior)c.actualReversal++;
    if(!pred)continue;
    c.predicted++;
    if(actual){c.directionN++;if(pred===actual)c.directionHit++;if(prior){c.baselineN++;if(pred===actual)c.matchedHit++;if(prior===actual)c.baselineHit++}}else c.noMove++;
    if(prior&&pred===-prior){c.reversalPredicted++;if(actual===pred)c.reversalHit++;else c.reversalFalse++}
   }
  }
 }
 stopped(now){
  if(this.state==='storage-error')return true;
  if(this.bytesLimit||this.rows>=MAX_ROWS||this.bytes>=40*1024*1024||this.first!==null&&now-this.first>=MAX_AGE){this.state='complete';return true}
  return false;
 }
 async sample(getJSON,isOpen,now=Date.now,zoneAt){
  if(this.busy||this.stopped(now()))return false;
  if(!isOpen()){this.state='market-closed';return false}
  if(now()<this.retry)return false;
  this.busy=true;
  try{
   let row;const attempt=now();
   try{const raw=await getJSON(URL,4000);row=observation(raw,now());this.lastError=null;this.failures=0}
   catch(e){this.failures++;this.errors++;this.lastError='検証データ取得失敗';this.state='feed-error';this.retry=attempt+Math.min(300000,30000*2**Math.min(this.failures,4));if(this.failures===1)console.warn('Lead study feed:',e.message);return false}
   if(!isOpen()||this.stopped(row.t)||row.slot<=this.lastSlot)return false;
   // A metadata failure must not interrupt the existing market study.
   if(typeof zoneAt==='function'){row.zoneSchema=2;try{row.z=zoneAt(row)??null}catch{row.z=null}}
   const line='\n'+JSON.stringify(row)+'\n';
   if(this.bytes+Buffer.byteLength(line)>40*1024*1024){this.state='complete';this.bytesLimit=true;return false}
   try{await fs.appendFile(this.file,line,{encoding:'utf8',mode:0o600});this.bytes+=Buffer.byteLength(line)}
   catch(e){this.state='storage-error';this.lastError='検証データ保存失敗';console.error('Lead study storage:',e.message);return false}
   this.ingest(row);this.state=row.q[0]?'collecting':'waiting-quotes';
   if(this.rows%10===1||this.zoneStudy.samples===1)console.info('Lead study:',JSON.stringify(this.summary()));
   if(this.rows%120===0)console.info('Overlap study comparison:',JSON.stringify({samples:this.zoneStudy.samples,results:this.zoneResults}));
   if(this.rows%120===0)for(const [h,models] of Object.entries(this.results))console.info('Lead study comparison:',JSON.stringify({h,samples:this.rows,day:day(row.t),models}));
   return true;
  }finally{this.busy=false}
 }
 summary(){
  return {state:this.state,samples:this.rows,complete:this.complete,usd:this.valid[0],valid:this.valid.filter(x=>x>0).length,first:this.first,last:this.last,days:Object.keys(this.daily).length,sourceKnown:this.sourceKnown,sharedEMA:this.sharedEMA,errors:this.errors,bytes:this.bytes,lastError:this.lastError,zoneStudy:{...this.zoneStudy},zoneResults:this.zoneResults,basket:Object.fromEntries(Object.keys(HORIZONS).map(h=>{const {directionN,directionHit,reversalPredicted,reversalHit,reversalFalse}=this.results[h]['USD-exJPY'];return [h,{directionN,directionHit,reversalPredicted,reversalHit,reversalFalse}]}))};
 }
 report(){return {...this.summary(),symbols:SYMBOLS,validCounts:Object.fromEntries(SYMBOLS.map((s,i)=>[s,this.valid[i]])),daily:this.daily,zoneDaily:this.zoneDaily,models:MODELS,results:this.results,intervalMs:INTERVAL,maxRows:MAX_ROWS,maxDays:14}}
}
