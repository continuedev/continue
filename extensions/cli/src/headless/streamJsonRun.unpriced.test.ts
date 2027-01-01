import fs from "fs";
import path from "path";

import type { SessionUsage } from "core/index.js";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { StreamJsonRun } from "./streamJsonRun.js";

const lineSchema = z.fromJSONSchema(
  JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, "../../spec/stream-json.schema.json"),
      "utf-8",
    ),
  ),
);

function usage(requests: number, pricedRequests: number, total: number) {
  return {
    totalCost: total,
    promptTokens: 100 * requests,
    completionTokens: 10 * requests,
    byModel: {
      "openai/x": { provider: "openai", requests, pricedRequests, cost: total },
    },
  } as unknown as SessionUsage;
}

describe("stream-json cost of a model with no price", () => {
  it("is the word unspecified, never a number", () => {
    const lines: string[] = [];
    let current = usage(0, 0, 0);
    const run = new StreamJsonRun({
      write: (l) => lines.push(l),
      usage: () => current,
    });
    run.init(
      {
        sessionId: "s",
        cliVersion: "1",
        model: "x",
        provider: "openai",
        cwd: "/w",
        mode: "normal",
      },
      [],
    );
    current = usage(1, 0, 0);
    run.requestDone();
    run.finish({ status: "success", exitCode: 0 });
    const events = lines.map((l) => JSON.parse(l));
    const [, request, result] = events;
    expect(request.costUsd).toBe("unspecified");
    expect(request.totalCostUsd).toBe("unspecified");
    expect(result.totalCostUsd).toBe("unspecified");
    for (const event of events) {
      expect(lineSchema.safeParse(event).success).toBe(true);
    }
  });
});
