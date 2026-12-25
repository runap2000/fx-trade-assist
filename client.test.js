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
  URL,Date,AbortController,Notification:{},devicePixelRatio:2,window:{innerWidth:393,addEventListener(){}},navigator:{},
  document:{getElementById:id=>controls[id],createElement:tag=>new Element(tag),addEventListener(){}},
  location:{protocol:'http:',host:'localhost'},localStorage:{getItem:()=>null},WebSocket:Socket,
  setTimeout(){},clearTimeout(){},setInterval:f=>timers.push(f),console:{warn:(...args)=>warnings.push(args)},
  fetch:async()=>({ok:true,json:async()=>({items:[]})})
 });
 vm.runInContext(script.replace(/initial\(\);\s*$/,'connect()'),ctx);
 socket.onopen();const send=msg=>{socket.onmessage({data:JSON.stringify(msg)});assert.deepEqual(warnings,[])};
 return {controls,send,timer:timers[0],ctx,active:()=>socket};
}
const n=Date.UTC(2026,11,21,15,30);
const data={serverTime:n,version:'6.5.0',market:'open',feed:'connected',analysis:{state:'blocked',signal:'新規見送り',ready:false,updatedAt:n,marketWatch:{label:'方向混在',zones:{buy:{low:161.702,high:161.729,status:'価格帯内',source:'直近の確定支持'},sell:{low:161.719,high:161.746,status:'価格帯内',source:'直近の確定抵抗'}},overlap:{low:161.719,high:161.729}}},quote:{source:'stream',bid:161.718,ask:161.724,spread:.006,time:n,mid:161.721},event:{level:'none'},settings:{maxSpread:.03},journalRevision:0};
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
test('stale quote clears a neutral seven of twelve, recovery and comparison do not invent an order',()=>{
 const {send,controls:c,timer}=client();
 const checks=Array.from({length:12},(_,i)=>({id:i?'other'+i:'data',pass:i<7,label:'条件',detail:'検証'}));
 const d={...data,analysis:{...data.analysis,state:'wait',signal:'様子見',checks},
  diagnostics:{date:'2026-12-22',startedAt:n,samples:2,failures:{},ready:0,maxPassed:7,unavailable:0,preparation:0,compare603:{from:n,to:n,valid:1,counts:{strict:0,both:1}}}};
 send({type:'snapshot',data:d});assert.equal(c.passed.textContent,'7 / 12');
 assert.match(c.diagnosticList.children[0].children[0].textContent,/検証のみ/);
 const stale=tick(161.721,.006,6000);stale.quote.time=n;
 send(stale);timer();assert.equal(c.signal.textContent,'価格待ち');assert.equal(c.passed.textContent,'-- / --');
 assert(c.planReady.hidden);assert.equal(c.buyZone.textContent,'---');
 send({type:'snapshot',data:{...d,serverTime:n+7000,quote:{...data.quote,time:n+7000},analysis:{...d.analysis,updatedAt:n+7000}}});
 assert.equal(c.signal.textContent,'様子見');assert.equal(c.passed.textContent,'7 / 12');assert(c.planReady.hidden);
});
const scenario={
 ...data,analysis:{...data.analysis,trend:{'15m':{direction:'buy'},'1h':{direction:'buy'}}},
 insight:{start:n,atr:.06,anchor:161.751,near:.012,
  support:[{low:161.68,high:161.70,sources:['15分EMA20']},{low:161.63,high:161.65,sources:['5分足の押し安値']}],
  resistance:[{low:161.79,high:161.81,sources:['1時間EMA50']}]},
 zoneStudy:{n:2,hits:1,active:1,excluded:3}
};
test('live commentary reverses on tick without changing the strict signal or rendering an order',()=>{
 const {send,controls:c}=client();send({type:'snapshot',data:scenario});
 assert.equal(c.insightLive.hidden,false);assert.equal(c.insightStatus.textContent,'下落中');
 assert.match(c.insightKind.textContent,/押し目/);assert.match(c.insightRange.textContent,/161.680〜161.700/);
 assert.match(c.insightChange.textContent,/161.680.*161.630/);assert.match(c.insightSource.textContent,/EMA20/);
 assert.match(c.reactionSummary.textContent,/反応あり 1 \/ 2件/);assert.match(c.reactionSummary.textContent,/集計外 3件/);
 send(tick(161.69));assert.equal(c.insightDistance.textContent,'帯の中');
 send(tick(161.67));assert.equal(c.insightDistance.textContent,'下抜け中');
 send(tick(161.782));assert.match(c.insightRange.textContent,/161.790〜161.810/);
 assert.match(c.insightReading.textContent,/陰線/);assert.equal(c.signal.textContent,'新規見送り');
});
test('stale, reference, wide spread, closed market or next M5 clear all live commentary',()=>{
 const {send,controls:c}=client();
 const hidden=()=>{assert.equal(c.insightLive.hidden,true);assert.equal(c.insightRange.textContent,'');assert.equal(c.insightLevels.children.length,0)};
 for(const change of [{market:'closed'},{quote:{...scenario.quote,source:'reference'}},{quote:{...scenario.quote,time:n-6000}},{insight:{...scenario.insight,start:n-300000}},{insight:null}]){
  send({type:'snapshot',data:scenario});assert.equal(c.insightLive.hidden,false);
  send({type:'snapshot',data:{...scenario,...change}});hidden();
 }
 send({type:'snapshot',data:scenario});send(tick(161.692,.05));hidden();
 send(tick(161.692));assert.equal(c.insightLive.hidden,false);
 send({...tick(161.695,.007,300000),analysisAt:n+300000});hidden();
});
test('empty levels, opposing bands and prior candle reactions are explained without a directional promise',()=>{
 const {send,controls:c}=client(),inf=scenario.insight;
 send({type:'snapshot',data:{...scenario,insight:{...inf,support:[]}}});assert(c.insightFocus.hidden);assert.match(c.insightReading.textContent,/見当たりません/);
 send({type:'snapshot',data:{...scenario,insight:{...inf,support:[{...inf.support[0],mixed:true}],events:[{...inf.support[0],side:'support',kind:'back'}]}}});
 assert.match(c.insightKind.textContent,/重なる/);assert.match(c.insightCaution.textContent,/反発して/);assert(!c.insightFocus.hidden);
});
const sampleStats={...data,stats:{total:0,closed:0,wins:0,losses:0,pending:0,excluded:0,winRate:null},diagnostics:{date:'2026-12-23',samples:2231,maxPassed:10,strict602:{valid:1122,planned:1100,target:1100,rr:1100}}};
test('strict zeros show the actual constraint while direction hits never become trade wins',()=>{
 const {send,controls:c}=client(),one={n:4,same:2,flat:1,opposite:1,pending:1,missed:1};
 send({type:'snapshot',data:{...sampleStats,directionReview:{aligned:one},monitor:{ruleReplay:{valid:1,directionReview:{selected:one}}}}});
 assert.match(c.strictProgress.textContent,/1100回.*最低目標に届いたのは 0回/);
 assert.match(c.strictState.textContent,/全条件の成立待ち/);
 assert.equal(c.winRate.textContent,'--%');assert.equal(c.wins.textContent,0);
 assert.equal(c.reviewLive.children[0].children[0].children[1].textContent,'50.0%');
 assert.equal(c.reviewPast.children[0].children[0].children[1].textContent,'50.0%');
});
test('hanging connection is replaced; HTTP restores stats only and cannot overwrite a live packet',async()=>{
 const {ctx,controls:c,active,timer}=client(),old=active();
 ctx.fetch=async()=>({ok:true,json:async()=>sampleStats});
 vm.runInContext('connectAt=Date.now()-11000;statsDue=0',ctx);
 timer();await new Promise(r=>setImmediate(r));
 assert.equal(vm.runInContext('connected',ctx),false);
 assert.match(c.strictProgress.textContent,/1100回/);assert.equal(c.price.textContent,'---');assert.equal(c.signal.textContent,'接続待ち');
 vm.runInContext('connect()',ctx);assert.notEqual(active(),old);
 let release;
 ctx.fetch=async()=>({ok:true,json:()=>new Promise(resolve=>{release=resolve})});
 vm.runInContext('statsDue=0;void refreshSaved()',ctx);
 await new Promise(r=>setImmediate(r));
 active().onopen();active().onmessage({data:JSON.stringify({type:'snapshot',data:{...sampleStats,stats:{...sampleStats.stats,total:1,wins:1,closed:1,winRate:100}}})});
 release(sampleStats);await new Promise(r=>setImmediate(r));
 assert.equal(c.wins.textContent,1);assert.equal(c.price.textContent,'161.721');
 old.onclose();assert(vm.runInContext('connected',ctx));
});
test('paper wins and active sell are visible without changing strict totals, including after reconnect',()=>{
 const {send,controls:c}=client();
 const row={time:n,side:'sell',entry:160,stopLoss:160.06,takeProfit1:159.92,result:'監視中'};
 const pending={total:1,closed:0,pending:1,excluded:0,losses:0,wins:0,winRate:null,latest:row};
 const done={...pending,pending:0,wins:1,closed:1,winRate:100,netPips:8,latest:{...row,result:'勝ち',exitPrice:159.92,pips:8,closedAt:n+500,resultReason:'TP1到達'}};
 const read=x=>[x.textContent,...x.children.map(read)].join(' ');
 send({type:'snapshot',data:{...sampleStats,paper:{aligned:done,selected:pending}}});
 assert.match(c.paperLink.textContent,/売り監視中/);
 assert.match(read(c.paperSelected),/未確定.*利確 159.920.*損切り 160.060/);
 assert.match(read(c.paperAligned),/100.0%.*TP1到達/);
 assert.equal(c.wins.textContent,0);assert(c.planReady.hidden);
 send({type:'snapshot',data:{...sampleStats,paper:{aligned:done,selected:done}}});
 assert.match(c.paperLink.textContent,/1勝 0敗/);assert.equal(c.winRate.textContent,'--%');
 assert.match(read(c.paperSelected),/TP1到達/);
});
test('forecast scores, changes, duration and separate misses/trade wins clear on a stale or reference tick',()=>{
 const {send,controls:c}=client();
 const side={score:100,held:5,delta:64,weights:[14.28,28.57,9.52,21.43,4.76,21.43],mask:63,adjustment:0};
 const current={t:n,eligible:'sell',sell:side,buy:{...side,score:0,delta:null,mask:0,held:0}};
 const forecasts={closed:1,hits:0,misses:1,pending:0,excluded:0,rate:0,lead:null};
 const paper={wins:1,losses:0,pending:0,excluded:0,winRate:100};
 const reversal={current,forecasts,buy:forecasts,sell:forecasts,threshold:70,paper};
 const read=x=>[x.textContent,...x.children.map(read)].join(' ');
 send({type:'snapshot',data:{...data,reversal}});
 assert.equal(c.rsSell.textContent,100);assert.equal(c.rsBuy.textContent,0);
 assert.match(c.rsSellDelta.textContent,/＋64点/);assert.match(c.rsSellHold.textContent,/5分/);
 assert.match(c.rsStatus.textContent,/売りへの反転/);
 assert.match(read(c.rsOutcomes),/1件不成立/);assert.match(read(c.rsPaper),/1勝/);
 assert.equal(c.winRate.textContent,'--%');assert.equal(c.planReady.hidden,true);
 const r=tick(161.71);r.quote.source='reference';send(r);assert.equal(c.rsSell.textContent,'—');
 send(tick(161.71));assert.equal(c.rsSell.textContent,100);
 send(tick(161.71,.007,91000));assert.equal(c.rsSell.textContent,'—');
});
test('matched rollover renders a live paper score without exposing the strict entry or keeping a stale score',()=>{
 const {send,controls:c}=client(),side={score:45,held:0,delta:1,mask:7,weights:[10,20,15,25,20,10],adjustment:0};
 const reversal={paperOnly:true,threshold:70,current:{t:n,eligible:'sell',sell:side,buy:side}};
 const analysis={state:'blocked',signal:'新規見送り',ready:false,updatedAt:n,reasons:['5m 欠落']};
 send({type:'snapshot',data:{...data,analysis,reversal}});
 assert.equal(c.rsSell.textContent,45);assert.match(c.rsTime.textContent,/模擬検証のみ/);
 assert.equal(c.signal.textContent,'新規見送り');assert.equal(c.planReady.hidden,true);
 send({...tick(161.728,.04),contextValid:false});assert.equal(c.rsSell.textContent,'—');
 send({...tick(161.728,.007,95000),contextValid:false});assert.equal(c.rsSell.textContent,'—');
});
test('score bands, reason counts and verified trades stay separate from actual win rates',async()=>{
 const {send,controls:c,ctx}=client();
 const row={time:n,side:'sell',entry:160,stopLoss:160.06,takeProfit1:159.92,result:'監視中',reviewing:'配信履歴を照合中'};
 const paper={total:3,wins:0,losses:1,pending:1,excluded:1,closed:1,reasons:{'履歴不一致':1},
  verifiedTrades:1,verifiedGaps:2,winRate:0,latest:row};
 const forecasts={closed:3,hits:1,misses:2,pending:0,excluded:0,rate:33.3,lead:5};
 const reversal={forecasts,buy:forecasts,sell:forecasts,threshold:70,paper,
  bands:[{min:70,hits:1,misses:1},{min:100,hits:0,misses:1}],predictionOnly:1};
 const read=x=>[x.textContent,...x.children.map(read)].join(' ');
 const factors=Array.from({length:8},()=>({hits:2,n:11,lead:13}));
 ctx.fetch=async()=>({ok:true,json:async()=>({study:{buy:factors,sell:factors},rows:[],total:0})});
 c.rsDetails.open=true;
 send({type:'snapshot',data:{...sampleStats,reversal,paper:{selected:paper,aligned:paper}}});
 await new Promise(r=>setImmediate(r));
 assert.match(read(c.rsFactors),/2\/11 6.5分前/);
 assert.equal(c.rsJump.textContent,'1 / 3件的中 ›');
 assert.match(read(c.rsOutcomes),/70〜79点　1 \/ 2件/);
 assert.match(read(c.rsOutcomes),/100点　0 \/ 1件/);
 assert.match(read(c.rsPaper),/予測のみ/);
 for(const root of [c.rsPaper,c.paperSelected,c.paperAligned]){
  assert.match(read(root),/照合中/);assert.match(read(root),/履歴不一致 1件/);
  assert.match(read(root),/照合できた取引 1件（空白 2回）/);
 }
 assert.equal(c.winRate.textContent,'--%');assert(c.planReady.hidden);
});
test('sell stage labels, stats and expiry never override the strict signal or survive stale data',()=>{
 const {send,controls:c}=client();
 const side={score:43,raw:43,rawHeld:-1,held:0,weights:[14,28,10,21,5,22],mask:40,adjustment:0};
 const forecasts={closed:1,hits:1,misses:0,pending:0,excluded:0,rate:100,lead:10};
 const sellStages={yellow:forecasts,orange:forecasts,red:{...forecasts,lead:5}};
 const read=x=>[x.textContent,...x.children.map(read)].join(' ');
 for(const [level,label] of [[1,'黄・反転の兆し'],[2,'オレンジ・反転警戒'],[3,'赤・反転強警戒']]){
  const sellWatch={level,on:true,mask:6,ratio:[0,1.5,.75,.4][level],gap:.01,atr5:.02,window:{t:n-896000,deadline:n+4000,ratio:level===1?1.5:.75,redAt:level===3?n:null}};
  const current={t:n,eligible:'sell',sell:side,buy:side,sellWatch};
  send({type:'snapshot',data:{...data,reversal:{revision:level,current,threshold:70,sellStages}}});
  assert.equal(c.sellState.textContent,label);assert.match(c.sellMetrics.textContent,/2 \/ 3/);
  assert.match(c.sellTiming.textContent,/期限/);assert.match(read(c.sellChecks),/基本点 43点/);
  assert.equal(c.signal.textContent,'新規見送り');assert.equal(c.planReady.hidden,true);
 }
 assert.match(read(c.sellStats),/100.0% 5.0分/);
 send(tick(161.7,.04));assert.equal(c.sellTiming.textContent,'');assert.match(c.sellWatch.className,/level-0/);
 send(tick(161.7));assert.match(c.sellState.textContent,/反転強警戒/);
 const ref=tick(161.7);ref.quote.source='reference';send(ref);assert.equal(c.sellMetrics.textContent,'');
 send(tick(161.7,.007,4100));assert.equal(c.sellState.textContent,'判定待ち');
 send({...tick(161.7,.007,4200),market:'closed'});assert.equal(c.sellState.textContent,'市場休場');
});
test('sell stage CSV preserves one row per initial alert and distinct lead times',async()=>{
 const {controls:c,ctx}=client();
 let exported;
 const rows=[{t:n,mask:6,ratio:.85,raw:43,rawHeld:-1,red:{t:n+300000,mask:3,ratio:.5},forecast:'的中',turnAt:n+900000}];
 ctx.fetch=async path=>{assert.match(path,/view=sell-export/);return {ok:true,json:async()=>({rows})}};
 ctx.downloadCsv=(items,keys,kind)=>{exported={items,keys,kind}};
 await c.sellExport.onclick();
 assert.equal(exported.kind,'sell_stages');assert.equal(exported.items.length,1);
 const a=exported.items[0];assert.equal(a.highestStage,'赤');assert.equal(a.redTiming,'途中から赤');assert.equal(a.side,'sell');assert.equal(a.leadMinutes,'15.00');
 assert.equal(a.redLeadMinutes,'10.00');assert.equal(a.deadlineUTC,a.turnUTC);
 assert.equal(a.startUTC,a.orangeUTC);assert.match(a.initialFlags,/5分足終値/);
});
test('star appears only on an active, first-minute red in the correct direction and clears on expiry or bad data',()=>{
 const {send,controls:c}=client();
 const read=x=>[x.textContent,...x.children.map(read)].join(' ');
 const side={score:38,raw:38,rawHeld:-1,held:0,weights:[19,29,10,24,5,14],mask:40,adjustment:0};
 const stat={closed:3,hits:1,misses:2,pending:1,excluded:0,rate:33.3,lead:10};
 const stages={yellow:stat,orange:stat,red:stat,initialRed:{...stat,closed:2,rate:50},laterRed:{...stat,hits:0,closed:1,rate:0,lead:null}};
 const watch={level:3,on:true,mask:6,ratio:.4,gap:.01,atr5:.025,window:{t:n-896000,deadline:n+4000,ratio:.4,redAt:n-896000}};
 const inactive={...watch,window:null,level:0,on:false};
 let revision=0;
 function draw(eligible,w=watch,err=false){
  const current={t:n,buy:side,sell:side,eligible,buyWatch:eligible==='buy'?w:inactive,sellWatch:eligible==='sell'?w:inactive};
  send({type:'snapshot',data:{...data,reversal:{revision:++revision,threshold:70,current,buyStages:stages,sellStages:err?{error:true}:stages}}});
 }
 for(const [s,other] of [['sell','buy'],['buy','sell']]){
  draw(s);
  assert.equal(c[s+'State'].textContent,'赤★・初回から強警戒');
  assert.equal(c[other+'State'].textContent,'待機中');assert.equal(c[other+'Timing'].textContent,'');
  assert.match(c.stageScale.className,/level-3/);
  assert.match(read(c[s+'Stats']),/★ 初回から 1 \/ 2 50.0%/);
  assert.match(read(c[s+'Stats']),/途中から 0 \/ 1 0.0%/);
  draw(s,{...watch,level:2,ratio:.75});
  assert.equal(c[s+'State'].textContent,'オレンジ・反転警戒');
  draw(s,{...watch,window:{...watch.window,ratio:.75,redAt:n}});
  assert.equal(c[s+'State'].textContent,'赤・反転強警戒');
  assert.match(c[s+'Timing'].textContent,/赤 .*期限/);
 }
 draw('buy',watch,true);
 assert.equal(c.sellState.textContent,'記録停止');assert.match(c.buyState.textContent,/★/);
 assert.match(read(c.buyChecks),/EMA20を上抜け/);assert.match(read(c.buyChecks),/高値を上抜け/);
 assert.doesNotMatch(read(c.buyChecks),/下抜け/);
 assert.equal(c.signal.textContent,'新規見送り');assert.equal(c.planReady.hidden,true);
 send(tick(161.7,.04));assert.equal(c.buyTiming.textContent,'');assert.match(c.stageScale.className,/level-0/);
 send(tick(161.7));assert.match(c.buyState.textContent,/★/);
 send(tick(161.7,.007,4100));assert.equal(c.buyState.textContent,'判定待ち');assert.match(c.stageScale.className,/level-0/);
});
test('buy CSV and both history panes keep side, red timing and labels distinct',async()=>{
 const {controls:c,ctx,send}=client();
 const read=x=>[x.textContent,...x.children.map(read)].join(' ');
 const first={t:n,mask:6,ratio:.38,raw:38,rawHeld:-1,red:{t:n,mask:6,ratio:.38},forecast:'的中',turnAt:n+300000};
 const later={...first,ratio:.85,red:{...first.red,t:n+300000},turnAt:n+900000};
 const stat={closed:1,hits:1,misses:0,pending:0,excluded:0,rate:100,lead:10};
 const stages={yellow:stat,orange:stat,red:stat,initialRed:stat,laterRed:stat};
 send({type:'snapshot',data:{...data,reversal:{buyStages:stages,sellStages:stages}}});
 let exported;
 ctx.fetch=async path=>{
  const [,side,scope]=/view=(buy|sell)-(export|stages)/.exec(path);
  const rows=scope==='export'?[first,{...later,t:n-900000,red:null,turnAt:null,forecast:'不成立'}]:[side==='buy'?first:later];
  return {ok:true,json:async()=>({side,rows,total:rows.length})};
 };
 ctx.downloadCsv=(items,keys,kind)=>{exported={items,keys,kind}};
 await c.buyExport.onclick();
 assert.equal(exported.kind,'buy_stages');
 const [a,b]=exported.items;
 assert.equal(a.side,'buy');assert.equal(a.redTiming,'初回から赤★');
 assert.equal(a.startUTC,a.redUTC);assert.equal(a.redLeadMinutes,'5.00');
 assert.match(a.initialFlags,/高値を上抜け/);assert.equal(b.redTiming,'');
 c.buyHistory.open=true;c.sellHistory.open=true;
 await Promise.all([ctx.loadStageHistory('buy'),ctx.loadStageHistory('sell')]);
 assert.match(read(c.buyRows),/初回から赤★.*買い転換/);
 assert.match(read(c.sellRows),/途中から赤.*売り転換/);
 assert.doesNotMatch(read(c.sellRows),/★/);
});
