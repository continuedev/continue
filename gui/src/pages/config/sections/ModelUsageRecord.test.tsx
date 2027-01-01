import { act, screen, within } from "@testing-library/react";
import type { IoSnapshot, ModelIoRecord } from "core/llm/ioRecord";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import { setupStore } from "../../../redux/store";
import { resetPanelVisibility } from "../../../util/panelVisibility";
import { hostSaysPanelVisible } from "../../../util/test/panelVisibility";
import { renderWithProviders } from "../../../util/test/render";
import { usageAndSpeedSummary } from "../modelsSummaries";
import { ModelUsageRecord, RECORD_REFRESH_MS } from "./ModelUsageRecord";

const SINCE = Date.UTC(2026, 11, 20, 14, 2, 0);

const haiku: ModelIoRecord = {
  kind: "model",
  key: "bedrock/haiku",
  provider: "bedrock",
  model: "haiku",
  title: "Claude Haiku 4.5",
  requests: 12,
  failures: 1,
  cancelled: 2,
  retries: 3,
  promptTokens: 412_000,
  cachedTokens: 389_000,
  outputTokens: 12_400,
  outputTokensEstimated: false,
  outputRate: {
    count: 9,
    average: 38.2,
    last: 41.6,
    min: 20,
    max: 60,
    estimated: 0,
    lastSource: "measured",
  },
  firstToken: { count: 11, averageMs: 1_840, lastMs: 1_000, slowestMs: 6_000 },
  last: {
    at: SINCE + 60_000,
    outcome: "success",
    promptTokens: 41_200,
    cachedTokens: 38_900,
    firstTokenMs: 950,
    retries: 0,
  },
};

/** A local server: it reports how fast it read the prompt; the rate is estimated */
const local: ModelIoRecord = {
  kind: "model",
  key: "openai/qwen",
  provider: "openai",
  model: "qwen",
  requests: 1,
  failures: 0,
  cancelled: 0,
  retries: 0,
  promptTokens: 12_000,
  outputTokens: 300,
  outputTokensEstimated: true,
  outputRate: {
    count: 1,
    average: 42,
    last: 42,
    min: 42,
    max: 42,
    estimated: 1,
    lastSource: "estimate",
  },
  promptRate: {
    count: 1,
    average: 4_512,
    last: 4_512,
    min: 4_512,
    max: 4_512,
    estimated: 0,
    lastSource: "server",
  },
};

async function setup(snapshots: IoSnapshot[]) {
  const ideMessenger = new MockIdeMessenger();
  let i = 0;
  const handler = vi.fn(
    async () => snapshots[Math.min(i++, snapshots.length - 1)],
  );
  ideMessenger.responseHandlers["ioMonitor/record"] = handler as any;
  const onStatus = vi.fn();
  const store = setupStore({ ideMessenger });
  await renderWithProviders(<ModelUsageRecord onStatus={onStatus} />, {
    store,
    mockIdeMessenger: ideMessenger,
  });
  await act(async () => {});
  return { handler, onStatus };
}

const cells = (name: string) =>
  within(screen.getByRole("row", { name: new RegExp(name) }))
    .getAllByRole("cell")
    .map((c) => c.textContent);

afterEach(() => {
  resetPanelVisibility();
  vi.useRealTimers();
});

describe("ModelUsageRecord", () => {
  it("does not ask while the host says the panel is hidden", async () => {
    vi.useFakeTimers();
    const { handler } = await setup([{ since: SINCE, models: [haiku] }]);
    const asked = handler.mock.calls.length;
    const wait = () =>
      act(() => vi.advanceTimersByTimeAsync(3 * RECORD_REFRESH_MS));
    await hostSaysPanelVisible(false);
    await wait();
    expect(handler).toHaveBeenCalledTimes(asked);
    await hostSaysPanelVisible(true);
    await wait();
    expect(handler.mock.calls.length).toBeGreaterThan(asked);
  });

  it("lists each model with its counts, tokens, rates and first-token times", async () => {
    await setup([{ since: SINCE, models: [haiku, local] }]);
    expect(
      screen
        .getAllByRole("columnheader")
        .map((h) => h.textContent?.replace(/\s+/g, " ")),
    ).toEqual([
      "Model",
      "Requests",
      "Failed",
      "Retries",
      "Tokens in",
      "Tokens out",
      "Output rate",
      "First token",
      "Prompt read",
    ]);
    expect(cells("Claude Haiku 4.5")).toEqual([
      "12",
      "1",
      "3",
      "412,000 (389,000 cached)",
      "12,400",
      "average 38 tok/s, last 42 tok/s",
      "average 1.8 s, last 1.0 s",
      // A hosted provider does not say how fast it read the prompt
      "unspecified",
    ]);
  });

  it("says about for an estimate and unspecified for what was not reported", async () => {
    await setup([{ since: SINCE, models: [haiku, local] }]);
    expect(cells("openai/qwen")).toEqual([
      "1",
      "0",
      "0",
      "12,000 (cached unspecified)",
      "about 300",
      "average about 42 tok/s, last about 42 tok/s",
      "unspecified",
      "4,512 tok/s",
    ]);
  });

  it("says that nothing is kept, and since when it counts", async () => {
    await setup([{ since: SINCE, models: [haiku] }]);
    const note = screen.getByTestId("usage-record-note").textContent;
    expect(note).toContain("Kept in memory only");
    expect(note).toContain("nothing is written to disk");
    expect(note).toContain("empty again after a restart");
    expect(note).toMatch(/since the editor started/i);
  });

  it("says so when no request has been made, with no empty table", async () => {
    const { onStatus } = await setup([{ since: SINCE, models: [] }]);
    expect(screen.getByTestId("usage-record-empty").textContent).toContain(
      "No model request since the editor started",
    );
    expect(screen.queryByRole("table")).toBeNull();
    expect(onStatus).toHaveBeenCalledWith({ since: SINCE, models: [] });
  });

  it("reads the record again once a second while it is shown, and stops when it is not", async () => {
    vi.useFakeTimers();
    const { handler } = await setup([
      { since: SINCE, models: [haiku] },
      { since: SINCE, models: [{ ...haiku, requests: 13 }] },
    ]);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(cells("Claude Haiku 4.5")[0]).toBe("12");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_REFRESH_MS);
    });
    expect(handler).toHaveBeenCalledTimes(2);
    expect(cells("Claude Haiku 4.5")[0]).toBe("13");
    // Never more often than once a second
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_REFRESH_MS - 1);
    });
    expect(handler).toHaveBeenCalledTimes(2);
    expect(RECORD_REFRESH_MS).toBeGreaterThanOrEqual(1_000);
  });
});

describe("usageAndSpeedSummary", () => {
  it("reads as one line while the fold is closed", () => {
    expect(usageAndSpeedSummary(undefined)).toBe("Reading the record…");
    expect(usageAndSpeedSummary({ since: SINCE, models: [] })).toBe(
      "No model request since the editor started",
    );
    expect(usageAndSpeedSummary({ since: SINCE, models: [haiku, local] })).toBe(
      "13 requests to 2 models since the editor started, 1 failed. Last: Claude Haiku 4.5 (bedrock), 42 tok/s",
    );
    expect(usageAndSpeedSummary({ since: SINCE, models: [local] })).toBe(
      "1 request to 1 model since the editor started. Last: openai/qwen, about 42 tok/s",
    );
  });
});
