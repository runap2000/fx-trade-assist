import test from 'node:test';
import assert from 'node:assert/strict';
import {PaperTrades,paperLevels} from './paper-trades.js';
import {TurnReview} from './turn-review.js';
import {settleTrade,stats} from './engine.js';

const base=Date.UTC(2026,11,22,1),now=base+2000;
const q=(time,bid,ask=+(bid+.01).toFixed(3))=>({bid,ask,time,mid:(bid+ask)/2,spread:ask-bid});
const analysis=(side='buy',failed=['reward','trigger','location'],time=now)=>({
 bias:side,ready:false,plan:null,atr:.04,quote:q(time,160),barKey:String(Math.floor(time/900000)*900000-900000),
 checks:['data','trend','ema','score','reversal','event','news','spread','location','trigger','reward','risk'].map(id=>({id,pass:!failed.includes(id)}))
});
const saved=book=>JSON.parse(JSON.stringify(book.rows));
test('nine gates are required independently of the strict reward, location and trigger gates',()=>{
 for(const id of ['data','trend','spread','ema','score','reversal','event','news','risk']){
  const b=new PaperTrades();b.capture(analysis('buy',[id]),now);
  assert.equal(b.summary().selected.total,0,id);
  assert.equal(b.summary().aligned.total,['data','trend','spread'].includes(id)?0:1,id);
 }
 const a=analysis(),copy=structuredClone(a),book=new PaperTrades();
 book.capture(a,now);book.capture(a,now);
 assert.equal(book.rows.length,2);assert.deepEqual(a,copy);
 assert.equal(book.summary().selected.winRate,null);
 for(const r of book.rows)assert.deepEqual([r.entry,r.takeProfit1,r.stopLoss],[160.01,160.09,159.95]);
});
test('bad, reference, prior candle and expired quotes never start a trial',()=>{
 for(const patch of [{time:now+1},{time:now-5001},{time:base-1},{source:'reference'},{bid:null},{bid:170},{ask:Infinity}]){
  const a=analysis();Object.assign(a.quote,patch);assert.equal(paperLevels(a,now),null);
 }
 assert.equal(paperLevels({...analysis(),atr:.001},now),null);
});
for(const side of ['buy','sell'])for(const win of [true,false])test(side+' '+(win?'TP1':'SL')+' uses exit side and survives save/reload',()=>{
 const book=new PaperTrades();
 book.capture(analysis(side),now+900);
 const r=book.rows[0],exit=win?r.takeProfit1:r.stopLoss;
 assert.equal(r.entry,side==='buy'?160.01:160);
 // A quote that crosses with only the wrong side must not close a target.
 if(win){
  book.advance(side==='buy'?q(now+200,exit-.006,exit+.004):q(now+200,exit-.004,exit+.006),now+1000);
  assert.equal(book.summary().selected.pending,1);
 }
 const tick=side==='buy'?q(now+300,exit):q(now+300,exit-.01,exit);
 book.advance(tick,now+1200);book.advance(tick,now+1300);
 book.capture(analysis(side,[],now+1400),now+1400);
 const data=book.summary();assert.equal(data.selected.total,1);
 for(const x of [data.selected,data.aligned]){
  assert.equal(x.latest.exitPrice,exit);assert.equal(x.winRate,win?100:0);
  assert.equal(x.wins,+win);assert.equal(x.losses,+!win);
  assert.equal(x.netPips,win?8:-6);
 }
 assert.deepEqual(new PaperTrades(saved(book),now+1500).summary(),data);
});
test('entry and subsequent ticks are compared on the source clock, never before entry',()=>{
 const row=paperLevels(analysis(),now+1100);
 assert.equal(settleTrade(row,q(now-1,160.4),0,now+1150),false);
 assert.equal(settleTrade(row,q(now,160.4),now,now+1200),true);
 assert.equal(row.result,'勝ち');
 assert.equal(settleTrade(row,q(now,159.4),now,now+1300),true);
 assert.equal(row.result,'判定保留');assert.equal(row.exitPrice,null);
 assert.equal(stats([row]).closed,0);assert.equal(stats([row]).netPips,null);
});
test('unseen price order, missing data and duplicate events cannot inflate wins',()=>{
 for(const how of ['gap','silence','restart','same-time','closed']){
  let b=new PaperTrades();b.capture(analysis(),now);
  if(how==='gap')b.advance(q(now+45001,160.3),now+45001);
  if(how==='silence')b.expire(now+45001);
  if(how==='closed')b.interrupt('休場',now+2000);
  if(how==='restart')b=new PaperTrades(saved(b),now+2000);
  if(how==='same-time'){
   b.advance(q(now+10,160.3),now+100);b.advance(q(now+10,159.7),now+200);
  }
  b.advance(q(now+50000,160.3),now+50000);
  assert.equal(b.summary().selected.excluded,1,how);assert.equal(b.summary().selected.winRate,null);
  assert.equal(b.summary().aligned.closed,0);
 }
 const invalid=new PaperTrades(null);invalid.capture(analysis(),now);
 assert.equal(invalid.error,true);assert.equal(invalid.changed,false);
});
test('no overlap, next candle opens new positions, rolling history stays bounded',()=>{
 const b=new PaperTrades();
 for(let i=0;i<260;i++){
  const t=now+i*900000;b.capture(analysis('buy',[],t),t);
  assert.equal(b.summary().selected.pending,1);
  b.advance(q(t+2500,160.09),t+2500);b.capture(analysis('buy',[],t+3000),t+3000);
  assert.equal(b.summary().selected.closed,Math.min(i+1,250));
 }
 assert.equal(b.rows.length,500);
});
function observation(time,side,level=0,why=[],market=side){
 return {...analysis('buy',[],time),trend:{'5m':{direction:side},'15m':{direction:'buy'}},
  marketWatch:{direction:market},earlyReversal:{level,direction:'sell',reasons:why},
  rows:[{name:'RSI',direction:'sell'},{name:'EMA',direction:side}]};
}
test('only pre-turn warnings and prior indicator values are counted, separately by timeframe',()=>{
 const r=new TurnReview();
 const add=(t,...args)=>r.observe(observation(t,...args),{},t);
 add(now,'buy',1,['RSI','K/D']);add(now+30000,'buy',2,['RSI','K/D','安値']);
 add(now+300000,'sell',3,['転換後の条件'],'buy');
 const x=r.turns[0];assert.equal(x.key,'5m');assert.equal(x.time,base+300000);
 assert.deepEqual(x.indicators,['RSI']);assert.equal(x.first.reasons.length,2);assert.equal(x.peak.reasons.length,3);
 add(now+600000,'sell');assert.equal(r.turns[0].key,'market');assert.equal(r.turns[0].peak.reasons.length,3);
 add(now+1500000,'buy');assert.equal(r.turns.length,2);
 r.advance(q(now+900000,159.96),now+900000);
 assert.equal(r.report().warnings[0].change,-4);assert(!('mid'in r.report().warnings[0]));
});
test('a warning after or on the confirming bar cannot become a successful prediction',()=>{
 const r=new TurnReview();r.observe(observation(now,'buy'),{},now);
 r.observe(observation(now+300000,'sell',2,['遅い警戒']),{},now+300000);
 assert.equal(r.turns.length,2);for(const row of r.turns)assert.equal(row.first,null);
});
test('a neutral interval can precede a turn, with only the last 15 minutes of warnings counted',()=>{
 const r=new TurnReview();
 r.observe(observation(now,'buy',2,['expired']),{},now);
 for(let i=1;i<9;i++){
  const t=now+i*300000;
  r.observe(observation(t,'neutral',i===7?2:0,['RSI','K/D'],'neutral'),{},t);
 }
 const t=now+9*300000;
 r.observe(observation(t,'sell',0,[],'neutral'),{},t);
 assert.equal(r.turns.length,1);assert.equal(r.turns[0].key,'5m');
 assert.equal(r.turns[0].neutralMinutes,40);assert.equal(r.turns[0].first.reasons.length,2);
});
