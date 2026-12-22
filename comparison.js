// Read-only rule comparison. This module cannot post orders, push alerts or add to the journal.
import {TF,atr,pivots,tradePlan,validQuote,cleanBars,barsCurrent,analyzeMarket,weekendClosed} from './engine.js';

export function remainingLevels(bars,mid,range){
 const buffer=Math.max(range*.08,.003),resistances=[],supports=[];
 for(const {type,i,value} of pivots(bars)){
  const high=type==='high';
  if(high?value<=mid:value>=mid)continue;
  // Only a later CLOSED candle through the level removes it. A wick does not.
  if(bars.slice(i+1).some(b=>high?b.close>value+buffer:b.close<value-buffer))continue;
  (high?resistances:supports).push(value);
 }
 return {resistances,supports};
}

function alternativePlan(a,bars,settings,aligned){
 const hourAtr=atr(bars['1h']);
 return tradePlan(a.bias,a.quote,a.atr,remainingLevels(bars['15m'],a.quote.mid,a.atr),{...settings,minTarget:10},{
  hourAtr,aligned,hourStructure:remainingLevels(bars['1h'],a.quote.mid,hourAtr)
 });
}
const reaches=(p,side,minimum)=>(p.tp1-p.entry)*(side==='buy'?1:-1)/.01+1e-6>=minimum;
export function compareRules(a,bars,settings,alternate=null){
 const result={strict:false,lower:false,two:false,wallsOnly:false,levels:false,both:false};
 const flags=Object.fromEntries((a.checks||[]).map(c=>[c.id,c.pass]));
 if(!flags.data||!['buy','sell'].includes(a.bias))return result;
 const important=['ema','score','reversal','event','news','spread','risk'];
 const safe=important.every(id=>flags[id]===true);
 const relaxed=flags.trend||a.trend['1h'].direction==='neutral'&&['5m','15m'].every(k=>a.trend[k].direction===a.bias);
 const reaction=safe&&flags.trigger&&flags.location;
 result.strict=!!a.ready;
 if(!reaction||!relaxed||!a.previewPlan)return result;
 // Keep the same 1.3 RR check, costs, sizing and hourly range eligibility.
 const same=a.previewPlan.checks.rr&&reaches(a.previewPlan,a.bias,10);
 result.lower=!!flags.trend&&same;
 result.two=same;
 const plan=alternate??alternativePlan(a,bars,settings,!!flags.trend);
 result.wallsOnly=!!flags.trend&&plan.checks.rr&&plan.checks.quantity&&reaches(plan,a.bias,settings.minTarget);
 result.levels=!!flags.trend&&plan.valid;
 result.both=plan.valid;
 return result;
}

export function addComparison(summary,a,bars,settings){
 if(!a?.barKey||!a.checks?.some(c=>c.id==='data'&&c.pass))return;
 const alternate=a.previewPlan?alternativePlan(a,bars,settings,a.checks.some(c=>c.id==='trend'&&c.pass)):null;
 const results=compareRules(a,bars,settings,alternate);
 const details=summary.counts??={strict:0,lower:0,two:0,wallsOnly:0,levels:0,both:0,directionOnly:0};
 const last=summary.last??={};
 summary.valid=(summary.valid||0)+1;
 summary.from??=a.updatedAt;summary.to=a.updatedAt;
 const passed=id=>a.checks.some(c=>c.id===id&&c.pass);
 if(passed('trend'))summary.aligned=(summary.aligned||0)+1;
 if(passed('trend')&&passed('score'))summary.withScore=(summary.withScore||0)+1;
 if(a.previewPlan){
  const causes=summary.caps??={};
  const key=a.previewPlan.bottleneck;causes[key]=(causes[key]||0)+1;
  if(a.previewPlan.checks.rr)summary.rr=(summary.rr||0)+1;
  if(a.previewPlan.checks.target)summary.target=(summary.target||0)+1;
  if(alternate.checks.rr)summary.rrWithoutOld=(summary.rrWithoutOld||0)+1;
  if(reaches(alternate,a.bias,10)&&alternate.checks.rr)summary.tenWithoutOldRR=(summary.tenWithoutOldRR||0)+1;
  if(reaches(a.previewPlan,a.bias,10))summary.targetTen=(summary.targetTen||0)+1;
  if(reaches(a.previewPlan,a.bias,10)&&a.previewPlan.checks.rr)summary.tenRR=(summary.tenRR||0)+1;
 }
 if(a.checks.every(c=>c.id==='reward'||c.pass))summary.exceptReward=(summary.exceptReward||0)+1;
 // Observational only: a direction in all three frames with the score and safety checks.
 results.directionOnly=a.checks.every(c=>['reward','location','trigger'].includes(c.id)||c.pass);
 for(const [name,pass] of Object.entries(results)){
  const key=name+'_'+a.bias;
  if(pass&&last[key]!==a.barKey){details[name]=(details[name]||0)+1;last[key]=a.barKey}
 }
}

// Pairs historical quotes with the last candles that had closed by the time
// of each observation. News and event states are unavailable in this sample.
// Deliberately never returns an analysis or a trade.
export async function replayRules(raw,rows,settings,closures=[]){
 const out={total:rows.length,valid:0,skipQuote:0,skipBars:0,skipAnalysis:0,aligned:0,rr:0,exceptReward:0};
 let slot=-1,bars=null,lastTime=0;
 for(const [i,{t,q}] of rows.entries()){
  if(i%16===0)await new Promise(resolve=>setImmediate(resolve));
  if(!q||t<=lastTime||!Number.isSafeInteger(t)||q[1]>t||Math.floor(q[1]/TF['5m'])!==Math.floor(t/TF['5m'])||weekendClosed(t)){
   out.skipQuote++;continue;
  }
  lastTime=t;
  const quote=validQuote({bid:q[3],ask:q[4],mid:q[0],timestamp:q[1]},t,{maxAge:5000});
  if(!quote){out.skipQuote++;continue}
  const k=Math.floor(t/TF['5m']);
  if(k!==slot){
   slot=k;
   try{bars=Object.fromEntries(Object.entries(TF).map(([tf,ms])=>[tf,cleanBars(raw[tf],ms,t,closures.filter(c=>c.last<=t))]))}
   catch{bars=null}
  }
  if(!bars||!barsCurrent(bars,t,0)){out.skipBars++;continue}
  try{
   const a=analyzeMarket({bars,quote,settings,now:t,event:{level:'none'},news:{known:true,score:0}});
   addComparison(out,a,bars,settings);
  }catch{out.skipAnalysis++}
 }
 delete out.last;
 return out;
}
