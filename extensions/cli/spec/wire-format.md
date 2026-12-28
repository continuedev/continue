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
- キー未設定で待ち受け先がループバック (`127.0.0.1`、`::1`、`localhost`) の場合に限り、認証なしで起動します。ループバック外 (`0.0.0.0` など) とキー未設定の組み合わせは起動を拒否します- 同一送信元で短時間に認証失敗が続いた場合、`429` と `{"error":"too_many_requests"}` および `Retry-After` を返します（既定は 60 秒間に 10 回）
- JSON ボディの上限は 1MB です。超過時は `413` と `{"error":"payload_too_large"}`、不正な JSON は `400` と `{"error":"invalid_json"}` を返します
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
- **状態スナップショット**: `src/session.ts`（`getCompleteStateSnapshot`、`getSessionPersistenceSnapshot`）
- **サーバー状態の型**: `src/commands/serve.helpers.ts`（`ServerState`、`PendingPermission`）
- **クライアント**: `src/ui/hooks/useChat.remote.helpers.ts`、`src/ui/hooks/useChat.helpers.ts`（`/diff`・`/apply`）、`src/ui/index.ts`（`startRemoteTUIChat`）
- **クライアント側状態型**: `src/ui/hooks/useChat.types.ts`（`RemoteServerState`）
- **テスト**: `src/commands/serve.auth.test.ts`（認証の単体）、`src/commands/serve.tls.test.ts`（TLS の単体）、`src/e2e/serve-auth.test.ts` および `src/e2e/serve-tls.test.ts`（実プロセスに対する統合）、`src/test-helpers/tls-fixtures.ts`（テスト用証明書の生成）、`src/ui/__tests__/mockRemoteServer.ts`（UI テスト用モック）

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
- ボディ異常は `413 {"error":"payload_too_large"}` または `400 {"error":"invalid_json"}`
- その他のエラーは各エンドポイントが `{"error":"..."}` を返します

## セキュリティ上の考慮事項

- 既定の待ち受けは `127.0.0.1`（ローカルのみ）です
- `CONTINUE_SERVE_API_KEY` を設定すると、`GET /health` を除く全エンドポイントで Bearer 認証が必須になります
- ループバック外への待ち受けには APIキーが必須です。加えて TLS 設定も必須とし、平文 HTTP を選ぶには `--allow-insecure-http` での明示的なオプトインを要求します。内蔵の TLS 終端を使うか、リバースプロキシ等で TLS を終端してください
- 秘密鍵のファイル内容、PEM 本文、`Authorization` ヘッダーの値はログへ出力しません。エラーメッセージにも鍵の内容を含めず、Node/OpenSSL のエラーコードのみを報告します
- JSON ボディは 1MB 上限、CORS は無効、`X-Powered-By` は送信しません
- 認証されたクライアントはツール実行を通じてファイルシステムへアクセスできるため、APIキーは秘密情報として扱います
