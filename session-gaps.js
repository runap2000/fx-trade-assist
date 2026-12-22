// Only a provider-confirmed shutdown with an unchanged last quote can explain
// a missing whole M5 interval. Network failures and silence never count.
const MIN=60000;
const ny=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const valid=s=>s&&[s.first,s.last,s.tick].every(Number.isSafeInteger)&&s.tick>0&&s.tick<=s.first&&s.first<=s.last&&s.last-s.first<=30*MIN&&s.first-s.tick<=15*MIN;
export function closureTracker(initial=[]){
 const history=Array.isArray(initial)?initial.filter(valid).slice(-12):[];
 let current=null;
 return {
  history,
  observe(raw,tick,now){
   if(raw?.marketState!=='closed'||raw.symbol!=='USDJPY'||!Number.isSafeInteger(tick)||tick<=0||tick>now||now-tick>45*MIN){current=null;return false}
   if(current&&current.tick===tick&&now>=current.last&&now-current.last<=65*1000&&now-current.first<=30*MIN){
    current.last=now;
    return true;
   }
   current=null;
   if(now-tick>15*MIN)return false;
   current={first:now,last:now,tick};
   history.push(current);
   if(history.length>12)history.shift();
   return true;
  },
  reset(){current=null}
 };
}
export function verifiedPause(history,from,to,interval){
 if(interval!==5*MIN||to-from<=interval||to-from>4*interval||from%interval!==0||to%interval!==0)return false;
 const start=from+interval;
 // Only the weekday rollover window is eligible, including US DST changes.
 const local=ny.format(start);
 if(!['17:00','17:05','17:10'].includes(local)||to-start>(15-Number(local.slice(-2)))*MIN)return false;
 return Array.isArray(history)&&history.some(s=>valid(s)&&s.last-s.first>=MIN&&s.tick<start&&s.first<=start+MIN&&s.last>=to);
}
