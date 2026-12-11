# Colonist Sensei

[colonist.io](https://colonist.io) をアプリの中で遊び、試合が終わると自動で分析する Mac / Windows アプリです。拡張機能の読み込みや Python の用意は要りません。

- **先生**：試合が終わると自動で分析が始まり、レポートが出ます（要点、最終結果、勝利点の推移、資源、出目、盤面と初期配置）
- **出目**：試合中の出目の回数を、サイドバーにその場で表示します
- **成績**：過去の試合と、勝率・平均順位などを端末に保存します
- 取引のショートカット（`x` で断る、`a` で受ける）と、広告の枠を隠す設定（初期状態はオフ）

## インストール

### Mac

「ターミナル」に貼り付けて Enter：

```sh
curl -fsSL https://raw.githubusercontent.com/mksmkss/colonist-sensei/main/install.sh | bash
```

### Windows

> Windows 版は、実際の Windows ではまだ動作を確認していません。うまく動かないときは Issues で教えてください。

「PowerShell」に貼り付けて Enter：

```powershell
irm https://raw.githubusercontent.com/mksmkss/colonist-sensei/main/install.ps1 | iex
```

Windows では `%LOCALAPPDATA%\Programs\Colonist Sensei` に入り、スタートメニューとデスクトップにショートカットを作ります。削除するときは、このフォルダとショートカットを消します。

更新するときは、アプリを終了して同じコマンドをもう一度実行します。成績は消えません。

署名していないアプリなので、[Releases](https://github.com/mksmkss/colonist-sensei/releases) からブラウザでダウンロードすると、OS の警告が出ます。上のコマンドを使ってください。

## 使い方

1. アプリを開き、colonist.io にログインします
2. 表示言語を **English** にします（分析は英語のログを読みます）
3. 遊びます。試合が終わると、自動で「先生」タブに分析が出ます

試合が終わるまで、その画面を閉じないでください。リプレイが取れないときは、ログだけで分析します（盤面と初期配置は出ません）。

## 注意

- colonist.io とは関係のない**非公式**のアプリです。
- colonist.io の[利用規約](https://colonist.io/terms)は、内部 API を画面の操作以外で使うことや、リプレイ・試合の統計を収集することを禁じています。このアプリは試合後にリプレイを自動で取得して分析するため、規約に反し、**アカウントが停止される可能性があります**。理解したうえで、自己責任で使ってください。
- 試合の記録はあなたの端末にだけ保存し、どこにも送りません。記録には対戦相手のユーザー名が含まれます。

## 開発

```sh
npm ci
npm run setup   # 分析に使う Python パッケージを wheels/ に取得
npm start
npm test        # 保存・集計・内蔵 Python の分析
npm run e2e     # 偽の colonist.io を使った通しテスト
npm run dist    # 配布物を作る
```

分析は `py/catan.py` と `py/replay.py` を [Pyodide](https://pyodide.org)（WASM の Python）で動かしています。通信の読み取りと取引のショートカットは [Colonist Log Saver](https://github.com/mksmkss/Colonist-Log-Saver) から移しました。

## ライセンス

MIT
