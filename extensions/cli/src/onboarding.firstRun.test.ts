import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockEnv = vi.hoisted(() => ({ continueHome: "" }));
const mockQuestion = vi.hoisted(() => vi.fn());

vi.mock("./env.js", () => ({ env: mockEnv }));
vi.mock("./util/prompt.js", () => ({ question: mockQuestion }));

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

describe("first run", () => {
  let home: string;
  const tty = process.stdin.isTTY;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "cn-first-run-"));
    mockEnv.continueHome = home;
    mockQuestion.mockReset();
    mockQuestion.mockResolvedValue("");
    vi.resetModules();
    for (const name of [
      "CI",
      "VITEST",
      "GITHUB_ACTIONS",
      "CONTINUE_USE_BEDROCK",
      "ANTHROPIC_API_KEY",
    ]) {
      vi.stubEnv(name, "");
    }
    vi.stubEnv("NODE_ENV", "production");
    process.stdin.isTTY = true;
  });

  afterEach(() => {
    process.stdin.isTTY = tty;
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  const run = async () => {
    const { runOnboardingFlow } = await import("./onboarding.js");
    return runOnboardingFlow(undefined);
  };
  const config = () => path.join(home, "config.yaml");

  it("asks for no key when a config exists, and leaves it alone", async () => {
    fs.writeFileSync(config(), CONFIG);
    await run();
    expect(mockQuestion).not.toHaveBeenCalled();
    expect(fs.readFileSync(config(), "utf8")).toBe(CONFIG);
  });

  it("can be skipped with an empty answer, writing nothing", async () => {
    await expect(run()).resolves.toBe(false);
    expect(mockQuestion).toHaveBeenCalledOnce();
    expect(fs.existsSync(config())).toBe(false);
  });

  it("uses ANTHROPIC_API_KEY without asking or writing", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test-value");
    await run();
    expect(mockQuestion).not.toHaveBeenCalled();
    expect(fs.existsSync(config())).toBe(false);
  });

  it("writes nothing for the key in a run without a terminal", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test-value");
    process.stdin.isTTY = false;
    await run();
    expect(fs.existsSync(config())).toBe(false);
  });
});
