> [!IMPORTANT]
> このリポジトリは、日本語化およびカスタマイズされたオリジナルの[Continue](https://github.com/continuedev/continue)プロジェクトのフォークです。

## このフォークの主な機能

### ローカライズ

- GUI・システムプロンプト・ツール説明の日本語へのローカライズ。
- インライン数式記号（$\to$）およびGFMテーブルのMarkdownレンダリングの修正。

### LLM・モデル対応

- LLMプロバイダーのサポートをOpenAI / Anthropic / Gemini / llama.cppに絞り込み。
- 会話の推論フィールド`reasoning_content`をデフォルトで有効化。
- モデルの推論・ツール・画像対応のデフォルト値をtrueに。
- 推論強度（reasoning effort）をツールバーから設定可能。
- llama.cppプロバイダーで、思考/推論機能を有効にするため`reasoning`オプションを`chat_template_kwargs`に自動変換。
- Geminiの思考パートを推論として表示。
- セッションタイトルの生成を改善。

### ツール

- git系ツールを追加（status / log / diff / show / branch / checkout / commit / pull / push）。
- ファイル操作ツールを追加（create_dir / move_file / remove_file / grep_file / count_lines / get_errors / read_file_tail / read_grep_file）。
- 日時取得ツールを追加（get_date）。会話から現在日時が分からないため、ツールで取得する。
- 検索系ツールに`dirPath`によるフォルダ指定を追加。
- `run_terminal_command`をPowerShell 7使用に変更。タイムアウト設定の追加。
- `run_terminal_command`の承認を簡素化：ツール設定に従う。
- 索引作成および検索のための、タスク固有の埋め込みプレフィックス（例：「chunk」および「query」）のサポートを追加。

### コア動作

- 会話の自動圧縮（自動要約）機能を追加。コンテキスト使用率90%で発動し、中断可能な要約を実行。
- テレメトリー機能を完全削除。
- Web検索をセルフホスト型に変更（プロバイダーURLへクエリを送信）。
- デフォルトで設定されている＠(context provider)を削除。必要なものをconfig.yamlに設定してください。
- ファイル読み取りのトークン上限をコンテキストの1/32に設定。

### UI

- `viewHistory`コマンドで履歴サイドバーをトグル表示（幅のドラッグリサイズと状態の永続化に対応）。
- セッションタブを1つの場合でもタブバーを表示。
- 入力欄はプレーンテキストで貼り付けされるよう変更。
- デフォルトでCtrl+エンターで送信し、エンターでは改行するよう設定。設定で切り替え可能。

## 必要要件

- Visual Studio Code 1.70以上
- PowerShell 7
- Node.js 26.15.1（ビルド・開発時）

## ライセンス

Apache 2.0 © 2023-2026 Continue Dev, Inc.

変更したファイルの一覧と通知方針は [FORK_CHANGES.md](./FORK_CHANGES.md) を参照してください（Apache License 2.0 第4条(b) に基づく通知）。
