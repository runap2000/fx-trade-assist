// Bounded daily diagnostic samples, not trades, not independent observations.
export const jstDay=now=>new Date(now+9*3600000).toISOString().slice(0,10);
export function sampleDecision(days,analysis,now=Date.now()){
 const date=jstDay(now),slot=Math.floor(now/30000),old=days[date];
 if(old?.lastSlot===slot)return false;
 const d=old??{date,startedAt:now,samples:0,ready:0,unavailable:0,preparation:0,maxPassed:0,failures:{},firstFailures:{},lastSlot:-1};
 days[date]=d;d.lastSlot=slot;d.lastAt=now;d.samples++;
 const checks=Array.isArray(analysis?.checks)?analysis.checks:[];
 if(!checks.length){d.unavailable++;d.failures.data=(d.failures.data||0)+1;d.firstFailures.data=(d.firstFailures.data||0)+1}
 else {
  const failed=checks.filter(c=>!c.pass);d.maxPassed=Math.max(d.maxPassed,checks.length-failed.length);
  if(analysis.ready&&failed.length===0)d.ready++;
  else if(!failed.length){d.failures.data=(d.failures.data||0)+1;d.firstFailures.data=(d.firstFailures.data||0)+1}
  if(analysis.state==='watch')d.preparation++;
  for(const c of failed)d.failures[c.id]=(d.failures[c.id]||0)+1;
  if(failed.length)d.firstFailures[failed[0].id]=(d.firstFailures[failed[0].id]||0)+1;
 }
 for(const k of Object.keys(days).sort().slice(0,-7))delete days[k];
 return true;
}
