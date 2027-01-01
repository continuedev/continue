import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  // recommended プリセットを基盤とする。深刻度はプリセット既定に従い、warn は warn のまま
  // 尊重する（かつて ADR 033 に合わせて warn を error へ昇格したが、プリセットの warn 既定値を
  // 昇格させるのはプリセットの意味と相容れないため、既定へ戻す）。
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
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
      // recommended-type-checked のうち未採用だった群。2026-12-26 実測で違反 0 件
      // (`no-array-delete` / `no-duplicate-type-constituents` / `no-implied-eval` /
      // `only-throw-error` / `restrict-plus-operands`)、`prefer-promise-reject-errors` は
      // 1 件（`util/tts.ts` の reject が文字列）。
      "@typescript-eslint/no-array-delete": "error",
      "@typescript-eslint/no-duplicate-type-constituents": "error",
      "@typescript-eslint/no-implied-eval": "error",
      "@typescript-eslint/only-throw-error": "error",
      "@typescript-eslint/prefer-promise-reject-errors": "error",
      "@typescript-eslint/restrict-plus-operands": "error",
      // async なのに await を含まない関数を指摘する。2026-12-27 実測 237 件（うち 158 件は
      // テスト由来）。ルールの suggestion は `async` 除去と同時に戻り値注釈を `Promise<T>` → `T`
      // へ書き換える（2026-12-26 実測で 552 型エラー）ため適用せず、本番は
      // 「async 除去 + 戻り値を `Promise.resolve()`」で注釈＝型契約を保つ定型で是正する。
      // 実装は return 式が thenable 型なら await ありと見なすため、`Promise.resolve(v)` は違反にならない。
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
      // `_` 接頭辞は「意図的な未使用」（デバッグ計測、interface 契約のプレースホルダ、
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

      // 複雑度・サイズ上限。2026-12-24 の recommended プリセットへの置き換え (`76284abbb`) で
      // 「stricter ポリシーを手放す」一環として削除されたが、基準そのものが消えていたため
      // 旧閾値のまま復元する。閾値の引き下げは別のステージで扱う。
      complexity: ["error", { max: 36 }],
      "max-depth": ["error", { max: 6 }],
      "max-nested-callbacks": ["error", { max: 4 }],
      "max-params": ["error", { max: 8 }],
      "max-statements": ["error", { max: 108 }],
      "max-lines-per-function": ["error", { max: 500 }],

      // 整形は Prettier の責務。
      "@typescript-eslint/semi": "off",
      quotes: ["off", "double", {}],
      curly: "off",
      semi: "off",
    },
  },
  {
    files: [
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/*.test.skip.ts",
      "**/*.spec.ts",
      "**/*.spec.tsx",
      "**/*.vitest.ts",
      "**/test/**",
      "**/*TestHarness*",
    ],
    rules: {
      // テストは private メンバーへ括弧表記でアクセスする（TS の private 検査は括弧表記を通し、
      // dot 表記は通さない）。dot-notation の autofix はそれを dot 表記へ変えて型エラーになる。
      "@typescript-eslint/dot-notation": "off",
      // テスト mock は任意の型でスタブを生成するため any が許容される（プロジェクト規約）。
      "@typescript-eslint/no-explicit-any": "off",
      // テストのアサーション連鎖（expect(...).toBe...()）は void を返すため、
      // no-confusing-void-expression と衝突する。
      "@typescript-eslint/no-confusing-void-expression": "off",
      // テストは vi.fn() などの mock メソッドを expect に渡して呼び出しを検証する。
      // この参照は this 束縛の実行時危険を伴わないため、unbound-method は off にする。
      "@typescript-eslint/unbound-method": "off",
      // テストは mock 結果や Map.get の返り値が非 null であることを前提にアサートする。
      // ガードで包むとアサートの意図が薄れ、失敗理由が分かりにくくなるため `!` を許容する
      // （no-explicit-any と同じ方針）。
      "@typescript-eslint/no-non-null-assertion": "off",
      // 複雑度・サイズ上限は本番コードの読みやすさの基準であり、テストへは適用しない。
      // テストは 1 つの describe / it に多数の検証をまとめる慣習で、関数が構造的に大きくなる
      // （2026-12-26 実測で `max-lines-per-function` 11 件のうち 10 件、`max-nested-callbacks`
      // 1 件がテスト由来）。
      "max-lines-per-function": "off",
      "max-nested-callbacks": "off",
      // テストのスタブ関数は mock 対象の interface 契約に合わせて async を付ける
      // （async を外すと mock の型契約が変わる）。読みやすさの基準には寄与しないため off。
      "@typescript-eslint/require-await": "off",
    },
  },
  {
    files: ["**/__mocks__/**", "**/*TestMocks*"],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      // mock 実装は実体の interface 契約（戻り値が Promise）を満たすためだけ async を持つ。
      // 実体側の型契約を mock 側から外す意味はないため off。
      "@typescript-eslint/require-await": "off",
    },
  },
  {
    files: ["protocol/**/*.ts"],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      // IProtocol = Record<string, [any, any]> は messenger の双方向型柔軟性の根幹。
      // unknown にすると全 handler が narrowing を要求され破綻する。
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  {
    // SDK 型・動的プロパティアクセス・デコレータなど、any が型柔軟性のために
    // 必要なファイル。unknown への完全変換は下流の呼び出し側を破綻させる。
    files: [
      "llm/openaiTypeConverters.ts",
      "llm/index.ts",
      "llm/llms/OpenAI.ts",
      "llm/llms/Anthropic.ts",
      "llm/llms/Gemini.ts",
      "llm/llms/gemini-types.ts",
      "llm/llms/TransformersJsEmbeddingsProvider.ts",
      "util/messageConversion.ts",
      "util/url.ts",
      "context/providers/**/*.ts",
      "context/index.ts",
      "context/retrieval/pipelines/**/*.ts",
      "tools/**/*.ts",
      "nextEdit/**/*.ts",
      "indexing/LanceDbIndex.ts",
      "indexing/refreshIndex.ts",
      "indexing/docs/crawlers/**/*.ts",
      "config/load.ts",
      "config/loadContextProviders.ts",
      "config/yaml/models.ts",
      "autocomplete/context/ContextRetrievalService.ts",
      "indexing/CodeSnippetsIndex.ts",
      "indexing/CodebaseIndexer.ts",
      "indexing/TestCodebaseIndex.ts",
      "indexing/chunk/ChunkCodebaseIndex.ts",
      "util/paths.ts",
      "config/ConfigHandler.ts",
      "core.ts",
    ],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  {
    files: ["autocomplete/context/root-path-context/test/files/**/*.ts"],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      // 索引テスト用フィクスチャは未定義型 (Person / Address) を意図的に含み、
      // 先頭の ts-nocheck ディレクティブで型チェックしていない。未定義型は TS 上で
      // error 型 (= any) とされ、union の他の構成型を打ち消すため、
      // no-redundant-type-constituents はフィクスチャの意図と合わない。
      "@typescript-eslint/no-redundant-type-constituents": "off",
      // 索引テスト用フィクスチャはファイル先頭の ts-nocheck ディレクティブで意図的に
      // 型チェックを抑制している。ban-ts-comment はこれを禁止するため off。
      "@typescript-eslint/ban-ts-comment": "off",
      // 索引テスト用フィクスチャは未使用の宣言（関数・クラス）を解析対象として
      // 意図的に含む。索引の参照解決テストはこれらの宣言名を検索するため、
      // 削除や _ 接頭辞のリネームはテストの意図と合わない。
      "@typescript-eslint/no-unused-vars": "off",
    },
  },
  {
    files: ["llm/countTokens.vitest.ts"],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      // 自動生成テスト。compileChatMessages の API 乖離（引数・戻り値型）と
      // extractToolSequence 戻り値の ChatMessage union（toolCallId 非共有）により、
      // ファイル先頭の ts-nocheck ディレクティブで意図的に型チェックを抑制する。
      "@typescript-eslint/ban-ts-comment": "off",
    },
  },
  {
    files: ["llm/llms/TransformersJsEmbeddingsProvider.ts"],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      // vendored transformers.js の import は core の tsconfig (allowJs: true) では
      // any として解決されるが、gui の tsconfig (allowJs: false) では TS7016 になる。
      // ts-expect-error は core で Unused・gui で必須となり tsconfig 差異で両立できないため、
      // ts-ignore ディレクティブを残して off する。
      "@typescript-eslint/ban-ts-comment": "off",
    },
  },
  {
    ignores: [
      "out",
      "dist",
      "vendor/**",
      "**/vendor/**",
      "**/*.d.ts",
      // vendored なトークナイザ（外部実装の移植）。プリセットは JS にも適用されるが、
      // vendored コードで no-undef 等の違反は構造的に解消不能なため対象外とする。
      "llm/llamaTokenizer.js",
      "llm/llamaTokenizer.mjs",
    ],
  },
);
