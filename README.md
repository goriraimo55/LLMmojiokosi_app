# 🎙️ ローカル文字起こしアプリ(LM Studio連携)

音声ファイル・動画ファイル(mp3 / wav / m4a / **mp4** / webm など)をブラウザにドラッグ&ドロップするだけで、**完全ローカル**で文字起こしができるWebアプリです。HTML / CSS / JavaScript のみで動作し、サーバーサイドのコードやビルドは不要です。

ファイルの内容が外部に送信されることはありません。音声の抽出・変換はブラウザ内で行い、文字起こしはローカルで動く LM Studio(OpenAI互換API)に送信します。

## 主な機能

- 🎬 **動画ファイル対応** — mp4などの動画からブラウザ内で音声トラックだけを抽出(16kHzモノラルWAVに自動変換)
- ✂️ **自動チャンク分割** — 長い音声も指定秒数(既定60秒)ごとに分割して順次処理、結果はリアルタイムに表示
- 🔀 **2つの文字起こし方式**に対応(後述)
- ✨ **LLMによる整形(任意)** — 文字起こし後に句読点・段落をLLMで補正
- 💾 **TXT / SRT(字幕)形式でダウンロード**、クリップボードコピー、タイムスタンプ表示
- 🔒 設定はブラウザの localStorage に保存

## 使い方

### 1. LM Studio側の準備

1. [LM Studio](https://lmstudio.ai/) を起動し、モデルをロードする
2. 左側の「開発者(Developer)」タブでローカルサーバーを **Start**(既定: `http://localhost:1234`)
3. サーバー設定で **CORS を有効化**(Enable CORS)← ブラウザからアクセスするために必須

### 2. アプリを開く

`index.html` をブラウザで直接開くだけで動作します。ローカルサーバー経由で開く場合:

```bash
# リポジトリのフォルダで
python3 -m http.server 8080
# → http://localhost:8080 を開く
```

### 3. 文字起こし

1. 「接続テスト」でLM Studioとの疎通とモデル一覧を確認
2. 文字起こし方式とモデルを選択
3. 音声・動画ファイルをドラッグ&ドロップ
4. 「文字起こしを開始」

## 文字起こし方式について

### 方式A: チャットAPI(音声対応モデル)— 既定

`POST /v1/chat/completions` に音声をbase64(`input_audio`)で添付します。LM Studioに**音声入力対応モデル**をロードして使います。

- 対応モデル例: Qwen2-Audio、Voxtral、Gemma 3n など(お使いのLM Studio / llama.cppのバージョンによって対応状況が異なります)
- ロード中のモデルが音声入力に未対応の場合、APIがエラー(`unsupported content type` 等)を返します

### 方式B: Whisper互換API

`POST /v1/audio/transcriptions`(OpenAI Whisper互換)に送信します。LM Studio本体はこのエンドポイントを執筆時点で未サポートのため、以下のようなローカルSTTサーバーと組み合わせて使えます(いずれも完全ローカル)。

- [whisper.cpp server](https://github.com/ggml-org/whisper.cpp)(`whisper-server --port 1234 --convert` など)
- [Speaches(旧 faster-whisper-server)](https://github.com/speaches-ai/speaches)

その場合は「APIベースURL」を各サーバーのURLに変更してください。LM Studioが将来このエンドポイントに対応すれば、そのまま利用できます。

## 対応ファイル形式

ブラウザの `decodeAudioData` がデコードできる形式に対応します(ブラウザによって差があります)。

- 音声: mp3, wav, m4a, aac, ogg, flac など
- 動画: mp4, webm, mov など(音声トラックを抽出)

> 💡 数時間を超える巨大なファイルはブラウザのメモリを大量に消費します。うまく動かない場合は事前に音声を分割してください。

## トラブルシューティング

| 症状 | 対処 |
|---|---|
| 接続テストが失敗する | LM Studioのサーバーが起動しているか、URL(既定 `http://localhost:1234/v1`)が正しいか、**CORSが有効**かを確認 |
| `unsupported content[].type` エラー | ロード中のモデルが音声入力非対応。音声対応モデルに変更するか、方式BのSTTサーバーを利用 |
| 音声を取り出せない | ブラウザ非対応のコーデックの可能性。mp3/wav等に変換して再試行 |
| 文字起こしが途中で崩れる | 「分割単位(秒)」を短く(30秒など)してみてください |

## ファイル構成

```
index.html      # UI本体
css/style.css   # スタイル(ダーク/ライト自動切替)
js/app.js       # 音声デコード・チャンク分割・API連携ロジック
```
