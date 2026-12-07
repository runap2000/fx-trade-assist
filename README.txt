FX TRADE ASSIST v3.3.0

追加: 売買判定シグナルの自動成績追跡と勝率表示。勝敗はTP1到達を勝ち、SL到達を負けとして自動判定。監視中および判定保留は勝率から除外。既存機能は維持。

データはサーバーのjournal保存領域に記録されます。

追加: 東京・シドニー・ロンドン・ニューヨーク市場の開場/閉場状況を日本時間表示。各市場の現地時間に基づきDST（夏時間）をIntl timezone処理で自動反映。表示は各市場の標準的なFX取引時間の目安です。休日や臨時休場は未反映。

3.3.2: Smartphone push notification opt-in UI added. Push requires VAPID keys configured on Railway.


Version 3.3.3: Added push-test button and updated app version label. Test route POST /api/push-test sends a test push to registered subscriptions.


Version 3.3.4: Market-time display is isolated behind error handling; market timezone conversion and DST-aware labels; push test retained. This is a reference-session display, not an exchange holiday calendar.


Version 3.3.4: Market-time updates are isolated with error handling, labels converted to Japan time with DST-aware timezone handling. Push test retained. This is a simplified session display, not an exchange holiday calendar.


Version 3.3.5 SERVER WATCH
- Added server health diagnostics (/health): uptime, analysis success timestamp, run/error counters, and feed restart count.
- Hardened SignalR feed reconnect scheduling against duplicate reconnect attempts.
- Dashboard displays server monitoring diagnostics, independently of the phone page connection.
- Server-side analysis continues on its scheduled loop when the dashboard is closed, subject to Railway service availability and upstream data access.


Version 3.3.6 AUTO RECOVERY + SETTINGS
- Sound ON/OFF preference saved and restored across page reloads.
- Push notification registration is automatically restored/synchronized on page load when previously enabled and permission remains granted.
- Added server-side stale Tick watchdog (45 seconds) that restarts the SignalR feed when price ticks become stale.
- Dashboard displays Tick freshness and feed restart count.
- Client WebSocket reconnect retry after page connection loss.
- New cache version for service worker.
- Note: changes require deployment and real-device/upstream testing; the watchdog only attempts recovery and cannot guarantee upstream data availability.


Version 3.3.7 BALANCED ENTRY
- Rebalanced confirmed-entry scoring: threshold 4 with a 2-point directional lead.
- Removed the strict requirement that both 5m and 15m trends must point in the same direction; neither may directly oppose the proposed side.
- Kept early preparation alerts separate from confirmed entry signals.
- Early preparation now uses score lead, 15m trend compatibility, 5m/EMA/tick momentum, RSI and Stochastic alignment.
- Relaxed the overextension block from 0.85 ATR to 1.2 ATR and tightened only extreme RSI/Stochastic thresholds.
- Added explicit entryStage states: 準備検知 / 押し目・戻り待ち / エントリー候補 / 様子見.
- This changes signal frequency and requires forward testing; it does not guarantee win rate or profitability. Manual execution remains unchanged.


v4.0.0 初期改修
- 1回の許容損失額の初期値は500円。設定画面から変更可能。
- 口座資金の初期値は50,000円。設定画面から変更可能。
- USD/JPYのATR 1.5倍の損切り幅と取得可能なスプレッドを考慮して数量を0.1Lot単位で切り下げ表示。
- LINE FXの数量換算は1Lot=10,000通貨、0.1Lot=1,000通貨。
- 推奨数量が最小0.1Lot未満の場合は取引見送りを表示。
- 設定は端末ブラウザのlocalStorageに保存。自動発注は行わない。


v4.1.0: 15分足ローソク足パターン分類、既存5m/15m/1hテクニカルと直近24時間の関連ニュース見出し分類による参考予測、FXStreet/Investing.com Forex公開RSSを10分間隔で取得。ニュース方向スコアは確率ではなく、キーワードベースの補助情報。
v4.5.2: MARKET INTELLIGENCE
- メイン画面上部のサーバー監視表示を折りたたみ式に変更。
- 15分足の直近40本から支持帯・抵抗帯を算出し、上方/下方ブレイク、高値/安値付近、レンジ内を参考表示。
- ブレイク後の押し目/戻り監視メッセージを追加。ブレイクの確定や再テストを保証するものではなく、確定足での確認が必要。
- トレンド転換を「変化なし」「転換の兆しあり」「転換確認」の3段階で表示。
- 15分・1時間・4時間の方向予測を保存し、各時間経過後の実際の価格方向と自動照合。
- 予測記録はDATA_DIR/forecast-history.jsonに保存（Railwayでは永続ボリュームをDATA_DIR=/dataにマウントすること）。
- 予測検証は予測時点の価格と評価時点の価格を比較。2pips未満の変化を横ばいと扱い、方向予測の的中率を算出。中立予測は方向的中率の分母から除外。
- 検証データが蓄積するまでは的中率を表示しない。統計的に校正された確率や将来の利益を保証するものではない。

注意事項:
- 支持/抵抗は直近40本の15分足の最高値・最安値による単純なレンジ境界であり、複数回反応した価格帯を学習したものではありません。
- ニュース分類はv4.1.0同様、英語見出しのキーワード判定です。記事本文の意味理解やニュースの因果推定は行いません。
- 予測検証は将来のティックが到着した時点で評価します。市場休場・配信停止中は評価が遅れます。
- 実際のRailwayデプロイ、外部価格API、RSS配信、Android実機での動作は未検証です。


v4.5.2 ADVANCED MARKET ENGINE
- ニュース見出しを重要度（高/中/低）、USD/JPY方向、中立、鮮度で分類。重複を抑制し、鮮度に応じた重みでニュース影響スコアを算出。
- 重要ニュースと候補方向が強く逆行する場合、新規候補を見送り。ニュース分類は見出しベースのルール判定であり、ニュース本文の意味理解や売買保証ではない。
- 相場環境を上昇トレンド/下降トレンド/レンジ/急変動/方向混在に分類。レンジ・急変動では候補を抑制。
- 15分足RSIダイバージェンス（確定ピボット）を検出し、予測方向と逆行する場合は予測を中立化。
- 直近60本の15分足から複数回反応した支持・抵抗候補を算出。
- 予測照合は目標時刻から5分以内の最初の有効ティックで評価。期限内に有効ティックがなければ評価不可として集計から除外。
- 予測時間帯は重複するため、的中率は独立試行の統計ではない。十分な件数が蓄積するまで性能評価に使わないこと。
- 売買は引き続き手動。自動発注なし。
- 検証済み: Node.js構文チェック、画面内JavaScript構文チェック、ZIP整合性チェック。
- 未検証: Railway本番起動、外部RSS/翻訳API接続、biquote実データでの分析結果、Android実機での表示。

v4.5.2 不具合修正
- newsScoreの初期化前参照を解消。相場分析がReferenceErrorで停止する問題を修正。
- ポジション登録成功時に保存結果を即時画面へ反映。SL/TP値も入力欄と表示欄に反映。
- 起動時にサーバー保存ポジションを画面へ反映。分析結果が一時停止していても登録済みポジション表示を消さない。
- 端末内に残った控えを表示する場合は「端末保存のみ・サーバー未同期」と明示し、サーバー登録済みと誤認させない。
- WebSocketのposition通知を画面へ即時反映。
- Railwayで再デプロイ後もサーバー保存を維持するには、Railway Volumeをサービスに接続し、マウント先を /data に設定する必要があります。Volume未設定の場合、コンテナ再作成時のファイル保存は保証されません。

v4.5.2 安定化修正
- candlePattern() の未定義を解消。15分足ローソク足から包み足・ヒゲ反発・十字線・陽線/陰線を判定。
- ATR取得前でもポジション登録を受け付け、ATR未取得状態として保存。ATRが正常取得された最初の分析時にSL 1.5ATR、TP1 2ATR、TP2 3ATRを算出して保存・通知。
- ATR未取得時は価格欄に0.000を誤表示せず「---」と表示。
- 追加検証: Node.js構文チェック、ブラウザーJavaScript構文チェック、ZIP整合性。
- 未検証: Railway本番、biquote実データ、Android実機。

 v4.5.3 経済指標カウントダウン
- 次回の経済指標を秒単位でカウントダウン表示。発表名と日本時間の予定日時も表示。
- 既存の30分前/5分前プッシュ通知と発表後監視は維持。
- 取得済みカレンダー内で最も近い未来のイベントを表示（60分以内に限定しない）。
- 初回カレンダー取得完了後にイベント判定を実行。
- 本番API日時形式とAndroid実機は未検証。

v4.6.0 安定化・経済指標カウントダウン修正
- サーバーがカレンダー取得後に最寄りイベントをanalysisへ反映し、WebSocket接続時にもイベント情報を送信。
- eventRiskメッセージをブラウザー側で受信し、カウントダウン表示を更新。
- イベント日時の数値秒/ミリ秒、数値文字列、ISO形式、および一般的な日時フィールドに対応。
- 経済指標名はtextContentで表示し、HTMLとして解釈しない。
- 含み損時の損切り再評価価格が存在しない場合、0.000ではなく「含み損時のみ算出」と表示。
- バージョン表示とService Workerキャッシュ名を4.6.0に更新。
- 構文・ZIP検証を実施。実際のbiquote API応答とRailway/Android本番動作は未検証。
