#!/usr/bin/env node
// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md

import * as esbuild from "esbuild";
import { chmodSync, copyFileSync, writeFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";

// Parse command line arguments
const args = process.argv.slice(2);
const noMinify = args.includes("--no-minify");

const __dirname = dirname(fileURLToPath(import.meta.url));

// List of packages to mark as external (ONLY native modules that cannot be bundled)
// Note: Everything else will be bundled to create a self-contained CLI
// Users should not need to install any additional dependencies
const external = [
  "fsevents", // macOS native file watcher (optional dependency)
  "./xhr-sync-worker.js", // JSDOM worker file that needs to be copied separately
];

// core/llm は CommonJS 前提で __dirname を使う（asyncEncoder.ts の workerCodeFilePath）。
// ESM 出力では __dirname/__filename が存在しないため、バンドル先基準の shim を inject する。
// require も既存 banner で注入済みなので、esbuild の shims オプションは使わない。
const cjsGlobalsBanner = `
import { createRequire as __continueCreateRequire } from "module";
import { fileURLToPath as __continueFileURLToPath } from "url";
import { dirname as __continueDirname } from "path";
const require = __continueCreateRequire(import.meta.url);
const __filename = __continueFileURLToPath(import.meta.url);
const __dirname = __continueDirname(__filename);
`;

console.log("Building CLI with esbuild...");

// Plugin to handle optional react-devtools-core
const optionalDevtoolsPlugin = {
  name: "optional-devtools",
  setup(build) {
    build.onResolve({ filter: /^react-devtools-core$/ }, () => {
      // Return path to our stub instead of marking as external
      return { path: resolve(__dirname, "stubs/react-devtools-core.js") };
    });
  },
};

try {
  const result = await esbuild.build({
    entryPoints: ["src/index.ts"],
    bundle: true,
    platform: "node",
    target: "node18",
    format: "esm",
    outfile: "dist/index.js",
    external,
    sourcemap: true,
    minify: !noMinify, // Use --no-minify flag to control minification
    metafile: true,
    plugins: [optionalDevtoolsPlugin],

    // Handle .js extensions in imports
    resolveExtensions: [".ts", ".tsx", ".js", ".jsx", ".json"],

    // Handle TypeScript paths and local packages
    alias: {
      "@continuedev/sdk": resolve(
        __dirname,
        "../../packages/continue-sdk/typescript",
      ),
      "@continuedev/config-yaml": resolve(
        __dirname,
        "../../packages/config-yaml/dist/index.js",
      ),
      "@continuedev/openai-adapters": resolve(
        __dirname,
        "../../packages/openai-adapters/dist/index.js",
      ),
      "@continuedev/config-types": resolve(
        __dirname,
        "../../packages/config-types/dist/index.js",
      ),
      core: resolve(__dirname, "../../core"),
      "@continuedev/fetch": resolve(
        __dirname,
        "../../packages/fetch/dist/index.js",
      ),
      "@continuedev/llm-info": resolve(
        __dirname,
        "../../packages/llm-info/dist/index.js",
      ),
      "@continuedev/terminal-security": resolve(
        __dirname,
        "../../packages/terminal-security/dist/index.js",
      ),
    },

    // Add banner to create require/__filename/__dirname for CommonJS packages
    banner: {
      js: cjsGlobalsBanner,
    },
  });

  // トークナイザの worker は別プロセスとして起動されるため、メインバンドルとは
  // 別に esbuild で自己完結化して dist/ へ出力する。
  // （素の .mjs をコピーすると workerpool / js-tiktoken が core/node_modules 側に
  // しか無く worker 側で解決できない）
  // asyncEncoder.ts が "dist/xxxWorkerPool.mjs" を参照するので、出力拡張子は .mjs に固定する。
  for (const workerName of ["llamaTokenizerWorkerPool", "tiktokenWorkerPool"]) {
    await esbuild.build({
      entryPoints: [resolve(__dirname, `../../core/llm/${workerName}.mjs`)],
      bundle: true,
      platform: "node",
      target: "node18",
      format: "esm",
      outfile: `dist/${workerName}.mjs`,
      external,
      sourcemap: true,
      minify: !noMinify,
      banner: {
        js: cjsGlobalsBanner,
      },
    });
  }
  console.log(
    "✓ Bundled tokenizer worker pools (llamaTokenizerWorkerPool.mjs, tiktokenWorkerPool.mjs)",
  );

  // Write metafile for analysis
  writeFileSync("dist/meta.json", JSON.stringify(result.metafile, null, 2));

  // Create wrapper script with shebang that explicitly runs the CLI
  // Note: We must call runCli(); a plain dynamic import will not execute the CLI.
  writeFileSync(
    "dist/cn.js",
    "#!/usr/bin/env node\nimport { runCli } from './index.js';\nawait runCli();\n",
  );
  // Copy worker files needed by JSDOM
  const workerSource = resolve(
    __dirname,
    "node_modules/jsdom/lib/jsdom/living/xhr/xhr-sync-worker.js",
  );
  const workerDest = resolve(__dirname, "dist/xhr-sync-worker.js");
  try {
    copyFileSync(workerSource, workerDest);
    console.log("✓ Copied xhr-sync-worker.js");
  } catch (error) {
    console.warn("Warning: Could not copy xhr-sync-worker.js:", error.message);
  }

  // Make the wrapper script executable
  chmodSync("dist/cn.js", 0o755);

  // Calculate bundle size
  const bundleSize = result.metafile.outputs["dist/index.js"].bytes;
  console.log(
    `✓ Build complete! Bundle size: ${(bundleSize / 1024 / 1024).toFixed(2)} MB`,
  );
} catch (error) {
  console.error("Build failed:", error);
  process.exit(1);
}
