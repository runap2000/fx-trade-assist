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
async function api(route,body){const r=await fetch(route,{cache:'no-store',credentials:'same-origin',...(body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})});if(r.status===401){loggingOut=true;location.assign('/login');throw Error('再ログインしてください')}const d=await r.json();if(!r.ok)throw Error(d.error||'処理に失敗しました');return d}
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
function renderMarketWatch(a){
 const valid=fresh()&&contextValid&&now()-contextAt<=15000&&num(liveQuote.spread)&&liveQuote.spread<=(latest.settings?.maxSpread??.03)+1e-10;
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
function renderStats(d){const s=d.stats||{};set('winRate',num(s.winRate)?fmt(s.winRate,1)+'%':'--%');set('sample','確定 '+(s.closed??0)+'件');set('wins',s.wins??0);set('losses',s.losses??0);set('pending',s.pending??0);set('excluded',s.excluded??0);set('netPips',num(s.netPips)?fmt(s.netPips,1):'--');set('statNote',(s.interval?'参考95%区間 '+s.interval[0]+'〜'+s.interval[1]+'%。':'')+(num(s.profitFactor)?' 利益幅 / 損失幅 '+s.profitFactor+'。':'')+' 模擬判定です。'+((s.closed||0)<30?' まだ検証件数が少なく、勝率の比較は時期尚早です。':'')+'実際の取引損益ではありません。');const root=$('forecastStats');root.replaceChildren();for(const [k,h] of Object.entries(d.forecastStats||{})){const node=el('div','');node.append(el('label','',k),el('b','',num(h.accuracy)?fmt(h.accuracy,1)+'%':'--%'),el('small','',h.correct+'/'+h.count+'・未 '+h.pending));root.append(node)}const l=d.legacyStats||{};set('legacy','旧版の記録：確定 '+(l.closed??0)+'件、勝率 '+(num(l.winRate)?fmt(l.winRate,1)+'%':'--')+'。新ルールには合算しません。')}
const settingsKeys=['balance','available','limit','minTarget','maxTarget','maxSpread','slippage','marginReserve'];
function renderSettings(s){if(!s||settingsDirty)return;if(!loadedSettings||document.activeElement?.closest('#riskForm')===null){for(const k of settingsKeys)$(k).value=s[k]===undefined?'':k==='marginReserve'?Math.round(s[k]*100):s[k];loadedSettings=true}set('riskNote','許容損失 '+fmt(s.limit/s.balance*100,2)+'%（口座資金比）。LINE FXの最低1,000通貨・証拠金率4%を用いた参考上限です。実際の利用可能証拠金・価格を確認してください。')}
async function loadJournal(revision){if(fetchingJournal)return;fetchingJournal=true;try{const d=await api('/api/journal');records=d.items||[];journalRevision=revision;const root=$('journal');root.replaceChildren();if(!records.length)root.append(el('div','empty','記録はまだありません'));for(const r of records.slice(0,100)){const item=el('div','record'),row=el('div','statusline');row.append(el('b','',r.signal||dir(r.side)),el('b',r.result==='勝ち'?'green':r.result==='負け'?'red':'amber',r.result));item.append(row,el('small','',time(r.time)+' / '+(r.version||'旧版')),el('p','','Entry '+fmt(r.entry)+' | SL '+fmt(r.stopLoss)+' | TP '+fmt(r.takeProfit1)),el('small','',r.resultReason||r.reason||''));root.append(item)}}catch(e){toast(e.message)}finally{fetchingJournal=false}}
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
 box.append(el('p','muted','同じ15分足・同方向は1件。売買案はRR1.3以上、反対側0点が必須です。通知・注文目安・検証成績には反映しません。'));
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
function renderAll(){if(!latest)return;if(latest.version)set('version','v'+latest.version);renderQuote();const a=currentAnalysis();renderDecision(a);renderTechnical(a);renderEvent();renderNews(latest);renderPosition(latestPosition);renderStats(latest);renderDiagnostics(latest.diagnostics,latest.diagnosticHistory||[]);renderLeadStudy(latest.leadStudy);renderSettings(latest.settings);const m=latest.monitor||{};set('monitor','サーバー監視：'+(m.freshAnalysis?'分析更新中':'確認中')+' / 分析 '+(m.analysis??0)+'回 / API '+(m.requests??0)+'回 / 分析エラー '+(m.errors??0)+'回 / 検証取得エラー '+(m.studyErrors??0)+'回 / 通知エラー '+(m.pushErrors??0)+'回'+(Object.keys(m.errorTypes||{}).length?'（'+Object.entries(m.errorTypes).map(([k,v])=>k+' '+v+'回').join('、')+'）':'')+(m.storageErrors?' / 保存エラー '+m.storageErrors+'回':'')+(m.comparisonErrors?' / 比較エラー '+m.comparisonErrors+'回':'')+(m.settingsFault?' / '+m.settingsFault:'')+(m.lastError?' / 最終エラー：'+m.lastError:''));if(journalRevision!==latest.journalRevision)void loadJournal(latest.journalRevision)}
function applySnapshot(d){latest=d;liveQuote=d.quote;latestPosition=d.position;syncClock(d.serverTime);packetAt=Date.now();tickValid=!!d.analysis?.ready;watchValid=d.analysis?.state==='watch';contextAt=d.analysis?.updatedAt||0;contextValid=!!d.analysis?.marketWatch?.zones;renderAll()}
function connect(){
 if(loggingOut)return;clearTimeout(reconnectTimer);if(ws&&[WebSocket.CONNECTING,WebSocket.OPEN].includes(ws.readyState))return;
 const p=location.protocol==='https:'?'wss:':'ws:',sock=new WebSocket(p+'//'+location.host+'/stream');ws=sock;
 sock.onopen=()=>{if(ws!==sock)return;connected=true;packetAt=Date.now();previousCandidate=null;previousReversal=null};
 sock.onmessage=e=>{if(ws!==sock)return;try{const msg=JSON.parse(e.data);if(msg.type==='snapshot')applySnapshot(msg.data);if(msg.type==='tick'){
  const wasFresh=fresh(),oldMarket=latest?.market,oldWatch=watchValid,oldContext=contextValid;packetAt=Date.now();syncClock(msg.serverTime);
  watchValid=!!msg.watchSide&&msg.watchSide===latest?.analysis?.direction;contextAt=msg.analysisAt;
  contextValid=!!msg.contextValid;liveQuote=msg.quote;latestPosition=msg.position;
  if(latest){if(msg.market)latest.market=msg.market;if(msg.feed)latest.feed=msg.feed}
  const nextValid=!!msg.valid&&msg.analysisAt===latest?.analysis?.updatedAt;const changed=oldWatch!==watchValid||oldContext!==contextValid||tickValid!==nextValid||wasFresh!==fresh()||oldMarket!==latest?.market;tickValid=nextValid;renderQuote();renderPosition(latestPosition);if(changed){renderDecision(currentAnalysis());renderTechnical(currentAnalysis())}else renderMarketWatch(currentAnalysis())
 }}catch(err){console.warn('表示更新',err)}};
 sock.onerror=()=>sock.close();sock.onclose=()=>{if(ws!==sock)return;connected=false;tickValid=false;liveQuote=null;renderAll();reconnectTimer=setTimeout(connect,2000)};
}
function checkConnection(){if(loggingOut||!ws)return;if(connected&&Date.now()-packetAt>15000){connected=false;tickValid=false;liveQuote=null;if(ws)ws.close();renderAll()}else if(ws.readyState===WebSocket.CLOSED)connect()}
async function initial(){try{const d=await api('/api/state');applySnapshot(d)}catch(e){toast(e.message)}finally{connect()}}
$('diagnosticDay')?.addEventListener('change',()=>{autoDay=$('diagnosticDay').value===new Date(now()+9*3600000).toISOString().slice(0,10);renderDiagnostics(latest?.diagnostics,latest?.diagnosticHistory||[])});
$('riskForm').addEventListener('input',()=>settingsDirty=true);
$('riskForm').addEventListener('submit',async e=>{e.preventDefault();const b=Object.fromEntries(settingsKeys.map(k=>[k,Number($(k).value)/(k==='marginReserve'?100:1)]));try{const d=await api('/api/settings',b);settingsDirty=false;loadedSettings=false;renderSettings(d.settings);toast('設定を保存しました。再分析します。')}catch(e){toast(e.message)}});
$('posForm').addEventListener('input',()=>posDirty=true);
$('posForm').addEventListener('submit',async e=>{e.preventDefault();const b={side:$('posSide').value,entry:$('posEntry').value,quantity:$('qty').value,stopLoss:$('posSL').value||null,takeProfit1:$('posTP1').value||null,takeProfit2:$('posTP2').value||null};try{const d=await api('/api/position',b);posDirty=false;loadedPos=false;renderPosition(d.position);toast('ポジションを保存しました')}catch(e){toast(e.message)}});
$('clearPos').onclick=async()=>{if(!confirm('アプリ内の記録を解除しますか？ 実際のポジションは決済されません。'))return;try{await api('/api/position',{side:'none'});posDirty=false;loadedPos=false;renderPosition(null);toast('登録を解除しました')}catch(e){toast(e.message)}};
$('settingsJump').onclick=()=>$('settingsCard').scrollIntoView({behavior:'smooth'});
$('soundToggle').onclick=()=>{soundEnabled=!soundEnabled;localStorage.setItem('fx_sound_enabled',String(soundEnabled));set('soundToggle','通知音：'+(soundEnabled?'ON':'OFF'));if(soundEnabled)playSound('buy')};set('soundToggle','通知音：'+(soundEnabled?'ON':'OFF'));
$('soundTest').onclick=()=>soundEnabled?playSound('buy'):toast('通知音をONにしてください');
function pushLabel(enabled){pushEnabled=enabled;set('pushToggle','スマホ通知：'+(enabled?'ON（解除）':'OFF（登録）'));$('pushTest').disabled=!enabled}
const bytes=s=>Uint8Array.from(atob((s+'='.repeat((4-s.length%4)%4)).replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
async function registration(){if(!('serviceWorker'in navigator)||!('PushManager'in window))throw Error('このブラウザはプッシュ通知に対応していません');await navigator.serviceWorker.register('/sw.js');return navigator.serviceWorker.ready}
$('pushToggle').onclick=async()=>{try{const reg=await registration();let sub=await reg.pushManager.getSubscription();if(sub&&!pushEnabled){await api('/api/subscribe',{subscription:sub,preferences:{buy:true,sell:true,trend:true,event:true,reversal:true}});pushLabel(true);toast('通知登録を同期しました');return}if(sub){await api('/api/unsubscribe',{endpoint:sub.endpoint});await sub.unsubscribe();pushLabel(false);toast('スマホ通知を解除しました');return}const permission=await Notification.requestPermission();if(permission!=='granted')throw Error('通知許可が必要です');const cfg=await api('/api/config');if(!cfg.vapidPublicKey)throw Error('RailwayのVAPIDキーを設定してください');sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes(cfg.vapidPublicKey)});try{await api('/api/subscribe',{subscription:sub,preferences:{buy:true,sell:true,trend:true,event:true,reversal:true}})}catch(e){await sub.unsubscribe();throw e}pushLabel(true);toast('スマホ通知を登録しました')}catch(e){toast(e.message)}};
$('pushTest').onclick=async()=>{try{const sub=await (await registration()).pushManager.getSubscription();if(!sub)throw Error('通知を先に登録してください');await api('/api/push-test',{endpoint:sub.endpoint});toast('通知サービスへの送信成功。端末への到着を確認してください。')}catch(e){toast(e.message)}};
if('serviceWorker'in navigator)registration().then(async r=>{const sub=await r.pushManager.getSubscription();pushLabel(false);if(sub)try{await api('/api/subscribe',{subscription:sub,preferences:{buy:true,sell:true,trend:true,event:true,reversal:true}});pushLabel(true)}catch{set('pushToggle','通知の再同期');$('pushTest').disabled=true;toast('通知登録の同期に失敗。再同期を試してください。')}}).catch(()=>pushLabel(false));
$('reconnect').onclick=async()=>{try{await api('/api/reconnect',{});if(ws)ws.close();toast('再接続を開始しました')}catch(e){toast(e.message)}};
$('logout').onclick=async()=>{try{loggingOut=true;await api('/api/logout',{});if(ws)ws.close();location.assign('/login')}catch(e){loggingOut=false;toast(e.message)}};
$('clearJournal').onclick=async()=>{if(!confirm('新ルールの模擬記録を削除しますか？ 旧版の記録は残ります。'))return;try{await api('/api/journal/clear',{confirm:'CLEAR'});journalRevision=-1;toast('新ルールの記録を消去しました')}catch(e){toast(e.message)}};
$('exportJournal').onclick=async()=>{try{const d=await api('/api/journal'),keys=['version','time','signal','side','entry','stopLoss','takeProfit1','takeProfit2','result','exitPrice','pips','closedAt','resultReason'];const cell=v=>{let s=String(v??'');if(/^[=+@\-]/.test(s)&&!/^-[0-9.]+$/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'};const csv='\ufeff'+[keys.join(','),...d.items.map(r=>keys.map(k=>cell(r[k])).join(','))].join('\r\n');const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'})),a=el('a');a.href=url;a.download='FX_TRADE_ASSIST_journal_'+new Date(now()+9*3600000).toISOString().slice(0,10)+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}catch(e){toast(e.message)}};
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
