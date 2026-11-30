FX TRADE ASSIST v3.3.0

追加: 売買判定シグナルの自動成績追跡と勝率表示。勝敗はTP1到達を勝ち、SL到達を負けとして自動判定。監視中および判定保留は勝率から除外。既存機能は維持。

データはサーバーのjournal保存領域に記録されます。

追加: 東京・シドニー・ロンドン・ニューヨーク市場の開場/閉場状況を日本時間表示。各市場の現地時間に基づきDST（夏時間）をIntl timezone処理で自動反映。表示は各市場の標準的なFX取引時間の目安です。休日や臨時休場は未反映。

3.3.2: Smartphone push notification opt-in UI added. Push requires VAPID keys configured on Railway.


Version 3.3.3: Added push-test button and updated app version label. Test route POST /api/push-test sends a test push to registered subscriptions.
