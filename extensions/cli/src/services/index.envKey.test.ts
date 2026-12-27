import * as fs from "fs";
import * as path from "path";

import { afterAll, describe, expect, it, vi } from "vitest";

// This test's own folder: it never touches a config.yaml it did not write.
// Set before any import: onboarding.ts reads it when it is loaded.
const mockEnv = await vi.hoisted(async () => {
  const fs = await import("fs");
  const os = await import("os");
  const path = await import("path");
  const prefix = path.join(os.tmpdir(), "cn-env-key-");
  return { continueHome: fs.mkdtempSync(prefix) };
});
vi.mock("../env.js", () => ({ env: mockEnv }));

import { initializeServices } from "./index.js";

const CONFIG = `# mine
name: Mine
version: 1.0.0
schema: v1
models:
  - name: local
    provider: openai
    model: qwen
    apiBase: http://127.0.0.1:9/v1
`;

describe("a headless run with ANTHROPIC_API_KEY set", () => {
  const home = mockEnv.continueHome;

  afterAll(() => {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("does not rewrite config.yaml", async () => {
    const file = path.join(home, "config.yaml");
    fs.writeFileSync(file, CONFIG);
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test-value");

    await initializeServices({ headless: true });

    expect(fs.readFileSync(file, "utf8")).toBe(CONFIG);
  });
});
