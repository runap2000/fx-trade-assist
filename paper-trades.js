// Independent, server-side simulations. Nothing in this module can change an
// order plan, a real position, a strict journal entry or a notification.
import {VERSION,TF,round,settleTrade,stats} from './engine.js';
import {directionOnly} from './comparison.js';
import {excludePaper} from './paper-continuity.js';

export const groups=['selected','aligned'];
const open=r=>r?.result==='監視中';
const positive=x=>Number.isFinite(x)&&x>0;
const validTick=(q,t)=>q&&q.source!=='reference'&&positive(q.bid)&&positive(q.ask)&&q.ask>=q.bid&&
 Number.isSafeInteger(q.time)&&q.time>0&&q.time<=t&&t-q.time<=45000;
function validRecord(r){
 if(!r||!groups.includes(r.rule)||!['buy','sell'].includes(r.side)||!Number.isSafeInteger(r.entryTick)||
    !Number.isFinite(Date.parse(r.time))||typeof r.barKey!=='string'||!positive(r.entry)||
    !positive(r.takeProfit1)||!positive(r.stopLoss))return false;
 const sg=r.side==='buy'?1:-1;
 if(sg*(r.takeProfit1-r.entry)<=0||sg*(r.entry-r.stopLoss)<=0)return false;
 return open(r)||r.result==='判定保留'||(['勝ち','負け'].includes(r.result)&&Number.isFinite(r.pips)&&positive(r.exitPrice));
}
export function paperStats(items){
 const reasons={};
 let verifiedTrades=0,verifiedGaps=0;
 for(const r of items){
  if(Number.isSafeInteger(r.verifiedGaps)&&r.verifiedGaps>0){
   verifiedTrades++;verifiedGaps+=r.verifiedGaps;
  }
  if(r.result!=='判定保留')continue;
  const reason=r.resultReason||'';
  const label=/再起動/.test(reason)?'再起動':/休場/.test(reason)?'休場':
   /同一時刻|価格順序不明/.test(reason)?'同時到達':/24時間/.test(reason)?'24時間超':
   /45秒|価格監視の中断/.test(reason)?'価格の空白（旧版）':/3分超/.test(reason)?'3分超の空白':
   /取得できず/.test(reason)?'履歴取得失敗':/照合できず/.test(reason)?'履歴不一致':'その他';
  reasons[label]=(reasons[label]||0)+1;
 }
 return {...stats(items),reasons,verifiedTrades,verifiedGaps};
}

// Fix both prices at the first eligible observation. Use the same ATR
// multiples as the dashboard's defaults for an unpriced position.
export function paperLevels(a,t){
 if(!a?.checks?.some(c=>c.id==='trend'&&c.pass===true))return null;
 return simulationLevels(a,t,a.bias);
}

// Forecast simulations deliberately have their own direction and no alignment gate.
export function simulationLevels(a,t,side){
 const q=a?.quote;
 if(!validTick(q,t)||t-q.time>5000||!['buy','sell'].includes(side)||!positive(a.atr)||
    !a.barKey||!Number.isSafeInteger(Number(a.barKey))||q.time<Number(a.barKey)+TF['15m']||t>=Number(a.barKey)+2*TF['15m'])return null;
 const pass=id=>a.checks?.some(c=>c.id===id&&c.pass===true);
 if(!pass('data')||!pass('spread'))return null;
 const sg=side==='buy'?1:-1,entry=sg===1?q.ask:q.bid,exit=sg===1?q.bid:q.ask;
 const stopLoss=round(entry-sg*1.5*a.atr),takeProfit1=round(entry+sg*2*a.atr);
 if(!positive(stopLoss)||!positive(takeProfit1)||sg*(exit-stopLoss)<=0||sg*(takeProfit1-entry)<=0)return null;
 return {version:VERSION,side,entry,stopLoss,takeProfit1,atr:round(a.atr,6),barKey:String(a.barKey),
  entryTick:q.time,time:new Date(t).toISOString(),result:'監視中'};
}

export class PaperTrades{
 constructor(saved=[],now=Date.now()){
  this.error=!Array.isArray(saved)||!saved.every(validRecord);
  this.rows=this.error?[]:saved.slice(0,500);
  this.lastTick=0;
  this.changed=false;
  this.interrupt('再起動中の価格順序が不明',now);
 }
 capture(a,t){
  if(this.error)return;
  const levels=paperLevels(a,t);
  if(!levels||levels.entryTick<this.lastTick)return;
  for(const rule of directionOnly(a)?groups:['aligned']){
   // At most one open position per group. Don't re-enter on the same bar,
   // or on a quote used to settle the preceding position.
   const last=this.rows.find(r=>r.rule===rule);
   if(open(last)||last?.barKey===levels.barKey||last?.settledTick===levels.entryTick)continue;
   const row={...levels,rule};
   this.continuity?.track(row,a.quote);
   this.rows.unshift(row);this.changed=true;
  }
  if(this.changed){
   this.lastTick=levels.entryTick;
   while(this.rows.length>500)this.rows.splice(this.rows.findLastIndex(r=>!open(r)),1);
  }
 }
 advance(q,t){
  if(this.error||!validTick(q,t)||q.time<this.lastTick)return;
  for(const r of this.rows){
   if(!open(r)&&r.settledTick!==q.time)continue;
   if(this.continuity?this.continuity.advance(r,q,t,this.lastTick):settleTrade(r,q,this.lastTick,t))this.changed=true;
  }
  this.lastTick=q.time;
 }
 interrupt(reason,t){
  for(const r of this.rows)if(open(r)){
   excludePaper(r,reason,t);this.changed=true;
  }
 }
 expire(t){
  if(this.continuity){
   for(const r of this.rows)if(open(r)&&this.continuity.expire(r,t))this.changed=true;
   return;
  }
  if(this.lastTick&&t-this.lastTick>45000)this.interrupt('価格が45秒超途切れたため順序不明',t);
 }
 summary(){
  const out={error:this.error};
  for(const rule of groups){
   const items=this.rows.filter(r=>r.rule===rule);
   out[rule]={...paperStats(items),latest:items[0]??null};
  }
  return out;
 }
}
