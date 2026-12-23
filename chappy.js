// Read-only commentary. These ranges never enter the engine, position or journal.
import {TF,PIP,price,pivots,round} from './engine.js';
const MIN=60000,HORIZON=15*MIN,MAX_GAP=45000,END_GRACE=15000;
const sides=['support','resistance'];
const sign=side=>side==='support'?1:-1;
const overlap=(a,b)=>a.low<=b.high&&a.high>=b.low;
const nearEdge=(z,side)=>side==='support'?z.high:z.low;
const distance=(z,side,mid)=>(mid-nearEdge(z,side))*sign(side);
const frameName={'5m':'5分','15m':'15分','1h':'1時間'};

// Anchor on a closed M5 price. The bands stay fixed until the next close,
// including when the live mid moves through a band.
export function makeMap(bars,a,prior=null){
 const five=bars['5m'],last=five.at(-1),anchor=last.close,start=last.time+TF['5m'],atr=a.atr;
 if(!price(anchor)||!price(atr)||!Number.isSafeInteger(start))return null;
 const half=Math.max(.001,atr*.2),pool={support:[],resistance:[]};
 function add(value,label,side=value<anchor?'support':'resistance'){
  if(!price(value)||Math.abs(anchor-value)>4*atr)return;
  if(Math.abs(value-anchor)<1e-10&&label.includes('EMA'))return;
  const low=round(value-half),high=round(value+half);
  if(low<=0||low>=high||(side==='support'?anchor<low:anchor>high))return;
  pool[side].push({low,high,label,value});
 }
 for(const tf of ['15m','1h','5m']){
  const series=bars[tf],prefix=frameName[tf];
  for(const p of pivots(series)){
   const high=p.type==='high';
   if(Math.abs(anchor-p.value)>4*atr)continue;
   const broken=b=>high?b.close>p.value+half:b.close<p.value-half;
   if(series.slice(p.i+1).some(broken)||five.some(b=>b.time>=p.time+TF[tf]&&broken(b)))continue;
   add(p.value,prefix+(high?'足の戻り高値':'足の押し安値'),high?'resistance':'support');
  }
  if(tf!=='5m')for(const length of [20,50])add(a.trend[tf]['e'+length],prefix+'EMA'+length);
 }
 const view={start,anchor,priorClose:five.at(-2).close,atr:round(atr,6),near:round(Math.min(.02,Math.max(.005,half))),support:[],resistance:[]};
 for(const side of sides){
  for(const x of pool[side].sort((x,y)=>Math.abs(x.value-anchor)-Math.abs(y.value-anchor))){
   const merged=view[side].find(z=>overlap(z,x));
   if(merged){
    if(!merged.sources.includes(x.label)&&merged.sources.length<3)merged.sources.push(x.label);
   }else if(view[side].length<3)view[side].push({low:x.low,high:x.high,sources:[x.label]});
  }
 }
 for(const s of view.support)for(const r of view.resistance)if(overlap(s,r))s.mixed=r.mixed=true;
 // A close is compared only to a band that was known during that candle.
 if(prior&&prior.start===last.time){
  const events=[];
  for(const side of sides){
   const z=prior[side][0];if(!z||z.mixed)continue;
   const up=side==='support';
   const through=up?last.close<z.low:last.close>z.high;
   const touched=last.low<=z.high&&last.high>=z.low;
   const back=touched&&(up?last.close>z.high&&last.close>last.open:last.close<z.low&&last.close<last.open);
   if(through||back)events.push({side,low:z.low,high:z.high,kind:through?'broken':'back'});
  }
  view.events=events;
 }
 return view;
}

export function usableMap(map,t){
 return !!map&&t>=map.start&&t<map.start+TF['5m'];
}
export function eligibleForZoneAlert(a,event,news){
 return event?.level==='none'&&news?.known===true&&Number.isFinite(news.score)&&Math.abs(news.score)<1.5
  &&a?.regime!=='急変動'&&a?.checks?.some(c=>c.id==='data'&&c.pass);
}
const validRow=r=>r&&sides.includes(r.side)&&Number.isSafeInteger(r.time)&&price(r.mid)&&price(r.low)&&price(r.high)&&r.high>r.low&&Number.isFinite(r.threshold)&&r.threshold>0&&Number.isFinite(r.best)&&Number.isFinite(r.worst)&&r.low<=r.mid&&r.mid<=r.high&&typeof r.source==='string'&&[1,2,3].includes(r.rank);
const empty=()=>({version:1,rows:[],active:[],alertAt:{}});
const pips=(r,mid)=>round(sign(r.side)*(mid-r.mid)/PIP,2);
export class ZoneStudy {
 constructor(saved=null){
  this.data=empty();this.previous=null;this.changed=false;this.error='';
  if(saved==null)return;
  if(saved.version!==1||!Array.isArray(saved.rows)||!Array.isArray(saved.active)||!saved.rows.every(r=>validRow(r)&&(['hit','miss'].includes(r.status)?Number.isFinite(r.change):r.status==='excluded'))||
   !saved.active.every(r=>validRow(r)&&Number.isSafeInteger(r.last)&&r.last>=r.time)){
   this.error='検証の保存データを確認できません';return;
  }
  this.data={version:1,rows:saved.rows.slice(0,500),active:saved.active.slice(0,6),alertAt:{}};
  for(const side of sides)if(Number.isSafeInteger(saved.alertAt?.[side]))this.data.alertAt[side]=saved.alertAt[side];
  this.interrupt('再起動');
 }
 finish(r,status,change=null){
  const {last,...stored}=r;
  this.data.rows.unshift({...stored,status,change});
  this.data.rows.length=Math.min(500,this.data.rows.length);this.changed=true;
 }
 interrupt(reason='配信中断'){
  this.previous=null;
  for(const r of this.data.active){
   this.finish(r,'excluded');this.data.rows[0].reason=reason;
  }
  this.data.active=[];
 }
 expire(now){
  this.data.active=this.data.active.filter(r=>{
   if(now-r.last<=MAX_GAP&&now-r.time<=HORIZON+END_GRACE)return true;
   this.finish(r,'excluded');this.data.rows[0].reason='価格欠測';return false;
  });
  if(this.previous&&now-this.previous.t>MAX_GAP)this.previous=null;
 }
 // Feed only original, timely stream ticks. Pre-registration requires a prior tick
 // on the outside of the SAME zone, in the same direction, before a touch.
 observe(q,map,{notify=false}={}){
  const t=q.time,mid=q.mid;
  if(this.error||!price(mid)||!Number.isSafeInteger(t)||this.previous&&t<=this.previous.t)return null;
  this.expire(t);
  this.data.active=this.data.active.filter(r=>{
   if(t<=r.last)return true;
   r.last=t;const move=pips(r,mid);
   r.best=Math.max(r.best,move);r.worst=Math.min(r.worst,move);
   if(t-r.time<HORIZON)return true;
   this.finish(r,move>=r.threshold?'hit':'miss',move);return false;
  });
  const prev=this.previous;
  this.previous=usableMap(map,t)?{mid,t,map}:null;
  if(!prev||!this.previous||t-prev.t>MAX_GAP)return null;
  let message=null;
  for(const side of sides)for(const [rank,z] of map[side].entries()){
   if(z.mixed||!prev.map[side].some(p=>!p.mixed&&p.low===z.low&&p.high===z.high))continue;
   const before=distance(z,side,prev.mid),now=distance(z,side,mid);
   if(before<=0||now>map.near+1e-9||(mid<z.low&&side==='support')||(mid>z.high&&side==='resistance'))continue;
   if(notify&&!message&&t-prev.t<=5000&&before>map.near+1e-9&&t-(this.data.alertAt[side]||0)>=HORIZON){
    message={side,low:z.low,high:z.high,inside:now<=0};
    this.data.alertAt[side]=t;this.changed=true;
   }
   if(now>0)continue;
   // Avoid counting bounces inside a band and closely overlapping observations as new trials.
   if(this.data.active.some(r=>r.side===side)||this.data.rows.some(r=>r.side===side&&t-r.time<HORIZON))continue;
   this.data.active.push({time:t,last:t,side,rank:rank+1,mid,low:z.low,high:z.high,source:z.sources.join('・'),
    threshold:Math.max(.01,round(map.atr*.5/PIP,2)),best:0,worst:0});
   this.changed=true;
  }
  return message;
 }
 summary(){
  const rows=this.data.rows,done=rows.filter(r=>r.status==='hit'||r.status==='miss');
  return {n:done.length,hits:done.filter(r=>r.status==='hit').length,excluded:rows.length-done.length,
   active:this.data.active.length,latest:rows[0]||null,error:this.error};
 }
}
