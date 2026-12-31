> この拡張機能は、日本語化およびカスタマイズされたオリジナルの[Continue](https://marketplace.visualstudio.com/items?itemName=Continue.continue)プロジェクトのフォークです。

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

<p></p>

</div>

<h1 align="center">Continue</h1>

<div align="center">

**[Source-controlled AI checks, enforceable in CI](https://docs.continue.dev)**

<a target="_blank" href="https://opensource.org/licenses/Apache-2.0" style="background:none">
    <img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg" style="height: 22px;" />
</a>
<a target="_blank" href="https://docs.continue.dev" style="background:none">
    <img src="https://img.shields.io/badge/Continue-docs-%23BE1B55.svg?logo=data:image/svg%2bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNiAyNCIgZmlsbD0id2hpdGUiPgogIDxwYXRoIGQ9Ik0yMC41Mjg2IDMuMjY4MTFMMTkuMTUxMiA1LjY1Njk0TDIyLjYzMjggMTEuNjg0OUMyMi42NTgyIDExLjczMDYgMjIuNjczNSAxMS43ODY2IDIyLjY3MzUgMTEuODM3NEMyMi42NzM1IDExLjg4ODIgMjIuNjU4MiAxMS45NDQxIDIyLjYzMjggMTEuOTg5OUwxOS4xNTEyIDE4LjAyMjlMMjAuNTI4NiAyMC40MTE3TDI1LjQ3OTEgMTEuODM3NEwyMC41Mjg2IDMuMjYzMDNWMy4yNjgxMVpNMTguNjE3NiA1LjM0NjlMMTkuOTk1IDIuOTU4MDdIMTcuMjQwMkwxNS44NjI4IDUuMzQ2OUgxOC42MjI3SDE4LjYxNzZaTTE1Ljg1NzcgNS45NjY5N0wxOS4wNzUgMTEuNTMyNEgyMS44Mjk4TDE4LjYxNzYgNS45NjY5N0gxNS44NTc3Wk0xOC42MTc2IDE3LjcxNzlMMjEuODI5OCAxMi4xNDc0SDE5LjA3NUwxNS44NTc3IDE3LjcxNzlIMTguNjE3NlpNMTUuODU3NyAxOC4zMzhMMTcuMjM1MSAyMC43MTY3SDE5Ljk4OTlMMTguNjEyNSAxOC4zMzhIMTUuODUyNkgxNS44NTc3Wk02LjUyMDk4IDIxLjMwNjNDNi40NjUwNyAyMS4zMDYzIDYuNDE0MjQgMjEuMjkxIDYuMzY4NSAyMS4yNjU2QzYuMzIyNzYgMjEuMjQwMiA2LjI4MjA5IDIxLjE5OTUgNi4yNTY2OCAyMS4xNTM4TDIuNzcwMDIgMTUuMTIwN0gwLjAxNTI0ODJMNC45NjU3IDIzLjY5SDE0Ljg2MTVMMTMuNDg0MSAyMS4zMDYzSDYuNTI2MDZINi41MjA5OFpNMTQuMDE3OCAyMC45OTYyTDE1LjM5NTIgMjMuMzhMMTYuNzcyNiAyMC45OTExTDE1LjM5NTIgMTguNjAyM0wxNC4wMTc4IDIwLjk5MTFWMjAuOTk2MlpNMTQuODYxNSAxOC4yOTc0SDguNDM3MTJMNy4wNTk3MyAyMC42ODYySDEzLjQ4NDFMMTQuODYxNSAxOC4yOTc0Wk03Ljg5ODM2IDE3Ljk5MjRMNC42ODEwOCAxMi40MjE5TDMuMzAzNjkgMTQuODEwN0w2LjUyMDk4IDIwLjM4MTJMNy44OTgzNiAxNy45OTI0Wk0wLjAxMDE2NTQgMTQuNTAwN0gyLjc2NDk0TDQuMTQyMzIgMTIuMTExOEgxLjM5MjYzTDAuMDEwMTY1NCAxNC41MDA3Wk02LjI0MTQzIDIuNTQxM0M2LjI2Njg1IDIuNDk1NTYgNi4zMDc1MSAyLjQ1NDkgNi4zNTMyNSAyLjQyOTQ4QzYuMzk5IDIuNDA0MDcgNi40NTQ5IDIuMzg4ODIgNi41MDU3MyAyLjM4ODgySDEzLjQ3NEwxNC44NTE0IDBINC45NTA0NUwwIDguNTc0MzVIMi43NTQ3N0w2LjIzMTI3IDIuNTQ2MzhMNi4yNDE0MyAyLjU0MTNaTTQuMTQyMzIgMTEuNTc4MkwyLjc2NDk0IDkuMTg5MzRIMC4wMTAxNjU0TDEuMzg3NTUgMTEuNTc4Mkg0LjE0MjMyWk02LjUxMDgxIDMuMzEzODZMMy4yOTg2MSA4Ljg3OTNMNC42NzU5OSAxMS4yNjgxTDcuODg4MiA1LjcwMjY4TDYuNTEwODEgMy4zMTM4NlpNMTMuNDc5MSAzLjAwMzgySDcuMDQ0NDhMOC40MjE4NyA1LjM5MjY0SDE0Ljg1NjRMMTMuNDc5MSAzLjAwMzgyWk0xNS4zOTUyIDUuMDgyNkwxNi43Njc1IDIuNjk4ODZMMTUuMzk1MiAwLjMxMDAzOEwxNC4wMTc4IDIuNjkzNzhMMTUuMzk1MiA1LjA4MjZaIi8+Cjwvc3ZnPg==" style="height: 22px;" />
</a>

</div>

## License

[Apache 2.0 © 2023-2025 Continue Dev, Inc.](./LICENSE.txt)

本拡張機能は上記ライセンスに基づいて再配布する非公式フォーク版です。Apache License 2.0 第4条(b) に基づき、変更したファイルの一覧を [FORK_CHANGES.md](https://github.com/Schwarzemona/continue/blob/Branch_main/FORK_CHANGES.md) に記載しています。
