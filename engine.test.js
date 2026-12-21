import test from 'node:test';
import assert from 'node:assert/strict';
import {TF,DEFAULTS,validQuote,cleanBars,eventTime,eventState,classifyNews,fibonacci,volume,sizing,tradePlan,analyzeMarket,evaluateTrade,stats,normalizeSettings} from './engine.js';
const now=Date.UTC(2026,11,16,12);
const q={bid:159.99,ask:160.01,mid:160,spread:.02,time:now};
test('quote refuses null, missing sides, inverted spread, old market data and bad price',()=>{
 const r={...q,timestamp:now,marketState:'open'};
 assert.ok(validQuote(r,now,{requireMarket:true}));
 for(const x of [{bid:null},{ask:undefined},{ask:159},{timestamp:now-60000},{marketState:'closed'},{mid:null,bid:null},{mid:0},{stale:true}])assert.equal(validQuote({...r,...x},now,{requireMarket:true}),null)
});
test('confirmed closed candles only, duplicate and malformed candles rejected',()=>{
 const int=TF['5m'];const bars=Array.from({length:65},(_,i)=>({openTime:now-(65-i)*int,open:160,high:161,low:159,close:160.5}));const res=cleanBars([...bars,bars[0],{...bars.at(-1),openTime:now,isOpen:true},{...bars[0],open:null}],int,now);
 assert.equal(res.length,65);assert.equal(res.at(-1).time,now-int);
 assert.throws(()=>cleanBars(bars.slice(0,-4),int,now),/停止/);
});
test('numeric calendar timestamps and fresh risk state',()=>{
 assert.equal(eventTime({time:String(now/1000)}),now);
 const e={name:'test',time:now+600000};
 assert.equal(eventState([e],now,now).level,'warning');
 assert.equal(eventState([e],now,now+8*60000).level,'high');
 assert.equal(eventState([{time:now+120*60000}],now,now).level,'none');
 assert.equal(eventState([],now,now,'error').level,'unknown');
});
test('BOJ and Fed context not reversed',()=>{assert.equal(classifyNews('BOJ hawkish rate hike'),-1);assert.equal(classifyNews('Fed hawkish rate hike'),1);assert.equal(classifyNews('BOJ dovish rate cut'),1)});
test('missing/zero volume is not called low activity',()=>{assert.equal(volume(Array(21).fill({volume:null})).label,'データなし');assert.equal(volume(Array(21).fill({volume:0})).label,'比較不能')});
test('Fibonacci breakout and invalidated swing do not pretend to be pullbacks',()=>{
 const bars=Array.from({length:15},(_,i)=>({time:i,high:160+i*.01,low:159.9+i*.01,open:160,close:160}));bars[3].low=159;bars[10].high=161;
 assert.equal(fibonacci(bars,161.3,.05).status,'invalid');assert.equal(fibonacci(bars,158.8,.05).status,'invalid');assert.equal(fibonacci(bars,161.3,.05).direction,'neutral');
 assert.equal(fibonacci(bars,160.528,.05).nearest.ratio,.236);
});
test('sizing enforces margin and loss, 1000 units',()=>{
 const s=normalizeSettings({...DEFAULTS,limit:7000});const p=sizing(160,159.99,s);
 assert.equal(p.units,3000);assert.ok(p.margin<=25000);assert.ok(p.loss<=7000);
 assert.equal(sizing(160,159,s).units%1000,0);
 assert.equal(sizing(160,159,{...s,available:1000}).units,0);
});
test('entry side uses ask/bid and reward includes costs',()=>{
 const s={...DEFAULTS,minTarget:10,maxTarget:50};const b=tradePlan('buy',q,.14,{resistances:[],supports:[]},s);const sell=tradePlan('sell',q,.14,{resistances:[],supports:[]},s);
 assert.equal(b.entry,q.ask);assert.equal(sell.entry,q.bid);assert.ok(b.sl<q.bid);assert.ok(sell.sl>q.ask);assert.ok(b.rr<2.5/1.5);
});
test('null quote cannot produce a losing trade; quote preceding signal cannot close',()=>{const row={side:'buy',entry:160,stopLoss:159.8,takeProfit1:160.2,result:'監視中',time:new Date(now).toISOString()};assert.equal(evaluateTrade(row,{bid:null,ask:null,time:now},now),null);assert.equal(evaluateTrade(row,{bid:159.7,ask:159.72,time:now-1000},now),null);assert.equal(evaluateTrade(row,{bid:159.7,ask:159.72,time:now+1000},now+1000).result,'負け');assert.equal(evaluateTrade(row,{bid:160.3,ask:160.32,time:now+1000},now+1000).result,'勝ち')});
test('full journal statistics ignore pending and excluded',()=>{const a=[...Array(30).fill({result:'勝ち',pips:30}),...Array(70).fill({result:'負け',pips:-20}),{result:'監視中'},{result:'判定保留'}];const s=stats(a);assert.equal(s.winRate,30);assert.equal(s.pending,1);assert.equal(s.excluded,1);assert.equal(s.netPips,-500);assert.equal(s.closed,100)});
function fixtures(jmax){let seed=1;const rnd=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296};let bars;for(let j=0;j<=jmax;j++){bars={};for(const[tf,int]of Object.entries(TF)){let p=158;let b=[];for(let i=0;i<200;i++){let o=p,c=o+.014+(rnd()-.5)*.12,h=Math.max(o,c)+.065+rnd()*.065,l=Math.min(o,c)-.065-rnd()*.065;b.push({time:now-(200-i)*int,open:o,close:c,high:h,low:l,volume:100});p=c}bars[tf]=b}}const mid=bars['15m'].at(-1).close;return {bars,quote:{mid,bid:mid-.005,ask:mid+.005,spread:.01,time:now},settings:DEFAULTS,event:{level:'none'},news:{known:true,score:0},now}}
test('strict candidate can be reached and all gates must match',()=>{
 const f=fixtures(449),a=analyzeMarket(f);assert.equal(a.ready,true);assert.equal(a.signal,'買い候補');assert.equal(a.score.sell,0);assert.ok(a.checks.every(x=>x.pass));assert.ok(a.plan.pips>=30);assert.ok(a.plan.quantity.units>=1000);
 for(const patch of [{event:{level:'high',label:'指標'}},{news:{known:false}},{quote:{...f.quote,spread:.1}},{settings:{...DEFAULTS,available:100}},{settings:{...DEFAULTS,minTarget:70,maxTarget:80}}]){
  const blocked=analyzeMarket({...f,...patch});assert.equal(blocked.ready,false);assert.equal(blocked.plan,null);
 }
 const reversed=f.bars['1h'].map(x=>({...x,open:320-x.open,close:320-x.close,high:320-x.low,low:320-x.high}));
 const mixed=analyzeMarket({...f,bars:{...f.bars,'1h':reversed}});assert.equal(mixed.ready,false);assert.equal(mixed.checks.find(x=>x.id==='trend').pass,false);
 const opposite=analyzeMarket(fixtures(1));assert.ok(opposite.score.sell>0);assert.equal(opposite.ready,false);
});

test('aligned hourly range can support 30 pips without forcing target or increasing stop risk',()=>{
 const quote={bid:161.678,ask:161.685,mid:161.6815,spread:.007,time:now},st={resistances:[],supports:[]};
 const short=tradePlan('buy',quote,.073,st,DEFAULTS);
 const longer=tradePlan('buy',quote,.073,st,DEFAULTS,{aligned:true,hourAtr:.23,hourStructure:st});
 assert.equal(short.checks.target,false);assert.equal(longer.horizon,'1h');assert.ok(longer.pips>=30);assert.equal(short.sl,longer.sl);assert.equal(short.quantity.units,longer.quantity.units);assert.equal(longer.valid,true);
 assert.equal(tradePlan('buy',quote,.073,st,DEFAULTS,{aligned:false,hourAtr:.23}).checks.target,false);
 const capped=tradePlan('buy',quote,.073,st,DEFAULTS,{aligned:true,hourAtr:.23,hourStructure:{resistances:[161.8],supports:[]}});
 assert.equal(capped.valid,false);assert.ok(capped.tp1<=161.8);assert.ok(capped.tp2<=161.8);assert.equal(capped.bottleneck,'支持・抵抗');
 const sell=tradePlan('sell',quote,.073,st,DEFAULTS,{aligned:true,hourAtr:.23,hourStructure:{resistances:[],supports:[161.56]}});
 assert.equal(sell.valid,false);assert.ok(sell.tp1>=161.56);assert.ok(sell.tp2>=161.56);
 const near=tradePlan('buy',quote,.073,{resistances:[161.682],supports:[]},DEFAULTS,{aligned:true,hourAtr:.23});
 assert.equal(near.valid,false);assert.equal(near.pips,0);
});
test('stale live source never yields a candidate, reasons are explicitly unmet',()=>{
 const a=analyzeMarket({...fixtures(449),priceLive:false,dataDetail:'確定足待ち'});
 assert.equal(a.ready,false);assert.equal(a.plan,null);assert.equal(a.checks[0].pass,false);assert.match(a.reasons[0],/未成立.*確定足待ち/);
});
test('scheduled weekend gap is allowed; missing open-market candle is refused',()=>{
 const int=TF['1h'],fridayClose=Date.UTC(2026,11,18,22),sundayOpen=Date.UTC(2026,11,20,22);
 const b=Array.from({length:65},(_,i)=>({openTime:fridayClose-(65-i)*int,open:160,high:161,low:159,close:160.5}));
 const after={...b.at(-1),openTime:sundayOpen};
 assert.equal(cleanBars([...b,after],int,sundayOpen+int).length,66);
 assert.throws(()=>cleanBars([...b,{...after,openTime:sundayOpen+int}],int,sundayOpen+2*int),/欠落/);
});
test('overlapping announcements prefer strongest warning and nearest event',()=>{
 const a={name:'prior',time:now-14*60000},b={name:'next',time:now+2*60000};
 assert.equal(eventState([a,b],now,now).event.name,'next');
 assert.equal(eventState([a,b],now,now).level,'high');
});
test('exact boundaries remain valid but one tick beyond fails',()=>{
 const v=(ask)=>validQuote({bid:160,ask,timestamp:now},now);
 const check=ask=>analyzeMarket({...fixtures(1),quote:v(ask)}).checks.find(c=>c.id==='spread').pass;
 assert.ok(check(160.03));assert.ok(!check(160.031));
 assert.equal(sizing(160,159.91,{...DEFAULTS,limit:300}).units,3000);
 assert.equal(sizing(160,159.909,{...DEFAULTS,limit:300}).units,2000);
 const r=x=>tradePlan('buy',v(160.029),.127,{resistances:[x]},DEFAULTS);
 assert.ok(r(160.338).valid);assert.ok(!r(160.337).valid);
});
test('a second target extension is capped by confirmed hourly levels',()=>{
 const opt={hourAtr:.2,hourStructure:{resistances:[160.37],supports:[159.63]},aligned:true};
 assert.equal(tradePlan('buy',{bid:160,ask:160.007},.13,{},DEFAULTS,opt).tp2,160.37);
 assert.equal(tradePlan('sell',{bid:159.993,ask:160},.13,{},DEFAULTS,opt).tp2,159.63);
});
test('recent open-session gaps never feed EMA; contiguous history can recover',()=>{
 const int=TF['5m'],b=Array.from({length:80},(_,i)=>({openTime:now-(80-i)*int,open:160,close:160,low:159.95,high:160.05}));
 assert.throws(()=>cleanBars(b.filter((_,i)=>i!==75),int,now),/欠落/);
 assert.equal(cleanBars(b.filter((_,i)=>i!==9),int,now).length,70);
});
test('a completed bar invalidating a swing prevents a subsequent false pullback',()=>{
 const b=Array.from({length:15},(_,i)=>({time:i,high:160.1,low:159.9,open:160,close:160}));
 b[3].low=159;b[10].high=161;b[13].low=158.9;b[14].close=160.01;
 const a=fibonacci(b,160,.2);assert.equal(a.status,'invalid');assert.equal(a.confirmed,false);assert.deepEqual(a.levels,[]);
 assert.equal(classifyNews('Fed rules out rate cut'),0);
});
