import { ModelDescription } from "core";
import { describe, expect, it } from "vitest";
import { actualInputCost, buildLedgerEntry } from "./cacheLedger";
import { perMessageCost } from "./cacheNotices";

const model = "anthropic.claude-sonnet-4-6";

const ledgerCost = (sentModelId?: string) =>
  actualInputCost([
    buildLedgerEntry({
      at: 0,
      provider: "bedrock",
      model,
      cachingOn: false,
      oneHour: false,
      usage: {
        promptTokens: 1_000_000,
        completionTokens: 0,
        ...(sentModelId ? { response: { sentModelId } } : {}),
      },
    }),
  ]);

const nextMessage = (crossRegionInference?: string) =>
  perMessageCost(
    {
      provider: "bedrock",
      model,
      crossRegionInference,
    } as ModelDescription,
    1_000_000,
  )?.coldUsd;

describe("Bedrock costs in the chat follow the ID sent", () => {
  it("a past request by the ID it recorded", () => {
    expect(ledgerCost(`us.${model}`)).toBeCloseTo(3.3, 6);
    expect(ledgerCost(model)).toBeCloseTo(3.3, 6);
    expect(ledgerCost(`global.${model}`)).toBeCloseTo(3, 6);
    expect(ledgerCost()).toBeCloseTo(3, 6);
  });

  it("the next request by the setting that will name it", () => {
    expect(nextMessage()).toBeCloseTo(4.125, 6);
    expect(nextMessage("auto")).toBeCloseTo(4.125, 6);
    expect(nextMessage("global")).toBeCloseTo(3.75, 6);
  });
});
