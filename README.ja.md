<div align="center">

<img src="src-tauri/icons/128x128.png" width="72" alt="">

# Dermes

**[Hermes Agent](https://github.com/NousResearch/hermes-agent) のための macOS クライアント**

会話の中でエージェントを切り替え、変更を確認し、実行中のタスクに指示を追加できます。

[![CI](https://github.com/Arismemo/Dermes/actions/workflows/ci.yml/badge.svg?style=flat-square)](https://github.com/Arismemo/Dermes/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Arismemo/Dermes?style=flat-square)](https://github.com/Arismemo/Dermes/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Platform: macOS](https://img.shields.io/badge/Platform-macOS-lightgrey?style=flat-square)](https://github.com/Arismemo/Dermes/releases/latest)
[![Tauri: v2](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white&style=flat-square)](https://v2.tauri.app/)

[Mac 版をダウンロード](https://github.com/Arismemo/Dermes/releases/latest) · [初期設定](#初期設定) · [ショートカット](#キーボードショートカット)

[English](README.md) · [简体中文](README.zh-CN.md) · 日本語

</div>

## 15 秒でわかる Dermes

Dermes で会話し、進捗や変更点を確認します。モデルとツールは Mac またはサーバー上の [Hermes Agent](https://hermes-agent.nousresearch.com/) が動かします。このガイドは **1.0.0 候補版** 向けです。公開版のバージョンと機能はリリースページでご確認ください。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/workspace-dark.jpg">
  <img width="100%" src="assets/screenshots/workspace-light.jpg" alt="Dermes のワークスペース。左にエージェント、中央に会話一覧、右に検索性能の比較レポート">
</picture>

`⌘B` でサイドバーを開き、左でエージェントを選びます。メインの会話に戻るか、`⌘N` で別の会話を始められます。各スペースは最後に開いていた場所を覚えています。`⌘K` で会話やコマンドを検索し、現在の接続も確認できます。

表示言語は英語、簡体字中国語、日本語に対応し、初期設定ではシステムの言語に従います。スクリーンショットは 英語の画面で、サンプルデータと macOS 風のウィンドウ枠を使っています。以下の画像はクリックすると拡大できます。

## 60 秒で接続する

**DMG をダウンロード。** Apple メニューの「この Mac について」を確認します。M1〜M4 などの Apple チップは `aarch64.dmg`、Intel は `x86_64.dmg` を選びます。チェックサムを確認してから開き、Dermes を「アプリケーション」にドラッグします。アドホック署名で Apple の公証はありません。初回起動がブロックされたら、配布元を信頼できる場合に限り「システム設定 → プライバシーとセキュリティ」で Dermes の「このまま開く」を選びます。

**Homebrew の状況。** tap は現在利用できません。[リリースページ](https://github.com/Arismemo/Dermes/releases/latest)からダウンロードしてください。下のリファレンスには公開後のコマンドを記載しています。

**接続する。** 必要に応じて [Hermes Agent](https://hermes-agent.nousresearch.com/) をインストールし、モデルを設定します。未接続なら「ターミナルで起動」を選ぶか `hermes gateway` を実行し、ウィンドウを開いたままにします。接続するとカードが消えます。サーバーを使う場合は `⌘,` でノードを追加し、SSH エイリアスを選ぶか HTTP アドレスとキーを入力します。保存してノードを選び「接続を診断」を押します。

## 5 分で試す五つの操作

1. `/` でコマンド一覧を開き、`/cw` と Tab に続けて作業フォルダを入力します。
2. `@` でファイルを参照し、`@diff` で変更を確認します。送信前に対象を確認します。
3. `⌘M` でモデルを選びます。対応時は生成中でも追加指示を送れます。
4. `/ctx` で使用量、`/rollback` で Gateway のチェックポイントを確認します。復元する前に変更範囲を確認してください。
5. 編集できるローカルノードで `/memory` や `/jobs` に下書き例を挿入します。保存するまで反映されません。`⌘/` でショートカットを確認できます。

回答の一部を選んで `⌘'` で引用します。完了した計画には手順ごとにコメントを付けてまとめて送れます。表にポインタを置くと TSV や Markdown をコピーできます。

## スクリーンショット

### 実行中のタスクに指示を追加する

サイクリングアプリのテスト中に、確認したいケースをもう一つ思い出したとします。Hermes の作業中にそのまま送信できます。追加した指示は、送信した時点の回答の横に残ります。承認が必要なコマンドは、同じ会話の中で内容を確認できます。

| 回答の途中でテストケースを追加 | ターミナルコマンドを確認 |
| --- | --- |
| [![オフライン起動のテスト依頼が、更新された結果の前に表示されている](assets/screenshots/steering.jpg)](assets/screenshots/steering.jpg) | [![承認カードに、今回のみ許可、このセッションで許可、拒否が並ぶ](assets/screenshots/approval.jpg)](assets/screenshots/approval.jpg) |

Gateway 接続では、委任したタスクを展開すると最新のログを最大 30 行まで確認できます。図では索引の確認が終わり、オフラインキャッシュのテストが続いています。ほかの作業を止めずに、そのサブエージェントだけに指示を送ったり停止を求めたりできます。待機中の指示は最後のツール呼び出しに間に合わないことがあります。HTTP 接続では、利用できる委任の入力と結果だけを表示します。

[![3 つのサブエージェント。オフラインテストのログと操作ボタンを展開している](assets/screenshots/agents.jpg)](assets/screenshots/agents.jpg)

### モデルを選び、コンテキストを確認する

`⌘M` で「モデルと推論」を開き、この会話で使うプロバイダー、モデル、対応する推論レベルを選びます。`/ctx` と入力すると、コンテキストの内訳を確認できます。各項目のサイズは推定値です。書き込み可能な Gateway セッションが待機中なら、圧縮も依頼できます。

| モデルと推論 · `⌘M` | コンテキストの内訳 · `/ctx` |
| --- | --- |
| [![プロバイダーで絞り込んだモデル検索。推論レベルは高](assets/screenshots/lens.jpg)](assets/screenshots/lens.jpg) | [![指示、メモリ、スキル、履歴、ツールのトークン推定値](assets/screenshots/context.jpg)](assets/screenshots/context.jpg) |

### ファイルの変更を確認する

`/cwd <パス>` でプロジェクトを指定します。ファイルは `@src/App.tsx`、ディレクトリは `@src/`、HEAD からの追跡済みの変更は `@diff` で参照できます。送信前に機密情報が含まれていないか確認してください。ローカル接続と SSH Gateway はワークスペースの参照に対応し、リモート HTTP ではファイルを読めません。参照を受け取れない管理対象のセッションを検出した場合、下書きと添付ファイルは残ります。

対応する Gateway では、`/rollback` で復元前に差分を確認できます。**チェックポイントはディレクトリ単位で、複数の会話にまたがることがあります。** 復元には 2 回の確認が必要です。ファイルの上書きや直近の会話履歴の削除が起こりうるため、手動の編集は先に保存してください。

[![チェックポイントの一覧と TypeScript ファイルの差分](assets/screenshots/rollback.jpg)](assets/screenshots/rollback.jpg)

### エージェントごとに環境を整える

`⌘I` で、エージェントごとに指示、モデル、スキル、メモリ、定期実行を設定できます。開発担当には毎朝のビルド確認を任せ、執筆担当には文章の好みを覚えさせる、といった使い分けができます。

| プロフィールとモデル | スキルライブラリ |
| --- | --- |
| [![エージェントのモデル、推論レベル、プロジェクトの指示](assets/screenshots/inspector.jpg)](assets/screenshots/inspector.jpg) | [![インストール済みスキルの提供元と有効状態](assets/screenshots/skills.jpg)](assets/screenshots/skills.jpg) |

<details>
<summary>長期メモリと定期ジョブを見る</summary>

| プロジェクトのメモリ · `/memory` | 定期ジョブ · `/jobs` |
| --- | --- |
| [![MEMORY.md に記録したプロジェクトの規約と性能目標](assets/screenshots/memory.jpg)](assets/screenshots/memory.jpg) | [![ビルドレポート、データ同期、週次リリースノート](assets/screenshots/routines.jpg)](assets/screenshots/routines.jpg) |

ローカルのメモリを保存する前に、ほかのプロセスによる変更がないか確認します。保存した内容は新しいセッションから使われます。リモートの Hermes 1.1.1 は、エージェントの完全なメモリを提供しません。Gateway ではジョブの登録、一時停止、再開、削除ができます。すぐに実行するには HTTP のジョブ API が必要です。

</details>

<details>
<summary>詳細リファレンス · プロトコル、検証、キー、ビルド</summary>

## 機能

- **会話履歴。** ローカルの会話と、ほかのクライアントのセッションを提供元ごとに閲覧できます。回答から分岐したり、`⌘⇧N` で既定のエージェントとの会話を新しく始めたりできます。
- **表示と編集。** `/theme warm` で暖色の背景と明朝体の回答に切り替えます。設定で個別に変更できます。上にスクロールすると自動追従が止まります。上限が分かる場合、使用率が 75% に達すると表示されます。回答済みの質問を編集して各版を比較できます。端末でのアーカイブ、復元、右クリックからの削除は全バージョンが対象です。サーバーの会話は残ります。`/fork` は独立した行になります。
- **貼り付け。** 18 行または 1,200 文字以上は編集可能なカードになります。`⌘⇧V` で直接貼り付けます。1 件 200 KB まで送信できます。端末の履歴には先頭 24,000 文字を保存するため、全文が必要な場合は終了前に書き出してください。
- **ラウンドテーブル。** `@` で別のエージェントを呼ぶか、`/group` で 2 ～ 4 体を招いて議論させます。順番に発言し、最大 2 周、合計 6 回までです。`Esc` で終了します。
- **添付ファイル。** スクリーンショットの貼り付けや、画像、テキスト、ソースコードのドロップに対応します。画像は 8 MB、テキストは 200 KB までです。`.env`、`*.pem`、`*.key` など、よくある認証情報のファイル名は除外します。
- **会話内検索。** `⌘F` で開いている会話を検索します。色付けされたコードの中も対象です。`Enter` か `⌘G` で次へ、`Shift`+`Enter` か `⌘⇧G` で前へ移動します。
- **ローカルファイルのクイックルック。** この Mac に直接接続している場合、完了した回答の下に、本文で触れたファイルのボタンが表示されます。ファイルにフォーカスして `Space` を押すとクイックルックで開き、Finder で表示することもできます。Dermes は先にパスを検証し、認証情報、実行可能ファイル、フォルダ、リンクを除外します。
- **バックグラウンド通知。** ウィンドウが背面にあるとき、コマンドの承認待ちや、15 秒以上かかったタスクの終了を macOS の通知で知らせます。通知に含まれるのはエージェント、ツール名、所要時間だけです。「対話と操作」で制限やオフができます。
- **リンク。** `dermes://chat?space=coder&draft=こんにちは` はスペースを開き、文章を下書きに加えます。`dermes://settings` は環境設定を開き、`hermes://skill/install?identifier=…` はスキルのインストールを準備します。リンクだけでメッセージが送信されたり、インストールが始まったりすることはありません。
- **Markdown 書き出し。** `⌘⇧E` で会話を「ダウンロード」に保存します。表示中のメッセージ、参照ラベル、折りたたんだ実行トレースを含みます。ツールの生データ、添付ファイル、承認、サブエージェントのログは含みません。共有する前に機密情報がないか確認してください。

## スキルを管理する

`⌘K`、`/skills`、`@` メニューの下端、またはエージェントの行にあるスキル管理からライブラリを開きます。エージェントの行から開くと対象が固定されます。補完に出るのは有効なスキルだけです。`/skills install <識別子>` は確認画面に入力するだけで、確認後に Hermes 公式のインストーラーが安全性を検査します。GitHub の完全なパス、`official/…`、認証情報を含まない HTTPS の SKILL.md、Hermes のインストールリンクが使えます。

ローカル接続では、編集、新規作成、Finder での表示、同梱スキルの今後の同期の停止、Git プロジェクトの `.hermes/skills` と `.agents/skills` の明示的な信頼に対応します。削除できるのは、確認済みの Hub のスキルと Dermes で作ったスキルだけです。SSH Gateway は、リモートの Python と PyYAML を使ってインストールと有効・無効の切り替えに対応します。リモート HTTP は有効なスキルの一覧だけです。`/learn` と入力するか、完了した回答にカーソルを合わせると、未送信の下書きを追加できます。`/learn <素材>` とスキルの連鎖は Hermes に渡されます。詳しくは[プロトコルと安全性の説明](docs/13-V05-INTEGRATION.md)（中国語）をご覧ください。

## 仕組み

Dermes は Tauri 2 のアプリです。画面は React で、システムの WebKit が表示し、バックエンドは Rust です。画面側は Hermes を直接呼びません。すべてのリクエストとイベントは Rust を経由するため、API キーが Web ビューに渡らず、CORS の設定も不要です。会話のコンテキストはサーバー側が正となり、Dermes は会話の控えをローカルに保存するだけです。

Gateway では、ローカルの CLI か SSH で `hermes -p <bot> gateway attach --json` を実行し、エージェントごとの使い捨てチケットを取得します。所属とインスタンスを確認してから `/api/ws` に接続します。日常の確認でデーモンを起動したり復旧したりすることはありません。API では、2 体目以降のエージェントに `/p/<bot>/` を使い、個別のキーを指定しない限りノードのキーを使います。Hermes の `.env` からキーを探すことはありません。認証やルーティングのエラーはそのエージェントの中で表示し、失敗した送信を別の経路やエージェントで再送することはありません。

エージェントを新規作成すると、既定のプロファイルのスキルがコピーされます。少し時間がかかり、スキルと同じだけのディスク容量を使います。

Gateway と Runs は、停止、指示の追加、承認に対応します。Responses では、Esc はローカルのストリームを閉じるだけです。Gateway は、許可された DESK/TUI セッションをその場で再開できます。履歴を開くと、古い記録の紐付けやサーバーのポリシー更新が行われることがあります。経路やストレージが利用できない場合は拒否されます。読み取り専用の API 履歴は、確認のうえ、完了したやり取りを最大 20 件（各 8,000 文字まで）新しいローカルの会話にコピーし、手動で送信できます。実行結果が不明な場合は、ロックの解除や再送の前に元のセッションを確認してください。リモートでの分岐と削除、定期ジョブの即時実行には API が必要です。

## インストール

### ディスクイメージ

[最新リリース](https://github.com/Arismemo/Dermes/releases/latest)から、お使いの Mac に合うものをダウンロードします。

| Mac | ディスクイメージ | アプリのアーカイブ |
| --- | --- | --- |
| Apple Silicon | `Dermes_<バージョン>_aarch64.dmg` | `Dermes_<バージョン>_aarch64.app.tar.gz` |
| Intel | `Dermes_<バージョン>_x86_64.dmg` | `Dermes_<バージョン>_x86_64.app.tar.gz` |

ディスクイメージを開き、Dermes を「アプリケーション」にドラッグします。アーカイブの中身は同じ署名済みアプリで、スクリプトでの導入に向いています。

macOS 11 以降が必要です。ビルドと確認は Apple Silicon で行っています。Intel 版はクロスコンパイルで、Intel の実機では確認していません。

### 初回起動

アプリはアドホック署名で、Apple の公証を受けていません。手動でダウンロードした場合は、開く前にファイルを検証してください。macOS が初回起動をブロックし、入手元を信頼できる場合は、「システム設定 → プライバシーとセキュリティ」で Dermes を見つけ、「このまま開く」を選びます。

### ダウンロードを検証する

各リリースには `SHA256SUMS.txt` が付属します。ダウンロードしたファイルと同じフォルダに置き、次を実行します。

```sh
shasum -a 256 -c SHA256SUMS.txt --ignore-missing
```

### アップデート

Dermes が自分から GitHub に接続することはありません。環境設定の下部にある「更新を確認」を押すか、そこのチェックボックスをオンにすると、最大で 7 日に 1 回確認します。問い合わせ先は `api.github.com` だけで、最新バージョンのみを調べます。新しいバージョンがあると、設定の歯車の横に小さな青い点が出ます。Dermes 自身がダウンロードや置き換えを行うことはありません。新版の DMG はリリースページから入手できます。

### 公開後の Homebrew コマンド

検証可能な Cask が公開されてから使用してください。

```sh
brew install --cask arismemo/tap/dermes
brew upgrade --cask arismemo/tap/dermes
```

## 初期設定

### 1. 接続方法を選ぶ

共有 Gateway が動いていて、この Mac か SSH 先で CLI を使える場合は `transport = "gateway"` を選びます。必須項目の `api_key` は空でもかまいません。HTTP プロキシ、シェルのないコンテナ、古いサーバーでは `"api"` を選び、[API サーバー](https://hermesagent.com/docs/user-guide/features/api-server)とキーを設定します。API は Runs と Responses を自動で選びます。`"runs"` か `"responses"` で固定もできます。

既定の `"auto"` は、ループバックと SSH のノードで先に Gateway を試します。HTTP だけのホストや、CLI や Gateway がない場合は、接続時に API を選びます。チケットの拒否や所属の不一致があれば接続を中止します。明示した方式から切り替わることはありません。

Dermes は Hermes Agent v1.1.1 で動作を確認しています。

### 2. 設定ファイルを書く

初回起動時に、仮のキーが入った `~/.config/dermes/config.toml` が作られます。`⌘⇧,` で既定のエディタで開くか、自分で作成します。

```toml
active_profile = "local"

[[profiles]]
id = "local"
name = "Local Hermes"
base_url = "http://127.0.0.1:8642"
api_key = "<Hermes API サーバーのキー>"
model = "hermes-agent"
transport = "auto"

[profiles.bot_keys]
# coder = "<coder の API_SERVER_KEY>"
```

このファイルには API キーが平文で保存されます。Dermes は権限 `0600` で書き込みます。自分で編集する場合も、この権限を保ってください。

```sh
chmod 600 ~/.config/dermes/config.toml
```

キーをこのファイルに残したくない場合は、[キーチェーンへの保存](#4-キーを-macos-キーチェーンに保存する任意)をご覧ください。

ノードに接続できないときは、タイトルバーの未接続の表示をクリックします。環境設定が開き、考えられる原因と次の手順が表示されます。

**元に戻す。** 対象ノードの `[profiles.bot_keys]` より上にある `transport` だけを `"api"` に変えて保存し、Dermes に戻ります。`⌘K` で API になったことを確認します。動作する API と明示的な認証情報が必要です。進行中のやり取りは元の接続のまま続きます。ローカルの履歴と下書きは残り、添付ファイルは終了するまでメモリに保持されます。`"auto"` か `"gateway"` にすると戻せます。接続にかかる時間は CLI とネットワークによります。

### 3. リモートノードを追加する（任意）

`ssh_tunnel` を書いたノードでは、接続前に Dermes がポート転送を開きます。ノードが 2 つ以上あると、タイトルバーに切り替え用の表示が出て、`⌘K` にも全ノードが並びます。

```toml
active_profile = "local"

[[profiles]]
id = "local"
name = "Local Hermes"
base_url = "http://127.0.0.1:8642"
api_key = "<ローカルの API キー>"
model = "hermes-agent"

[[profiles]]
id = "remote"
name = "Remote Workstation"
base_url = "http://127.0.0.1:18642"
api_key = "<リモートの API キー>"
model = "hermes-agent"
ssh_tunnel = "ssh -N -L 18642:127.0.0.1:8642 user@remote-host"
```

`ssh_tunnel` はシェルを通さず、`ssh` の引数に分割されます。引用符は単一と二重の両方に対応し、`~/` はホームディレクトリに展開されます。`BatchMode=yes` で動くため、パスワードではなく鍵か ssh-agent で認証する必要があります。

> HermesLite（v0.2）からの移行：`~/.config/dermes/config.toml` がまだない場合、初回起動時に `~/.config/hermes-lite/config.toml` をコピーします。元のファイルはそのまま残ります。会話履歴は引き継がれません。

### 4. キーを macOS キーチェーンに保存する（任意）

初期設定ではキーは `config.toml` に残り、Dermes はキーチェーンに一切触れません。このファイルを dotfiles のリポジトリで管理したい場合は、「ノードと詳細」でノードを編集し、「認証情報の保存先」を「macOS キーチェーン」にして保存します。Dermes はノードのキーとすべての個別キーをログインキーチェーンに書き込み、読み戻して一致を確認してから、ファイルから削除します。

```toml
[[profiles]]
id = "workstation"
name = "Remote Workstation"
base_url = "http://127.0.0.1:18642"
api_key = ""
credential_store = "keychain"
keychain_bots = ["coder", "architect"]
model = "hermes-agent"
ssh_tunnel = "ssh -N -L 18642:127.0.0.1:8642 dev-box"
```

- 「設定ファイル (0600)」に戻して保存すると、キーがファイルに書き戻され、キーチェーンの項目は削除されます。
- 別の Mac では、ノードは読み込まれますがキーはありません。ノードのキーは編集画面で入力します。個別キーは `[profiles.bot_keys]` に書いてからノードを保存すると、キーチェーンに移ります。
- SSH コマンドはファイルに残ります。共有する前に確認してください。
- 過去にコミットしたキーは Git の履歴に残ります。`~/.config/hermes-lite/config.toml` に古い控えがあることもあります。それらのキーは変更してください。
- リリースはアドホック署名のため、更新後に macOS がアクセスの許可を再び求めることがあります。拒否した場合は、ノードの編集画面で「再読み取り」を押してください。
- 書き出しでは全ノードのキーを伏せます。読み取れないキーチェーンのキーがある場合、書き出しは中止されます。

## モデルの選択と指示の追加

`⌘M` を押すか、入力欄に `/m プロバイダー/キーワード` と入力します。Tab と Shift+Tab でプロバイダーを、↑↓ でモデルを、←→ で推論レベルを選びます。検索語があるときは Option か Control と ←→ を使います。Enter で確定するか、レベルをクリックします。`⌘K` から直接モデルを検索することもできます。Dermes では、ウィンドウの最小化は「ウィンドウ」メニューから行います。

`⌘K` で `model` か `模型` を検索しても同じ画面が開きます。Gateway では、明示的に選んだモデルが現在のセッションに反映され、確認後に表示が変わります。新しい下書きでは最初の送信時に適用されます。モデルの指定を外すと、そのセッションはプロファイルの既定に戻ります。API 接続ではリクエストごとにモデルを指定します。

下書きでの選択は、最初の送信で会話に引き継がれます。優先順位は、会話、エージェント、ノード、実行環境の既定の順です。表示をクリックするとモデルを、中央の部分で推論レベルを切り替え、× で継承に戻します。エージェントごとの設定は `/bots` で管理します。最近の選択と好みは、ノードとエージェントごとにこの Mac に保存されます。

`[[profiles]]` の中、`[profiles.bot_keys]` より前に書ける任意の項目には、`provider = "openai"`、`reasoning_effort = "high"`、`reasoning_models = ["example-model", "lab-*"]` があります。`model` には、そのプロバイダーが提供するモデルを指定します。許可リストは、対応情報のないモデルで推論レベルを使えるようにするもので、末尾の `*` は前方一致です。非対応と明示されたモデルには送りません。

追加した指示は、送信した時点の位置の右側に表示されます。リスト、コードブロック、表の途中なら、その直後に置かれます。未処理や未確認の指示には印が付きます。位置が分からない古い記録は、やり取りごとの要約に表示されます。コピーと分岐は回答全体が対象です。

## 環境設定

サイドバー左下の歯車、Dermes メニューの「環境設定」、`⌘,`、`/settings`（`/prefs`）のいずれかで開きます。スライダーのボタンはエージェント管理台（`⌘I`）です。コマンドパレットで `settings` か `设置` を検索すると、環境設定と外部エディタの両方が見つかります。

- **外観と言語**では、macOS に従うか、ライトかダークを選びます。`/theme` で順に切り替え、`system`、`auto`、`light`、`dark` を指定することもできます。言語はシステムに従うか、簡体字中国語、英語、日本語から選びます。文字サイズ 13、14.5、16 px は、メッセージ、コード、入力欄だけに適用されます。
- **対話と操作**では、送信と指示の追加を ⌘+Enter（Ctrl+Enter も可）に変更できます。その場合、Enter は改行か、表示中の候補の確定になります。実行トレースを最初から展開することや、バックグラウンド通知の条件も選べます。これらは `dermes_ui_prefs_v1` としてローカルに保存され、プロンプトには影響しません。
- **ノードと詳細**には、現在の接続方式と遅延が表示されます。待機中なら、更新、切り替え、追加、編集、使用中でないノードの削除ができます。Esc で編集や確認を終え、もう一度 Esc で閉じます。直接接続のローカルノードでは、Hermes のホームフォルダを Finder で開けます。

ノードの設定は、権限 `0600` で `~/.config/dermes/config.toml` にまとめて書き込まれます。保存済みのキーと SSH コマンドは Rust 側に留まります。パスワード欄を空のままにすると既存の値を保ち、入力すると置き換え、チェックを入れると削除します。URL は、認証情報、クエリ、フラグメントを含まない HTTP(S) にしてください。URL か SSH の経路を変えるときは、API キーを消すか入れ替え、トンネルの設定も確認してください。個別キーがある場合は、新しい接続先用に別のノードを作ります。`bot_keys` や `reasoning_models` などの詳細な項目は外部エディタで管理します。ノードを編集しても値は残りますが、TOML の書式が変わり、コメントが消えることがあります。

## キーボードショートカット

| キー | 動作 |
| --- | --- |
| `Enter` | メッセージを送信（初期設定） |
| `Shift`+`Enter` | 改行 |
| `Esc` | 一番上の画面を閉じる。なければ実行中のタスクを停止 |
| `⌘/` / `⌘?` | ショートカット一覧 |
| `⌘K`、または `/` のあとに Enter | コマンドパレットを開く |
| `↑` `↓`、`Enter` | パレット内を移動し、選んだ操作を実行 |
| `⌘F` | 開いている会話を検索 |
| `⌘G` / `⌘⇧G` | 検索バーを開いているとき、次 / 前の一致へ |
| `⌘N` / `⌘⇧N` | このスペース / 既定の Hermes で新しい会話 |
| `⌘1`–`⌘9` | 既定のエージェント / 名前付きエージェント（8 体まで） |
| `⌘I` | エージェント管理台 |
| `⌘B` | サイドバーの表示切り替え |
| `⌘M` | モデルと推論 |
| `⌘⇧E` | 会話を Markdown で書き出す |
| `⌘,` | 環境設定：テーマ、言語、文字サイズ、送信キー、ノード |
| `⌘⇧,` | `config.toml` を既定のエディタで開く |
| ファイルのボタンで `Space` | クイックルック |
| `@` | エージェントか、サーバーにあるスキルを選ぶ。`↑` `↓` で移動、`Enter` か `Tab` で挿入 |
| タスクの実行中に送信キー | 入力した文章を指示として追加 |
| `Y`、`S`、`N` | 承認カードで、今回のみ許可、このセッションで許可、拒否 |

入力欄で使えるコマンド

| コマンド | 動作 |
| --- | --- |
| `/plan`, `⌘⇧P`, `/fast` | 計画を先に求めます。ツール権限は変わりません。`/fast` で解除。引数付きの `/plan <タスク>` は Hermes に渡します。 |
| `/cwd <パス>` | この会話の作業ディレクトリを指定 |
| `⌘M`、`/m`、`/model` | 「モデルと推論」を開く。検索語も指定可 |
| `/e`、`/effort` | 現在のモデルへ移動。`min/l/m/h/xh` か `default/off/reset` でレベルを指定 |
| `/skills` | スキルライブラリ |
| `/jobs`、`/cron` | 定期ジョブ |
| `/bots`、`/soul` | プロフィールとモデル |
| `/memory` | 長期メモリ |
| `/group` | 2 ～ 4 体でラウンドテーブルを始める |
| `/fork` | 最新の回答から会話を分岐 |
| `/ctx`、`/context` | コンテキストの内訳を表示。書き込み可能で待機中の Gateway セッションは、圧縮して再表示できる |
| `/export`、`⌘⇧E` | 表示中の会話を、日付付きの Markdown として「ダウンロード」に保存。通知から Finder で表示できる |
| `/rollback` | Gateway セッションの作業ディレクトリで共有されるチェックポイントを確認。2 段階の復元で、ファイルの上書きや削除、直近のやり取りの削除が起こりうる。省略された差分と全体表示は読み取り専用 |
| `/new`、`/reset`、`/compact` | 通常の会話では、前の 2 つが新しい会話を始める。常設の会話では、3 つとも Gateway に圧縮（`session.mutate` の `compress`）を依頼する。API では利用できないと表示し、コマンドは送らない |

## ソースからビルドする

macOS と Xcode Command Line Tools、Node.js 22.12 以降、安定版の Rust が必要です。

```sh
git clone https://github.com/Arismemo/Dermes.git
cd Dermes
npm ci
npm run tauri dev
```

プルリクエストを開く前に、すべての確認を実行してください。

```sh
npx tsc --noEmit
npm test
npm run build    # Rust のビルドは dist/ を埋め込むため、先にフロントエンドをビルドする
cd src-tauri
cargo check --all-targets
cargo test
cd ..
python3 -m pip install playwright pyyaml
python3 tests/run_all.py    # SSH とブラウザのテスト。それぞれ一時的なホームフォルダで動く
```

`npm run tauri build` を実行すると、`src-tauri/target/release/bundle/` に配布用のファイルができます。ディスクイメージの作成前にアプリ全体にアドホック署名します。次のコマンドで確認できます。

```sh
codesign --verify --deep --strict src-tauri/target/release/bundle/macos/Dermes.app
```

## ドキュメント

[設計資料](docs/)は中国語です。01～08 は v0.2～v0.4、09～14 は v0.5 が対象です。v0.6 は[設計](docs/15-V06-DESIGN.md)と[実装ガイド](docs/16-V06-IMPLEMENTATION.md)をご覧ください。[v0.7](docs/19-V070-ARCHITECTURE-CI.md)、[v0.8](docs/20-V080-NATIVE-EXPERIENCE.md)、[v1.0](docs/21-V100-KEYCHAIN-RELEASE.md) の仕様書には、[コードとの違いの説明](docs/21-V100-INTEGRATION.md)があります。

[CONTRIBUTING.md](CONTRIBUTING.md) には開発環境、CI の確認内容、プルリクエストの流れを、[CHANGELOG.md](CHANGELOG.md) には各リリースの変更点をまとめています。どちらも英語です。

</details>

## ライセンス

Dermes は [MIT ライセンス](LICENSE)で公開しています。

## 謝辞

Dermes は Nous Research の [Hermes Agent](https://github.com/NousResearch/hermes-agent) のクライアントです。独立したプロジェクトであり、Nous Research との提携や同社による承認はありません。
