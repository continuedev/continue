# HTTP ワイヤプロトコル: `cn serve`

このドキュメントは `cn serve` が提供する HTTP API の仕様です。サーバー側は `src/commands/serve.ts`、クライアント側は CLI のリモートモード（`src/ui/hooks/useChat.remote.helpers.ts`）または外部の HTTP クライアントが使用します。リモートモードへ入るサブコマンドは現在の CLI には用意されておらず、`startRemoteTUIChat` と UI フックがクライアント実装として存在します。

## 概要

- サーバー（`cn serve`）は既定で `127.0.0.1:8000` に Express サーバーを起動します（`--host` / `--port` で変更可能）
- スキームは `http` ですが、`--tls-cert` / `--tls-key`（または `CONTINUE_SERVE_TLS_CERT` / `CONTINUE_SERVE_TLS_KEY`）を指定すると同じポートで TLS を終端し `https` になります（下記「トランスポート」参照）
- クライアントは 500ms ごとに `GET /state` へポーリングして状態の更新を取得します
- すべての通信は JSON ペイロードを使用します。SSE や WebSocket は使用せず、進行中の内容もポーリングでのみ反映されます
- 非アクティブが `--timeout` 秒（既定 300）続くとサーバーは自身を終了します

## 認証

- `GET /health` を除くすべてのエンドポイントは `Authorization: Bearer <キー>` を要求します
- APIキーは環境変数 `CONTINUE_SERVE_API_KEY` でのみ受け付けます。コマンドライン引数や設定ファイルには置きません
- キーが存在しない・形式が違う・一致しない場合、処理は実行されず `401` が返ります。応答には `WWW-Authenticate: Bearer` ヘッダーと `{"error":"unauthorized"}` ボディを含みます
- キーの比較は SHA-256 ダイジェスト化した上で `crypto.timingSafeEqual` を使用し、タイミング差と長さの情報漏えいを避けます
- キー未設定で待ち受け先がループバック (`127.0.0.1`、`::1`、`localhost`) の場合に限り、認証なしで起動します。ループバック外 (`0.0.0.0` など) とキー未設定の組み合わせは起動を拒否します。`--pairing` を有効にした場合はペアリングが認証手段になるため、キーが無くても起動できます
- `--pairing` を有効にすると、下記の「ペアリングによる認証」で得た**セッショントークン**を `Authorization: Bearer <トークン>` として APIキーの代わりに使えます。どちらかが一致すれば通過し、どちらも一致しなければ `401` です
- 同一送信元で短時間に認証失敗が続いた場合、`429` と `{"error":"too_many_requests"}` および `Retry-After` を返します（既定は 60 秒間に 10 回）
- JSON ボディの上限は 1MB です。超過時は `413` と `{"error":"payload_too_large"}`、不正な JSON は `400` と `{"error":"invalid_json"}` を返します
- 拒否した要求 (401 / 429 / 413) では、サーバーは残りのボディの読み捨てを完了してから応答します (上限 8MB・上限 2 秒)。アップロード途中のまま接続を閉じると OS がそれを接続リセットに翻訳し、エラー応答まで消してしまうためです。読み捨ては解析ではないので、認証前に拒否する順序は変わりません
- CORS は有効化しておらず、`Access-Control-Allow-Origin` は送信しません

実装は `src/commands/serve.auth.ts` にあります。

## トランスポート (HTTP / HTTPS)

- `--tls-cert <path>` と `--tls-key <path>` の両方を渡すと、そのポートは TLS 専用リスナーになります（`https.createServer`）。片方だけの指定は起動を拒否します
- 環境変数 `CONTINUE_SERVE_TLS_CERT` / `CONTINUE_SERVE_TLS_KEY` でも指定でき、コマンドライン引数が優先されます
- ポートをバインドする前に検証します（早期失敗）。ファイルが無い、PEM が読めない、証明書チェーンの先頭リーフと秘密鍵が一致しない（公開鍵の SPKI DER 比較）場合は `ServeConfigurationError` で起動を拒否し、**平文 HTTP へ降格することはありません**。リダイレクト用の平文リスナーも起動しません
- チェーンは先頭がリーフ、後続が中間 CA という並びを受け付けます（Node の TLS スタックと同じ規約）
- ネゴシエートする TLS は `TLSv1.2` 以上です。それ未満のハンドシェイクは拒否されます
- ループバック外への待ち受けは TLS 設定を必須とします。TLS を外側（リバースプロキシ等）で終端する運用を続ける場合は、明示的なオプトインとして `--allow-insecure-http` を渡します（この場合、起動時に平文である旨の警告を出します）
- 自己署名証明書でもサーバー側は起動します。クライアント側の信頼設定次第で拒否されるため、発行元 CA をクライアントで信頼するか既存の証明書を使います（ACME による自動取得は実装しません）
- `--starttls`（または `CONTINUE_SERVE_STARTTLS=1`）を渡すと、同じポートで **STARTTLS 方式の TLS アップグレード**を受け付けます。直接 HTTPS と STARTTLS は排他で、`--starttls` に加えて平文オプトイン（`--allow-insecure-http`）を要求するなどの矛盾した設定は起動を拒否します

### STARTTLS (同じポートで TLS へアップグレード)

平文 HTTP として起動し、TLS アップグレード要求だけを許可した上で、**同じ TCP 接続上で** TLS に切り替えます。切り替え後は通常の HTTPS と同じサーバーです。

**アップグレード要求（クライアント → サーバー）:**

```
GET /health HTTP/1.1
Host: 127.0.0.1:8443
Connection: Upgrade
Upgrade: TLS/1.2
```

**許可時の応答（サーバー → クライアント）:**

```
HTTP/1.1 101 Switching Protocols
Upgrade: TLS/1.2
Connection: Upgrade
```

- `Upgrade` の値は `TLS/1.2` のみ受け付けます（大文字小文字は区別しません）。`Connection: Upgrade` が無い要求は、Node がアップグレード要求として扱わないため通常の拒否と同じ経路になります
- 101 の直後、クライアントはそのソケットで TLS クライアントハンドシェイクを開始します。サーバーは `tls.TLSSocket(socket, { isServer: true })` で同じソケットを包み、ALPN は `http/1.1` で合意します。TLS は `TLSv1.2` 以上が必須です
- アップグレード要求までに読み取られた残余バイト（パイプラインされた ClientHello など）は `socket.unshift()` で TLS 層へ引き継がれ、失われません
- **平文段階で提供されるサービスはありません**。アップグレードでないリクエストはすべて `426 Upgrade Required` と `{"error":"upgrade_required"}` で拒否し、アプリのルート・認証・メッセージキューには一切到達しません。HTTP リダイレクト用リスナーも起動しません
- 平文段階の防御として、ヘッダーサイズ上限（8KB）・アイドル時間（既定 15 秒）・ハンドシェイク上限（既定 10 秒）を設けます。超過した接続は切断されます
- TLS 化以後は同一のアプリが処理するため、エンドポイント・Bearer 認証・1MB のボディ上限は直接 HTTPS と完全に同じです。サーバー側は `req.socket.encrypted` で区別します
- ループバック外の待ち受けに対する「TLS 必須」は STARTTLS でも満たされます（平文で提供されるリクエストが存在しないため）
- 証明書のホットリロードは STARTTLS でも有効です。各ハンドシェイクが現在の TLS オプションを読み直すため、更新された証明書は次の接続から使われます

実装は `src/commands/serve.starttls.ts` にあります（`attachStartTlsUpgrade`、`createStartTlsGateHandler`、`isTlsUpgradeRequest`）。

## ペアリングによる認証

`--pairing`（または `CONTINUE_SERVE_PAIRING=1`）を指定すると、起動時に**一度きりのペアリングコード**が1つ発行されます。

- コードは 8 文字の暗論的乱数で、判別しにくい文字（`I`、`O`、`0`、`1`）を除いた英数字から作られます。表示は `XXXX-XXXX`（入力はハイフン・空白・大文字小文字を無視）
- コードは**コンソールにのみ**表示します。ログファイル、`GET /state` のレスポンス、エラーメッセージには現れません
- 有効期限は既定 300 秒で、`CONTINUE_SERVE_PAIRING_TTL_SECONDS` で変更できます（10 秒〜15 分にクランプされます）
- コード 1 本に対して誤答は 5 回まで。6 回目でコードは消滅し、それ以降は正しいコードでも成功しません
- 送信元ごと（既定 60 秒間に 10 回）と全体（既定 60 秒間に 20 回）の両方でレート制限し、超過時は `429 {"error":"too_many_requests"}` です
- サーバーはコードの**HMAC-SHA256 ダイジェストのみ**を保持し、比較は `crypto.timingSafeEqual` を使います（HMAC 鍵はプロセスごとにランダムで、ディスクへもログへも書きません）
- ペアリングが成功するとセッショントークン（`crypto.randomBytes(32)` の base64url）を返します。有効なセッションは同時に 1 つだけで、新しいペアリングが成功すると前のトークンは無効になります
- セッショントークンの有効期限は「プロセスが停止するまで」かつ最大 12 時間です。サーバー側にはトークンの摘要のみが保持されます
- **平文接続では `POST /pair` / `POST /unpair` を受け付けません**（`403 {"error":"tls_required"}`）。ループバック外でペアリングを使うには直接 HTTPS または STARTTLS が必要です
- コードの再発行はサーバー再起動時のみです（稼働中の変更要求は受け付けません）

実装は `src/commands/serve.pairing.ts` にあります（`createPairingRegistry`、`createPairHandler`、`createUnpairHandler`）。

### 証明書のホットリロード

- 証明書と鍵の**親ディレクトリ**を `fs.watch` で監視します（POSIX の rename による差し替えでも検知できるため）。監視対象はファイル名で絞り込み、無関係なファイルの変更では再読込しません
- イベントのバーストはデバウンス（既定 500ms）で 1 回にまとめます
- 再読込はファイルの読み直し → 検証 → `server.setSecureContext()` の順で進み、プロセスの再起動は不要です
- 検証や適用に失敗した場合は既存のコンテキストで提供を続け、エラーだけを報告します（サーバーは止めません）
- 確立済みの TLS 接続はそのまま続き、新しいハンドシェイクから新しい証明書が提供されます。クライアントが接続を再利用している（keep-alive）間は、新しい証明書が見えません
- 鍵の内容は起動ログにも再読込ログにも出力しません。出力するのはファイルパスと、実際に提供しているリーフ証明書の Subject と有効期限です

実装は `src/commands/serve.tls.ts` にあります（`resolveServeTlsPaths`、`loadServeTlsMaterial`、`startCertificateReloadWatcher`）。

## エンドポイント

### `GET /health`

認証不要の生存確認エンドポイントです。接続経路の問題と認証の問題を切り分けるために使用します。

**レスポンス:**

```json
{
  "ok": true
}
```

セッション情報・作業ディレクトリ・モデル名などの内部情報は返しません。

### `GET /state`

現在のセッションと処理状態を返します。

**レスポンス:**

```json
{
  "session": {
    "sessionId": "string",
    "title": "string",
    "workspaceDirectory": "string",
    "history": [],
    "mode": "chat | agent | plan | background",
    "chatModelTitle": "string | null",
    "usage": {
      "totalCost": number,
      "promptTokens": number,
      "completionTokens": number
    }
  },
  "isProcessing": boolean,
  "messageQueueLength": number,
  "pendingPermission": {
    "toolName": "string",
    "toolArgs": {},
    "requestId": "string",
    "timestamp": number,
    "toolCallPreview": []
  }
}
```

- `session` は保存用のスナップショットであり、`role: "system"` の履歴項目は含まれません（`getSessionPersistenceSnapshot` が除外します）
- ユーザー項目には `editorState` に元の入力内容が入ります
- `pendingPermission` はツール承認待ちの場合のみ設定され、それ以外は `null` です

### `POST /message`

ユーザーメッセージをサーバーへ送信します。メッセージはキューに投入され、順次処理されます。

**リクエストボディ:**

```json
{
  "message": "string"
}
```

**レスポンス:**

```json
{
  "queued": true,
  "position": number
}
```

`position` は投入後のキュー長です。レスポンスは処理の完了を待たず、結果は `GET /state` のポーリングで反映されます。

**エラー:**

- `400 {"error":"Message field is required"}`: `message` が無い、または空文字

### `POST /permission`

保留中のツール承認へ可否を返します。`requestId` は `GET /state` の `pendingPermission.requestId` から取得します。

**リクエストボディ:**

```json
{
  "requestId": "string",
  "approved": boolean
}
```

**レスポンス（成功時）:**

```json
{
  "success": true,
  "approved": boolean
}
```

**エラー:**

- `400 {"error":"No pending permission request"}`: 承認待ちが無い
- `400 {"error":"Invalid request ID"}`: `requestId` が現在の承認待ちと一致しない

### `POST /pause`

現在のエージェント実行を中断します（TUI で Escape を押すのと同じ動作）。

**レスポンス（処理中）:**

```json
{
  "success": true,
  "message": "Agent run paused"
}
```

**レスポンス（処理中ではない）:**

```json
{
  "success": false,
  "message": "No active processing to pause"
}
```

いずれも HTTP ステータスは 200 です。`success` で判別します。

### `GET /diff`

main ブランチとの git diff を返します。

**レスポンス（成功時）:**

```json
{
  "diff": "string"
}
```

**エラー:**

- `404 {"error":"...","diff":""}`: git リポジトリ内ではない、または main ブランチが存在しない
- `500 {"error":"...","diff":""}`: git コマンドが失敗した

### `POST /exit`

サーバーをグレースフルにシャットダウンします。

**レスポンス:**

```json
{
  "message": "Server shutting down",
  "success": true
}
```

応答後にストレージ同期（`--id`）を停止し、処理中であれば中断し、セッションメタデータを更新してプロセスを終了します。

### `POST /pair`

ペアリングコードをセッショントークンへ交換します。TLS 化された接続（直接 HTTPS、または STARTTLS 完了後）でのみ受け付けます。

**ボディ:**

```json
{
  "code": "QK7M-3TB2"
}
```

**レスポンス（成功）:**

```json
{
  "token": "3f7cQ1o...(base64url, 43文字)",
  "expiresAt": "2026-04-14T09:12:34.000Z"
}
```

**失敗時のコード:**

| 状況                                                 | 状態コード | ボディ                            |
| :--------------------------------------------------- | :--------- | :-------------------------------- |
| コードが誤り・消費済み・試行回数を超えた             | `401`      | `{"error":"pairing_failed"}`      |
| ペアリングが無効、または受付可能なコードが存在しない | `410`      | `{"error":"pairing_unavailable"}` |
| 平文接続へのリクエスト                               | `403`      | `{"error":"tls_required"}`        |
| 短時間の試行回数上限（送信元ごと / 全体）            | `429`      | `{"error":"too_many_requests"}`   |

失敗時の応答には、コードの正誤・残り試行回数・期限切れか消費済みかの区別を含めません。消費済みのコードを再送しても、通常の誤答と同一の `401` が返ります。

### `POST /unpair`

呼び出し元自身のセッションを取り消します。`Authorization: Bearer <セッショントークン>` が必須で、TLS 化された接続でのみ受け付けます。

**レスポンス:**

```json
{
  "ok": true,
  "unpaired": true
}
```

取り消し後、そのトークンを付与したリクエストは `401 {"error":"unauthorized"}` になります。

## 履歴の形

`session.history` の各要素は core の `ChatHistoryItem` です。

```ts
{
  message: {
    role: "user" | "assistant" | "system";
    content: string;
    toolCalls?: ToolCall[];
    usage?: Usage;
  };
  contextItems: ContextItemWithId[];
  editorState?: any;
  toolCallStates?: {
    toolCallId: string;
    toolCall: {
      id: string;
      type: "function";
      function: { name: string; arguments: string };
    };
    status:
      | "generating"
      | "generated"
      | "calling"
      | "errored"
      | "done"
      | "canceled";
    parsedArgs: any;
    output?: ContextItem[];
  }[];
}
```

ツールの実行状況は専用のメッセージ種別ではなく、ツールコールを含む assistant メッセージの `toolCallStates[].status` と `output` に現れます。`messageType` というフィールドは存在しません。

## プロトコルのフロー

1. **接続確認**: クライアントは `GET /health` で到達性を確認できます（認証不要）
2. **ポーリング開始**: 500ms ごとに `GET /state` を取得します
3. **メッセージ送信**: `POST /message` で送信し、キュー内の位置を受け取ります
4. **サーバーが処理**: キューから1ターンずつ処理し、履歴と `isProcessing` を更新します
5. **クライアントが表示**: ポーリング結果の差分を描画します
6. **ツール承認**: `pendingPermission` に `requestId` が現れたら `POST /permission` で可否を返します
7. **中断**: `POST /pause`（空メッセージによる中断はサポートしていません）
8. **終了**: `POST /exit`、または非アクティブタイムアウト

## クライアント側の認証

リモートモードのクライアントは `src/commands/serve.auth.ts` の `bearerAuthHeaders()` を使い、`CONTINUE_SERVE_API_KEY` が設定されていればすべてのリクエストへ `Authorization: Bearer <キー>` を付与します。キーが未設定のときはヘッダーを付けません。キーはサーバーと同じ環境変数を読むため、トークンをコマンドライン引数へ渡しません。

## 実装ファイル

- **ルートとライフサイクル**: `src/commands/serve.ts`（`serve()`）
- **認証・待ち受け・ボディ制限**: `src/commands/serve.auth.ts`
- **TLS 材料と証明書ホットリロード**: `src/commands/serve.tls.ts`
- **STARTTLS アップグレード**: `src/commands/serve.starttls.ts`
- **ペアリングコードとセッショントークン**: `src/commands/serve.pairing.ts`
- **状態スナップショット**: `src/session.ts`（`getCompleteStateSnapshot`、`getSessionPersistenceSnapshot`）
- **サーバー状態の型**: `src/commands/serve.helpers.ts`（`ServerState`、`PendingPermission`）
- **クライアント**: `src/ui/hooks/useChat.remote.helpers.ts`、`src/ui/hooks/useChat.helpers.ts`（`/diff`・`/apply`）、`src/ui/index.ts`（`startRemoteTUIChat`）
- **クライアント側状態型**: `src/ui/hooks/useChat.types.ts`（`RemoteServerState`）
- **テスト**: `src/commands/serve.auth.test.ts`（認証の単体）、`src/commands/serve.tls.test.ts`（TLS の単体）、`src/commands/serve.starttls.test.ts`（STARTTLS の単体）、`src/commands/serve.pairing.test.ts`（ペアリングの単体）、`src/e2e/serve-auth.test.ts` および `src/e2e/serve-tls.test.ts`、`src/e2e/serve-starttls-pairing.test.ts`（実プロセスに対する統合）、`src/test-helpers/tls-fixtures.ts`（テスト用証明書の生成）、`src/test-helpers/starttls-client.ts`（STARTTLS クライアント）、`src/ui/__tests__/mockRemoteServer.ts`（UI テスト用モック）

## 機能

### メッセージのキューイング

- メッセージは FIFO でキューに投入され、1ターンずつ処理されます
- 投入後のキュー長が `position` として返されます
- 中断は `POST /pause` を使用します

### ストリーミング

- サーバーは LLM のストリーミングを内部で処理しますが、HTTP API は状態ポーリングのみを提供します
- アシスタントの途中内容は履歴へ追加された時点以降の `GET /state` に現れます

### 自動シャットダウン

- 非アクティブが既定 300 秒で継続するとシャットダウンします（`--timeout` で設定）
- 終了前にストレージ同期を停止し、セッションメタデータを更新します

### エラー処理

- 認証失敗は `401 {"error":"unauthorized"}`、超過した認証失敗は `429 {"error":"too_many_requests"}`
- ペアリング失敗は `401 {"error":"pairing_failed"}`、受付中でない場合は `410 {"error":"pairing_unavailable"}`、平文接続は `403 {"error":"tls_required"}`
- STARTTLS リスナーへの平文リクエストは `426 {"error":"upgrade_required"}`
- ボディ異常は `413 {"error":"payload_too_large"}` または `400 {"error":"invalid_json"}`
- その他のエラーは各エンドポイントが `{"error":"..."}` を返します

## セキュリティ上の考慮事項

- 既定の待ち受けは `127.0.0.1`（ローカルのみ）です
- `CONTINUE_SERVE_API_KEY` を設定すると、`GET /health` を除く全エンドポイントで Bearer 認証が必須になります
- ループバック外への待ち受けには APIキー（または `--pairing`）が必須です。加えて TLS 設定も必須とし、平文 HTTP を選ぶには `--allow-insecure-http` での明示的なオプトインを要求します。内蔵の TLS 終端を使うか、リバースプロキシ等で TLS を終端してください
- **STARTTLS は単体では経路を認証しません**。平文で流れるのはアップグレード要求だけなので、中間者がそれを剥奪・偽造してもクライアントは単に失敗するだけで、秘密が漏れることはありません。ただし平文段階で「TLS 化できたかどうか」を信頼した判断はしません（平文段階では APIキー・ペアリングコード・会話内容を一切やり取りせず、`/pair` と Bearer 認証は TLS 化以後だけ受け付けます）。接続先の真正性は TLS 後の証明書検証で確認してください
- ペアリングコードとセッショントークンは秘密情報です。コードはコンソールにのみ表示し、ログファイルへは書きません。サーバーが保持するのは HMAC 摘要だけで、平文のコード・トークンはメモリにも残りません
- ペアリングコードの推測は、コード単位の試行回数（5 回）・送信元ごとのレート制限・全体のレート制限の三重で抑止します。失敗応答は一律で、正誤や残り回数を読み取ることはできません
- 秘密鍵のファイル内容、PEM 本文、`Authorization` ヘッダーの値はログへ出力しません。エラーメッセージにも鍵の内容を含めず、Node/OpenSSL のエラーコードのみを報告します
- JSON ボディは 1MB 上限、CORS は無効、`X-Powered-By` は送信しません
- 認証されたクライアントはツール実行を通じてファイルシステムへアクセスできるため、APIキーは秘密情報として扱います
