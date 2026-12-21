import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const markup=fs.readFileSync(new URL('./index.html',import.meta.url),'utf8');
const script=fs.readFileSync(new URL('./app.js',import.meta.url),'utf8');
function client(){
 const controls={},timers=[],warnings=[];
 class Element {
  constructor(tag='div'){this.tag=tag;this.children=[];this.style={};this.value='';this.options=this.children}
  append(...nodes){this.children.push(...nodes)}
  replaceChildren(){this.children.length=0}
  addEventListener(){}
  getBoundingClientRect(){return {width:325,height:190}}
  getContext(){return null}
 }
 for(const [,id] of markup.matchAll(/\bid="([^"]+)"/g))controls[id]=new Element();
 let socket;
 class Socket {constructor(){socket=this;this.readyState=1}static OPEN=1;static CONNECTING=0;close(){}}
 const ctx=vm.createContext({
  URL,Date,Notification:{},devicePixelRatio:2,window:{innerWidth:393,addEventListener(){}},navigator:{},
  document:{getElementById:id=>controls[id],createElement:tag=>new Element(tag),addEventListener(){}},
  location:{protocol:'http:',host:'localhost'},localStorage:{getItem:()=>null},WebSocket:Socket,
  setTimeout(){},clearTimeout(){},setInterval:f=>timers.push(f),console:{warn:(...args)=>warnings.push(args)},
  fetch:async()=>({ok:true,json:async()=>({items:[]})})
 });
 vm.runInContext(script.replace(/initial\(\);\s*$/,'connect()'),ctx);
 socket.onopen();const send=msg=>{socket.onmessage({data:JSON.stringify(msg)});assert.deepEqual(warnings,[])};
 return {controls,send,timer:timers[0]};
}
const n=Date.UTC(2026,11,21,15,30);
const data={serverTime:n,version:'6.0.2',market:'open',feed:'connected',analysis:{state:'blocked',signal:'新規見送り',ready:false,updatedAt:n,marketWatch:{label:'方向混在',zones:{buy:{low:161.702,high:161.729,status:'価格帯内',source:'直近の確定支持'},sell:{low:161.719,high:161.746,status:'価格帯内',source:'直近の確定抵抗'}},overlap:{low:161.719,high:161.729}}},quote:{source:'stream',bid:161.718,ask:161.724,spread:.006,time:n,mid:161.721},event:{level:'none'},settings:{maxSpread:.03},journalRevision:0};
const tick=(mid,spread=.007,delta=0)=>({type:'tick',market:'open',feed:'connected',valid:false,analysisAt:n,contextValid:true,serverTime:n+delta,quote:{...data.quote,mid,bid:mid-spread/2,ask:mid+spread/2,time:n+delta,spread}});
test('live mid moves past the buy band before the next snapshot, overlap updates on that tick',()=>{
 const {send,controls:c}=client();
 send({type:'snapshot',data});assert.match(c.buyZoneReason.textContent,/価格帯内/);
 send(tick(161.731));assert.equal(c.price.textContent,'161.731');
 assert.match(c.buyZoneReason.textContent,/下方/);assert.match(c.sellZoneReason.textContent,/価格帯内/);assert.match(c.zoneOverlap.textContent,/重複帯外/);
 send(tick(161.729));assert.match(c.buyZoneReason.textContent,/価格帯内/);assert.match(c.zoneOverlap.textContent,/重複帯内/);
 send(tick(161.72,.04));assert.equal(c.buyZone.textContent,'---');assert.equal(c.zoneOverlap.hidden,true);
});
test('buffered timestamp and reference cannot show an actionable watch',()=>{
 const {send,controls:c,timer}=client();
 send({type:'snapshot',data:{...data,analysis:{...data.analysis,state:'watch',direction:'buy',signal:'買い準備・条件待ち'}}});
 assert.match(c.signal.textContent,/買い準備/);
 send(tick(161.71,.007,-31000));assert.match(c.connection.textContent,/遅延/);assert.doesNotMatch(c.signal.textContent,/買い準備/);
 const r=tick(161.71);r.quote.source='reference';send(r);timer();assert.match(c.connection.textContent,/補助取得/);assert.equal(c.sellZone.textContent,'---');
});
test('day rolls at midnight in Japan, sampled checks and between-sample candidates are distinct',()=>{
 const {send,controls:c}=client();
 send({type:'snapshot',data:{...data,serverTime:n-3600000}});
 send({type:'snapshot',data:{...data,diagnosticHistory:[{date:'2026-12-22',samples:6,startedAt:n,ready:0,maxPassed:11,failures:{reward:5},unavailable:0,preparation:0,candidates602:{buy:1,sell:0},strict602:{since:n,valid:5,aligned:2,planned:4,target:3,rr:2,range:2,shock:1,reverse:0,breakout:1,onlyTarget:1,onlyOne:2}}]}});
 assert.equal(c.diagnosticDay.value,'2026-12-22');
 assert.match(c.candidateCount.textContent,/買い 1回/);
 assert.match(c.diagnosticList.children[0].children[2].textContent,/最低目標だけで見送り 1回/);
 assert.match(c.diagnosticSummary.textContent,/全条件成立 0回/);
});
