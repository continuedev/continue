import { afterEach, describe, expect, it, vi } from "vitest";

import { ConfigService } from "./ConfigService.js";

const empty = () => ({ name: "a", version: "1.0.0", models: [] }) as any;

describe("no chat model and ANTHROPIC_API_KEY in the environment", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses Claude models held in memory", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test-value");
    const config = await new ConfigService().addDefaultChatModelIfNone(
      empty(),
      null,
      true,
    );
    expect(config.models?.[0]).toMatchObject({
      provider: "anthropic",
      apiKey: "sk-ant-test-value",
    });
  });
});
