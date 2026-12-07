import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getApiClient } from "../config.js";
import { loadConfiguration } from "../configLoader.js";
import { env } from "../env.js";
import { runOnboardingFlow } from "../onboarding.js";

import { initializeServices, serviceContainer } from "./index.js";

vi.mock("../version.js", () => ({
  getVersion: () => "0.0.0-dev",
  getLatestVersion: vi.fn(async () => null),
}));

describe("environment API key configuration", () => {
  // The Vitest setup gives this test file its own temporary Continue home.
  const configPath = path.join(env.continueHome, "config.yaml");
  const apiKey = "sk-ant-test-environment-only";

  beforeEach(() => {
    vi.stubEnv("ANTHROPIC_API_KEY", apiKey);
    vi.stubEnv("CONTINUE_USE_BEDROCK", "0");
    // Exercise startup config creation without starting unrelated services.
    vi.spyOn(serviceContainer, "initializeAll").mockResolvedValue(undefined);
    rmSync(configPath, { force: true });
  });

  afterEach(() => {
    rmSync(configPath, { force: true });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("persists a reference and resolves the current environment value", async () => {
    await initializeServices({ headless: true });

    const content = readFileSync(configPath, "utf8");
    expect(content).toContain("${{ secrets.ANTHROPIC_API_KEY }}");
    expect(content).not.toContain(apiKey);

    for (const value of [apiKey, "sk-ant-test-rotated-key"]) {
      vi.stubEnv("ANTHROPIC_API_KEY", value);
      const { config } = await loadConfiguration(
        null,
        configPath,
        getApiClient(null),
        [],
        true,
      );
      expect(config.models).toHaveLength(2);
      expect(config.models?.every((model) => model?.apiKey === value)).toBe(
        true,
      );
      expect(readFileSync(configPath, "utf8")).toBe(content);
    }
  });

  it("preserves unrelated config when updating an existing file", async () => {
    writeFileSync(
      configPath,
      "# Keep this comment\nname: Custom\nversion: 1.0.0\nschema: v1\nrules:\n  - Keep changes focused\nmodels: []\n",
    );
    await initializeServices({ headless: true });
    const content = readFileSync(configPath, "utf8");
    expect(content).toContain("# Keep this comment");
    expect(content).toContain("Keep changes focused");
    expect(content).toContain("${{ secrets.ANTHROPIC_API_KEY }}");
    expect(content).not.toContain(apiKey);
  });

  it("does not create a default config when --config is explicit", async () => {
    await initializeServices({
      headless: true,
      options: { config: path.join(env.continueHome, "explicit.yaml") },
    });
    expect(existsSync(configPath)).toBe(false);
  });

  it("does not create a config without an environment key", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    await initializeServices({ headless: true });
    expect(existsSync(configPath)).toBe(false);
  });

  it("also keeps environment keys out of non-interactive onboarding config", async () => {
    await runOnboardingFlow(undefined);
    const content = readFileSync(configPath, "utf8");
    expect(content).toContain("${{ secrets.ANTHROPIC_API_KEY }}");
    expect(content).not.toContain(apiKey);
  });
});
