import reactPlugin from "@eslint-react/eslint-plugin";
import js from "@eslint/js";
import noBarrelFiles from "eslint-plugin-no-barrel-files";
import { defineConfig } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

/**
 * ESLint flat config for `gui`.
 *
 * recommended プリセット群（eslint:recommended / tseslint recommended /
 * @eslint-react recommended）を基盤とする。深刻度はプリセット既定に従い、
 * warn は warn のまま尊重する（プリセットの warn 既定値を error へ昇格しない）。
 * 過去に recommended 群の暗黙有効化で大量違反が露出した経緯（2026-11-30 テーマ）はあるが、
 * その解消はルール単位の修正として行い、プリセット自体は有効のままにする。
 */
export default defineConfig(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactPlugin.configs.recommended,
  {
    files: ["**/*.{js,cjs,mjs,jsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      parser: tseslint.parser,
      globals: {
        ...globals.browser,
        ...globals.node,
      },
      parserOptions: {
        project: ["./tsconfig.json", "./tsconfig.node.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      react: reactPlugin,
      "no-barrel-files": noBarrelFiles,
      "@typescript-eslint": tseslint.plugin,
    },
    settings: {
      react: {
        version: "detect",
      },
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
      // recommended-type-checked のうち未採用だった群。2026-12-26 実測で 6 ルールとも違反 0 件。
      "@typescript-eslint/no-array-delete": "error",
      "@typescript-eslint/no-duplicate-type-constituents": "error",
      "@typescript-eslint/no-implied-eval": "error",
      "@typescript-eslint/only-throw-error": "error",
      "@typescript-eslint/prefer-promise-reject-errors": "error",
      "@typescript-eslint/restrict-plus-operands": "error",
      // async なのに await を含まない関数を指摘する。2026-12-27 実測 132 件（82 件はテスト由来）。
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
      // `_` 接頭辞は「意図的な未使用」（rest 除外の destructuring など）を示す
      // 慣習として認める。プリセット既定には `_` 除外がないため、このオプションのみ明示する。
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          args: "after-used",
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],

      // 複雑度・サイズ上限。core で 2026-12-26 に復元した旧閾値と同じ値を gui へ新規適用する。
      // 巨大な JSX コンポーネント・stream thunk の分岐など、分割を要する箇所は inline disable
      // で理由を残す（閾値の引き下げは別のステージで扱う）。
      complexity: ["error", { max: 36 }],
      "max-depth": ["error", { max: 6 }],
      "max-nested-callbacks": ["error", { max: 4 }],
      "max-params": ["error", { max: 8 }],
      "max-statements": ["error", { max: 108 }],
      "max-lines-per-function": ["error", { max: 500 }],

      // barrel 禁止は本プロジェクト固有（ADR 相当: gui では barrel を使わず直接 import）。
      "no-barrel-files/no-barrel-files": "error",

      // React 規約（rules-of-hooks / no-missing-key / web-api-no-leaked-event-listener /
      // dom-no-dangerously-set-innerhtml ほか）は reactPlugin.configs.recommended が
      // プリセット既定の深刻度（error / warn）で有効化するため、個別指定は置かない。
    },
  },
  {
    files: ["**/*.cjs"],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      // CommonJS の設定ファイル（tailwind.config.cjs 等）は require() が正規の形。
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  {
    files: [
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/*.spec.ts",
      "**/*.spec.tsx",
      "**/*.vitest.ts",
      // テスト用の mock ストア・フィクスチャも any を許容する。
      "src/util/test/**",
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
      // （2026-12-26 実測で `max-lines-per-function` 11 件中 10、`max-nested-callbacks` 6 件が
      // すべてテスト由来）。
      "max-lines-per-function": "off",
      "max-nested-callbacks": "off",
      // テストのスタブ関数は mock 対象の interface 契約に合わせて async を付ける
      // （async を外すと mock の型契約が変わる）。読みやすさの基準には寄与しないため off。
      "@typescript-eslint/require-await": "off",
    },
  },
  {
    files: ["src/context/MockIdeMessenger.ts"],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      // テスト用 mock messenger は実体の protocol 契約（戻り値が Promise）を満たすためだけ
      // async を持つ。実体側の型契約を mock 側から外す意味はないため off。
      "@typescript-eslint/require-await": "off",
    },
  },
  {
    // 第三パーティ製 API の型が緩く、any が型柔軟性のために必要（lint で検証済み）。
    // 個別に型付け可能なファイルは除外から外し、実型へ置換済み。
    files: [
      // react-markdown の pre オーバーライド: hast の data-* と子要素 props を読む
      "src/components/StyledMarkdownPreview/index.tsx",
      // mdast visitor: 位置ノードや data-* が mdast 型では表現しきれない
      "src/components/StyledMarkdownPreview/utils/remarkTables.tsx",
      // TipTap 内部 API: Extension.options / ReactRenderer.ref が未型付け
      "src/components/mainInput/TipTapEditor/TipTapEditor.tsx",
      "src/components/mainInput/TipTapEditor/utils/getSuggestion.ts",
      // MCP bridge SDK の onmessage / oncalltool ペイロード
      "src/pages/gui/ToolCallDiv/MCPAppRenderer.tsx",
      // AsyncThunk<any, any, any> の汎用 passthrough ヘルパ
      "src/redux/slices/sessionSlice.ts",
    ],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  {
    ignores: ["dist/**/*"],
  },
);
