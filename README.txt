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
v4.2.0: MARKET INTELLIGENCE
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
