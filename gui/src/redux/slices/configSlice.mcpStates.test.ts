import { describe, expect, it } from "vitest";

import { downFor, serversDown } from "../../util/serversDown";
import { mcpDuration } from "core/context/mcp/mcpStateWords";
import reducer, { setMcpShownStates, updateConfig } from "./configSlice";
import { EMPTY_CONFIG } from "./configSlice";

const NOW = 1_800_000_000_000;

function withServer(over: Record<string, unknown> = {}) {
  const config = {
    ...EMPTY_CONFIG,
    mcpServerStatuses: [
      {
        id: "dd",
        name: "Datadog",
        status: "connected",
        errors: [],
        infos: [],
        isProtectedResource: false,
        ...over,
      },
    ],
  } as any;
  return reducer(undefined, updateConfig(config));
}

describe("what core says between config loads reaches the card and the indicator alike", () => {
  it("takes the state's own 'since', so a server that stopped inside its grace is down since then", () => {
    const state = reducer(
      withServer(),
      setMcpShownStates([
        {
          id: "dd",
          status: "error",
          errors: ["stopped"],
          infos: [],
          health: { since: NOW - 12 * 60_000 } as any,
          statusSince: NOW - 12 * 60_000,
        },
      ]),
    );
    const server = state.config.mcpServerStatuses[0];
    expect(server.statusSince).toBe(NOW - 12 * 60_000);
    // The plug's "down 12 min" and the card's "for 12 min" are one number
    const [down] = serversDown(state.config.mcpServerStatuses);
    expect(downFor(down.since, NOW)).toBe("12 min");
    expect(mcpDuration(NOW - server.health!.since!)).toBe("12 min");
  });

  it("clears it when the server is connected again", () => {
    const stopped = reducer(
      withServer({ statusSince: NOW - 5000 }),
      setMcpShownStates([
        {
          id: "dd",
          status: "connected",
          errors: [],
          infos: [],
          health: {} as any,
          statusSince: undefined,
        },
      ]),
    );
    expect(stopped.config.mcpServerStatuses[0].statusSince).toBeUndefined();
  });
});
