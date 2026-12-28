# Continue CLI

Continue CLI (`cn`) は、カスタマイズ可能なコマンドライン型コーディングエージェントです。

![Continue CLI Demo](./media/demo.gif)

## インストール

**macOS / Linux:**

```bash
curl -fsSL https://raw.githubusercontent.com/continuedev/continue/main/extensions/cli/scripts/install.sh | bash
```

**Windows (PowerShell):**

```powershell
irm https://raw.githubusercontent.com/continuedev/continue/main/extensions/cli/scripts/install.ps1 | iex
```

Node.js 20以上がインストールされている場合は、npmでもインストール可能です：

```bash
npm i -g @continuedev/cli
```

## 使い方

```bash
cn
```

### ヘッドレスモード

ヘッドレスモード (`-p` フラグ) は対話型のターミナルUIなしで動作するため、以下に最適です：

- スクリプトや自動化
- CI/CD パイプライン
- Docker コンテナ
- VSCode/IntelliJ 拡張機能との統合
- TTYのない環境

```bash
# 基本的な使用法
cn -p "現在のgitの変更内容に基づいたconventional commit名を生成してください。"

# パイプ入力の使用
echo "このコードをレビューして" | cn -p

# スクリプト用のJSON出力
cn -p "コードを分析して" --format json

# サイレントモード (思考タグを除去)
cn -p "READMEを書いて" --silent
```

**TTYのない環境**: ヘッドレスモードは、VSCode/IntelliJ拡張機能からターミナルコマンドを通じて呼び出される場合など、ターミナル (TTY) がない環境で動作するように設計されています。プロンプトが提供された状態でヘッドレスモードで実行される際、CLIは stdin の読み取りや対話型UIの初期化を試みません。

### セッション管理

CLIは各ターミナルセッションのチャット履歴を自動的に保存します。中断した箇所から再開できます：

```bash
# このターミナルの前回のセッションを再開する
cn --resume

# 最近のセッションを一覧表示して、再開するものを選択する
cn ls

# セッションをJSON形式で一覧表示する (スクリプト用)
cn ls --json
```

## コマンドラインオプション

- `-p`: ヘッドレスモード (TUIなし) で実行
- `--config <path>`: エージェント設定ファイルのパスを指定
- `--resume`: このターミナルの前回のセッションを再開
- `<prompt>`: 開始時に使用するオプションのプロンプト

## 環境変数

- `CONTINUE_CLI_DISABLE_COMMIT_SIGNATURE`: 生成されたコミットメッセージにContinueのコミット署名を追加する機能を無効化します
- `FORCE_NO_TTY`: TTYなしモードを強制し、stdinの読み取りを防止します (テストや自動化に有用)
- `CONTINUE_SERVE_API_KEY`: `cn serve` のHTTPエンドポイントで要求されるBearerトークン (設定方法と認証の挙動は [サーバーモード](#サーバーモード-cn-serve) を参照)
- `CONTINUE_SERVE_TLS_CERT`: `cn serve` にHTTPS化させる証明書チェーンのPEMファイルのパス (`--tls-cert` でも指定可)
- `CONTINUE_SERVE_TLS_KEY`: 上記証明書に対応する秘密鍵のPEMファイルのパス (`--tls-key` でも指定可。鍵の内容はログへ出力しません)
- `CONTINUE_SERVE_STARTTLS`: `1` を設定すると `cn serve` の同一ポートでTLSアップグレード要求を受け付けるようになります (`--starttls` でも指定可)
- `CONTINUE_SERVE_PAIRING`: `1` を設定すると一度きりのペアリングコードを発行します (`--pairing` でも指定可)
- `CONTINUE_SERVE_PAIRING_TTL_SECONDS`: ペアリングコードの有効期限の秒数 (既定300、10秒〜15分の範囲にclamp)

## コマンド

- `cn`: インタラクティブなチャットセッションを開始
- `cn ls`: 最近のセッションを一覧表示し、TUIセレクターで再開するセッションを選択
- `cn login`: Continueに認証
- `cn logout`: 現在のセッションからログアウト
- `cn remote`: リモートインスタンスを起動
- `cn serve`: HTTP/HTTPSサーバーモードを開始 (`--host` / `--port` / `--tls-cert` / `--tls-key` / `--starttls` / `--pairing` / `CONTINUE_SERVE_API_KEY` を参照)

### セッション一覧 (`cn ls`)

最近のセッションを表示します。ターミナルに収まるよう、画面の高さによって制限されます。

- `--json`: スクリプト用にJSON形式で出力 (常に10件表示)

### サーバーモード (`cn serve`)

HTTPサーバーを起動し、セッション状態の取得やメッセージ送信をHTTP経由で行えるようにします。証明書と秘密鍵を渡すと、同じポートでTLSを終端し、平文HTTPは受け付けなくなります。

```powershell
# PowerShell: 256ビット相当のランダムキーを環境変数だけへ設定する
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes, 0, 32)
$env:CONTINUE_SERVE_API_KEY = [convert]::ToBase64String($bytes)

cn serve
```

```bash
# 同一マシンのクライアントから呼び出す
curl -H "Authorization: Bearer $CONTINUE_SERVE_API_KEY" http://127.0.0.1:8000/state
```

- `--host <host>`: 待ち受け先。既定は `127.0.0.1` (ループバックのみ)
- `--port <port>`: 待ち受けポート。既定は `8000`
- `--timeout <seconds>`: 非アクティブが続いた際の終了までの秒数 (既定 300)
- `--tls-cert <path>`: 証明書チェーンのPEMファイル。指定するとHTTPSになる (リーフ証明書を最初に置く)
- `--tls-key <path>`: 上記証明書に対応する秘密鍵のPEMファイル (パスフレーズ保護された鍵は未対応)
- `--allow-insecure-http`: ループバック外へ平文HTTPで待ち受けることを明示的に許可する (既定は拒否。下記の「HTTPS化」参照)
- `--starttls`: 同じポートでTLSアップグレード要求 (`Upgrade: TLS/1.2`) だけを受け付け、同じ接続上でTLSへ切り替える (証明書と鍵が必須。下記の「STARTTLS」参照)
- `--pairing`: 一度きりのペアリングコードでセッション認証を有効化する (下記の「ペアリングコード」参照)

`CONTINUE_SERVE_API_KEY` を設定すると、`GET /health` を除くすべてのエンドポイントで `Authorization: Bearer <キー>` が必須になります。キーが無い・形式が違う・一致しない場合は処理が実行されず、`401` と `WWW-Authenticate: Bearer`、`{"error":"unauthorized"}` が返ります。

| エンドポイント                                                                              | 認証                           |
| :------------------------------------------------------------------------------------------ | :----------------------------- |
| `GET /health`                                                                               | 不要 (`{"ok":true}` のみ返す)  |
| `POST /pair`                                                                                | ペアリングコードのみ (TLS必須) |
| `POST /unpair`                                                                              | Bearerトークン必須 (TLS必須)   |
| `GET /state`、`POST /message`、`POST /permission`、`POST /pause`、`GET /diff`、`POST /exit` | Bearerトークン必須             |

キーが未設定の場合、起動できるのはループバックアドレス (`127.0.0.1`、`::1`、`localhost`) へ待ち受けるときだけで、起動時に認証なしである旨の警告を表示します。`0.0.0.0` などのループバック外へバインドしようとした場合は起動を拒否します。

```powershell
# 別マシンから受け付ける (APIキー必須。ループバック外はHTTPS必須、下記の「HTTPS化」参照)
cn serve --host 0.0.0.0 --port 8000 --tls-cert .\server.crt --tls-key .\server.key
```

APIキーは環境変数でのみ受け付けます。コマンドライン引数はプロセス一覧から見えるため、また設定ファイルはリポジトリへ残り得るため使用しません。

#### HTTPS化 (`--tls-cert` / `--tls-key`)

証明書と秘密鍵のペアを渡すと、そのポートは最初からTLS専用になります。平文HTTPのリダイレクト用リッスンは起動せず、同じポートへHTTPでアクセスしても接続が断たれます。

```powershell
# PowerShell: 証明書と鍵のペアを環境変数でも指定できる
$env:CONTINUE_SERVE_TLS_CERT = "C:\certs\serve.crt"
$env:CONTINUE_SERVE_TLS_KEY = "C:\certs\serve.key"
cn serve --host 0.0.0.0 --port 8443
```

```bash
# 発行元CAを信頼させたクライアントから呼び出す
curl --cacert /path/to/ca.crt -H "Authorization: Bearer $CONTINUE_SERVE_API_KEY" https://127.0.0.1:8443/state
```

- **ペア必須**: 証明書だけ・鍵だけの指定は起動を拒否します。どちらの側も欠けていることを明示的なメッセージで伝えます
- **早期失敗**: ファイルが無い、PEMが壊れている、鍵と証明書が一致しない場合は、ポートをバインドする前に起動を拒否します。TLS設定が不完全なまま平文HTTPへ降格することはありません
- **TLS 1.2以上**: 既定で TLS 1.2 未満のハンドシェイクを受け付けません
- **信頼**: 自己署名証明書は既定ではクライアントに拒否されます。発行元CAをクライアント側で信頼するか、既存の証明書を使ってください (内蔵のACME取得はしません)
- **秘密鍵の扱い**: 鍵の内容は端末にもログにも出力しません。起動時に表示するのは証明書と鍵のファイルパス、および実際に提供しているリーフ証明書の Subject と有効期限だけです
- **更新 (ホットリロード)**: 証明書と鍵の両方を同じファイル名で置き換えれば、サーバーを再起動せずに新しい証明書へ切り替わります (ファイル監視、既定500msで一括適用)。置き換えに失敗した場合は、それまで提供していた証明書で動き続けます

```powershell
# 更新の手順: 同じパスへ新しいペアを書き込むだけ
Copy-Item .\renewed.crt $env:CONTINUE_SERVE_TLS_CERT -Force
Copy-Item .\renewed.key $env:CONTINUE_SERVE_TLS_KEY -Force
# 端末には "TLS certificate reloaded: CN=... (expires ...)" と表示される
```

ループバック外で待ち受ける場合、平文HTTPではAPIキーも会話内容も保護されないため、既定ではHTTPS設定を要求します。内蔵のTLS終端を使わず、リバースプロキシやトンネルでTLSを終端する運用を続けたい場合は、その旨を明示するために `--allow-insecure-http` を付けます。

#### STARTTLSによるTLSアップグレード (`--starttls`)

同じポートを平文HTTPとして開き、**TLSアップグレード要求だけ**を受け付けた上で、その接続をそのままTLSへ切り替えます。切り替え後は通常のHTTPSと完全に同じサーバーです。

```powershell
cn serve --host 0.0.0.0 --port 8443 --starttls --tls-cert .\server.crt --tls-key .\server.key
# 端末には "STARTTLS server listening on http://0.0.0.0:8443 (plain HTTP upgrade required)" と表示される
```

クライアントの手順は次のとおりです。

```
GET /health HTTP/1.1        ← 平文で送るアップグレード要求
Host: 127.0.0.1:8443
Connection: Upgrade
Upgrade: TLS/1.2

HTTP/1.1 101 Switching Protocols   ← サーバーが許可した応答
Upgrade: TLS/1.2
Connection: Upgrade

(同じソケット上でTLSハンドシェイク → ALPN は http/1.1)
GET /state HTTP/1.1               ← 以後は通常のHTTPSとして扱われる
Authorization: Bearer <APIキー>
```

- **証明書と鍵が必須**: `--tls-cert` / `--tls-key` (または環境変数) が無ければ起動を拒否します。直接HTTPSと同じ証明書ペアをそのまま使います
- **直接HTTPSと排他**: `--starttls` を付けたポートでは、平文のサービスもHTTPリダイレクトも存在しません。アップグレードでないリクエストはすべて `426 {"error":"upgrade_required"}` で、アプリのルート・認証・メッセージキューには到達しません
- **`--allow-insecure-http` とは併用できません**: STARTTLSでは平文で提供されるリクエストが存在しないため、両方を付けると起動を拒否します
- **平文段階の制限**: ヘッダーサイズは8KB、アップグレード要求が来るまでのアイドルは既定15秒、TLSハンドシェイクは既定10秒で、超過した接続は切断します
- **TLS化以後は同一のサーバー**: ルート、Bearer認証、1MBのボディ上限、証明書のホットリロード (更新された証明書は次のハンドシェイクから使われます) がそのまま効きます
- **ダウングレード攻撃への注意**: STARTTLSそのものは経路を認証しません。中間者がアップグレード要求を剥奪・偽造しても、クライアントは単に失敗するだけで秘密は漏れません (平文段階ではAPIキー・ペアリングコード・会話内容をやり取りせず、`/pair` とBearer認証はTLS化以後だけ受け付けます)。接続先の真正性はTLS後の証明書検証で確認してください

詳細なワイヤ仕様は `spec/wire-format.md` の「STARTTLS」を参照してください。

#### ペアリングコード (`--pairing`)

長時間有効なAPIキーをチャットで貼り替える代わりに、**一度きりの短いコード**でリモートクライアントにセッションを認可させる仕組みです。

```powershell
cn serve --host 0.0.0.0 --port 8443 --tls-cert .\server.crt --tls-key .\server.key --pairing
# 端末に "Pairing code: QK7M-3TB2" が表示される (このコードはログファイルへは書かれません)
```

```bash
# 1. コードをセッショントークンへ交換する (TLS必須)
curl --cacert ca.crt -X POST https://127.0.0.1:8443/pair \
  -H "content-type: application/json" \
  -d '{"code":"QK7M-3TB2"}'
# => {"token":"...","expiresAt":"2026-04-14T09:12:34.000Z"}

# 2. 以後は Bearer トークンとして使う
curl --cacert ca.crt -H "Authorization: Bearer <token>" https://127.0.0.1:8443/state

# 3. 使ったセッションを自分の側で取り消す
curl --cacert ca.crt -X POST -H "Authorization: Bearer <token>" https://127.0.0.1:8443/unpair
```

- **コードの仕様**: 8文字の暗号論的乱数 (紛らわしい `I`/`O`/`0`/`1` を除外)、表示は `XXXX-XXXX`、入力はハイフン・空白・大文字小文字を無視します
- **有効期限**: 既定300秒。`CONTINUE_SERVE_PAIRING_TTL_SECONDS` で変えられますが、10秒〜15分にclampされます。**再発行はサーバー再起動時のみ**です
- **一度きり**: ペアリングに成功したコードは即座に無効になります。同じコードを再送しても、通常の誤答と同一の `401 {"error":"pairing_failed"}` が返ります
- **試行回数とレート制限**: コード単位で5回の誤答まで、超過するとそのコードは消滅します (正しいコードでも成功しません)。加えて送信元ごと・全体のレート制限があり、超過時は `429` です
- **受付中でない場合**: ペアリングが無効、または有効なコードが存在しない場合は `410 {"error":"pairing_unavailable"}` を返します
- **平文では使えません**: `POST /pair` / `POST /unpair` はTLS化された接続 (直接HTTPSまたはSTARTTLS完了後) でのみ受け付け、平文では `403 {"error":"tls_required"}` になります。ループバック外でペアリングを使うにはTLSが必要です
- **セッション**: 同時に有効なセッションは1つだけで、新しいペアリングが成功すると前のトークンは無効になります。有効期限はプロセスが停止するか12時間に達するまでです
- **秘密の扱い**: サーバーはコードとトークンのHMAC-SHA256摘要のみを保持し、比較は `crypto.timingSafeEqual` を使います。コード・トークンはログへ出力せず、失敗時の応答には正誤・残り試行回数・失効理由を含めません

## TTYレス・サポート

CLIは TTY (ターミナル) がない環境での実行を全面的にサポートしています：

```bash
# TTY割り当てなしのDockerから
docker run --rm my-image cn -p "ドキュメントを生成して"

# CI/CD パイプラインから
cn -p "変更をレビューして" --format json

# VSCode/IntelliJ 拡張機能のターミナルツールから
cn -p "コードを分析して" --silent
```

CLIはTTYがない環境を自動的に検出し、動作を調整します：

- プロンプトが提供されている場合、stdinの読み取りをスキップします
- インタラクティブなUIコンポーネントを無効化します
- きれいな stdout/stderr 出力を保証します

詳細については、[`spec/tty-less-support.md`](./spec/tty-less-support.md) を参照してください。
