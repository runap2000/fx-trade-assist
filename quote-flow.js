// Price transport only. Never invent timestamps, prices or missing market data.
export const LIVE_MS=5000, DISPLAY_MS=45000, HEARTBEAT_MS=15000, REFERENCE_INTERVAL_MS=5000;
const usable=(q,now,maxAge)=>!!q&&Number.isFinite(q.time)&&q.time<=now+5000&&now-q.time<=maxAge;
export function displayQuote(stream,reference,market,now=Date.now()){
 if(market!=='open')return null;
 const s=usable(stream,now,DISPLAY_MS)?stream:null,r=usable(reference,now,DISPLAY_MS)?reference:null;
 const src=r&&(!s||r.time>s.time)?'reference':s?'stream':null;
 return src?{...(src==='stream'?s:r),source:src}:null;
}
export function liveReady(stream,reference,market,feed,lastStreamAt,now=Date.now()){
 return market==='open'&&feed==='connected'&&usable(stream,now,LIVE_MS)&&lastStreamAt>0&&now-lastStreamAt<=LIVE_MS&&(!reference||reference.time<=stream.time);
}
export function shouldFetchReference(stream,reference,market,feed,lastStreamAt,lastAttempt,retryAt,now=Date.now()){
 return market!=='closed'&&now>=retryAt&&now-lastAttempt>=REFERENCE_INTERVAL_MS&&!liveReady(stream,reference,market,feed,lastStreamAt,now);
}
export function shouldRecoverFeed(stream,reference,lastReceived,lastAttempt,now=Date.now()){
 const idle=now-Math.max(lastReceived,lastAttempt);
 // A newer verified reference suggests an interrupted subscription. Quiet prices alone
 // are not proof of failure, so use the longer threshold when there is no evidence.
 const ahead=usable(reference,now,DISPLAY_MS)&&(!stream||reference.time>stream.time);
 const sourceIdle=now-Math.max(lastAttempt,Math.min(lastReceived,stream?.time??lastAttempt));
 return idle>=60000||ahead&&(idle>=30000||sourceIdle>=30000);
}
export function createTrailingPublisher(send,{interval=1000,clock=Date.now,setTimer=setTimeout,clearTimer=clearTimeout}={}){
 let last=-Infinity,timer=null;
 function flush(){timer=null;last=clock();send()}
 return {schedule(){
  const wait=interval-(clock()-last);
  if(wait<=0){if(timer!==null)clearTimer(timer);flush()}
  else if(timer===null)timer=setTimer(flush,wait);
 },cancel(){if(timer!==null)clearTimer(timer);timer=null}};
}
