// Keep the v6.4 module path for both directions.
// One independent tracker per target direction. The first signal sets the deadline for all colors.
import {TF,round} from './engine.js';

const minute=60000, horizon=TF['15m'];
const triggered=mask=>[3,5,6,7].includes(mask);
const validPoint=p=>Number.isSafeInteger(p?.t)&&p.t>0&&p.t<8.64e15-horizon&&
 triggered(p.mask)&&Number.isFinite(p.ratio)&&p.ratio>=0&&
 Number.isInteger(p.raw)&&p.raw>=0&&p.raw<=100&&Number.isSafeInteger(p.rawHeld)&&p.rawHeld>=-1;
function validWindows(rows){
 return Array.isArray(rows)&&rows.length<=500&&rows.every((r,i)=>{
  if(!validPoint(r)||(i&&rows[i-1].t-r.t<horizon)||
     !['確認中','的中','不成立','集計外'].includes(r.forecast)||(i&&r.forecast==='確認中'))return false;
  if(r.red!==undefined&&(!validPoint(r.red)||r.ratio>1||r.red.ratio>.5||
     r.red.t<r.t||r.red.t>=r.t+horizon))return false;
  if((r.ratio<=.5)!==(r.red?.t===r.t))return false;
  if(r.forecast==='的中')return Number.isSafeInteger(r.turnAt)&&r.turnAt%TF['5m']===0&&
   (r.red?.t??r.t)<r.turnAt&&r.turnAt<=r.t+horizon;
  return r.turnAt===undefined;
 });
}
function results(rows,red=false){
 let hits=0,misses=0,excluded=0,lead=0;
 for(const r of rows){
  if(r.forecast==='的中'){hits++;lead+=r.turnAt-(red?r.red.t:r.t)}
  if(r.forecast==='不成立')misses++;
  if(r.forecast==='集計外')excluded++;
 }
 const closed=hits+misses;
 return {hits,misses,closed,excluded,pending:rows.length-closed-excluded,
  rate:closed?round(hits*100/closed,1):null,lead:hits?round(lead/minute/hits,1):null};
}
export class ReversalStages{
 constructor(side,rows=[]){
  if(side!=='buy'&&side!=='sell')throw new TypeError('Invalid reversal side');
  this.side=side;
  this.error=!validWindows(rows);
  this.rows=this.error?[]:rows;
  this.on=false;
 }
 summary(){
  if(this.error)return {error:true};
  if(!this.stats){
   // Derive the split from saved timestamps so existing sell windows keep their history.
   const red=this.rows.filter(r=>r.red);
   this.stats={yellow:results(this.rows),orange:results(this.rows.filter(r=>r.ratio<=1)),
    red:results(red,true),initialRed:results(red.filter(r=>r.red.t===r.t),true),
    laterRed:results(red.filter(r=>r.red.t>r.t),true)};
  }
  return this.stats;
 }
 interrupt(reason){
  this.on=false;
  const r=this.rows[0];
  if(r?.forecast!=='確認中')return false;
  r.forecast='集計外';r.reason=reason;this.stats=null;
  return true;
 }
 observe(sample,bar,turn,atr5,trend){
  if(this.error)return null;
  const {t,eligible}=sample,signal=sample[this.side];
  let r=this.rows[0];
  // Resolve before any promotion. A confirmation candle cannot predict itself.
  if(r?.forecast==='確認中'){
   if(turn===this.side&&bar>r.t&&bar<=r.t+horizon){
    r.forecast='的中';r.turnAt=bar;this.stats=null;
   }else if(t>=r.t+horizon){
    r.forecast='不成立';this.stats=null;
   }
  }
  const gap=Math.abs(trend?.e20-trend?.e50),ratio=gap/atr5;
  if(!Number.isFinite(atr5)||atr5<=0||!Number.isFinite(ratio))return null;
  // Bits 3 and 5 of the original mask include the same ATR/buffer checks.
  const mask=(signal.persistent?1:0)|(signal.mask&8?2:0)|(signal.mask&32?4:0);
  const on=eligible===this.side&&triggered(mask);
  const point={t,mask,ratio,raw:signal.raw,rawHeld:signal.rawHeld};
  if(on&&!this.on&&(!r||t>=r.t+horizon)){
   r={...point,forecast:'確認中'};
   this.rows.unshift(r);if(this.rows.length>500)this.rows.pop();
   this.stats=null;
  }
  this.on=on;
  const pending=r?.forecast==='確認中';
  // The orange gate is frozen at the initial observation. Red may follow later.
  if(pending&&on&&r.ratio<=1&&!r.red&&ratio<=.5){
   r.red=point;this.stats=null;
  }
  // Show only conditions that still hold. The first red timestamp survives a fade.
  const level=!pending||!on?0:r.ratio>1||ratio>1?1:ratio>.5?2:3;
  return {mask,ratio,gap,atr5,on,level,window:pending?{t:r.t,deadline:r.t+horizon,ratio:r.ratio,redAt:r.red?.t}:null};
 }
}
