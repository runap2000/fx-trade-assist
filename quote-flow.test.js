import test from 'node:test';
import assert from 'node:assert/strict';
import {displayQuote,liveReady,shouldFetchReference,shouldRecoverFeed,createTrailingPublisher} from './quote-flow.js';
import vm from 'node:vm';
import fs from 'node:fs';
const now=Date.UTC(2026,11,21,4);
const q=(time,mid=161.7)=>({time,mid,bid:mid-.01,ask:mid+.01,spread:.02});
test('live price preferred on equal timestamps; newer reference is display-only',()=>{
 const live=q(now-2000),rest=q(now-1000,161.8);
 assert.equal(displayQuote(live,rest,'open',now).source,'reference');
 assert.equal(displayQuote(live,q(live.time),'open',now).source,'stream');
 assert.equal(liveReady(live,rest,'open','connected',now-1000,now),false);
 assert.equal(liveReady(live,null,'open','connected',now-1000,now),true);
});
test('market closed, old or impossible future prices never displayed; stale ticks not live',()=>{
 assert.equal(displayQuote(q(now-1000),q(now-1000),'closed',now),null);
 assert.equal(displayQuote(q(now+6000),q(now-46000),'open',now),null);
 assert.equal(liveReady(q(now-5001),null,'open','connected',now-1000,now),false);
 assert.equal(liveReady(q(now-1000),null,'open','reconnecting',now-1000,now),false);
 assert.equal(liveReady(q(now-1000),null,'open','connected',now-6000,now),false);
});
test('fallback at most every five seconds, only when stream is stale, no market-closed or backoff polling',()=>{
 const args=[q(now-6000),null,'open','connected',now-6000];
 assert.equal(shouldFetchReference(...args,now-5000,0,now),true);
 assert.equal(shouldFetchReference(...args,now-4999,0,now),false);
 assert.equal(shouldFetchReference(...args,now-7000,now+1000,now),false);
 assert.equal(shouldFetchReference(q(now-1000),null,'open','connected',now-1000,now-5000,0,now),false);
 assert.equal(shouldFetchReference(null,null,'closed','disconnected',0,0,0,now),false);
});
test('recover earlier when reference proves stream behind, quiet market gets longer grace period',()=>{
 assert.equal(shouldRecoverFeed(q(now-35000),q(now-1000),now-35000,now-60000,now),true);
 assert.equal(shouldRecoverFeed(q(now-35000),q(now-1000),now-1000,now-60000,now),true);
 assert.equal(shouldRecoverFeed(q(now-35000),q(now-35000),now-35000,now-60000,now),false);
 assert.equal(shouldRecoverFeed(q(now-65000),null,now-65000,now-65000,now),true);
 assert.equal(shouldRecoverFeed(q(now-35000),q(now-1000),now-35000,now-5000,now),false);
});
test('trailing publisher sends last suppressed price even if no later tick arrives',()=>{
 let t=0,nextTimer=0,value=1;const timers=new Map(),out=[];
 const p=createTrailingPublisher(()=>out.push(value),{clock:()=>t,setTimer:(fn,delay)=>{timers.set(++nextTimer,{fn,at:t+delay});return nextTimer},clearTimer:id=>timers.delete(id)});
 p.schedule();t=200;value=2;p.schedule();t=400;value=3;p.schedule();
 assert.deepEqual(out,[1]);assert.equal(timers.size,1);
 t=1000;for(const [id,job] of timers){if(job.at<=t){timers.delete(id);job.fn()}}
 assert.deepEqual(out,[1,3]);t=1200;value=4;p.schedule();p.cancel();assert.equal(timers.size,0);
});
test('client distinguishes recent stream, old tick and reference; fallback cannot enable order',()=>{
 const app=fs.readFileSync(new URL('./app.js',import.meta.url),'utf8').split('function playSound')[0];
 const elements={},ctx=vm.createContext({Date:{now:()=>now},localStorage:{getItem:()=>null},document:{getElementById:id=>elements[id]??=( {textContent:'',className:''})}});
 vm.runInContext(app,ctx);
 const draw=(source,age,feed='connected')=>{
  vm.runInContext(`latest={market:'open',feed:'${feed}',event:{level:'none'}};connected=true;packetAt=${now};tickValid=true;liveQuote={time:${now-age},source:'${source}',mid:161.7,bid:161.69,ask:161.71,spread:.02};renderQuote()`,ctx);
  return {label:elements.connection.textContent,price:elements.price.textContent,ready:vm.runInContext(`isReady({ready:true,plan:{},updatedAt:${now}})`,ctx)};
 };
 assert.deepEqual(draw('stream',1000),{label:'リアルタイム',price:'161.700',ready:true});
 assert.deepEqual(draw('stream',6000),{label:'価格更新遅延',price:'161.700',ready:false});
 assert.deepEqual(draw('reference',1000),{label:'補助取得',price:'161.700',ready:false});
 assert.deepEqual(draw('stream',46000),{label:'価格確認中',price:'---',ready:false});
});
