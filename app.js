'use strict';
const $=id=>document.getElementById(id);
const num=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
const fmt=(v,n=3)=>num(v)?Number(v).toFixed(n):'---';
const dir=x=>x==='buy'?'買い':x==='sell'?'売り':'中立';
const time=v=>num(v)||typeof v==='string'&&v?new Date(v).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo',hour12:false}):'---';
const eventTime=e=>{const r=e?.time??e?.timestamp??e?.date??e?.datetime??e?.releaseTime??e?.release_time??e?.utcDate??e?.eventTime??e?.event_time;if(r==null||r==='')return NaN;const n=typeof r==='number'||/^\d{10,13}$/.test(String(r))?Number(r):Date.parse(r);return Number.isFinite(n)?(n<1e12?n*1000:n):NaN};
let latest=null,liveQuote=null,latestPosition=null,ws=null,reconnectTimer=null,connected=false,serverOffset=0,packetAt=0,tickValid=false,settingsDirty=false,posDirty=false,loadedSettings=false,loadedPos=false,records=[],journalRevision=-1,fetchingJournal=false,toastTimer=null,loggingOut=false,soundEnabled=localStorage.getItem('fx_sound_enabled')==='true',audio=null,previousCandidate='',pushEnabled=false,previousReversal=null,lastReversalSound=0;
function set(id,value){$(id).textContent=value??'---'}
function el(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n}
function pill(id,text,kind='neutral'){set(id,text);$(id).className='pill '+kind}
function notice(id,text,warn=false){set(id,text);$(id).className='notice'+(warn?' warn':'')}
function toast(s){clearTimeout(toastTimer);set('toast',s);$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,4200)}
async function api(route,body,signal){const r=await fetch(route,{signal,cache:'no-store',credentials:'same-origin',...(body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})});if(r.status===401){loggingOut=true;location.assign('/login');throw Error('再ログインしてください')}const d=await r.json();if(!r.ok)throw Error(d.error||'処理に失敗しました');return d}
let contextAt=0,watchValid=false,contextValid=false,haveClock=false,autoDay=true;
function syncClock(t){
 // Buffering cannot make an older server packet younger on an established connection.
 const offset=t-Date.now();
 if(!Number.isFinite(offset))return;
 if(!haveClock||offset>serverOffset)serverOffset=offset;
 haveClock=true;
}
function now(){return Date.now()+serverOffset}
function displayFresh(){return !!(connected&&liveQuote&&latest?.market==='open'&&now()-liveQuote.time<=45000&&Date.now()-packetAt<=15000)}
function fresh(){return displayFresh()&&liveQuote.source==='stream'&&latest?.feed==='connected'&&now()-liveQuote.time<=5000}
function isReady(a){return fresh()&&tickValid&&a?.ready&&a.plan&&now()-a.updatedAt<=15000&&latest?.event?.level==='none'}
function currentAnalysis(){
 const a=latest?.analysis||{};
 if(latest?.market==='closed')return {...a,state:'closed',signal:'市場休場',ready:false,plan:null,reasons:['外国為替市場は休場中です。新規売買の判定を停止しています。']};
 if(!connected)return {state:'blocked',signal:'接続待ち',ready:false,reasons:['通信接続が確認できないため、古い判断は表示しません。']};
 if(!displayFresh())return {state:'blocked',signal:'価格待ち',ready:false,reasons:['最新価格が取得できていません。']};
 if(now()-a.updatedAt>90000)return {state:'blocked',signal:'分析待ち',ready:false,reasons:['分析結果が古くなりました。再判定を待ってください。']};
 if(!fresh())return {...a,state:'blocked',signal:'価格待ち',direction:'neutral',forecast:'neutral',ready:false,plan:null,previewPlan:null,zone:null,checks:[],reasons:['ライブ価格の更新待ちです。新しい価格で再判定します。']};
 if(a.ready&&!isReady(a)||a.state==='watch'&&(!fresh()||!watchValid||now()-contextAt>15000||latest.event?.level!=='none'))return {...a,state:'blocked',signal:'再判定待ち',ready:false,plan:null,zone:null,checks:(a.checks||[]).map(c=>c.id==='data'?{...c,pass:false,detail:'価格またはリスク条件の再確認待ち'}:c),reasons:['最新価格またはリスク条件が変化しました。分析を更新します。']};
 return a;
}
function renderQuote(){const f=fresh(),q=displayFresh()?liveQuote:null,age=q?Math.max(0,Math.floor((now()-q.time)/1000)):null;set('price',fmt(q?.mid));set('bid',fmt(q?.bid));set('ask',fmt(q?.ask));set('spread',q?fmt(q.spread/.01,1)+'pips':'---');const label=latest?.market==='closed'?'市場休場':f?'リアルタイム':q?(age>=5?'価格更新遅延':q.source==='reference'?'補助取得':'ライブ復旧待ち'):connected?'価格確認中':'再接続中';pill('connection',label,f?'ok':'warn');set('freshness',q?'価格更新 '+age+'秒前'+(q.source==='reference'?'（補助価格・判定には不使用）':''):'有効な価格を待っています')}
function playSound(kind='buy'){if(!soundEnabled)return;try{const AC=window.AudioContext||window.webkitAudioContext;audio=audio||new AC();audio.resume().catch(()=>{});const seq=kind==='reversal'?[660,450,660]:kind==='sell'?[760,540]:[540,760];seq.forEach((freq,i)=>{const o=audio.createOscillator(),g=audio.createGain(),t=audio.currentTime+i*.18;o.frequency.value=freq;g.gain.setValueAtTime(.001,t);g.gain.exponentialRampToValueAtTime(.16,t+.025);g.gain.exponentialRampToValueAtTime(.001,t+.14);o.connect(g);g.connect(audio.destination);o.start(t);o.stop(t+.16)})}catch(e){toast('音声の再生に対応していません')}}
function renderDecision(a){
 const status=['buy','sell','watch','wait','blocked','closed'].includes(a.state)?a.state:'wait';
 $('decision').className='decision '+status;set('signal',a.signal||'データ確認中');set('signalIcon',status==='buy'?'↑':status==='sell'?'↓':status==='blocked'?'!':status==='closed'?'○':status==='watch'?'…':'—');
 const reasons=a.reasons||[];set('decisionReason',a.ready?'全ての条件が成立しました。現在の価格・資金・注文内容を確認してください。':reasons.length?reasons[0]:'条件が揃うまで待機します。');
 const checks=Array.isArray(a.checks)?a.checks:[],passed=checks.filter(x=>x.pass).length;set('passed',checks.length?passed+' / '+checks.length:'-- / --');$('progressFill').style.width=checks.length?(100*passed/checks.length)+'%':'0%';
 set('checkSummary',checks.length?passed+'項目クリア':'判定保留');
 const root=$('checks');root.replaceChildren();
 if(!checks.length)root.append(el('div','empty',reasons[0]||'判定待ち'));
 else for(const c of [...checks].sort((x,y)=>Number(x.pass)-Number(y.pass))){const row=el('div','check'),mark=el('span','mark'+(c.pass?' pass':''),c.pass?'✓':'!'),copy=el('div','');copy.append(el('strong','',(c.pass?'成立：':'未成立：')+c.label),el('small','',c.detail));row.append(mark,copy);root.append(row)}
 const p=a.ready?a.plan:null; $('planReady').hidden=!p;$('planEmpty').hidden=!!p;pill('planStatus',p?'条件成立':'未成立',p?'ok':'neutral');
 if(p){set('planEntry',fmt(p.entry));set('planSL',fmt(p.sl));set('planTP1',fmt(p.tp1));set('planTP2',Math.abs(p.tp2-p.tp1)<.0005?'TP1と同じ':fmt(p.tp2));set('targetPips',fmt(p.pips,1)+' pips');set('rr','1 : '+fmt(p.rr,2));set('planLot',fmt(p.quantity.lot,1)+' Lot');set('planRisk','参考上限 '+p.quantity.units.toLocaleString()+'通貨 / 推定損失 '+p.quantity.loss.toLocaleString()+'円 / 必要証拠金 約'+p.quantity.margin.toLocaleString()+'円（滑り余裕を含む。実際の損失は超過し得ます）')}
 const key=p?a.direction+'|'+a.barKey:'';if(key&&key!==previousCandidate&&previousCandidate!==null)playSound(a.direction);previousCandidate=key;
}
// A descriptive overlay only. It cannot produce a trade candidate or alter a plan.
const bandText=z=>fmt(z.low)+'〜'+fmt(z.high)+'円';
const zoneTone=(support,z)=>z?.mixed?'ch-mixed':support?'ch-up':'ch-down';
const signedPips=v=>num(v)?(v>0?'+':'')+fmt(v,1)+' pips':'未確定';
function bandPosition(z,support,mid){
 const d=support?mid-z.high:z.low-mid;
 if(d>1e-9)return 'あと '+(d<.001?'0.1 pips未満':fmt(d*100,1)+' pips');
 if(support?mid<z.low:mid>z.high)return support?'下抜け中':'上抜け中';
 return '帯の中';
}
function bandList(m,mid){
 const list=$('insightLevels');list.replaceChildren();
 for(const [side,heading] of [['support','下で反発するなら'],['resistance','上で反落するなら']]){
  list.append(el('h3','',heading));
  if(!m[side].length)list.append(el('small','','近くに根拠のある価格帯がありません。'));
  for(const [i,z] of m[side].entries()){
   const isLow=side==='support',row=el('div','ch-level '+zoneTone(isLow,z)),line=el('div','statusline');
   line.append(el('b','','第'+(i+1)+'候補　'+bandText(z)),el('span','',bandPosition(z,isLow,mid)));
   row.append(line,el('small','',z.sources.join('・')+(z.mixed?'　上下の帯が重複':'')));
   list.append(row);
  }
 }
 set('insightAsOf',time(m.start)+' 確定分（日本時間）　接近の目安は帯の手前 '+fmt(m.near*100,1)+' pips です。');
}
let insightKey='';
function renderInsight(a,valid){
 const m=latest?.insight,mid=liveQuote?.mid,t=now();
 const ok=valid&&m&&num(mid)&&liveQuote.time<=t&&t>=m.start&&t<m.start+300000&&liveQuote.time>=m.start&&liveQuote.time<m.start+300000;
 const key=ok?JSON.stringify([m,mid,a.trend?.['15m']?.direction,a.trend?.['1h']?.direction,a.earlyReversal?.label,a.regime,latest.event?.level,latest.news?.known,latest.news?.score]):'wait-'+latest?.market+'-'+fresh();
 if(key===insightKey)return;
 insightKey=key;
 $('insightLive').hidden=!ok;$('insightWait').hidden=!!ok;
 if(!ok){
  const closed=latest?.market==='closed';
  pill('insightStatus',closed?'休場中':fresh()?'確認中':'価格待ち');
  set('insightWait',closed?'市場の再開後に更新します。':fresh()?'確定足とスプレッドを確認中です。':'新しい配信価格を受け取るまで、見解を保留します。');
  for(const id of ['Context','Kind','Distance','Range','Source','Reading','Change','Caution','AsOf'])set('insight'+id,'');
  $('insightLevels').replaceChildren();return;
 }
 const trend=tf=>a.trend?.[tf]?.direction,up=trend('15m')==='buy'&&trend('1h')==='buy',down=trend('15m')==='sell'&&trend('1h')==='sell';
 const move=mid-m.anchor,limit=Math.max(.001,m.atr*.1),fall=move<=-limit,rise=move>=limit;
 const recent=m.anchor-m.priorClose,quiet=!fall&&!rise;
 const lastDown=quiet&&recent<=-2*limit,lastUp=quiet&&recent>=2*limit;
 const downDist=mid-(m.support[0]?.high??-Infinity),upDist=(m.resistance[0]?.low??Infinity)-mid;
 const support=fall||lastDown||(quiet&&!lastUp&&downDist<=upDist),ladder=support?m.support:m.resistance;
 const [z]=ladder;
 pill('insightStatus',fall?'下落中':rise?'上昇中':'小動き');
 const bias=up?'15分足と1時間足はともに上向き':down?'15分足と1時間足はともに下向き':'15分足と1時間足に共通の方向はありません';
 const hint=fall?(up?'今の下げが押し目になるかを見ています。':down?'反発しても、一時的な戻りの可能性があります。':'まず下げ止まるかを見ています。'):
  rise?(down?'短期の上げが戻りになるかを見ています。':up?'反落しても、一時的な押しの可能性があります。':'まず上げ止まるかを見ています。'):lastDown?'直近の5分足は下落し、今は小動きです。':lastUp?'直近の5分足は上昇し、今は小動きです。':'直近の5分足終値からは小動きです。';
 set('insightContext',bias+'。'+hint);
 $('insightFocus').hidden=!z;
 if(z){
  const through=support?mid<z.low:mid>z.high;
  $('insightFocus').className='ch-focus '+zoneTone(support,z);
  set('insightKind',z.mixed?'上下の候補が重なる帯':support?(up?'押し目の候補':'反発の候補'):(down?'戻りの候補':'反落の候補'));
  set('insightRange',bandText(z));set('insightSource',z.sources.join('・'));
  set('insightDistance',bandPosition(z,support,mid));
  const recover=fmt(support?z.high:z.low)+'円'+(support?'より上で陽線':'より下で陰線');
  const broken=fmt(support?z.low:z.high)+'円'+(support?'を下回って':'を上回って');
  set('insightReading',z.mixed?'支持と抵抗が近く、方向を絞れません。5分足がどちらに抜けるかを待ちます。':
   (through?'いまは帯を抜けています。':'この帯に触れた後、')+'5分足が'+recover+'で引ければ、'+(support?'反発':'反落')+'の兆しです。');
  const ahead=ladder.slice(1).find(x=>support?mid>=x.low:mid<=x.high);
  const follow=ahead?'次に見るのは'+bandText(ahead)+(ahead.mixed?'（上下が重なる帯）':'')+'です。':'次の候補は再計算を待ちます。';
  set('insightChange',z.mixed?'この帯では接近通知と反応の記録を見送ります。':broken+'5分足が確定したら、この見方は取り消します。'+follow);
 }else{
  set('insightRange','');set('insightReading',(support?'下側':'上側')+'に、反転の根拠となる近い価格帯が見当たりません。');set('insightChange','次の5分足の確定を待ちます。');
 }
 const notes=[];
 if(latest.event?.level!=='none')notes.push('経済指標の警戒中、または予定を確認中です。');
 if(a.regime==='急変動')notes.push('急変動中です。価格帯を一気に通過することがあります。');
 if(latest.news?.known===false||Math.abs(latest.news?.score)>=1.5)notes.push('ニュースの影響を確認してください。');
 for(const e of m.events||[]){
  const low=e.side==='support';
  notes.push('直近の5分足は'+bandText(e)+(e.kind==='broken'?(low?'を下抜けました。':'を上抜けました。'):(low?'で反発して引けました。':'で反落して引けました。')));
 }
 if(a.earlyReversal?.level)notes.push(a.earlyReversal.label);
 $('insightCaution').hidden=!notes.length;set('insightCaution',notes.join(' '));
 if($('insightDetail').open)bandList(m,mid);
}
$('insightDetail').addEventListener('toggle',()=>{insightKey='';renderMarketWatch(currentAnalysis())});
let historyKey='',historyPending=false;
function reactionLabel(r){
 return r.status==='excluded'?'集計外（'+r.reason+'）':!r.status?'追跡中':(r.status==='hit'?'反応あり':'基準未達')+'　15分後 '+signedPips(r.change);
}
async function reactionHistory(){
 if(!$('reactionDetail').open||historyPending)return;
 historyPending=true;
 const key=historyKey;
 try{
  const {rows=[],active=[]}=await api('/api/zone-history');
  const target=$('reactionRows');target.replaceChildren();
  for(const r of [...active,...rows]){
   const up=r.side==='support',row=el('div','ch-level '+zoneTone(up));
   row.append(el('small','',time(r.time)+'　'+(up?'反発':'反落')+' 第'+r.rank+'候補'),el('b','',bandText(r)),el('small','',r.source),el('div','',reactionLabel(r)));
   if(r.status!=='excluded')row.append(el('small','','到達 '+fmt(r.mid)+'円　最大'+(up?'反発 ':'反落 ')+fmt(r.best,1)+' pips　基準 '+fmt(r.threshold,2)+' pips'));
   target.append(row);
  }
 }catch{set('reactionRows','履歴の読み込みに失敗しました。開き直して再読込できます。')}
 finally{historyPending=false;if(key!==historyKey)void reactionHistory()}
}
$('reactionDetail').addEventListener('toggle',()=>void reactionHistory());
function renderReaction(s){
 set('reactionCount',s?'集計 '+s.n+'件':'確認中');
 if(!s){set('reactionSummary','集計を確認中です。');return}
 const result=s.n?'反応あり '+s.hits+' / '+s.n+'件':'まだ15分後の結果はありません。';
 set('reactionSummary',(s.error?s.error+'。 ':'')+result+'　追跡中 '+s.active+'件　集計外 '+s.excluded+'件');
 const key=[s.latest?.time,s.latest?.status,s.active,s.n,s.excluded].join('/');
 if(key!==historyKey){historyKey=key;void reactionHistory()}
}
function renderMarketWatch(a){
 const valid=fresh()&&contextValid&&now()-contextAt<=15000&&num(liveQuote.spread)&&liveQuote.spread<=(latest.settings?.maxSpread??.03)+1e-10;
 renderInsight(a,valid);
 renderReversal(valid||!!latest?.reversal?.paperOnly&&fresh()&&num(liveQuote.spread)&&liveQuote.spread<=(latest.settings?.maxSpread??.03)+1e-10);
 const m=valid?a.marketWatch:null,w=valid?a.earlyReversal:null;
 pill('watchStatus',m?.zones?'監視中':'確認中',m?.zones?'ok':'neutral');
 notice('marketDirection',m?'USD/JPY：'+m.label:'USD/JPY：最新データ確認中');
 notice('earlyReversal',w?'反転監視：'+w.label:'反転監視：最新データ確認中',!!w?.level);
 set('reversalReasons',w?.reasons?.join(' ／ ')||'');
 for(const [key,id] of [['buy','buyZone'],['sell','sellZone']]){
  const z=m?.zones?.[key],mid=liveQuote?.mid;
  const status=z?(mid<z.low?'上方の監視帯':mid>z.high?'下方の監視帯':'価格帯内'):'';
  set(id,z?fmt(z.low)+'〜'+fmt(z.high):'---');set(id+'Reason',z?z.source+' · '+status:m?.zones?'近傍の有効水準なし':'確認中');
 }
 // Use the latest live mid for membership; the server computes the interval.
 const overlap=m?.zones&&m.overlap;
 if($('zoneOverlap')){
  $('zoneOverlap').hidden=!overlap;
  if(overlap){const mid=liveQuote?.mid,inside=num(mid)&&mid>=overlap.low&&mid<=overlap.high;
   notice('zoneOverlap','買い・売り監視帯の重複：'+fmt(overlap.low)+'〜'+fmt(overlap.high)+'（'+(inside?'現在価格は重複帯内':'現在価格は重複帯外')+'）。方向を決める水準ではありません。',true)}
 }
 set('watchNote',m?.reason||'監視価格帯は参考水準。到達しても売買判定は成立しません。');
 const key=w?.level?w.direction+'|'+w.level:'';
 if(key&&previousReversal!==null&&key!==previousReversal&&Date.now()-lastReversalSound>=15000){if(soundEnabled)playSound('reversal');lastReversalSound=Date.now()}previousReversal=key;
}
function renderTechnical(a){
 renderMarketWatch(a);
 for(const [key,id] of [['5m','tf5'],['15m','tf15'],['1h','tf60']]){const d=a.trend?.[key]?.direction;set(id,d==='buy'?'↑ 上向き':d==='sell'?'↓ 下向き':d==='neutral'?'→ 横ばい':'—');$(id).className=d==='buy'?'green':d==='sell'?'red':''}
 pill('regime',a.regime||'未判定',a.regime==='トレンド'?'ok':a.regime?'warn':'neutral');
 const s=a.score||{},c=a.count||{},b=s.buy||0,v=s.sell||0,total=b+v;set('buyScore',s.buy??'--');set('sellScore',s.sell??'--');$('buyBar').style.width=total?100*b/total+'%':'0%';$('sellBar').style.width=total?100*v/total+'%':'0%';set('buyCount',c.buy??'--');set('sellCount',c.sell??'--');set('neutralCount',c.neutral??'--');const ct=(c.buy||0)+(c.neutral||0)+(c.sell||0);for(const [id,k] of [['countBuyBar','buy'],['countNeutralBar','neutral'],['countSellBar','sell']])$(id).style.width=ct?(100*(c[k]||0)/ct)+'%':'0%';
 notice('reversal','反転警戒：'+(a.reversal||'分析待ち'),!!a.reversal&&a.reversal!=='変化なし');
 const list=$('indicators');list.replaceChildren();for(const r of a.rows||[]){const row=el('div','indicator');row.append(el('b','',r.name+' · '+(typeof r.value==='string'&&['buy','sell','neutral'].includes(r.value)?dir(r.value):r.value)),el('b',r.direction==='buy'?'green':r.direction==='sell'?'red':'amber',dir(r.direction)),el('div','detail',r.detail+' / '+(r.direction==='neutral'?'加点なし':r.points+'点')));list.append(row)}
 const fib=a.fib;notice('waitZone',!contextValid||!fresh()||now()-contextAt>15000?'最新価格・確定足・スプレッドを確認中':a.zone?(a.zone.direction==='buy'?'買いの押し目':'売りの戻り')+'候補ゾーン '+fmt(a.zone.low)+'〜'+fmt(a.zone.high)+'（到達だけでは売買しない）':'3つの時間足の方向が揃うまで候補ゾーンは非表示');set('ema20',fmt(a.ema20));set('atr',fmt(a.atr));notice('fibLabel',fib?'スイングのみ：'+fib.label+(num(fib.depth)?' · 戻し '+fmt(fib.depth,1)+'%':'')+(fib.confirmed?' · 確定足の反応あり':''):'有効なスイングを確認中',fib?.status==='invalid');set('fibStars',fib?.stars?'★'.repeat(fib.stars)+'☆'.repeat(5-fib.stars):'');
 const levels=$('fibLevels');levels.replaceChildren();for(const level of (fib?.status==='ready'?fib.levels:[])?.filter(x=>x.ratio>0&&x.ratio<1)||[]){const node=el('div',fib.nearest?.ratio===level.ratio?'nearest':'');node.append(el('span','',fmt(level.ratio*100,1)+'%'),el('b','',fmt(level.price)));levels.append(node)}
 set('structure',a.structure?.label||'---');set('breakout',a.structure?.breakout||'---');set('supports',a.structure?.supports?.slice(0,3).map(x=>fmt(x)).join(' / ')||'---');set('resists',a.structure?.resistances?.slice(0,3).map(x=>fmt(x)).join(' / ')||'---');set('volume',a.volume?a.volume.label+(num(a.volume.ratio)?' ×'+a.volume.ratio:''):'---');drawChart(a);
}
function drawChart(a){const canvas=$('chart'),rect=canvas.getBoundingClientRect(),dpr=Math.min(devicePixelRatio||1,2),w=rect.width||300,h=rect.height||190;canvas.width=w*dpr;canvas.height=h*dpr;const ctx=canvas.getContext('2d');if(!ctx)return;ctx.scale(dpr,dpr);ctx.clearRect(0,0,w,h);const bars=a.chart||[];ctx.font='11px system-ui';ctx.fillStyle='#9db2bb';if(!bars.length){ctx.textAlign='center';ctx.fillText('有効な確定足を待っています',w/2,h/2);return}const left=12,right=w-57,top=15,bottom=h-22,hi=Math.max(...bars.map(x=>x.h)),lo=Math.min(...bars.map(x=>x.l)),padding=Math.max((hi-lo)*.08,.01),max=hi+padding,min=lo-padding,dy=y=>top+(max-y)/(max-min)*(bottom-top),dx=i=>left+(i+.5)*(right-left)/bars.length,bw=Math.max(2,(right-left)/bars.length*.55);ctx.textAlign='left';for(let i=0;i<=4;i++){const y=top+(bottom-top)*i/4,p=max-(max-min)*i/4;ctx.strokeStyle='#253e4c';ctx.beginPath();ctx.moveTo(left,y);ctx.lineTo(right,y);ctx.stroke();ctx.fillStyle='#97b0be';ctx.fillText(fmt(p),right+5,y+3)}for(let i=0;i<bars.length;i++){const b=bars[i],x=dx(i),col=b.c>=b.o?'#62e0bc':'#ff8c9b';ctx.strokeStyle=col;ctx.fillStyle=col;ctx.beginPath();ctx.moveTo(x,dy(b.h));ctx.lineTo(x,dy(b.l));ctx.stroke();ctx.fillRect(x-bw/2,Math.min(dy(b.o),dy(b.c)),bw,Math.max(1,Math.abs(dy(b.o)-dy(b.c))))}if(num(a.ema20)&&a.ema20>=min&&a.ema20<=max){ctx.setLineDash([4,3]);ctx.strokeStyle='#8bc8f2';ctx.beginPath();ctx.moveTo(left,dy(a.ema20));ctx.lineTo(right,dy(a.ema20));ctx.stroke();ctx.setLineDash([])}ctx.fillStyle='#97b0be';ctx.fillText('直近 '+bars.length+'本 · 青線：現在のEMA20水準',left,h-6)}
function renderEvent(){const e=latest?.event;const name=e?.next?.name??e?.next?.title;const t=eventTime(e?.next);pill('eventStatus',e?.level==='none'?'警戒なし':e?.level==='high'?'強警戒':e?.level==='warning'?'発表前':'未確認',e?.level==='none'?'ok':'warn');notice('eventText',e?.label||'経済指標取得待ち',e?.level!=='none');set('eventName',name||'次回予定を確認中');set('eventTime',Number.isFinite(t)?time(t)+'（日本時間）':'');if(Number.isFinite(t)){const sec=Math.max(0,Math.floor((t-now())/1000)),h=Math.floor(sec/3600),m=Math.floor(sec%3600/60),s=sec%60;set('countdown',t<now()?'発表時刻到達':[h,m,s].map(x=>String(x).padStart(2,'0')).join(':'))}else set('countdown','--:--:--')}
function renderNews(d){const n=d.news||{};set('newsStatus',n.known?'取得 '+time(n.updatedAt)+' · 見出し評価 '+fmt(n.score,2)+(n.partial?' · 一部RSS未取得':''):'ニュースを確認できません：'+(n.error||'更新待ち'));const root=$('newsList');root.replaceChildren();for(const x of n.items||[]){const row=el('article','news-item'),a=el('a','',x.titleJa||x.title);try{const url=new URL(x.url);if(url.protocol==='https:'||url.protocol==='http:'){a.href=url.href;a.target='_blank';a.rel='noopener noreferrer'}}catch{}row.append(a,el('small','',x.source+' / '+time(x.time)+' / '+(x.direction>0?'ドル高寄り':x.direction<0?'ドル安寄り':'中立・判定保留')));if(x.titleJa&&x.titleJa!==x.title)row.append(el('small','','原文：'+x.title));root.append(row)}const sessions=$('marketSessions');sessions.replaceChildren();for(const x of d.sessions||[]){const item=el('div','');item.append(el('span','',x.name+' '+x.local),el('b',x.open?'green':'muted',x.open?' OPEN':' CLOSED'));sessions.append(item)}}
function renderPosition(p){latestPosition=p;pill('positionState',p?(p.side==='buy'?'買い保有':'売り保有'):'未登録',p?'ok':'neutral');notice('positionView',p?(fresh()?p.action:'最新価格未確認・取引アプリで確認'):'取引アプリで約定した内容を記録できます。',p?.action?.includes('警戒')||p?.action?.includes('到達'));const root=$('positionNumbers');root.replaceChildren();if(p){if(p.atrPending)root.append(el('div','muted','空欄のSL・TPは計算待ち、または入力済み価格との順序を確認してください。'));for(const [name,value] of [['現在価格',fresh()?fmt(p.current):'---'],['約定価格',fmt(p.entry)],['値幅',fresh()&&num(p.pips)?fmt(p.pips,1)+' pips':'---'],['概算損益',fresh()&&num(p.estimatedPnl)?p.estimatedPnl.toLocaleString()+' 円':'---'],['登録SL',fmt(p.stopLoss)],['TP1 / TP2',fmt(p.takeProfit1)+' / '+fmt(p.takeProfit2)],['利益保護の目安',fresh()?fmt(p.protect):'---'],['数量',fmt(p.quantity,1)+' Lot']]){const node=el('div','',name);node.append(el('b','',value));root.append(node)}}if(!posDirty){$('posSide').value=p?.side||'buy';for(const [id,key] of [['posEntry','entry'],['qty','quantity'],['posSL','stopLoss'],['posTP1','takeProfit1'],['posTP2','takeProfit2']])$(id).value=p?.[key]??'';loadedPos=true}}
const paperLabels={selected:'9条件での模擬取引',aligned:'比較用・3つの時間足が一致'};
const outcomeColor=r=>r.result==='勝ち'?'green':r.result==='負け'?'red':'amber';
function paperNotes(root,x){
 const reasons=Object.entries(x.reasons||{}).map(([k,n])=>k+' '+n+'件');
 if(reasons.length)root.append(el('small','','集計外の理由　'+reasons.join(' ／ ')));
 if(x.verifiedTrades)root.append(el('small','','配信履歴で照合できた取引 '+x.verifiedTrades+'件（空白 '+x.verifiedGaps+'回）'));
}
function paperItem(r,history=false){
 const item=el('div',history?'record':'trade-info'),title=el('div','statusline');
 title.append(el('b','',dir(r.side)+'　'+(history?(r.rule==='selected'?'9条件':'時間足一致'):'直近の記録')),
  el('b',outcomeColor(r),r.result+(num(r.pips)?'　'+signedPips(r.pips):'')));
 item.append(title,el('small','',time(r.time)+' 開始'),el('p','','開始 '+fmt(r.entry)+'　利確 '+fmt(r.takeProfit1)+'　損切り '+fmt(r.stopLoss)));
 if(r.reviewing&&r.result==='監視中')item.append(el('small','amber',r.reviewing+'。順序を確認するまで勝敗は未確定です。'));
 if(r.verifiedGaps)item.append(el('small','','履歴照合済み '+r.verifiedGaps+'回'));
 if(r.closedAt)item.append(el('small','',time(r.closedAt)+'　'+r.resultReason+(num(r.exitPrice)?'　'+fmt(r.exitPrice):'')));
 return item;
}
// The reversal panel never sets the strict signal, sounds, orders or push state.
const rsNames=['RSI 7の変化','ストキャス K/D','直近4本から逆行','EMA20の反対側','現在値で高安突破','終値で高安突破','5分で＋20点以上','70点以上が5分継続'];
const rsSides=[['buy','rsBuy','green'],['sell','rsSell','red']];
const rsChange=v=>num(v)?(v>0?'＋':'')+v+'点':'—';
const rsRate=v=>num(v)?fmt(v,1)+'%':'未確定';
let rsDrawn='',rsLoaded='',rsBusy=false;
function rsRow(root,name,x,y){
 const r=el('div','rs-row');
 r.append(el('span','',name),x,y);root.append(r);
}
const stageColors=['黄','オレンジ','赤'];
const stageNames=['','黄・反転の兆し','オレンジ・反転警戒','赤・反転強警戒'];
const stageChecks={
 buy:['基本点70点以上が5分継続','現在値が5分足EMA20を上抜け','5分足終値が直前3本の高値を上抜け'],
 sell:['基本点70点以上が5分継続','現在値が5分足EMA20を下抜け','5分足終値が直前3本の安値を下抜け']
};
const stageClock=t=>time(t).split(' ').at(-1);
const stageRatio=x=>x>1&&x<1.0005?'1超':x>.5&&x<.5005?'0.5超':fmt(x,3);
const stageLevel=r=>r.red?3:r.ratio<=1?2:1;
const stageFlags=(side,mask)=>stageChecks[side].filter((_,i)=>mask&(1<<i));
const redTiming=r=>!r.red?'':r.red.t===r.t?'初回から赤★':'途中から赤';
function renderStageWatch(side,z,wait,t,error){
 const w=z?.[side+'Watch'],win=w?.window,checks=$(side+'Checks'),labels=stageChecks[side];
 const expired=t>=win?.deadline,eligible=z?.eligible===side;
 const level=!w||!eligible||expired||error?0:w.level;
 $(side+'Watch').className='stage-side rs-'+side+' level-'+level;
 checks.replaceChildren();set(side+'Timing','');set(side+'Metrics','');
 if(error||!w){
  set(side+'State',error?'記録停止':wait);
  if(error)set(side+'Metrics',dir(side)+'反転の保存履歴を読み取れません。');
  labels.forEach(label=>checks.append(el('p','muted','—　'+label)));
  return 0;
 }
 const first=level===3&&win&&win.redAt===win.t;
 const label=expired?'判定待ち':first?'赤★・初回から強警戒':level?stageNames[level]:
  !eligible?'待機中':w.on?'再点灯待ち':'条件待ち';
 set(side+'State',label);
 if(eligible)set(side+'Metrics','成立 '+stageFlags(side,w.mask).length+' / 3　EMA間隔 ÷ ATR　'+stageRatio(w.ratio));
 if(win){
  const marks=['初回 '+stageClock(win.t),win.redAt&&win.redAt!==win.t?'赤 '+stageClock(win.redAt):'', '期限 '+stageClock(win.deadline)];
  set(side+'Timing',marks.filter(Boolean).join('　')+(win.ratio>1?'　初回が1倍超のため黄のみ':''));
 }else if(eligible&&w.on)set(side+'Timing','連続点灯や15分以内の再点灯は重複して数えません。');
 labels.forEach((label,i)=>{
  const row=el('div','statusline'),pass=w.mask&(1<<i);
  row.append(el('span','',label),el(pass?'strong':'span',pass?'':'muted',pass?'成立':'未成立'));checks.append(row);
 });
 const score=z[side];
 checks.append(el('p','muted',dir(side)+'基本点 '+score.raw+'点'+(score.rawHeld>=0?'（'+score.rawHeld+'分継続）':'')+' ／ 勢い・継続の補正前'));
 if(eligible)checks.append(el('p','muted','5分足のEMA間隔 '+fmt(w.gap*100,2)+' pips ／ ATR '+fmt(w.atr5*100,2)+' pips'));
 return level;
}
function renderStageStats(side,r){
 const root=$(side+'Stats'),s=r?.[side+'Stages'];
 root.replaceChildren();
 if(!s||s.error||r.error){
  root.append(el('p','muted',s?.error||r?.error?dir(side)+'反転の記録を読み取れません。':'集計待ち'));return;
 }
 const table=el('table'),head=el('thead'),header=el('tr'),body=el('tbody');
 for(const name of ['警戒度','的中 / 確定','的中率','平均先行'])header.append(el('th','',name));
 head.append(header);
 const groups=[[1,'黄',s.yellow],[2,'オレンジ',s.orange],[3,'赤 全体',s.red],
  [3,'★ 初回から',s.initialRed],[3,'途中から',s.laterRed]];
 for(const [level,title,a] of groups){
  if(!a)continue;
  const tr=el('tr','stage-'+level+(level===3&&a!==s.red?' red-detail':''));
  tr.append(el('th','',title),el('td','',a.hits+' / '+a.closed),el('td','',num(a.rate)?rsRate(a.rate):'—'),
   el('td','',num(a.lead)?fmt(a.lead,1)+'分':'—'));body.append(tr);
 }
 table.append(head,body);root.append(table);
 const y=s.yellow;
 root.append(el('small','',y.closed+y.pending+y.excluded?'初回の記録　確認中 '+y.pending+'件 ／ 集計外 '+y.excluded+'件':'初回の記録を待っています。'));
 if($(side+'History').open)void loadStageHistory(side);
}
async function stageRecords(side,scope){
 const d=await api('/api/reversal-study?view='+side+'-'+scope);
 if(d.error||d.side&&d.side!==side||!Array.isArray(d.rows)||(!d.side&&side==='buy'))throw Error(dir(side)+'反転の記録を読み取れません。');
 return d;
}
const stageHistory={buy:{},sell:{}};
const stageKey=side=>JSON.stringify(latest?.reversal?.[side+'Stages']);
async function loadStageHistory(side){
 const state=stageHistory[side],key=stageKey(side);
 if(!key||state.loading||state.key===key||!$(side+'History').open)return;
 state.loading=true;
 const root=$(side+'Rows');
 try{
  const {rows,total}=await stageRecords(side,'stages');
  root.replaceChildren();
  if(!rows.length)root.append(el('small','','まだ記録がありません。'));
  for(const r of rows){
   const item=el('div','record'),stage=stageLevel(r);
   item.append(el('b','stage-'+stage,(redTiming(r)||stageColors[stage-1]+'まで到達')+'　'+r.forecast),
    el('small','','初回 '+time(r.t)+'　間隔 ÷ ATR '+stageRatio(r.ratio)),
    el('small','',stageFlags(side,r.mask).join(' ／ ')));
   if(r.red)item.append(el('small','','赤 '+stageClock(r.red.t)+'　間隔 ÷ ATR '+stageRatio(r.red.ratio)));
   item.append(el('small','',r.reason||(r.turnAt?dir(side)+'転換 '+stageClock(r.turnAt):'期限 '+stageClock(r.t+900000))));
   root.append(item);
  }
  if(total>rows.length)root.append(el('small','','最新50件を表示中。全件はCSVで確認できます。'));
  state.key=key;
 }catch(e){root.replaceChildren();root.append(el('small','',e.message))}
 finally{state.loading=false;if(key!==stageKey(side))void loadStageHistory(side)}
}
async function exportStageHistory(side){
 try{
  const d=await stageRecords(side,'export');
  const stamp=t=>t?new Date(t).toISOString():'';
  const items=d.rows.map(r=>({
   startUTC:stamp(r.t),deadlineUTC:stamp(r.t+900000),highestStage:stageColors[stageLevel(r)-1],
   initialFlags:stageFlags(side,r.mask).join(' / '),baseScore:r.raw,heldMinutes:Math.max(0,r.rawHeld),initialRatio:r.ratio,
   orangeUTC:r.ratio<=1?stamp(r.t):'',redUTC:stamp(r.red?.t),redRatio:r.red?.ratio,
   redFlags:r.red?stageFlags(side,r.red.mask).join(' / '):'',forecast:r.forecast,turnUTC:stamp(r.turnAt),
   leadMinutes:r.turnAt?fmt((r.turnAt-r.t)/60000,2):'',redLeadMinutes:r.turnAt&&r.red?fmt((r.turnAt-r.red.t)/60000,2):'',reason:r.reason,
   side,redTiming:redTiming(r)
  }));
  if(!items.length)return toast(dir(side)+'反転の記録はまだありません。');
  downloadCsv(items,Object.keys(items[0]),side+'_stages');
 }catch(e){toast(e.message)}
}
for(const [side] of rsSides){
 $(side+'History').addEventListener('toggle',()=>loadStageHistory(side));
 $(side+'Export').onclick=()=>exportStageHistory(side);
}
function renderReversal(valid){
 const r=latest?.reversal,c=r?.current,t=now();
 const z=valid&&c&&t>=c.t&&t-c.t<90000&&Math.floor(t/300000)===Math.floor(c.t/300000)?c:null;
 const expired=rsSides.map(([side])=>t>=z?.[side+'Watch']?.window?.deadline);
 const key=[z?.t,r?.revision,...expired,!!r?.buyStages?.error,!!r?.sellStages?.error,latest?.market,!!r?.paperOnly,!!r?.error,!!r?.saveError].join('|');
 if(key===rsDrawn)return;
 rsDrawn=key;
 const error=r?.error?'反転予測の履歴を読み取れず、新規記録を停止中です。':r?.saveError?'反転予測の保存を再試行中です。':'';
 $('rsError').hidden=!error;set('rsError',error);
 for(const [side,id] of rsSides){
  const x=z?.[side];
  set(id,x?.score??'—');$(id+'Fill').style.width=(x?.score??0)+'%';
  set(id+'Delta','5分前比 '+rsChange(x?.delta));
  set(id+'Hold',!x?'70点以上 —':x.score<r.threshold?'70点未満':x.held?'70点以上 '+x.held+'分':'70点以上・開始');
 }
 const target=z?.eligible,active=target&&z[target].score>=r.threshold;
 const wait=latest?.market==='closed'?'市場休場':'有効な価格と確定足を確認中';
 const levels=rsSides.map(([side])=>renderStageWatch(side,z,wait,t,r?.error||r?.[side+'Stages']?.error));
 $('stageScale').className='stage-scale level-'+Math.max(...levels);
 const text=!z?wait:!target?'直近の5分足の方向を確認中':dir(target)+'への反転を検証中　'+(active?'70点以上':'70点まであと'+(r.threshold-z[target].score)+'点');
 notice('rsStatus',text,!!active);
 set('rsTime',(z&&r?.paperOnly?'15分足と照合済み。模擬検証のみ稼働中。':'')+(z?time(z.t).split(' ').at(-1)+' 観測 ／ ':'')+'毎分更新。点数は勝率ではありません。');
 const root=$('rsWeights');root.replaceChildren();
 if(!z){root.append(el('p','muted',wait));return}
 rsRow(root,'加点中の項目',el('span','green','買い'),el('span','red','売り'));
 for(let i=0;i<6;i++){
  rsRow(root,rsNames[i],...rsSides.map(([side,,col])=>{
   const on=!!(z[side].mask&(1<<i));
   return el('span',on?col:'muted',(on?'＋':'')+fmt(z[side].weights[i],1));
  }));
 }
 rsRow(root,'勢い・継続の補正',...rsSides.map(([s])=>el('span','',rsChange(z[s].adjustment))));
}
function renderRsResults(d){
 for(const [side] of rsSides)renderStageStats(side,d.reversal);
 const r=d.reversal,root=$('rsOutcomes'),p=$('rsPaper'),x=r?.paper,f=r?.forecasts;
 root.replaceChildren();p.replaceChildren();
 if(!x||!f||r.error){
  root.append(el('p','muted',r?.error?'反転予測の履歴を確認できません。':'反転予測の集計待ち'));
  p.hidden=true;set('rsJump','確認する ›');return;
 }
 p.hidden=false;
 set('rsJump',f.closed?f.hits+' / '+f.closed+'件的中 ›':f.pending?'確認中 '+f.pending+'件 ›':'記録待ち ›');
 root.append(el('b','','15分以内の転換　'+rsRate(f.rate)),el('p','',f.hits+'件的中　'+f.misses+'件不成立　'+f.pending+'件確認中'),
  el('small','','集計外 '+f.excluded+'件'+(num(f.lead)?'　的中時は平均'+fmt(f.lead,1)+'分前に予測':'')));
 for(const [s,,color] of rsSides){
  const a=r[s];
  root.append(el('div',color,dir(s)+'への転換　'+a.hits+' / '+a.closed+'件的中　'+rsRate(a.rate)));
 }
 const bands=(r.bands||[]).filter(b=>b.hits+b.misses>0);
 if(bands.length)root.append(el('small','','予測時の点数別（的中 / 確定）'),
  ...bands.map(b=>el('small','',(b.min===100?'100':b.min+'〜'+(b.min+9))+'点　'+b.hits+' / '+(b.hits+b.misses)+'件')));
 const last=r.latest;
 if(last)root.append(el('small','','最新 '+time(last.t)+'　'+dir(last.side)+' '+last.score+'点　'+last.forecast+(last.skipped?' ／ 予測のみ・'+last.skipped:'')));
 else root.append(el('small','','5分足の逆方向が70点以上になると予測を記録します。'));
 p.append(el('b','','反転の模擬取引　'+rsRate(x.winRate)),el('p','',x.wins+'勝　'+x.losses+'敗　監視中 '+x.pending+'件'),
  el('small','','集計外 '+x.excluded+'件'+(num(x.netPips)?'　合計 '+signedPips(x.netPips):'')));
 if(r.predictionOnly)p.append(el('small','','別に '+r.predictionOnly+'件は、先行取引の監視中などで予測のみです。'));
 paperNotes(p,x);
 if(x.latest)p.append(paperItem(x.latest));
 else p.append(el('small','','新規予測の発生時に自動で開始します。先に利確に届くと勝ち、損切りに届くと負けです。'));
 if($('rsHistory').open||$('rsDetails').open)void loadRs();
}
function rsLoadKey(){
 const r=latest?.reversal;
 return [r?.revision,r?.latest?.t,r?.current?.minute,!!$('rsHistory').open,!!$('rsDetails').open].join('|');
}
async function loadRs(){
 if(rsBusy||!latest?.reversal||!($('rsHistory').open||$('rsDetails').open))return;
 const key=rsLoadKey();
 if(rsLoaded===key)return;
 rsBusy=true;
 try{
  const d=await api('/api/reversal-study?view='+($('rsHistory').open?'history':'study'));
  if(d.error)throw Error('保存記録の読み取りに失敗しました。');
  const root=$('rsFactors'),rows=$('rsRows');
  root.replaceChildren();rows.replaceChildren();
  rsRow(root,'的中 / 確定・平均先行時間',el('span','green','買い'),el('span','red','売り'));
  for(let i=0;i<rsNames.length;i++){
   rsRow(root,rsNames[i],...rsSides.map(([s])=>{
    const a=d.study[s][i],cell=el('span','',a.hits+'/'+a.n);
    if(a.hits&&num(a.lead))cell.append(el('small','muted',fmt(a.lead/a.hits,1)+'分前'));
    return cell;
   }));
  }
  if(!d.rows.length)rows.append(el('p','muted','まだ反転の予測記録がありません。'));
  for(const r of d.rows){
   const item=el('div','record');
   item.append(el('b',r.side==='buy'?'green':'red',dir(r.side)+' '+r.score+'点　'+r.forecast+(num(r.lead)?'（'+fmt(r.lead,1)+'分前）':'')),
    el('small','',time(r.t)+' ／ 5分前比 '+rsChange(r.delta)+' ／ 継続 '+r.held+'分'),
    el('p','',rsNames.slice(0,6).filter((_,i)=>r.mask&(1<<i)).join('・')));
   if(r.reason)item.append(el('small','',r.reason));
   item.append(r.trade?paperItem(r.trade):el('small','','予測のみ ／ '+r.skipped));rows.append(item);
  }
  if(d.total>d.rows.length)rows.append(el('p','muted','最新50件を表示中。全件はCSVで確認できます。'));
  rsLoaded=key;
 }catch(e){set('rsFactors',e.message);set('rsRows',e.message)}
 finally{rsBusy=false;if(key!==rsLoadKey())void loadRs()}
}
for(const id of ['rsHistory','rsDetails'])$(id).addEventListener('toggle',loadRs);
$('rsExport').onclick=async()=>{
 try{
  const d=await api('/api/reversal-study');
  if(d.error)throw Error('保存記録を読み取れません。');
  const keys=['time','side','mid','score','delta5m','heldMinutes','flags','weights','adjustment','forecast','leadMinutes','reason','entry','takeProfit1','stopLoss','result','exitPrice','pips','closedAt','resultReason','verifiedGaps','reviewing'];
  const rows=d.rows.map(r=>({...r.trade,time:new Date(r.t).toISOString(),side:r.side,mid:r.mid,score:r.score,delta5m:r.delta,heldMinutes:r.held,
   flags:rsNames.slice(0,6).filter((_,i)=>r.mask&(1<<i)).join(' / '),weights:r.weights.join(' / '),adjustment:r.adjustment,
   forecast:r.forecast,leadMinutes:num(r.lead)?fmt(r.lead,2):'',reason:r.reason,resultReason:r.trade?.resultReason||r.skipped}));
  downloadCsv(rows,keys,'reversal');
 }catch(e){toast(e.message)}
};

let paperLoaded='',paperBusy=false;
function paperKey(d){
 const p=d?.paper;
 return [p?.revision,...Object.keys(paperLabels).map(k=>[p?.[k]?.latest?.time,p?.[k]?.latest?.result,p?.[k]?.total])].join('|');
}
async function paperHistory(){
 if(paperBusy||!$('paperHistory').open||!latest?.paper)return;
 const key=paperKey(latest);
 if(paperLoaded===key)return;
 paperBusy=true;
 try{
  const data=await api('/api/paper-trades'),root=$('paperRows');
  if(data.error)throw Error('履歴を読み取れません。');
  root.replaceChildren();paperLoaded=key;
  if(!data.items.length)root.append(el('p','muted','記録はまだありません。'));
  for(const r of data.items.slice(0,50))root.append(paperItem(r,true));
  if(data.items.length>50)root.append(el('p','muted','最新50件を表示中。全件はCSVから確認できます。'));
 }catch(e){set('paperRows',e.message)}
 finally{paperBusy=false;if(key!==paperKey(latest))void paperHistory()}
}
function renderPaper(d){
 const p=d.paper,s=p?.selected;
 const error=!p?'模擬取引の集計を待っています。':p.error?'保存済みの履歴を読み込めず、新しい記録を停止しています。':p.saveError?'保存を再試行中です。表示には未保存の記録があります。':'';
 $('paperError').hidden=!error;set('paperError',error);
 const focus=s?.total?s:p?.aligned;
 const line=!focus?.total||p.error?'検証成績へ ›':(focus===s?'9条件':'時間足一致')+'　'+focus.wins+'勝 '+focus.losses+'敗'+(focus.pending?'・'+dir(focus.latest.side)+'監視中':'')+' ›';
 set('paperLink',line);
 for(const [key,id] of [['selected','paperSelected'],['aligned','paperAligned']]){
  const root=$(id),x=p?.[key];root.replaceChildren();
  if(!x||p.error)continue;
  const title=el('div','statusline');
  const status=x.pending?x.latest.reviewing||dir(x.latest.side)+'を監視中':d.market==='closed'?'休場':x.total?'次の条件待ち':'成立待ち';
  title.append(el('b','',paperLabels[key]),el('span','pill '+(x.pending?'warn':'neutral'),status));
  const grid=el('div','summary-grid');
  for(const [label,value,cls] of [['勝ち',x.wins,'green'],['負け',x.losses,'red'],['勝率',num(x.winRate)?fmt(x.winRate,1)+'%':'未確定','']]){
   const cell=el('div','');cell.append(el('label','',label),el('b',cls,value));grid.append(cell);
  }
  root.append(title,grid,el('small','','確定 '+x.closed+'件　監視中 '+x.pending+'件　集計外 '+x.excluded+'件'+(num(x.netPips)?'　合計 '+signedPips(x.netPips):'')));
  paperNotes(root,x);
  if(x.latest)root.append(paperItem(x.latest));
  else root.append(el('p','muted',key==='selected'?'時間足・スコア・安全条件がそろうと自動で開始します。':'5分・15分・1時間足の方向がそろうと自動で開始します。'));
 }
 if($('paperHistory').open)void paperHistory();
}
$('paperHistory').addEventListener('toggle',paperHistory);
let loadingTurns=false;
async function loadTurns(){
 if(loadingTurns||!$('turnDetails').open)return;
 loadingTurns=true;
 const root=$('turnRows');root.replaceChildren();root.append(el('p','muted','転換の記録を確認中です。'));
 try{
  const d=await api('/api/turn-review');root.replaceChildren();
  for(const [r,label] of [[d.live,'配信中の記録'],[d.saved,'保存価格から再計算']]){
   if(!r?.last)continue;
   root.append(el('h4','',label),el('small','muted',time(r.last)+' まで'));
   for(const [key,name] of [['market','市場の方向'],['5m','5分足'],['15m','15分足']]){
    const rows=r.turns.filter(x=>x.key===key).slice(0,3);
    if(!rows.length)root.append(el('p','muted',name+'の転換記録なし'));
    for(const x of rows){
     const item=el('div','record'),side=dir(x.side),w=x.peak;
     item.append(el('b','',name+'　'+(x.side==='sell'?'買い → 売り':'売り → 買い')),el('small','',time(x.time)+' 確定'+(x.neutralMinutes?'（中立 '+x.neutralMinutes+'分を経由）':'')));
     if(w){
      item.append(el('p','','最初の警戒 '+time(x.first.t)+'　'+x.first.reasons.length+'項目'),
       el('p','','最多 '+w.reasons.length+'項目（'+time(w.t)+'）'),el('small','',w.reasons.join(' ／ ')));
     }else item.append(el('p','muted','直前15分に同じ方向の事前警戒は記録されていません。'));
     if(x.indicators)item.append(el('p','','直前の個別指標　'+side+' '+x.indicators.length+'/10　'+x.indicators.join('、')),el('small','',time(x.priorTime)+' 観測'));
     root.append(item);
    }
   }
   if(r.warnings.length)root.append(el('b','','直近の警戒と15分後の値動き'));
   for(const w of r.warnings.slice(0,5)){
    root.append(el('p','muted',time(w.t)+'　'+dir(w.side)+'方向 '+w.reasons.length+'項目　'+(num(w.change)?signedPips(w.change):'未確定・欠測')));
   }
  }
  if(!d.live?.last&&!d.saved?.last)root.append(el('p','muted','最初の有効な観測を待っています。'));
 }catch(e){set('turnRows',e.message)}
 finally{loadingTurns=false}
}
$('turnDetails').addEventListener('toggle',loadTurns);
$('reloadTurns').onclick=loadTurns;
function renderReview(d){
 const s=d.stats,dx=d.diagnostics,st=dx?.strict602;
 const status=!s?'成績を取得中':s.pending?'模擬取引を追跡中':s.closed?'確定 '+s.closed+'件':s.excluded?'確定待ち・集計外あり':'全条件の成立待ち';
 pill('strictState',status,s?.closed?'ok':'neutral');
 set('statsSync',(connected?'集計更新　':'再接続中・最終取得　')+time(d.serverTime)+'（日本時間）');
 const notes=[];
 if(!s)notes.push('成績を確認中です。');
 else if(!s.total)notes.push('厳格モードの模擬取引はまだありません。12条件がそろうと記録が始まります。');
 else if(!s.closed)notes.push(s.pending?'利確目標か損切りに達するまで勝敗は未確定です。':'集計外の記録のみのため勝率は未確定です。');
 if(dx?.samples){
  const candidates=(dx.candidates602?.buy||0)+(dx.candidates602?.sell||0);
  notes.push(dx.date+'　観測 '+dx.samples+'回、最高 '+dx.maxPassed+'/12、売買候補 '+candidates+'件。');
  if(st?.planned)notes.push('値幅を試算した '+st.planned+'回のうち、最低目標に届いたのは '+(st.planned-st.target)+'回、損益比を満たしたのは '+(st.planned-st.rr)+'回です。');
  else if(!st?.valid)notes.push('その日の観測で価格と確定足がそろった記録はまだありません。');
 }
 set('strictProgress',notes.join(' '));
 const group=(id,review,history)=>{
  const root=$(id);root.replaceChildren();
  if(!review||review.error){
   root.append(el('p','muted',review?.error?'記録を読み取れません。':history?'保存した有効価格と確定足がそろうと再計算します。':'サーバーの集計待ちです。'));return;
  }
  if(review.saveError)root.append(el('p','warn','記録の保存を再試行しています。'));
  for(const [key,label] of [['aligned','3つの時間足が一致'],['selected','さらにスコア・安全条件も一致']]){
   const r=review[key];if(!r)continue;
   const box=el('div','dir-result'),title=el('div','statusline');
   title.append(el('b','',label),el('b','',r.n?fmt(r.same*100/r.n,1)+'%':'未確定'));
   box.append(title);
   if(r.n)box.append(el('div','dir-numbers','同方向 '+r.same+'　反対 '+r.opposite+'　横ばい '+r.flat));
   box.append(el('small','muted','確定 '+r.n+'件　'+(history?'期間末の未確定 ':'追跡中 ')+r.pending+'件　欠測等 '+r.missed+'件'));
   root.append(box);
  }
 };
 const live=d.directionReview,replay=d.monitor?.ruleReplay;
 group('reviewLive',live,false);group('reviewPast',replay?.directionReview,true);
 set('reviewPeriod',replay?.valid?time(replay.from)+' 〜 '+time(replay.to)+'（日本時間）':'');
 const details=$('reviewDetails');details.replaceChildren();
 for(const [scope,review] of [['配信中の記録',live],['再計算',replay?.directionReview]]){
  for(const [rule,label] of [['aligned','時間足'],['selected','スコア・安全条件']]){
   const r=review?.[rule]?.latest;if(!r)continue;
   details.append(el('p','muted',scope+'・'+label+'　'+time(r.t)+'　'+(r.side==='buy'?'上向き':'下向き')+'　予測方向への変化 '+signedPips(r.pips)));
  }
 }
}
function renderStats(d){renderPaper(d);renderRsResults(d);renderReview(d);const s=d.stats||{};set('winRate',num(s.winRate)?fmt(s.winRate,1)+'%':'--%');set('sample',d.stats?'確定 '+s.closed+'件':'確認中');set('wins',s.wins??'—');set('losses',s.losses??'—');set('pending',s.pending??'—');set('excluded',s.excluded??'—');set('netPips',num(s.netPips)?fmt(s.netPips,1):'--');set('statNote',(s.interval?'参考95%区間 '+s.interval[0]+'〜'+s.interval[1]+'%。':'')+(num(s.profitFactor)?' 利益幅 / 損失幅 '+s.profitFactor+'。':'')+' 模擬判定です。'+((s.closed||0)<30?' まだ検証件数が少なく、勝率の比較は時期尚早です。':'')+'実際の取引損益ではありません。');const root=$('forecastStats');root.replaceChildren();for(const [k,h] of Object.entries(d.forecastStats||{})){const node=el('div','');node.append(el('label','',k),el('b','',num(h.accuracy)?fmt(h.accuracy,1)+'%':'--%'),el('small','',h.correct+'/'+h.count+'・未 '+h.pending));root.append(node)}const l=d.legacyStats||{};set('legacy','旧版の記録：確定 '+(l.closed??0)+'件、勝率 '+(num(l.winRate)?fmt(l.winRate,1)+'%':'--')+'。新ルールには合算しません。')}
const settingsKeys=['balance','available','limit','minTarget','maxTarget','maxSpread','slippage','marginReserve'];
function renderSettings(s){if(!s||settingsDirty)return;if(!loadedSettings||document.activeElement?.closest('#riskForm')===null){for(const k of settingsKeys)$(k).value=s[k]===undefined?'':k==='marginReserve'?Math.round(s[k]*100):s[k];loadedSettings=true}set('riskNote','許容損失 '+fmt(s.limit/s.balance*100,2)+'%（口座資金比）。LINE FXの最低1,000通貨・証拠金率4%を用いた参考上限です。実際の利用可能証拠金・価格を確認してください。')}
async function loadJournal(revision){if(fetchingJournal)return;fetchingJournal=true;try{const d=await api('/api/journal');records=d.items||[];journalRevision=revision;const root=$('journal');root.replaceChildren();if(!records.length)root.append(el('div','empty','記録はまだありません'));for(const r of records.slice(0,100)){const item=el('div','record'),row=el('div','statusline');row.append(el('b','',r.signal||dir(r.side)),el('b',r.result==='勝ち'?'green':r.result==='負け'?'red':'amber',r.result));if(r.closedAt)row.append(el('small','',time(r.closedAt)+(num(r.exitPrice)?' 決済 '+fmt(r.exitPrice)+'　'+signedPips(r.pips):'')));item.append(row,el('small','',time(r.time)+' / '+(r.version||'旧版')),el('p','','Entry '+fmt(r.entry)+' | SL '+fmt(r.stopLoss)+' | TP '+fmt(r.takeProfit1)),el('small','',r.resultReason||r.reason||''));root.append(item)}}catch(e){toast(e.message)}finally{fetchingJournal=false;if(latest&&revision!==latest.journalRevision)void loadJournal(latest.journalRevision)}}
const diagnosticLabels={data:'価格・確定足',trend:'3つの時間足の方向',ema:'EMA方向',score:'同方向点数不足・反対点あり',reversal:'レンジ・反転・急変動・突破待ち',event:'経済指標',news:'ニュース',spread:'スプレッド',location:'追い買い・追い売り',trigger:'押し目・戻り',reward:'目標値幅・RR',risk:'資金・許容損失'};
function renderComparison(root,s,history=false){
 if(!s?.valid||!s.counts)return;
 const box=el('div','notice');
 box.append(el('b','',history?'保存データでの試算':'判定条件の比較（検証のみ）'),
  el('p','',time(s.from)+'〜'+time(s.to)+' ／ 有効な観測 '+s.valid+'回。3つの時間足が一致 '+(s.aligned||0)+'回。'));
 const labels={strict:'現行の厳格条件',lower:'最低目標を10pipsに変更',two:'10pips＋1時間足の横ばいを許容',wallsOnly:'現行目標＋突破済みの支持・抵抗を除外',levels:'10pips＋突破済みの支持・抵抗を除外',both:'10pips＋横ばい許容＋突破済みを除外'};
 for(const [key,label] of Object.entries(labels)){
  const row=el('div','statusline');
  row.append(el('span','',label),el('b','',(s.counts[key]??0)+'件'));box.append(row);
 }
 box.append(el('p','', '方向の監視のみ '+(s.counts.directionOnly||0)+'件。3つの時間足、スコア、安全条件が揃った段階で、押し目の反応や利幅は未確認です。'));
 box.append(el('p','muted','同じ15分足・同方向は1件。売買案はRR1.3以上、反対側0点が必須です。この比較表の件数は勝敗に加えません。'));
 if(history)box.append(el('small','muted','起動時に保存価格と確定足から再計算。経済指標、ニュース、配信状態は対象外。'));
 else box.append(el('small','muted','30秒ごとの観測で比較。速報の売買候補数とは集計間隔が異なります。'));
 root.append(box);
}
function renderDiagnostics(d,history=[]){const root=$('diagnosticList'),select=$('diagnosticDay');if(!root||!select)return;const date=new Date(now()+9*3600000).toISOString().slice(0,10),prev=autoDay?date:select.value||date,days=[...new Set([date,...history.map(x=>x.date)])];if([...select.options].map(x=>x.value).join()!==days.join()){select.replaceChildren();for(const day of days){const option=el('option','',day+(day===date?'（今日）':''));option.value=day;select.append(option)}select.value=days.includes(prev)?prev:date}const chosen=select.value||date;d=history.find(x=>x.date===chosen)||(d?.date===chosen?d:null);root.replaceChildren();
 const cc=d?.candidates602,st=d?.strict602;
 set('candidateCount',st?'集計開始 '+time(st.since)+' ／ 候補 買い '+(cc?.buy||0)+'回・売り '+(cc?.sell||0)+'回（同じ方向は15分足ごとに1回）':'');
 if(st){
  const info=el('div','notice');
  info.append(el('b','', '厳格モードの内訳'),el('p','', '有効な価格・確定足 '+st.valid+'回のうち、3つの時間足が一致 '+st.aligned+'回。あと1条件 '+st.onlyOne+'回。'),
   el('p','', '値幅を計算できた '+st.planned+'回のうち、最低目標に届かず '+st.target+'回、RR不足 '+st.rr+'回。最低目標だけで見送り '+st.onlyTarget+'回。'),
   el('p','', 'レンジ '+st.range+'回・急変動 '+st.shock+'回・反転警戒 '+st.reverse+'回・突破の確定待ち '+st.breakout+'回。'),
   el('small','muted','内訳は上記の集計開始以降の30秒ごとの観測。理由は重複します。'));
  root.append(info);
 }
 renderComparison(root,d?.compare603);
 if(chosen===date)renderComparison(root,latest?.monitor?.ruleReplay,true);
 if(!d?.samples){set('diagnosticSummary',chosen+' の集計データはまだありません');set('diagnosticNote','30秒につき1回の観測。取引件数・勝率ではありません。');return}set('diagnosticSummary',d.date+'（'+time(d.startedAt)+'から） / '+d.samples+'回観測・観測時に全条件成立 '+d.ready+'回・最高 '+d.maxPassed+'/12');for(const [id,n] of Object.entries(d.failures||{}).sort((a,b)=>b[1]-a[1])){const r=el('div','statusline');r.append(el('span','',diagnosticLabels[id]||id),el('b','',n+'回（'+Math.round(n/d.samples*100)+'%）'));root.append(r)}if(!Object.keys(d.failures||{}).length)root.append(el('p','muted','未成立条件は記録されていません'));set('diagnosticNote','データ未取得 '+d.unavailable+'回・準備段階 '+d.preparation+'回。30秒につき1回の観測、複数条件の重複あり。取引件数・勝率ではありません。')}
function renderLeadStudy(d){
 const root=$('leadStudyResults');if(!root)return;
 if(!d){set('leadStudyState','準備中');return}
 const labels={waiting:'取得待ち',collecting:'自動記録中','market-closed':'休場待ち','waiting-quotes':'有効価格待ち','feed-error':'再取得待ち','storage-error':'保存停止',complete:'記録終了'};
 pill('leadStudyState',connected?(labels[d.state]||'確認中'):'接続確認中',!connected?'neutral':d.state==='collecting'?'ok':d.state.endsWith('error')?'warn':'neutral');
 set('leadStudySummary','観測 '+d.samples+'回 ／ 10銘柄すべて有効 '+d.complete+'回');
 set('leadStudyCoverage','有効ドル円 '+d.usd+'回・観測日 '+d.days+'日・保存 '+(d.bytes/1048576).toFixed(2)+'MB'+(d.last?'・最終 '+new Date(d.last).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'}):'')+(d.lastError?'・'+d.lastError:''));
 const z=d.zoneStudy;
 if($('overlapStudySummary')){
  const both=z?(z.inside+z.overlapOutside+z.disjoint):0,overlaps=z?(z.inside+z.overlapOutside):0;
  set('overlapStudySummary',z?.samples?'重複検証：両帯有効 '+both+'回・重複 '+overlaps+'回'+(both?'（'+Math.round(100*overlaps/both)+'%）':'')+'・帯内 '+z.inside+'回 ／ 片側 '+z.one+'回・両側なし '+z.none+'回・判定不可 '+z.unavailable+'回'+(d.sourceKnown?' ／ 基準を記録した '+d.sourceKnown+'回中、同じEMAが両側の基準 '+d.sharedEMA+'回':''):'重複検証：追加後の記録待ち');
 }
 root.replaceChildren();
 for(const [h,label] of [['30s','30秒後'],['1m','1分後'],['5m','5分後'],['15m','15分後']]){
  const c=d.basket?.[h];if(!c)continue;
  const r=el('div','statusline');r.append(el('span','',label),el('b','',c.directionN>=50?c.directionHit+'/'+c.directionN+' 一致（参考）':'集計中 '+c.directionN+'件'));root.append(r);
  const note=el('div','muted','反転警戒の検証 '+c.reversalPredicted+'件・成立 '+c.reversalHit+'件・不成立 '+c.reversalFalse+'件');root.append(note);
 }
 const n=el('p','muted','上記は円を除く6通貨ペアのドル変化を使用した仮説の集計。最低サンプル数の到達だけでは有効性を証明できません。');root.append(n);
 if(d.zoneResults){
  root.append(el('h3','','重複帯のその後'));
  for(const [h,label] of [['30s','30秒後'],['1m','1分後'],['5m','5分後'],['15m','15分後']]){
   const c=d.zoneResults[h];if(!c)continue;
   root.append(el('div','statusline',label));
   for(const [k,name] of [['inside','重複帯内'],['overlapOutside','重複帯外'],['disjoint','非重複']]){
    const v=c[k];if(!v)continue;
    root.append(el('div','muted',name+'：'+v.n+'件（上昇 '+v.up+'・下落 '+v.down+'・小動き '+v.flat+'）／ 反転 '+v.reversal+'/'+v.reversalN+'件'));
   }
  }
  root.append(el('p','muted','1pip以上の上昇・下落を集計。反転は直前30秒の1pip以上の動きと逆方向の場合。売買判定・勝率ではありません。旧観測は重複の集計外。'));
 }
}
function renderAll(){if(!latest)return;if(latest.version)set('version','v'+latest.version);renderQuote();const a=currentAnalysis();renderDecision(a);renderTechnical(a);renderEvent();renderNews(latest);renderPosition(latestPosition);renderStats(latest);renderReaction(latest.zoneStudy);renderDiagnostics(latest.diagnostics,latest.diagnosticHistory||[]);renderLeadStudy(latest.leadStudy);renderSettings(latest.settings);const m=latest.monitor||{};set('monitor','サーバー監視：'+(m.freshAnalysis?'分析更新中':'確認中')+' / 分析 '+(m.analysis??0)+'回 / API '+(m.requests??0)+'回 / 分析エラー '+(m.errors??0)+'回 / 検証取得エラー '+(m.studyErrors??0)+'回 / 通知エラー '+(m.pushErrors??0)+'回'+(Object.keys(m.errorTypes||{}).length?'（'+Object.entries(m.errorTypes).map(([k,v])=>k+' '+v+'回').join('、')+'）':'')+(m.storageErrors?' / 保存エラー '+m.storageErrors+'回':'')+(m.comparisonErrors?' / 比較エラー '+m.comparisonErrors+'回':'')+(m.settingsFault?' / '+m.settingsFault:'')+(m.lastError?' / 最終エラー：'+m.lastError:''));if(journalRevision!==latest.journalRevision)void loadJournal(latest.journalRevision)}
function applySnapshot(d){latest=d;liveQuote=d.quote;latestPosition=d.position;syncClock(d.serverTime);packetAt=Date.now();tickValid=!!d.analysis?.ready;watchValid=d.analysis?.state==='watch';contextAt=d.analysis?.updatedAt||0;contextValid=!!d.analysis?.marketWatch?.zones;renderAll()}
let connectAt=0,lastRetry=0,tries=0,statsDue=0,readingStats=false;
async function refreshSaved(){
 if(connected||document.hidden||readingStats||loggingOut||Date.now()<statsDue)return;
 readingStats=true;statsDue=Date.now()+60000;
 const controller=new AbortController(),deadline=setTimeout(()=>controller.abort(),10000);
 try{
  const d=await api('/api/state',undefined,controller.signal);
  // A late HTTP response must not replace a newer socket snapshot or enable live trading.
  if(!connected&&!loggingOut&&d?.stats&&(!latest||d.serverTime>=latest.serverTime)){
   applySnapshot(d);tickValid=false;watchValid=false;contextValid=false;liveQuote=null;
  }
 }catch{if(!connected&&!loggingOut)set('statsSync',latest?'再接続中・最終取得　'+time(latest.serverTime):'成績を取得できません。接続を再試行しています。')}
 finally{readingStats=false;clearTimeout(deadline)}
}
function lostSocket(sock,immediate=false){
 if(ws!==sock)return;
 ws=null;connected=false;tickValid=false;contextValid=false;watchValid=false;liveQuote=null;
 try{sock?.close()}catch{}
 clearTimeout(reconnectTimer);
 if(loggingOut)return;
 const wait=immediate?0:Math.min(15000,1000*2**Math.min(4,tries++));
 lastRetry=Date.now()+wait;reconnectTimer=setTimeout(connect,wait);renderAll();
}
function connect(){
 if(loggingOut)return;clearTimeout(reconnectTimer);if(ws&&[WebSocket.CONNECTING,WebSocket.OPEN].includes(ws.readyState))return;
 const p=location.protocol==='https:'?'wss:':'ws:';let sock;
 connectAt=Date.now();
 try{sock=new WebSocket(p+'//'+location.host+'/stream')}catch{lostSocket(ws);return}
 ws=sock;
 sock.onopen=()=>{if(ws!==sock)return;journalRevision=-1;paperLoaded='';rsLoaded='';rsDrawn='';stageHistory.buy.key=stageHistory.sell.key='';previousCandidate=null;previousReversal=null};
 sock.onmessage=e=>{if(ws!==sock)return;try{const msg=JSON.parse(e.data);if(msg.type==='snapshot'&&msg.data?.analysis){
   connected=true;tries=0;statsDue=Date.now()+5000;applySnapshot(msg.data);
  }if(msg.type==='tick'&&connected){
  const wasFresh=fresh(),oldMarket=latest?.market,oldWatch=watchValid,oldContext=contextValid;packetAt=Date.now();syncClock(msg.serverTime);
  watchValid=!!msg.watchSide&&msg.watchSide===latest?.analysis?.direction;contextAt=msg.analysisAt;
  contextValid=!!msg.contextValid;liveQuote=msg.quote;latestPosition=msg.position;
  if(latest){if(msg.market)latest.market=msg.market;if(msg.feed)latest.feed=msg.feed}
  const nextValid=!!msg.valid&&msg.analysisAt===latest?.analysis?.updatedAt;const changed=oldWatch!==watchValid||oldContext!==contextValid||tickValid!==nextValid||wasFresh!==fresh()||oldMarket!==latest?.market;tickValid=nextValid;renderQuote();renderPosition(latestPosition);if(changed){renderDecision(currentAnalysis());renderTechnical(currentAnalysis())}else renderMarketWatch(currentAnalysis())
 }}catch(err){console.warn('表示更新',err)}};
 sock.onerror=sock.onclose=()=>lostSocket(sock);
}
function checkConnection(){
 if(loggingOut)return;
 const t=Date.now();
 if(ws){
  if((connected?t-packetAt>15000:t-connectAt>10000)||ws.readyState===WebSocket.CLOSED)lostSocket(ws,connected);
 }else if(t>=lastRetry)connect();
 if(!connected&&t>=statsDue)void refreshSaved();
}
function initial(){statsDue=Date.now()+3000;connect()}
window.addEventListener('online',()=>{if(!connected&&!loggingOut){if(ws)lostSocket(ws,true);else connect()}});
$('diagnosticDay')?.addEventListener('change',()=>{autoDay=$('diagnosticDay').value===new Date(now()+9*3600000).toISOString().slice(0,10);renderDiagnostics(latest?.diagnostics,latest?.diagnosticHistory||[])});
$('riskForm').addEventListener('input',()=>settingsDirty=true);
$('riskForm').addEventListener('submit',async e=>{e.preventDefault();const b=Object.fromEntries(settingsKeys.map(k=>[k,Number($(k).value)/(k==='marginReserve'?100:1)]));try{const d=await api('/api/settings',b);settingsDirty=false;loadedSettings=false;renderSettings(d.settings);toast('設定を保存しました。再分析します。')}catch(e){toast(e.message)}});
$('posForm').addEventListener('input',()=>posDirty=true);
$('posForm').addEventListener('submit',async e=>{e.preventDefault();const b={side:$('posSide').value,entry:$('posEntry').value,quantity:$('qty').value,stopLoss:$('posSL').value||null,takeProfit1:$('posTP1').value||null,takeProfit2:$('posTP2').value||null};try{const d=await api('/api/position',b);posDirty=false;loadedPos=false;renderPosition(d.position);toast('ポジションを保存しました')}catch(e){toast(e.message)}});
$('clearPos').onclick=async()=>{if(!confirm('アプリ内の記録を解除しますか？ 実際のポジションは決済されません。'))return;try{await api('/api/position',{side:'none'});posDirty=false;loadedPos=false;renderPosition(null);toast('登録を解除しました')}catch(e){toast(e.message)}};
$('settingsJump').onclick=()=>$('settingsCard').scrollIntoView({behavior:'smooth'});
$('soundToggle').onclick=()=>{soundEnabled=!soundEnabled;localStorage.setItem('fx_sound_enabled',String(soundEnabled));set('soundToggle','通知音：'+(soundEnabled?'ON':'OFF'));if(soundEnabled)playSound('buy')};set('soundToggle','通知音：'+(soundEnabled?'ON':'OFF'));
$('soundTest').onclick=()=>soundEnabled?playSound('buy'):toast('通知音をONにしてください');
let zoneEnabled=false;
async function syncPush(sub){
 const r=await api('/api/subscribe',{subscription:sub,preferences:{buy:true,sell:true,trend:true,event:true,reversal:true}});
 zoneEnabled=r.zone===true;
}
function pushLabel(enabled){
 pushEnabled=enabled;
 if(!enabled)zoneEnabled=false;
 set('pushToggle','スマホ通知：'+(enabled?'ON（解除）':'OFF（登録）'));$('pushTest').disabled=!enabled;
 const button=$('zoneToggle');
 button.disabled=!enabled;button.className=zoneEnabled?'enabled':'';
 button.setAttribute?.('aria-pressed',String(zoneEnabled));
 set('zoneToggle','反転候補への接近通知　'+(zoneEnabled?'ON':'OFF'));
 set('zoneHelp',enabled?'この端末で反発・反落候補への接近をお知らせします。各方向15分に1回まで。上下の帯が重なる場合や重要指標の警戒中などは通知しません。':'スマホ通知を登録すると、この端末で接近通知を選べます。');
}
$('zoneToggle').onclick=async()=>{
 if(!pushEnabled||$('zoneToggle').disabled)return;
 $('zoneToggle').disabled=true;$('pushToggle').disabled=true;
 try{
  const sub=await (await registration()).pushManager.getSubscription();
  if(!sub){pushLabel(false);throw Error('スマホ通知を再登録してください')}
  const r=await api('/api/subscribe',{subscription:sub,preferences:{zone:!zoneEnabled}});
  zoneEnabled=r.zone===true;
  toast('反転候補への接近通知を'+(zoneEnabled?'ON':'OFF')+'にしました');
 }catch(e){toast(e.message)}
 finally{$('pushToggle').disabled=false;pushLabel(pushEnabled)}
};
const bytes=s=>Uint8Array.from(atob((s+'='.repeat((4-s.length%4)%4)).replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
async function registration(){if(!('serviceWorker'in navigator)||!('PushManager'in window))throw Error('このブラウザはプッシュ通知に対応していません');await navigator.serviceWorker.register('/sw.js');return navigator.serviceWorker.ready}
$('pushToggle').onclick=async()=>{try{const reg=await registration();let sub=await reg.pushManager.getSubscription();if(sub&&!pushEnabled){await syncPush(sub);pushLabel(true);toast('通知登録を同期しました');return}if(sub){await api('/api/unsubscribe',{endpoint:sub.endpoint});await sub.unsubscribe();pushLabel(false);toast('スマホ通知を解除しました');return}const permission=await Notification.requestPermission();if(permission!=='granted')throw Error('通知許可が必要です');const cfg=await api('/api/config');if(!cfg.vapidPublicKey)throw Error('RailwayのVAPIDキーを設定してください');sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes(cfg.vapidPublicKey)});try{await syncPush(sub)}catch(e){await sub.unsubscribe();throw e}pushLabel(true);toast('スマホ通知を登録しました')}catch(e){toast(e.message)}};
$('pushTest').onclick=async()=>{try{const sub=await (await registration()).pushManager.getSubscription();if(!sub)throw Error('通知を先に登録してください');await api('/api/push-test',{endpoint:sub.endpoint});toast('通知サービスへの送信成功。端末への到着を確認してください。')}catch(e){toast(e.message)}};
if('serviceWorker'in navigator)registration().then(async r=>{const sub=await r.pushManager.getSubscription();pushLabel(false);if(sub)try{await syncPush(sub);pushLabel(true)}catch{set('pushToggle','通知の再同期');$('pushTest').disabled=true;toast('通知登録の同期に失敗。再同期を試してください。')}}).catch(()=>pushLabel(false));
$('reconnect').onclick=async()=>{try{
 if(connected)await api('/api/reconnect',{});
 statsDue=0;tries=0;
 if(ws)lostSocket(ws,true);else connect();
 void refreshSaved();toast('再接続を開始しました');
}catch(e){toast(e.message)}};
$('logout').onclick=async()=>{try{loggingOut=true;await api('/api/logout',{});if(ws)ws.close();location.assign('/login')}catch(e){loggingOut=false;toast(e.message)}};
$('clearJournal').onclick=async()=>{if(!confirm('厳格モードの履歴を削除しますか？ 旧版と比較用の模擬記録は残ります。'))return;try{await api('/api/journal/clear',{confirm:'CLEAR'});journalRevision=-1;toast('厳格モードの履歴を消去しました')}catch(e){toast(e.message)}};
$('exportJournal').onclick=()=>exportTrades(false);
$('exportPaper').onclick=()=>exportTrades(true);
async function exportTrades(paper){try{const d=await api(paper?'/api/paper-trades':'/api/journal');if(d.error)throw Error('模擬履歴を読み取れません');const keys=[...(paper?['rule']:[]),'version','time','signal','side','entry','stopLoss','takeProfit1','takeProfit2','result','exitPrice','pips','closedAt','resultReason',...(paper?['verifiedGaps','reviewing']:[])];downloadCsv(d.items,keys,paper?'paper':'journal');}catch(e){toast(e.message)}};
function downloadCsv(items,keys,kind){const cell=v=>{let s=String(v??'');if(/^[=+@\-]/.test(s)&&!/^-[0-9.]+$/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'};const csv='\ufeff'+[keys.join(','),...items.map(r=>keys.map(k=>cell(r[k])).join(','))].join('\r\n');const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'})),a=el('a');a.href=url;a.download='FX_TRADE_ASSIST_'+kind+'_'+new Date(now()+9*3600000).toISOString().slice(0,10)+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
let previousDisplay='';
setInterval(()=>{
 checkConnection();renderQuote();renderEvent();
 const a=currentAnalysis();
 renderMarketWatch(a);
 const display=[fresh(),a.state,a.signal,a.ready,displayFresh(),contextValid,now()-contextAt<=15000].join('|');
 if(display!==previousDisplay){previousDisplay=display;renderDecision(a);renderTechnical(a);renderPosition(latestPosition)}
},1000);
window.addEventListener('resize',()=>drawChart(currentAnalysis()));document.addEventListener('visibilitychange',()=>{if(!document.hidden){checkConnection();renderAll()}});
initial();
