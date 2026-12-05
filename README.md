# リアルタイム検索ウォッチャー

Yahoo!リアルタイム検索の結果を、Chromeの小窓でサッと見られる拡張機能です。
プロセカの協力募集を探すのに便利なように、ルーム番号のコピーや絞り込みができます。

**[⬇ 最新版をダウンロード（realtime-watcher.zip）](https://github.com/kaikomziu/yahoo-rt-ext/releases/latest/download/realtime-watcher.zip)**

## できること

- 設定ページ（⚙）：タブの編集、通知・更新間隔、AI、お気に入り・隠した人の管理、設定の書き出し・読み込み
- 初めて開くとチュートリアル（小窓の上の「？」で見直せる）。くわしい使い方のページも入っています
- 新しい順に投稿を表示（30秒ごとに自動で更新）
- ルーム番号を大きく表示して、ワンクリックでコピー
- 「あと1人」などの残り人数、回数、主・求の倍率を読み取って表示
- コピーした部屋は薄くして、二度押ししないように
- 検索語をタブでいくつも登録して切り替え（`/` で区切ると全部の言葉を含む投稿だけ）
- 絞り込み：自分の倍率より高い「求」を隠す／空き人数／回数／ルーム番号ありだけ／〆を隠す／同じ人は最新だけ
- 条件に合う新しい部屋が出たら通知（閉じていても）。通知を押すと別ウィンドウで開く。離席中・おやすみ時間は通知しない（溜めない）
- 同じ部屋の「あと◯人」の移り変わりを表示（@4 → @2 → @1）
- 途中抜けNG・SFゆる・待てる方 などの条件をタグで表示
- お気に入りの主（いつも一番上）・この人を隠す
- 募集文を作ってコピー／Xの投稿画面を開く
- 別ウィンドウで開いて、画面の横に置いておける
- 自動更新の間隔を小窓で変えられる（10秒〜5分・しない）
- AIで倍率・人数などを読み取る（任意。設定の「AIで読み取る」）
  - **自動で探す**：Ollama → LM Studio / Jan / llama.cpp / KoboldCpp → Chrome内蔵AI の順に、PCで動いているものを使う
  - **Ollama**：[ollama.com](https://ollama.com) から入れて `ollama pull qwen3:8b`
  - **OpenAI互換**：URL・モデル名・APIキーを入れて接続。PCのAI（LM Studio なら `http://127.0.0.1:1234/v1`）も、OpenAI・Gemini・Groq・OpenRouter などクラウドのAIも使える（クラウドだと投稿の本文がそのサービスに送られる）
  - **Chrome内蔵AI**：Gemini Nano（Google Chrome 138以降）
- 閉じていても新しい募集の数をアイコンに表示
- 新しい版が出たら小窓でお知らせ

## 入れ方

1. [realtime-watcher.zip](https://github.com/kaikomziu/yahoo-rt-ext/releases/latest/download/realtime-watcher.zip) をダウンロードして、右クリック →「すべて展開」
   （展開したフォルダは消したり動かしたりしないでください）
2. Chromeで `chrome://extensions` を開く
3. 右上の「デベロッパー モード」をオン
4. 「パッケージ化されていない拡張機能を読み込む」で、展開したフォルダ（`manifest.json` が入っているフォルダ）を選ぶ
5. ツールバーのパズルのマークから、ピン📌で固定すると便利です

## 新しい版に入れ替えるとき

1. 最新の [realtime-watcher.zip](https://github.com/kaikomziu/yahoo-rt-ext/releases/latest/download/realtime-watcher.zip) をダウンロードして展開
2. 中身を、前に入れたフォルダへ上書きコピー
3. `chrome://extensions` で、この拡張の ↻（再読み込み）を押す

設定（タブ・絞り込み）はそのまま残ります。

## 注意

- Yahoo!公式のものではありません。Yahoo側の仕組みが変わると動かなくなることがあります
- Chromeを起動したときに「デベロッパーモードの拡張機能」の注意が出ることがありますが、そのまま使えます

## 公開する人向け

`manifest.json` の `version` を上げてから:

```powershell
powershell -ExecutionPolicy Bypass -File tools\release.ps1 "変更点のメモ"
```

zip作成 → push → Releases への zip 公開までまとめて行います。
