import test from 'node:test';
import assert from 'node:assert/strict';
import {TF,analyzeMarket,DEFAULTS} from './engine.js';
import {reversalFlags} from './market-watch.js';
import {ReversalStudy,fitWeights,scoreFlags} from './reversal-score.js';
const min=60000,t0=Date.UTC(2026,11,22,1),T=i=>t0+i*min;
const q=(time,mid=160)=>({bid:mid-.003,ask:mid+.003,mid,spread:.006,time});
function input(t=T(0),move=.06){
 const bars=Object.fromEntries(Object.entries(TF).map(([tf,d])=>[tf,Array.from({length:105},(_,i)=>{
  const c=159+i*.01;return {time:t-d*(105-i),open:c-.01,high:c+.008,low:c-.015,close:c};
 })]));
 const b=bars['5m'].at(-1);b.close=160.04-move;b.low=b.close-.005;
 const a=analyzeMarket({bars,quote:q(t,b.close),settings:DEFAULTS,event:{level:'none'},news:{known:true,score:0},now:t});
 return {a,bars};
}
const mask=n=>Array.from({length:6},(_,i)=>!!(n&(1<<i)));
function sample(r,i,dir='buy',sell=63,buy=0){
 const t=T(i),a={quote:q(t),atr:.04,barKey:String(Math.floor(t/TF['15m'])*TF['15m']-TF['15m']),checks:['data','spread'].map(id=>({id,pass:true}))};
 r.record(a,t,Math.floor(t/TF['5m'])*TF['5m'],dir,{buy:mask(buy),sell:mask(sell)});
}
const saved=x=>JSON.parse(JSON.stringify(x.data));
test('real indicators share the existing reversal logic and an unaligned forecast never edits the original decision',()=>{
 const {a,bars}=input(),copy=structuredClone(a),r=new ReversalStudy();
 assert.equal(a.ready,false);assert.equal(a.trend['5m'].direction,'buy');
 assert.deepEqual(reversalFlags(bars['5m'],a.quote,'sell'),mask(55));
 r.observe(a,bars,t0);assert.deepEqual(a,copy);
 assert.equal(r.sample.sell.score,79);assert.equal(r.rows[0].trade.side,'sell');
 assert.equal(r.rows[0].trade.entry,a.quote.bid);
 assert.equal(r.rows[0].trade.stopLoss>r.rows[0].trade.entry,true);
 assert.equal(r.sample.eligible,'sell');
 r.observe(a,bars,t0+100);assert.equal(r.data.recent.length,1);
 assert.equal(r.summary(t0,true).paper.pending,1);
 assert.equal(r.summary(t0,false).current,null);assert.equal(r.summary(t0+90000,true).current,null);
});
test('rank weights reproduce 36 to 100 and the 5-minute change and duration reset after gaps',()=>{
 const r=new ReversalStudy();
 sample(r,0,'buy',9);assert.equal(r.sample.sell.score,36);
 for(let i=1;i<=5;i++)sample(r,i);
 assert.equal(r.sample.sell.delta,64);assert.equal(r.sample.sell.fast,true);
 assert.equal(r.sample.sell.held,4);assert.equal(r.sample.sell.persistent,false);
 sample(r,6);assert.equal(r.sample.sell.held,5);assert.equal(r.sample.sell.persistent,true);
 sample(r,8);assert.equal(r.sample.sell.held,0);assert.equal(r.sample.sell.delta,null);
 sample(r,9,'buy',0);assert.equal(r.sample.sell.score,0);
 assert.equal(r.rows[0].score,100);assert.equal(r.rows[0].delta,null);
});
test('forecast hit with a losing sell trade and a miss with a winning buy trade have independent statistics',()=>{
 const r=new ReversalStudy();sample(r,0);
 r.advance(q(t0+3000,160.11),t0+3000);
 assert.equal(r.rows[0].trade.result,'負け');
 sample(r,5,'neutral');sample(r,10,'sell',0);
 assert.equal(r.rows[0].forecast,'的中');assert.equal(r.rows[0].lead,10);
 assert.equal(r.data.study.sell[0].hits,1);
 sample(r,15,'sell',0,63);
 const x=r.rows[0];assert.equal(x.trade.side,'buy');assert.equal(x.trade.entry,160.003);
 r.advance(q(T(15)+1000,160.1),T(15)+1000);
 for(const i of [20,25,30])sample(r,i,'sell',0,63);
 const d=r.summary(T(30),true);assert.equal(x.forecast,'不成立');assert.equal(x.trade.result,'勝ち');
 assert.equal(d.sell.rate,100);assert.equal(d.buy.rate,0);
 assert.equal(d.paper.wins,1);assert.equal(d.paper.losses,1);
 assert.equal(d.forecasts.rate,50);assert.equal(d.paper.winRate,50);
 assert.equal(r.data.study.buy[0].n,1);assert.equal(r.data.study.buy[0].hits,0);
 const next=new ReversalStudy(saved(r),T(31));
 assert.equal(next.error,false);assert.equal(next.summary(T(31),true).forecasts.hits,1);
 assert.equal(next.data.study.sell[0].hits,1);assert.equal(next.sample,null);
});
test('confirmation candle never scores itself, deadline is inclusive and 20 minutes is too late',()=>{
 const r=new ReversalStudy();sample(r,0,'buy',0);sample(r,5,'sell',63);
 assert.equal(r.rows.length,0);
 for(const k of [15,20]){
  const m=new ReversalStudy();sample(m,0);
  for(let i=5;i<=k;i+=5)sample(m,i,i===k?'sell':'neutral');
  assert.equal(m.rows[0].forecast,k===15?'的中':'不成立');
 }
});
test('extended neutrality expires and only the opposite score can trigger',()=>{
 const r=new ReversalStudy();sample(r,0,'buy',0,63);
 for(let i=5;i<60;i+=5)sample(r,i,'neutral',0);
 sample(r,60,'neutral',63);
 assert.equal(r.sample.eligible,null);assert.equal(r.rows.length,0);
});
test('signal crossing, same-side cooldown and ongoing paper position are separately enforced',()=>{
 const r=new ReversalStudy();
 for(let i=0;i<19;i++)sample(r,i,'buy',i===2?0:63);
 assert.equal(r.rows.length,1);
 sample(r,19,'buy',0);sample(r,20);
 assert.equal(r.rows.length,2);assert.equal(r.rows[0].trade,null);assert.match(r.rows[0].skipped,/監視中/);
 assert.equal(r.summary(T(20),true).paper.pending,1);
 const s=new ReversalStudy();sample(s,0);s.advance(q(t0+20,159.9),t0+20);
 sample(s,5,'sell',0,63);assert.match(s.rows[0].skipped,/同一15分足/);
});
test('stream expiry, missed confirmation, restart and corrupt data cannot fabricate a hit or win',()=>{
 for(const k of ['restart','missing','close','watchdog']){
  let r=new ReversalStudy();sample(r,0);
  if(k==='restart')r=new ReversalStudy(saved(r),T(1));
  if(k==='close')r.interrupt('closed',T(1));
  if(k==='missing'){r.expire(T(1));sample(r,10,'sell',0)}
  if(k==='watchdog')r.expire(T(10));
  const d=r.summary(T(10),true);
  assert.equal(d.forecasts.excluded,1);assert.equal(d.forecasts.rate,null);
  assert.equal(d.paper.excluded,1);assert.equal(d.paper.winRate,null);
  assert.equal(r.data.study.sell[0].n,0);
 }
 const a=new ReversalStudy();sample(a,0);const corrupt=saved(a);
 corrupt.rows[0].trade.entry=0;
 for(const bad of [null,{},corrupt,{...saved(a),study:{}}]){
  const r=new ReversalStudy(bad);const {a,bars}=input();
  r.observe(a,bars,t0);assert.equal(r.error,true);assert.equal(r.changed,false);assert.equal(r.rows.length,0);
 }
});
test('supplementary, stale, wide-spread and unfinished input do not start a simulated reversal',()=>{
 for(const kind of ['old','reference','spread','future','bar','data']){
  const r=new ReversalStudy(),{a,bars}=input(t0+12000);bars['5m'].at(-1).time=t0-TF['5m'];
  if(kind==='old')a.quote.time-=6001;
  if(kind==='future')a.quote.time+=1;
  if(kind==='reference')a.quote.source='reference';
  if(kind==='spread'||kind==='data')a.checks.find(x=>x.id===kind).pass=false;
  if(kind==='bar')bars['5m'].at(-1).time=t0;
  r.observe(a,bars,t0+12000);assert.equal(r.rows.length,0);assert.equal(r.sample,null);
 }
});
test('conflicting TP/SL at the same time is excluded, even if a later analysis has already run',()=>{
 const r=new ReversalStudy();sample(r,0);r.advance(q(t0+500,159.87),t0+501);
 assert.equal(r.rows[0].trade.result,'勝ち');
 r.advance(q(t0+500,160.1),t0+502);
 assert.equal(r.rows[0].trade.result,'判定保留');assert.equal(r.summary(t0+502,true).paper.winRate,null);
});
test('feature learning is bounded and uses observed outcomes, independent of rank thresholds',()=>{
 const r=new ReversalStudy();sample(r,0,'buy',1);
 for(const i of [5,10,15])sample(r,i,'buy',0);
 assert.equal(r.rows.length,0);assert.equal(r.data.study.sell[0].n,1);assert.equal(r.data.study.sell[0].hits,0);
 const st=r.data.study.sell;
 const before=fitWeights('sell',st,[]);
 st[0]={n:29,hits:29,lead:290};
 assert.deepEqual(fitWeights('sell',st,[]),before);
 st[0]={n:30,hits:30,lead:300};st[1]={n:30,hits:0,lead:0};
 st[6]={n:40,hits:40,lead:500};st[7]={n:40,hits:0,lead:0};
 const next=fitWeights('sell',st,[]);
 assert(next.weights[0]>before.weights[0]);assert(next.weights[1]<before.weights[1]);
 assert.deepEqual(next.boost,[2,-2]);assert.equal(scoreFlags(mask(63),next),100);
 const rows=Array.from({length:60},(_,i)=>({side:'buy',mask:i<30?1:2,trade:{result:i<30?'勝ち':'負け'}}));
 assert.deepEqual(fitWeights('sell',st,rows),next);
 assert(fitWeights('buy',r.data.study.buy,rows).weights[0]>fitWeights('buy',r.data.study.buy,[]).weights[0]);
});
test('forecast bands count original scores and only resolved outcomes, including forecast-only events',()=>{
 const r=new ReversalStudy();
 sample(r,0);sample(r,5,'sell',0,63);sample(r,10,'buy',63);
 const x=r.summary(T(10),true);
 assert.equal(x.forecasts.hits,2);
 assert.equal(x.predictionOnly,1);assert.equal(x.paper.total,1);
 assert.equal(x.bands.reduce((n,b)=>n+b.hits+b.misses,0),x.forecasts.closed);
 assert.deepEqual(x.bands.find(b=>b.min===100),{min:100,hits:2,misses:0});
 sample(r,15,'buy',0);sample(r,20,'buy',55);
 assert.equal(r.summary(T(20),true).forecasts.pending,1);
 r.interrupt('restart',T(21));
 const end=r.summary(T(21),false);
 assert.equal(end.forecasts.excluded,1);
 assert.equal(end.bands.reduce((n,b)=>n+b.hits+b.misses,0),2);
});
