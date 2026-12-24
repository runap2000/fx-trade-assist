import {test} from 'node:test';
import assert from 'node:assert/strict';
import {settleTrade} from './engine.js';
import {PaperTrades,paperStats} from './paper-trades.js';
import {ReversalStudy} from './reversal-score.js';
import {matchedTicks,PaperContinuity} from './paper-continuity.js';

const base=Date.UTC(2026,11,24,10);
const quote=(delta,bid=160)=>({time:base+delta,bid,ask:+(bid+.01).toFixed(3),mid:bid+.005,provider:'demo'});
const raw=q=>({symbol:'USDJPY',timestamp:new Date(q.time).toISOString(),bid:q.bid,ask:q.ask,source:q.provider});
const entry=quote(0),resume=quote(59000),win=quote(61000,160.1),loss=quote(61000,159.88);
const a={bias:'buy',barKey:String(base-900000),quote:entry,atr:.04,checks:
 ['data','trend','ema','score','reversal','event','news','spread','risk'].map(id=>({id,pass:true}))};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const pack=(...ticks)=>ticks.map(raw);
function books(load){
 const paper=new PaperTrades(),reverse=new ReversalStudy();
 const notices=[];
 let now=base;
 const guard=new PaperContinuity(load,row=>notices.push(row.rule),()=>now);
 paper.continuity=reverse.continuity=guard;
 paper.capture(a,base);
 reverse.record(a,base,base,'buy',{buy:Array(6).fill(false),sell:Array(6).fill(true)});
 const advance=q=>{now=q.time;paper.advance(q,q.time);reverse.advance(q,q.time)};
 const expire=d=>{now=base+d;paper.expire(base+d);reverse.expire(base+d)};
 return {paper,reverse,advance,expire,notices,guard};
}

test('history requires a unique start and matching bid, ask, source, symbol, end and order',()=>{
 const middle=quote(50000),data=pack(entry,middle,resume);
 assert.deepEqual(matchedTicks(data,entry,resume).map(t=>t.time),[middle.time,resume.time]);
 for(const bad of [null,{},[],data.slice(1),data.slice(0,2),pack(entry,resume,middle),
  pack(entry,entry,resume),pack(entry,{...resume,ask:161}),pack({...entry,bid:159},resume),
  ...[{ask:159},{bid:null},{timestamp:'?'},{source:'other'},{source:null},{symbol:'EURUSD'},
   {backfilled:true},{stale:true},{marketState:'closed'}].map(p=>[data[0],{...data[1],...p},data[2]])]){
  assert.equal(matchedTicks(bad,entry,resume),null);
 }
 assert.equal(matchedTicks(data,{...entry,source:'reference'},resume),null);
 assert.equal(matchedTicks(data,entry,{...resume,provider:'unknown'}),null);
});
test('45s keeps direct monitoring, 45s to 3min waits for proof; all three use one request',async()=>{
 const book=books(()=>pack(entry,resume));
 book.expire(45000);assert(!book.paper.rows[0].reviewing);
 book.expire(45001);
 assert(book.paper.rows.every(r=>r.result==='監視中'&&r.reviewing==='価格更新待ち'));
 assert.equal(book.reverse.latestTrade.reviewing,'価格更新待ち');
 book.advance(resume);
 assert.equal(book.reverse.latestTrade.reviewing,'配信履歴を照合中');
 assert.equal(book.paper.summary().selected.closed,0);
 await flush();
 assert.deepEqual(book.guard.counts,{requests:1,verified:3,unverified:0,expired:0});
 assert.equal(book.notices.length,3);assert.equal(book.paper.summary().aligned.verifiedTrades,1);
 assert(!book.reverse.latestTrade.reviewing);assert.equal(book.paper.summary().selected.pending,1);
 book.advance(win);
 assert.equal(book.paper.summary().selected.wins,1);assert.equal(book.reverse.latestTrade.result,'負け');
 assert.equal(book.reverse.rows[0].forecast,'確認中');
});
test('a stop during the gap beats a later target; received ticks wait for the verified history',async()=>{
 let release;
 const book=books(()=>new Promise(resolve=>{release=resolve}));
 book.advance(resume);book.advance(win);
 assert.equal(book.paper.summary().selected.closed,0);
 await flush();release(pack(entry,quote(51000,loss.bid),resume));await flush();
 const s=book.paper.summary().selected;
 assert.equal(s.losses,1);assert.equal(s.latest.settledTick,base+51000);
 assert.equal(s.latest.exitPrice,loss.bid);assert.equal(s.latest.verifiedGaps,1);
 assert.equal(book.reverse.latestTrade.result,'勝ち');
 assert.equal(book.reverse.latestTrade.exitPrice,loss.ask);
 assert.equal(book.reverse.rows[0].forecast,'確認中');
 assert.deepEqual(new PaperTrades(structuredClone(book.paper.rows)).summary(),book.paper.summary());
});
test('an exit arriving only while waiting is not lost, and a second gap is separately checked',async()=>{
 const later=quote(142000);
 const book=books(()=>pack(entry,resume,later));
 book.advance(resume);await flush();
 book.advance(later);book.advance(quote(143000,win.bid));await flush();
 assert.equal(book.paper.summary().selected.verifiedGaps,2);
 assert.equal(book.paper.summary().selected.verifiedTrades,1);
 assert.equal(book.paper.summary().selected.wins,1);
 assert.equal(book.reverse.latestTrade.result,'負け');
 assert.equal(book.guard.counts.requests,2);
});
test('same-second opposite levels at the end of history or in queued ticks cancel the result',async()=>{
 for(const queued of [false,true]){
  const other=quote(win.time-base,loss.bid);
  const book=books(()=>queued?pack(entry,win):pack(entry,win,other));
  book.advance(win);if(queued)book.advance(other);
  await flush();
  const s=book.paper.summary().aligned;
  assert.equal(s.closed,0);assert.equal(s.winRate,null);assert.equal(s.latest.pips,null);
  assert.deepEqual(s.reasons,{'同時到達':1});
  assert.equal(book.reverse.latestTrade.result,'判定保留');
 }
});
test('an incomplete, reversed, mismatching or failed history cannot turn a gap into a win',async()=>{
 for(const load of [()=>pack(win),()=>pack(entry,loss),()=>pack(win,entry),()=>{throw Error('offline')}]){
  const book=books(load);
  book.advance(win);book.advance(quote(65000,win.bid));await flush();
  const s=book.paper.summary().selected;
  assert.equal(s.wins,0);assert.equal(s.excluded,1);assert.equal(s.netPips,null);
  assert.equal(book.reverse.latestTrade.result,'判定保留');
  assert.equal(book.reverse.rows[0].forecast,'確認中');
  assert.equal(book.guard.counts.unverified,3);
 }
});
test('market close, watchdog timeout or restart invalidates pending verification',async()=>{
 for(const why of ['close','timeout','restart']){
  let release;
  const b=books(()=>new Promise(resolve=>{release=resolve}));
  b.advance(win);await flush();
  let paper=b.paper,reverse=b.reverse;
  if(why==='restart'){
   paper=new PaperTrades(structuredClone(paper.rows),win.time+1);
   reverse=new ReversalStudy(structuredClone(reverse.data),win.time+1);
  }else if(why==='close'){
   paper.interrupt('市場休場',win.time+1);reverse.interrupt('市場休場',win.time+1);
  }else b.expire(81000);
  release(pack(entry,win));await flush();
  assert.equal(paper.summary().aligned.excluded,1);assert(!paper.summary().aligned.latest.reviewing);
  assert.equal(reverse.latestTrade.result,'判定保留');assert(!reverse.latestTrade.reviewing);
 }
});
test('180 seconds is the upper bound, no history request beyond it or for ordinary ticks',async()=>{
 const end=quote(180000,win.bid);
 const b=books(()=>pack(entry,end));b.expire(180000);b.advance(end);await flush();
 assert.equal(b.paper.summary().selected.wins,1);
 for(const how of ['expire','live']){
  const book=books(()=>pack(entry,end));
  if(how==='expire')book.expire(180001);
  book.advance(quote(180001,win.bid));await flush();
  assert.equal(book.guard.counts.requests,0);assert.equal(book.paper.summary().selected.excluded,1);
  assert.equal(book.reverse.latestTrade.result,'判定保留');
 }
 const fast=books(()=>null);fast.advance(quote(45000,win.bid));
 assert.equal(fast.paper.summary().selected.wins,1);assert.equal(fast.guard.counts.requests,0);
});
test('strict journal and previous records remain excluded; malformed data never earns a win',async()=>{
 const book=books(()=>null);
 const strict={...book.paper.rows[0],rule:undefined};
 assert.equal(settleTrade(strict,win,base,win.time,true),true);
 assert.equal(strict.result,'判定保留');
 const copy=structuredClone(strict);
 const s=paperStats([strict]);
 assert.equal(s.netPips,null);assert.equal(s.reasons['価格の空白（旧版）'],1);
 assert.deepEqual(strict,copy);
 book.advance({...win,source:'reference'});await flush();
 assert.equal(book.guard.counts.requests,0);assert.equal(book.paper.summary().selected.pending,1);
});
