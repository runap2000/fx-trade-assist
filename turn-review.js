// Reconstruct warnings from information available at observation time. A
// candle that confirms a turn must never count as prior evidence for it.
import {TF,round} from './engine.js';
import {reversalWatch,marketWatch} from './market-watch.js';

const m5=TF['5m'],horizon=TF['15m'];
const sides=['buy','sell'];
export class TurnReview{
 constructor(){
  this.frames=[];this.history=[];this.known={};this.turns=[];this.warnings=[];this.last=0;
 }
 observe(a,bars,t,source='live'){
  const q=a?.quote;
  if(!q||!Number.isSafeInteger(t)||t<=this.last||q.time>t||t-q.time>5000||
     Math.floor(q.time/m5)!==Math.floor(t/m5)||!['data','spread'].every(id=>a.checks.some(c=>c.id===id&&c.pass)))return;
  const opts={maxSpread:q.spread};
  const w=a.earlyReversal??reversalWatch(bars,a.trend,q,opts);
  const view=a.marketWatch??marketWatch(bars,a.trend,a.structure,q,opts);
  const slot=Math.floor(t/m5)*m5;
  if(this.frames[0]?.slot!==slot){
   const directions=['5m','15m','1h'].map(k=>a.trend[k]?.direction||'neutral');
   this.frames.unshift({slot,t,directions,sell: a.rows.filter(r=>r.direction==='sell').map(r=>r.name)});
   this.frames.length=Math.min(this.frames.length,24);
  }
  // No inferred transitions across unobserved five-minute bars.
  if(this.last&&slot-Math.floor(this.last/m5)*m5>m5){this.history=[];this.known={}}
  this.last=t;
  this.history=this.history.filter(r=>r.t>=slot-horizon);
  for(const [key,side] of Object.entries({market:view.direction,'5m':a.trend['5m'].direction,'15m':a.trend['15m'].direction})){
   if(!sides.includes(side))continue;
   const prev=this.known[key];
   if(prev&&prev.side!==side&&prev.slot<slot&&slot-prev.slot<=TF['1h']){
    const before=this.history.filter(r=>r.t>=prev.start&&r.t<slot);
    const last=before.at(-1);
    const prior=before.filter(r=>r.warning?.side===side).map(r=>r.warning);
    const peak=prior.reduce((best,x)=>!best||x.reasons.length>best.reasons.length?x:best,null);
    this.turns.unshift({key,side,time:slot,neutralMinutes:(slot-prev.slot-m5)/60000,source,priorTime:last?.t??null,
     indicators:last?.[side]??null,first:prior[0]??null,peak});
    this.turns.length=Math.min(60,this.turns.length);
   }
   this.known[key]={side,slot,start:prev?.side===side?prev.start:slot};
  }
  const rec={t};
  for(const side of sides)rec[side]=a.rows.filter(r=>r.direction===side).map(r=>r.name);
  // Level 3 includes a 15m confirmation, which isn't a leading observation.
  if(w.level&&w.level<3){
   rec.warning={t,side:w.direction,reasons:[...w.reasons],source};
   if(!this.warnings.some(x=>x.slot===slot&&x.side===w.direction)){
    this.warnings.unshift({...rec.warning,slot,mid:q.mid});
    this.warnings.length=Math.min(this.warnings.length,100);
   }
  }
  this.history.push(rec);
 }
 advance(q,t){
  for(const x of this.warnings){
   const due=x.t+horizon;
   if(x.end||t<due||t>due+60000||q.time<due||q.time>t||t-q.time>5000)continue;
   x.end=q.time;x.change=round((q.mid-x.mid)*100,2);
  }
 }
 report(){
  return {last:this.last,turns:this.turns,warnings:this.warnings.map(({mid,...row})=>row)};
 }
}
