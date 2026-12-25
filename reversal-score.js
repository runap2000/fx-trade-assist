// Paper-only. Model inputs never depend on the order plan or on future bars.
import {TF,atr,round,settleTrade} from './engine.js';
import {ReversalStages} from './sell-stages.js';
import {reversalFlags} from './market-watch.js';
import {simulationLevels,paperStats} from './paper-trades.js';
import {excludePaper} from './paper-continuity.js';

const min=60000, m5=TF['5m'], horizon=TF['15m'], hour=TF['1h'];
const sides=['buy','sell'], opposite=s=>s==='buy'?'sell':'buy';
const start=(t,period)=>Math.floor(t/period)*period;
const sum=a=>a.reduce((x,y)=>x+y,0);
const limit=(x,n)=>Math.min(n,Math.max(-n,x));
export const threshold=70;
// Prior order from Sep–Oct 2026. Equal rounded mean leads share their ranks.
const ranks={buy:[4,6,2,5,1,3],sell:[3,6,2,4.5,1,4.5]};
const empty=()=>Array.from({length:8},()=>({n:0,hits:0,lead:0}));
const initial=()=>({schema:1,rows:[],recent:[],study:{buy:empty(),sell:empty()}});
const validCount=x=>Number.isSafeInteger(x)&&x>=0;
const fields=a=>Array.isArray(a)&&a.length===6&&a.every(x=>Number.isFinite(x)&&x>=0&&x<=100);
const status=['確認中','的中','不成立','集計外'];
const trading=t=>t?.result==='監視中';
function validStore(data){
 return data?.schema===1&&Array.isArray(data.recent)&&data.recent.length<=180&&
  data.recent.every(x=>validCount(x?.t)&&validCount(x.buy)&&validCount(x.sell))&&Array.isArray(data.rows)&&data.rows.length<=500&&
  sides.every(s=>Array.isArray(data.study?.[s])&&data.study[s].length===8&&data.study[s].every(x=>
    validCount(x?.n)&&validCount(x?.hits)&&x.hits<=x.n&&Number.isFinite(x.lead)&&x.lead>=0&&x.lead<=15*x.hits+.01))&&
  data.rows.every((r,i)=>{
   if(!sides.includes(r?.side)||!status.includes(r.forecast)||!validCount(r.t)||!r.t||r.t>=8.64e15||
      (i&&data.rows[i-1].t<=r.t)||!fields(r.weights)||!validCount(r.mask)||r.mask>63||
      !validCount(r.score)||r.score<threshold||r.score>100||!validCount(r.held)||
      !(r.delta===null||Number.isFinite(r.delta))||!Number.isFinite(r.mid)||r.mid<=0||
      (r.forecast==='的中'&&!(r.lead>0&&r.lead<=15)))return false;
   const t=r.trade,sg=r.side==='buy'?1:-1;
   return t===null||(t?.side===r.side&&validCount(t.entryTick)&&Number.isFinite(Date.parse(t.time))&&
    [t.entry,t.takeProfit1,t.stopLoss].every(v=>Number.isFinite(v)&&v>0)&&
    sg*(t.takeProfit1-t.entry)>0&&sg*(t.entry-t.stopLoss)>0&&
    (trading(t)||t.result==='判定保留'||(['勝ち','負け'].includes(t.result)&&Number.isFinite(t.pips))));
  })&&data.rows.filter(r=>trading(r.trade)).length<=1;
}

// Every activation is tested separately, including activations below 70.
// A hit earns 1/2 to 1 depending on lead. Misses earn zero. Compare each
// feature to its side's pooled baseline, shrinking small samples toward it.
export function fitWeights(side,study,rows){
 const n=sum(study.slice(0,6).map(x=>x.n)),value=x=>(x.hits+x.lead/15)/2;
 const baseline=n?sum(study.slice(0,6).map(value))/n:0;
 const skill=x=>x.n<30?0:(value(x)-baseline*x.n)/(x.n+30)/Math.max(.05,baseline);
 const done=rows.filter(r=>r.side===side&&['勝ち','負け'].includes(r.trade?.result));
 const wins=a=>a.filter(r=>r.trade.result==='勝ち').length;
 const baseWins=done.length?wins(done)/done.length:0;
 const factors=ranks[side].map((prior,i)=>{
  const selected=done.filter(r=>r.mask&(1<<i));
  const trade=selected.length<30?0:(wins(selected)-baseWins*selected.length)/(selected.length+30);
  return prior*(1+limit(.25*skill(study[i])+trade,.25));
 });
 const total=sum(factors);
 return {weights:factors.map(v=>100*v/total),boost:study.slice(6).map(x=>Math.round(limit(skill(x)*3,3)))};
}
export function scoreFlags(flags,model){
 return Math.round(sum(model.weights.map((w,i)=>flags[i]?w:0)));
}
function forecastStats(rows){
 const count=s=>rows.filter(r=>r.forecast===s).length;
 const hits=count('的中'),misses=count('不成立'),closed=hits+misses;
 return {hits,misses,pending:count('確認中'),excluded:count('集計外'),closed,
  rate:closed?round(hits*100/closed,1):null,lead:hits?round(sum(rows.map(r=>r.lead||0))/hits,1):null};
}
function validTick(q,t,maxAge){
 return q&&q.source!=='reference'&&q.bid>0&&Number.isFinite(q.bid)&&Number.isFinite(q.ask)&&q.ask>=q.bid&&
  Number.isSafeInteger(q.time)&&q.time>0&&q.time<=t&&t-q.time<=maxAge;
}
export class ReversalStudy{
 constructor(saved=initial(),now=Date.now()){
  this.error=!validStore(saved);this.data=this.error?initial():saved;
  this.stages={};
  for(const side of sides){
   const key=side+'Windows',tracker=new ReversalStages(side,this.data[key]);
   this.stages[side]=tracker;
   if(!tracker.error)this.data[key]=tracker.rows;
  }
  this.rows=this.data.rows;this.revision=0;this.changed=false;this.lastTick=0;
  this.lastMinute=start(this.data.recent[0]?.t||0,min);this.lastBar=0;this.sample=null;this.trials=[];this.history=[];
  this.anchor=null;this.active=null;this.cooldown={};this.latestTrade=this.rows.find(r=>r.trade)?.trade;
  this.interrupt('再起動中の観測なし',now);
 }
 touch(){this.changed=true;this.revision++}
 interrupt(reason,t){
  for(const s of sides)if(this.stages[s].interrupt(reason))this.touch();
  for(const r of this.rows){
   if(r.forecast==='確認中'){r.forecast='集計外';r.reason=reason;this.touch()}
   if(trading(r.trade)){excludePaper(r.trade,reason,t);this.touch()}
  }
  this.clearWindow();this.lastTick=0;
 }
 clearWindow(){
  this.trials=[];this.history=[];this.anchor=null;this.lastBar=0;this.active=null;this.sample=null;
 }
 advance(q,t){
  if(this.error||!validTick(q,t,45000)||q.time<this.lastTick)return;
  const row=this.latestTrade;
  if(row&&(this.continuity?this.continuity.advance(row,q,t,this.lastTick):settleTrade(row,q,this.lastTick,t)))this.touch();
  this.lastTick=q.time;
 }
 expire(t){
  if(this.continuity){
   if(this.continuity.expire(this.latestTrade,t))this.touch();
  }else if(trading(this.latestTrade)&&this.lastTick&&t-this.lastTick>45000){
   excludePaper(this.latestTrade,'価格が45秒超途切れたため順序不明',t);this.touch();
  }
  if(this.lastBar&&start(t,m5)>this.lastBar+m5)this.missing();
 }
 missing(){
  for(const s of sides)if(this.stages[s].interrupt('5分足の観測欠落'))this.touch();
  for(const r of this.rows)if(r.forecast==='確認中'){
   r.forecast='集計外';r.reason='5分足の観測欠落';this.touch();
  }
  this.clearWindow();
 }
 resolve(t,bar,turn){
  // Confirmation is stamped at the bar close, not when its data arrived.
  const outcome=r=>turn===r.side&&r.t<bar&&bar<=r.t+horizon?(bar-r.t)/min:t>=r.t+horizon?0:null;
  for(const r of this.rows)if(r.forecast==='確認中'){
   const lead=outcome(r);if(lead===null)continue;
   r.forecast=lead?'的中':'不成立';
   if(lead){r.lead=lead;r.turnAt=bar}
   this.touch();
  }
  this.trials=this.trials.filter(tr=>{
   const lead=outcome(tr);if(lead===null)return true;
   const x=this.data.study[tr.side][tr.i];
   x.n++;if(lead){x.hits++;x.lead+=lead}
   this.touch();return false;
  });
 }
 observe(a,bars,t){
  const q=a?.quote,minute=start(t,min),bar=start(t,m5),b=bars?.['5m'];
  if(this.error||!Number.isSafeInteger(t)||minute<=this.lastMinute||!validTick(q,t,5000)||q.time<this.lastTick||
     q.time<minute||!Number.isFinite(q.mid)||q.mid<=0||b?.at(-1)?.time!==bar-m5||
     !['data','spread'].every(id=>a.checks?.some(c=>c.id===id&&c.pass===true)))return;
  const dir=a.trend?.['5m']?.direction;
  if(![...sides,'neutral'].includes(dir))return;
  const flags=Object.fromEntries(sides.map(s=>[s,reversalFlags(b,q,s)]));
  if(!flags.buy||!flags.sell)return;
  this.record(a,t,bar,dir,flags,atr(b,14));
 }
 record(a,t,bar,dir,flags,atr5){
  const minute=start(t,min);
  if(this.lastBar&&bar-this.lastBar>m5)this.missing();
  if(minute-this.lastMinute>min)this.history=[];
  let turn=null;
  if(this.lastBar!==bar&&sides.includes(dir)){
   if(this.anchor&&this.anchor.side!==dir&&bar-this.anchor.bar<=hour)turn=dir;
   this.anchor={side:dir,bar};
  }
  this.lastBar=bar;this.lastMinute=minute;
  this.resolve(t,bar,turn);
  const eligible=this.anchor&&t-this.anchor.bar<hour?opposite(this.anchor.side):null;
  const previous=this.history.at(-1),before=this.history.find(x=>x.minute===minute-m5);
  const sample={minute,t,eligible,trend:dir};
  for(const s of sides){
   const model=fitWeights(s,this.data.study[s],this.rows),raw=scoreFlags(flags[s],model);
   const rawHeld=raw>=threshold?(previous?.[s].rawHeld??-1)+1:-1;
   const fast=!!before&&raw-before[s].raw>=20,persistent=rawHeld>=5;
   const adjustment=(fast?model.boost[0]:0)+(persistent?model.boost[1]:0);
   const score=raw===0?0:Math.min(100,Math.max(0,raw+adjustment));
   const held=score>=threshold&&previous?.[s].score>=threshold?previous[s].held+1:0;
   const mask=flags[s].reduce((m,yes,i)=>m|(Number(yes)<<i),0);
   sample[s]={score,held,mask,raw,rawHeld,fast,persistent,delta:before?score-before[s].score:null,
    weights:model.weights.map(w=>round(w,2)),adjustment:score-raw};
   if(eligible!==s)continue;
   [...flags[s],fast,persistent].forEach((on,i)=>{
    const k=s+i;
    if(on&&(this.sample?.eligible!==s||!this.active?.[i])&&t-(this.cooldown[k]??-Infinity)>=horizon){
     this.trials.push({i,side:s,t});this.cooldown[k]=t;
    }
   });
  }
  for(const s of sides)sample[s+'Watch']=this.stages[s].observe(sample,bar,turn,atr5,a.trend?.['5m']);
  const now=eligible?sample[eligible]:null;
  if(now?.score>=threshold&&!(this.sample?.eligible===eligible&&this.sample[eligible].score>=threshold)){
   const last=this.rows.find(r=>r.side===eligible);
   if((!last||t-last.t>=horizon)&&t>(this.rows[0]?.t??0))this.predict(a,eligible,now,t);
  }
  this.active=eligible?[...flags[eligible],now.fast,now.persistent]:null;
  this.history=this.history.filter(r=>r.minute>minute-m5);this.history.push(sample);this.sample=sample;
  this.data.recent.unshift({t,trend:dir,eligible,buy:sample.buy.score,sell:sample.sell.score,buyMask:sample.buy.mask,sellMask:sample.sell.mask});
  if(this.data.recent.length>180)this.data.recent.pop();
  this.touch();
 }
 predict(a,side,score,t){
  const last=this.latestTrade;
  const level=simulationLevels(a,t,side);
  const skipped=trading(last)?'先の反転取引を監視中':last&&last.barKey===a.barKey?'同一15分足で開始済み':
   last&&last.settledTick===a.quote.time?'直前の決済と同じ価格時刻':!level?'値幅・価格の条件外':null;
  const trade=skipped?null:{...level,rule:'reversal'};
  if(trade){this.continuity?.track(trade,a.quote);this.latestTrade=trade;this.lastTick=trade.entryTick}
  this.rows.unshift({t,side,...score,mid:a.quote.mid,forecast:'確認中',trade,skipped});
  if(this.rows.length>500)this.rows.pop();
  this.touch();
 }
 summary(t,live){
  const sample=this.sample;
  const current=live&&sample&&t>=sample.t&&t-sample.t<90000&&start(sample.t,m5)===start(t,m5)?sample:null;
  const trades=this.rows.filter(r=>r.trade).map(r=>r.trade);
  const bands=[70,80,90,100].map(min=>{
   const set=this.rows.filter(r=>r.score>=min&&r.score<min+10);
   const {hits,misses}=forecastStats(set);
   return {min,hits,misses};
  });
  return {error:this.error,revision:this.revision,threshold,current,
   buyStages:this.stages.buy.summary(),sellStages:this.stages.sell.summary(),
   bands,predictionOnly:this.rows.length-trades.length,
   forecasts:forecastStats(this.rows),buy:forecastStats(this.rows.filter(r=>r.side==='buy')),
   sell:forecastStats(this.rows.filter(r=>r.side==='sell')),
   latest:this.rows[0]??null,paper:{...paperStats(trades),latest:trades[0]??null}};
 }
}
