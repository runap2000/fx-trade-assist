// Bounded daily diagnostic samples, not trades, not independent observations.
export const jstDay=now=>new Date(now+9*3600000).toISOString().slice(0,10);
export function sampleDecision(days,analysis,now=Date.now()){
 const date=jstDay(now),slot=Math.floor(now/30000),old=days[date];
 if(old?.lastSlot===slot)return false;
 const d=old??{date,startedAt:now,samples:0,ready:0,unavailable:0,preparation:0,maxPassed:0,failures:{},firstFailures:{},lastSlot:-1};
 days[date]=d;d.lastSlot=slot;d.lastAt=now;d.samples++;
 sampleStrict(d,analysis,now);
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

// Keep sampled blockers separate from newly confirmed candidates between samples.
export function sampleStrict(d,a,t){
 const s=d.strict602??={since:t,valid:0,aligned:0,planned:0,target:0,rr:0,range:0,shock:0,reverse:0,breakout:0,onlyTarget:0,onlyOne:0};
 const ok=id=>a?.checks?.find(c=>c.id===id)?.pass;
 if(!ok('data'))return;
 s.valid++;
 if(ok('trend'))s.aligned++;
 if(a.regime==='レンジ')s.range++;
 if(a.regime==='急変動')s.shock++;
 if(a.reversal&&a.reversal!=='変化なし')s.reverse++;
 if(a.structure?.breakout?.includes('確定待ち'))s.breakout++;
 const failed=a.checks.filter(c=>!c.pass);
 if(failed.length===1)s.onlyOne++;
 const p=a.previewPlan?.checks;
 if(!p)return;
 s.planned++;
 if(!p.target)s.target++;
 if(!p.rr)s.rr++;
 if(failed.length===1&&failed[0].id==='reward'&&!p.target&&p.rr)s.onlyTarget++;
}

export function recordCandidate(days,a,now){
 const d=days[jstDay(now)];
 if(!d||!a?.ready||!a.barKey||!['buy','sell'].includes(a.direction))return false;
 const seen=d.candidates602??={buy:0,sell:0,last:{}};
 if(seen.last[a.direction]===a.barKey)return false;
 seen.last[a.direction]=a.barKey;seen[a.direction]++;
 return true;
}
