/**
 * Offline replay of the v6 technical rules. This is NOT a live feed, historical news
 * backtest or execution simulation. No network and no future candles in the signal.
 * node backtest.js candles.json [spreadJPY] [slippageJPY]
 */
import fs from 'node:fs/promises';
import {VERSION,TF,barsCurrent,DEFAULTS,timestamp,cleanBars,analyzeMarket,stats,round,finite,price,normalizeSettings} from './engine.js';
const filename=process.argv[2];if(!filename){console.error('Usage: npm run backtest -- candles.json [spreadJPY] [slippageJPY]');process.exit(1)}
const data=JSON.parse(await fs.readFile(filename,'utf8'));
const spread=Number(process.argv[3]??'.02'),slippage=Number(process.argv[4]??'.01');
if(!finite(spread)||spread<0||spread>.2||!finite(slippage)||slippage<0||slippage>.2)throw Error('spread/slippage are JPY 0–0.2');
const settings=normalizeSettings({...DEFAULTS,...data.settings,slippage});
const raw={};
for(const k of Object.keys(TF)){
 if(!Array.isArray(data.bars?.[k]))throw Error(k+' bars missing');
 raw[k]=data.bars[k].filter(b=>Number.isFinite(timestamp(b.openTime??b.timestamp))&&b.isOpen!==true&&[b.open,b.high,b.low,b.close].every(price)).sort((a,b)=>timestamp(a.openTime??a.timestamp)-timestamp(b.openTime??b.timestamp));
}
let open=null,results=[],decisions=0,skipped=0,lastTradeKey='',previousTime=0,first=null,last=null;
const close=(result,reason,exitPrice,t)=>{results.push({...open,result,resultReason:reason,exitPrice,closedAt:new Date(t).toISOString(),pips:exitPrice===null?null:round((exitPrice-open.entry)*(open.side==='buy'?1:-1)/.01,1)});open=null};
for(const row of raw['5m']){
 const t=timestamp(row.openTime??row.timestamp)+TF['5m'];if(!first)first=t;last=t;
 if(open){
  if(previousTime&&t-previousTime>TF['5m']*1.5)close('判定保留','データ欠落',null,t);
  else if(t-timestamp(open.time)>24*3600000)close('判定保留','24時間経過',null,t);
  else{
   // Input OHLC assumed midpoint. Convert extrema to executable bid/ask approximation.
   const buy=open.side==='buy',lo=Number(row.low)+(buy?-spread/2:spread/2),hi=Number(row.high)+(buy?-spread/2:spread/2);
   const sl=buy?lo<=open.stopLoss:hi>=open.stopLoss,tp=buy?hi>=open.takeProfit1:lo<=open.takeProfit1;
   if(sl&&tp)close('判定保留','同一5分足でTP/SL双方到達',null,t);
   else if(sl)close('負け','SL到達・仮定の滑り',open.stopLoss+(buy?-slippage:slippage),t);
   else if(tp)close('勝ち','TP1到達・仮定の滑り',open.takeProfit1+(buy?-slippage:slippage),t);
  }
 }
 previousTime=t;
 if(open||t%TF['15m']!==0)continue;
 try{
  const bars={};for(const [key,int] of Object.entries(TF)){const closed=raw[key].filter(x=>timestamp(x.openTime??x.timestamp)+int<=t).slice(-205);bars[key]=cleanBars(closed,int,t)}
  if(!barsCurrent(bars,t,0)){skipped++;continue}
  const mid=Number(row.close),quote={mid,bid:mid-spread/2,ask:mid+spread/2,spread,time:t};
  // Calendar/news are NOT inferred from candles. This scenario explicitly excludes those guards.
  const a=analyzeMarket({bars,quote,settings,event:{level:'none',label:'リプレイでは対象外'},news:{known:true,score:0},now:t});decisions++;
  if(a.ready&&a.barKey!==lastTradeKey){lastTradeKey=a.barKey;open={version:VERSION+'-replay',side:a.direction,time:new Date(t).toISOString(),entry:a.plan.entry,stopLoss:a.plan.sl,takeProfit1:a.plan.tp1,result:'監視中'}}
 }catch{skipped++}
}
if(open)close('判定保留','データ末尾・未確定',null,last);
console.log(JSON.stringify({method:'テクニカルのみの仮定リプレイ。経済指標・ニュース・実際のBid/Ask・約定・相場急変の完全再現なし。成績は実運用に外挿できません。',spread,slippage,first:new Date(first).toISOString(),last:new Date(last).toISOString(),decisions,skipped,stats:stats(results),results},null,2));
