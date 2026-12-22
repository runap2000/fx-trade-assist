import test from 'node:test';
import assert from 'node:assert/strict';
import {closureTracker,verifiedPause} from './session-gaps.js';
import {cleanBars,TF} from './engine.js';
const start=Date.UTC(2026,11,21,22,5),ms=TF['5m'],tick=start-ms+500;
const closed={symbol:'USDJPY',marketState:'closed'};
function capture(begin=start,qt=tick){
 const c=closureTracker();
 for(let t=begin+30000;t<begin+9*60000;t+=30000)c.observe(closed,qt,t);
 return c;
}
const raw=t=>({openTime:t,open:161,high:162,low:160,close:161.3});
const candles=n=>Array.from({length:72+n},(_,i)=>raw(start+(i<72?i-72:i-71)*ms));
test('M5 gap without proof blocks the first 59 bars, 60 genuinely new bars recover',()=>{
 for(const n of [1,5,59])assert.throws(()=>cleanBars(candles(n),ms,start+(n+1)*ms),/欠落/);
 assert.equal(cleanBars(candles(60),ms,start+61*ms).length,60);
});
test('a confirmed rollover resumes with the first actual closed candle and never fills a price',()=>{
 const c=capture();const restored=closureTracker(JSON.parse(JSON.stringify(c.history)));
 const b=cleanBars(candles(1),ms,start+2*ms,restored.history);
 assert.equal(b.length,73);assert.equal(b.at(-2).time,start-ms);assert.equal(b.at(-1).time,start+ms);
 assert(!b.some(x=>x.time===start));
 for(const bad of [{...raw(start),open:0},{...raw(start),isOpen:true}]){
  assert.throws(()=>cleanBars([...candles(1),bad],ms,start+2*ms,restored.history),/欠落/);
 }
 assert.equal(verifiedPause(c.history,start-ms,start+ms,TF['15m']),false);
 assert.equal(verifiedPause(c.history,start-ms,start+2*ms,ms),false);
});
test('outage, unexpected market, isolated closure, discontinuity, changed last tick and non-rollover stay blocked',()=>{
 const tryPair=c=>assert(!verifiedPause(c.history,start-ms,start+ms,ms));
 const c=closureTracker();
 for(const raw of [{...closed,symbol:'EURUSD'},{...closed,marketState:'open'},null])assert(!c.observe(raw,tick,start));
 c.observe(closed,tick,start);tryPair(c);
 c.observe(closed,tick,start+ms);tryPair(c);
 const d=closureTracker();
 for(let t=start;t<start+2*ms;t+=30000){if(t===start+120000)d.reset();d.observe(closed,tick,t)}
 tryPair(d);tryPair(capture(start,start+1000));tryPair(capture(start+61000));
 const changed=closureTracker();
 for(let t=start;t<start+ms+60000;t+=30000)changed.observe(closed,tick+(t-start)/10,t);
 tryPair(changed);
 const day=start+6*3600000,off=capture(day,day-ms);
 assert(!verifiedPause(off.history,day-ms,day+ms,ms));
 const summer=Date.UTC(2026,6,6,21,5);
 assert(verifiedPause(capture(summer,summer-ms).history,summer-ms,summer+ms,ms));
});
