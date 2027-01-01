import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

// `files` を src 配下の .ts に絞っている理由: 対象をリポジトリ全体に広げると
// 型解決がヒープ不足で異常終了するため（2026-12-17 実測: `eslint .` は exit 134、
// `eslint src` は exit 0）。`npm run lint` は `eslint src` を実行する。
export default defineConfig(
  // recommended プリセットを基盤とする。深刻度はプリセット既定に従い、warn は warn のまま
  // 尊重する（かつて ADR 033 に合わせて warn を error へ昇格したが、プリセットの warn
  // 既定値を昇格させるのはプリセットの意味と相容れないため、既定へ戻す）。
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: "./tsconfig.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      // recommended-type-checked 群: 型情報を使うため plain recommended プリセットには
      // 含まれない。ルール単位の明示有効化を継続する。
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/no-unnecessary-type-assertion": "error",
      // 非 null アサーション (`!`) は型システムへの手動断言であり、null 可能性を型へ
      // 反映させない。recommended プリセットは本ルールを有効化しない（v8.77 実測:
      // `--print-config` に未収録）ため、ルール単位で明示する。
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/prefer-optional-chain": "error",
      "@typescript-eslint/prefer-nullish-coalescing": [
        "error",
        {
          // 文字列・数値・boolean は falsy と nullish が異なるため、
          // `||` を `??` へ機械的に置き換えると挙動が変わる。型が object/array の
          // nullish フォールバックだけを指摘させる。
          ignorePrimitives: {
            bigint: true,
            boolean: true,
            number: true,
            string: true,
          },
          // 混在論理式は `??` と `&&`/`||` の括弧設計が必要で、提案が挙動を保証しない。
          ignoreMixedLogicalExpressions: true,
          // 三項は falsy チェックと nullish チェックの意図を判別できない。
          ignoreTernaryTests: true,
        },
      ],
      "@typescript-eslint/dot-notation": "error",
      "@typescript-eslint/prefer-reduce-type-parameter": "error",
      "@typescript-eslint/prefer-includes": "error",
      "@typescript-eslint/return-await": "error",
      "@typescript-eslint/no-confusing-void-expression": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-base-to-string": "error",
      // テンプレートリテラルの暗黙文字列化は "[object Object]" や "undefined" を
      // 表示・ログへ混ぜる。string でない値は getErrorMessage() / String() / 明示的な
      // フィールド参照で文字列化する。選択肢は recommended-type-checked のプリセット
      // 既定と同じで、意味のある文字列化だけ許容する:
      // - Error / URL / URLSearchParams は toString が意味を持つ型。
      // - number / boolean / nullish / RegExp / any は文字列化の表現が定まる
      //   (any は no-explicit-any のスコープ off ファイル由来)。
      "@typescript-eslint/restrict-template-expressions": [
        "error",
        {
          allow: [{ name: ["Error", "URL", "URLSearchParams"], from: "lib" }],
          allowAny: true,
          allowBoolean: true,
          allowNullish: true,
          allowNumber: true,
          allowRegExp: true,
        },
      ],
      "@typescript-eslint/no-unsafe-enum-comparison": "error",
      "@typescript-eslint/no-redundant-type-constituents": "error",
      "@typescript-eslint/no-for-in-array": "error",
      "@typescript-eslint/unbound-method": "error",
      // recommended-type-checked のうち未採用だった群。2026-12-26 実測は 5 ルールで 0 件、
      // `prefer-promise-reject-errors` のみ 4 件（reject 理由が文字列 / unknown）。
      // `require-await` は同一計測で vscode 61 件（3 pkg 計 428 件）あり、await 除去は
      // microtask の段数を変えるためあなた様の判断待ちとし、ここでは有効化しない。
      "@typescript-eslint/no-array-delete": "error",
      "@typescript-eslint/no-duplicate-type-constituents": "error",
      "@typescript-eslint/no-implied-eval": "error",
      "@typescript-eslint/only-throw-error": "error",
      "@typescript-eslint/prefer-promise-reject-errors": "error",
      "@typescript-eslint/restrict-plus-operands": "error",
      // async なのに await を含まない関数を指摘する。2026-12-27 実測 61 件（11 件はテスト由来）。
      // ルールの suggestion は `async` 除去と同時に戻り値注釈を `Promise<T>` → `T` へ書き換える
      // ため適用せず、本番は「async 除去 + 戻り値を `Promise.resolve()`」で型契約を保つ定型で是正する。
      "@typescript-eslint/require-await": "error",

      // 型情報で「不要」と判定できる式・引数・比較を指摘する群。冗長な書き方を
      // 残すと、意図があるのか単なる書き残しなのか読み手が判断できない。
      // 2027-01-01 実測は core 22 件 / gui 10 件 / cli 12 件 / vscode 6 件で、全件是正済み。
      "@typescript-eslint/no-unnecessary-boolean-literal-compare": "error",
      "@typescript-eslint/no-unnecessary-template-expression": "error",
      "@typescript-eslint/no-unnecessary-type-arguments": "error",
      "@typescript-eslint/no-useless-default-assignment": "error",
      "@typescript-eslint/prefer-find": "error",
      "@typescript-eslint/prefer-string-starts-ends-with": "error",

      // 未使用の変数・引数・catch 引数・型パラメータを検出する。
      // `_` 接頭辞は「意図的な未使用」（VS Code API 契約で必要なプレースホルダ、
      // rest 除外の destructuring など）を示す慣習として認める。
      // プリセット既定には `_` 除外がないため、このオプションのみ明示する。
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          args: "after-used",
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      // 複雑度・サイズ上限。core / gui と同値を vscode へ新規適用する。
      // コマンド登録・inline completion など分割を要する巨大関数は inline disable で理由を残す。
      complexity: ["error", { max: 36 }],
      "max-depth": ["error", { max: 6 }],
      "max-nested-callbacks": ["error", { max: 4 }],
      "max-params": ["error", { max: 8 }],
      "max-statements": ["error", { max: 108 }],
      "max-lines-per-function": ["error", { max: 500 }],
    },
  },
  {
    files: ["src/webviewProtocol.ts"],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      // `disposable` / `timeout` は cleanup クロージャから参照され、宣言後に代入する。
      // `const` へ直代入すると TDZ で参照できず、`let` が正しい。
      "prefer-const": "off",
    },
  },
  {
    files: [
      "src/**/*.test.ts",
      "src/**/*.test.tsx",
      "src/**/*.spec.ts",
      "src/**/*.spec.tsx",
      "src/**/*.vitest.ts",
    ],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      // テストは private メンバーへ括弧表記でアクセスする（TS の private 検査は括弧
      // アクセスを通し、dot 表記は通さない）。dot-notation の autofix はそれを dot
      // 表記へ変えて型エラーにする。
      "@typescript-eslint/dot-notation": "off",
      // テスト mock は任意の型でスタブを生成するため any が許容される（プロジェクト規約）。
      "@typescript-eslint/no-explicit-any": "off",
      // テストは vi.fn() などの mock メソッドを expect に渡して呼び出しを検証する。
      // この参照は this 束縛の実行時危険を伴わないため、unbound-method は off にする。
      "@typescript-eslint/unbound-method": "off",
      // テストは mock 結果や Map.get の返り値が非 null であることを前提にアサートする。
      // ガードで包むとアサートの意図が薄れ、失敗理由が分かりにくくなるため `!` を許容する
      // （no-explicit-any と同じ方針）。
      "@typescript-eslint/no-non-null-assertion": "off",
      // 複雑度・サイズ上限は本番コードの読みやすさの基準であり、テストへは適用しない。
      // テストは 1 つの describe / it に多数の検証をまとめる慣習で、関数が構造的に大きくなる
      // （2026-12-26 実測で `max-lines-per-function` 2 件、`max-nested-callbacks` 2 件がテスト由来）。
      "max-lines-per-function": "off",
      "max-nested-callbacks": "off",
      // テストのスタブ関数は mock 対象の interface 契約に合わせて async を付ける
      // （async を外すと mock の型契約が変わる）。読みやすさの基準には寄与しないため off。
      "@typescript-eslint/require-await": "off",
    },
  },
  {
    // VSCode API 型・プロトコル層・デコレータ・dynamic native module など、any が型柔軟性のために必要。
    files: [
      "src/stubs/promiseUtils.ts",
      "src/webviewProtocol.ts",
      "src/activation/NextEditWindowManager.ts",
      "src/commands.ts",
      "src/autocomplete/lsp.ts",
      "src/debug/debug.ts",
      "src/util/getTheme.ts",
      "src/terminal/terminalEmulator.ts",
    ],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  {
    ignores: ["out/**/*", "scripts/**/*"],
  },
);
