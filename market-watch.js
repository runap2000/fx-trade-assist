/** Advisory-only market context, not an entry rule or a forecast. */
import {atr,ema,rsi,stoch,round,price,finite} from './engine.js';

const ja=d=>d==='buy'?'上昇':d==='sell'?'下降':'横ばい';
const other=d=>d==='buy'?'sell':'buy';
const none=(label='有効なライブ価格・確定足を確認中')=>({level:0,direction:null,label,reasons:[]});

// Shared by the existing alert and the two independent simulation scores.
// Keep both sides observable, even when the 15-minute anchor is neutral.
export function reversalFlags(b,q,direction){
 if(!b||b.length<60||!price(q?.mid))return null;
 const c=b.map(x=>x.close),a=atr(b),s=stoch(b),r=rsi(c,7),old=rsi(c.slice(0,-2),7);
 if(![a,s.k,s.d,r,old].every(Number.isFinite)||a<=0)return null;
 const sg=direction==='buy'?1:-1;
 const priorRange=b.slice(-4,-1),boundary=direction==='buy'?jaBoundary(priorRange,'high'):jaBoundary(priorRange,'low');
 const signed=(p,ref)=>(p-ref)*sg;
 const buf=Math.max(.003,a*.1),last=b.at(-1),e5=ema(c,20);
 const rWeak=(r-old)*sg>=5,stWeak=(s.k-s.d)*sg>=2;
 const move=Math.max(...b.slice(-4).map(x=>signed(q.mid,x.close)))>=a*.45;
 const liveBreak=signed(q.mid,boundary)>buf,closeBreak=signed(last.close,boundary)>buf,emaCross=signed(q.mid,e5)>buf;
 return [rWeak,stWeak,move,emaCross,liveBreak,closeBreak];
}

// Anchor on the recent established 15m trend, falling back to the hourly
// trend in mixed conditions. The anchor is independent of the entry score.
export function reversalWatch(bars,trends,q,{live=true,maxSpread=.03}={}){
 if(!live||!price(q?.mid)||!finite(q?.spread)||q.spread<0||q.spread>maxSpread+1e-10)return none();
 const b=bars['5m'],m=bars['15m'];
 if(!b||b.length<60||!m||m.length<60)return none();
 const prior=m.slice(0,-1).map(x=>x.close),e20=ema(prior,20),e50=ema(prior,50),slope=e20-ema(prior.slice(0,-3),20);
 const previous=prior.at(-1)>e20&&e20>e50&&slope>0?'buy':prior.at(-1)<e20&&e20<e50&&slope<0?'sell':'neutral';
 const anchor=previous!=='neutral'?previous:trends['15m'].direction!=='neutral'?trends['15m'].direction:trends['1h'].direction;
 if(anchor==='neutral')return none('明確な基準トレンドなし');
 const direction=other(anchor),flags=reversalFlags(b,q,direction);
 if(!flags)return none();
 const [rWeak,stWeak,move,emaCross,liveBreak,closeBreak]=flags;
 const reasons=[];
 if(rWeak)reasons.push('5分RSI7の勢いが反対方向へ変化');
 if(stWeak)reasons.push('5分ストキャス K/D が反対方向');
 if(move)reasons.push('直近4本の終値から逆方向へ5分ATRの0.45倍以上');
 if(emaCross)reasons.push('ライブ価格が5分EMA20の反対側');
 if(liveBreak)reasons.push('直近3本の'+(direction==='buy'?'高値を上抜け':'安値を下抜け'));
 if(closeBreak)reasons.push('5分確定足でもブレイク');
 let level=0;
 if((rWeak||stWeak)&&(move||liveBreak)&&(rWeak&&stWeak||emaCross||liveBreak))level=1;
 if(level&&((liveBreak&&(emaCross||closeBreak))||(emaCross&&trends['5m'].direction===direction)))level=2;
 if(level>=2&&previous===anchor&&trends['15m'].direction===direction){level=3;reasons.push('15分確定足のトレンドも反対方向')}
 if(!level)return none('反転の兆しなし（基準：'+ja(anchor)+'）');
 return {level,direction,anchor,label:(direction==='buy'?'上昇':'下降')+['','反転の兆し','反転警戒強化','方向変化を15分足でも確認'][level],reasons,barTime:b.at(-1).time};
}
function jaBoundary(b,k){return k==='high'?Math.max(...b.map(x=>x.high)):Math.min(...b.map(x=>x.low))}

// Closed interval intersection: touching endpoints also count, never force a direction.
export function zoneOverlap(zones){
 const b=zones?.buy,s=zones?.sell;
 const valid=z=>price(z?.low)&&price(z?.high)&&z.low<=z.high;
 if(!valid(b)||!valid(s))return null;
 const low=Math.max(b.low,s.low),high=Math.min(b.high,s.high);
 return low<=high?{low,high}:null;
}

// Keep reference zones tied to confirmed market structure, never fabricate
// prices when no nearby support/resistance is present. No orders/SL/TP.
export function marketWatch(bars,trends,structure,q,{live=true,maxSpread=.03}={}){
 const dirs=['1h','15m','5m'].map(k=>trends[k]?.direction||'neutral');
 const up=dirs.filter(x=>x==='buy').length,down=dirs.filter(x=>x==='sell').length;
 const direction=up===3?'buy':down===3?'sell':up>=2?'buy':down>=2?'sell':'neutral';
 const label=up===3?'上昇・3つの時間足が一致':down===3?'下降・3つの時間足が一致':up>=2?'上昇寄り・時間足不一致':down>=2?'下降寄り・時間足不一致':'方向混在・明確な優勢なし';
 const b=bars['15m'],a=atr(b);
 if(!live||!price(q?.mid)||!finite(q?.spread)||q.spread>maxSpread+1e-10||!Number.isFinite(a)||a<=0)return {label,direction,zones:null,reason:'価格・確定足またはスプレッドを確認中'};
 const half=a*.20,limit=a*2;
 // Raw pivot levels are included even if current price sits in their bands.
 const recent=b.slice(-80);
 const levels=[{value:trends['15m'].e20,source:'15分EMA20'},{value:trends['15m'].e50,source:'15分EMA50'}];
 for(let i=2;i<recent.length-2;i++){
  const x=recent[i],neighbors=[recent[i-2],recent[i-1],recent[i+1],recent[i+2]];
  if(neighbors.every(y=>x.low<y.low))levels.push({value:x.low,source:'直近の確定支持',side:'buy'});
  if(neighbors.every(y=>x.high>y.high))levels.push({value:x.high,source:'直近の確定抵抗',side:'sell'});
 }
 const zone=side=>{
  const sg=side==='buy'?1:-1;
  const candidates=levels.filter(x=>price(x.value)&&(!x.side||x.side===side)&&(q.mid-x.value)*sg>=-half&&Math.abs(q.mid-x.value)<=limit)
   .sort((x,y)=>Math.abs(x.value-q.mid)-Math.abs(y.value-q.mid));
  const ref=candidates[0];if(!ref)return null;
  const low=round(ref.value-half),high=round(ref.value+half);
  return {low,high,source:ref.source,status:q.mid>=low&&q.mid<=high?'価格帯内':side==='buy'?'下方の監視帯':'上方の監視帯',distancePips:round(Math.max(0,side==='buy'?(q.mid-high)/.01:(low-q.mid)/.01),1)};
 };
 const zones={buy:zone('buy'),sell:zone('sell')};
 const shared=!!zones.buy&&zones.buy.source===zones.sell?.source&&zones.buy.source.includes('EMA');
 return {label,direction,zones,overlap:zoneOverlap(zones),shared,reason:(shared?'両帯は同じEMAが基準です。':'')+'確定足EMA・支持抵抗の近傍（15分ATR±0.2倍）。到達しても売買条件成立ではありません。'};
}

// Two consecutive valid evaluations for early warning, instant escalation,
// then no repeat for the same direction/level within 15 minutes.
export function reversalNotifier(cooldown=15*60000){
 let pending='',n=0;const sent=new Map();
 return (watch,now=Date.now())=>{
  if(!watch?.level||!watch.direction){pending='';n=0;return false}
  const key=watch.direction+'|'+watch.level;
  if(pending===key)n++;else{pending=key;n=1}
  if(watch.level===1&&n<2)return false;
  if(sent.has(key)&&now-sent.get(key)<cooldown)return false;
  // Do not repeat an unchanged warning after cooldown.
  if(n>2)return false;
  sent.set(key,now);return true;
 };
}
