import react from "@vitejs/plugin-react-swc";
import { availableParallelism, cpus } from "os";
import { resolve } from "path";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";
import { budgetApplies, idleThreads, workerBudget } from "./vitestWorkers";

/**
 * Workers for a single test run: the threads that are idle now, within the
 * bounds of vitestWorkers.ts. A quarter of a second of measuring, once, and
 * only on a machine with more than 8 threads. Undefined leaves vitest's own
 * default, or the number given on the command line or in VITEST_MAX_WORKERS.
 */
async function testWorkers(): Promise<number | undefined> {
  const threads = availableParallelism();
  const bounded =
    workerBudget(threads, threads).workers !== workerBudget(threads, 0).workers;
  if (!bounded || !budgetApplies(process.argv, process.env)) return undefined;
  const before = cpus();
  await new Promise((done) => setTimeout(done, 250));
  const budget = workerBudget(threads, idleThreads(before, cpus()));
  if (budget.note) console.warn(budget.note);
  return budget.workers;
}

// https://vitejs.dev/config/
export default defineConfig(async ({ mode }) => ({
  plugins: [react(), tailwindcss()],
  build: {
    sourcemap: true,

    // Change the output .js filename to not include a hash
    rollupOptions: {
      input: {
        index: resolve(__dirname, "index.html"),
        indexConsole: resolve(__dirname, "indexConsole.html"),
      },
      output: {
        entryFileNames: `assets/[name].js`,
        chunkFileNames: `assets/[name].js`,
        assetFileNames: `assets/[name].[ext]`,
      },
    },
  },
  server: {
    cors: {
      origin: "*",
      methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
      allowedHeaders: ["*", "Content-Type", "Authorization"],
      credentials: true,
    },
  },
  test: {
    // vitest >= 4 only excludes node_modules and .git by default; keep vitest 3's list
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/cypress/**",
      "**/.{idea,git,cache,output,temp}/**",
      "**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*",
    ],
    // vitest's default, stated so the timeout rule is visible
    testTimeout: 5000,
    maxWorkers: mode === "test" ? await testWorkers() : undefined,
    globals: true,
    environment: "jsdom",
    setupFiles: "./src/util/test/setupTests.ts",
    onConsoleLog(log, type) {
      if (type === "stderr") {
        if (
          [
            "contentEditable",
            "An update to Chat inside a test was not wrapped in act",
            "An update to TipTapEditor inside a test was not wrapped in act",
            "An update to ThinkingIndicator inside a test was not wrapped in act",
            "The current testing environment is not configured to support act",
            "target.getClientRects is not a function",
            "prosemirror",
          ].some((text) => log.includes(text))
        ) {
          return false;
        }
      }
      return true;
    },
    onUnhandledRejection(err) {
      // Suppress ProseMirror DOM errors in test environment
      if (
        err.message?.includes("getClientRects") ||
        err.message?.includes("prosemirror")
      ) {
        return false;
      }
      return true;
    },
  },
}));
