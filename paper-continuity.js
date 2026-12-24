// For open simulations only. A reference price, an OHLC candle or elapsed
// time alone can never establish which exit was reached first.
import {settleTrade,timestamp} from './engine.js';

const wait=45000, maxGap=180000, maxRequest=15000;
const watching=row=>row?.result==='監視中';
const same=(a,b)=>a.time===b.time&&a.bid===b.bid&&a.ask===b.ask;
const tick=q=>Number.isSafeInteger(q?.time)&&q.time>0&&Number.isFinite(q.bid)&&q.bid>0&&
 Number.isFinite(q.ask)&&q.ask>=q.bid&&q.source!=='reference';
const mismatch='配信履歴と中断前後の価格・時刻を照合できず';
const timeout='価格の更新が3分超停止';
const failure='配信履歴を取得できず';

// Biquote's history is in ascending source time, with multiple updates per
// second possible. Never sort a broken response or guess an ambiguous anchor.
export function matchedTicks(history,from,to){
 if(!tick(from)||!tick(to)||to.time-from.time<=wait||to.time-from.time>maxGap||
    !Array.isArray(history)||history.length<2||history.length>1000)return null;
 let start=-1,end=-1,prev=0;
 const ticks=[];
 for(const h of history){
  if(!['number','string'].includes(typeof h?.timestamp))return null;
  const q={time:timestamp(h?.timestamp),bid:h?.bid,ask:h?.ask};
  if(h?.symbol!=='USDJPY'||!tick(q)||q.time<prev)return null;
  prev=q.time;
  if(q.time<from.time||q.time>to.time)continue;
  if(h.stale===true||h.marketState!=null&&h.marketState!=='open'||h.backfilled||
     h.mid!=null&&(!Number.isFinite(h.mid)||Math.abs(h.mid-(q.bid+q.ask)/2)>.00001)||
     typeof h.source!=='string'||!h.source.trim()||from.provider&&from.provider!==h.source||
     to.provider&&to.provider!==h.source||ticks.length&&h.source!==ticks[0].provider)return null;
  q.provider=h.source;
  if(same(q,from)){
   if(start>=0)return null;
   start=ticks.length;
  }
  if(same(q,to))end=ticks.length;
  ticks.push(q);
 }
 // Include the entire resumed second to detect conflicting exits.
 return start>=0&&end>start?ticks.slice(start+1):null;
}

export function excludePaper(row,reason,t){
 delete row.reviewing;
 Object.assign(row,{result:'判定保留',resultReason:reason,closedAt:new Date(t).toISOString()});
}

// The three books can share a request, but each retains its own entry,
// anchor and queue. A fetch never blocks the live analysis or pushes.
export class PaperContinuity{
 constructor(load,notify,clock=Date.now){
  this.load=load;this.notify=notify;this.clock=clock;this.states=new WeakMap();this.requests=new WeakMap();
  this.counts={requests:0,verified:0,unverified:0,expired:0};
 }
 track(row,q){
  this.states.set(row,{last:q,queue:null});
 }
 expire(row,t){
  const state=this.states.get(row);
  if(!watching(row)||!state)return false;
  if(state.queue){
   if(t-state.started<=maxRequest)return false;
   excludePaper(row,failure,t);this.counts.unverified++;
  }else if(t-state.last.time>maxGap){
   excludePaper(row,timeout,t);this.counts.expired++;
  }else if(t-state.last.time>wait&&!row.reviewing){
   row.reviewing='価格更新待ち';
  }else return false;
  return true;
 }
 advance(row,q,t,previous){
  const s=this.states.get(row);
  if(!s||!watching(row))return settleTrade(row,q,previous,t);
  if(!tick(q)||q.time<s.last.time||q.time>t||t-q.time>wait)return false;
  if(s.queue){
   if(s.queue.length>=256||t-s.started>maxRequest){
    excludePaper(row,failure,t);this.counts.unverified++;return true;
   }
   s.queue.push({q,t});return false;
  }
  const dt=q.time-s.last.time;
  if(dt>maxGap||t-s.last.time>maxGap){
   excludePaper(row,timeout,t);this.counts.expired++;return true;
  }
  if(dt<=wait){
   const changed=!!row.reviewing;
   delete row.reviewing;
   const result=settleTrade(row,q,s.last.time,t);
   s.last=q;
   return changed||result;
  }
  row.reviewing='配信履歴を照合中';
  s.started=t;s.queue=[];
  if(!this.requests.has(q)){
   this.counts.requests++;
   this.requests.set(q,Promise.resolve().then(()=>this.load()).catch(()=>null).finally(()=>this.requests.delete(q)));
  }
  this.requests.get(q).then(history=>{
   // A close, timeout, restart or replacement can invalidate an in-flight job.
   if(!watching(row)||s!==this.states.get(row)){s.queue=null;return}
   const now=this.clock();
   const ticks=now>=t&&now-t<=maxRequest&&matchedTicks(history,s.last,q);
   if(!ticks){
    excludePaper(row,history&&now-t<=maxRequest?mismatch:failure,now);
    this.counts.unverified++;
   }else{
    // Publish one result after processing the whole window. A late live tick
    // must not overtake an earlier stop, even while history is being fetched.
    const copy={...row,verifiedGaps:(row.verifiedGaps||0)+1};
    let prev=s.last.time;
    for(const h of ticks){
     settleTrade(copy,h,prev,h.time,true);
     prev=h.time;
    }
    s.last=q;
    for(const item of s.queue){
     settleTrade(copy,item.q,s.last.time,item.t);
     s.last=item.q;
    }
    Object.assign(row,copy);delete row.reviewing;
    this.counts.verified++;
   }
   s.queue=null;
   this.notify(row);
  });
  return true;
 }
}
