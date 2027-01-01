import { act, screen, waitFor } from "@testing-library/react";
import type { MCPServerHealth, MCPServerStatus } from "core";
import { beforeEach, describe, expect, it } from "vitest";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import { useAppSelector } from "../../../redux/hooks";
import { updateConfig } from "../../../redux/slices/configSlice";
import { renderWithProviders } from "../../../util/test/render";
import { McpServerCard } from "./McpServerCard";
import {
  mcpCallRows,
  mcpConnectionRows,
  NONE_YET,
  UNSPECIFIED,
} from "./mcpDetailRows";
import { describeMcpStatus, mcpCardSentence } from "./mcpServerStatus";

const NEVER_USED: MCPServerHealth = {
  connects: 0,
  disconnects: 0,
  drops: 0,
  calls: 0,
  callsFailed: 0,
  callsTimedOut: 0,
  callsWaited: 0,
  callsNotSent: 0,
  totalCallMs: 0,
  toolListChanges: 0,
  toolListReloads: 0,
};

const server = (over: Partial<MCPServerStatus> = {}) =>
  ({
    id: "ghidra",
    name: "ghidra",
    type: "stdio",
    command: "ghidra-mcp",
    args: ["--port", "9"],
    status: "connected",
    errors: [],
    infos: [],
    prompts: [],
    resources: [],
    resourceTemplates: [],
    tools: [{ name: "decompile", inputSchema: { type: "object" } }],
    isProtectedResource: false,
    configSource: "user",
    ...over,
  }) as MCPServerStatus;

const value = (rows: { key: string; value: string }[], key: string) =>
  rows.find((r) => r.key === key)?.value;

describe("the rows of a server's Details", () => {
  it("a server that never connected and was never called says none yet for every time, never 0", () => {
    const connection = mcpConnectionRows(
      server({ status: "not-connected", health: NEVER_USED }),
      50_000,
    );
    expect(value(connection, "time-to-connect")).toBe(NONE_YET);
    expect(value(connection, "last-error")).toBe(NONE_YET);
    expect(value(connection, "connected-for")).toBe("not connected");
    expect(value(connection, "state")).toBe(
      "Inactive; since when is unspecified",
    );
    // A count is a real number, zero included
    expect(value(connection, "connects")).toBe("0");
    expect(value(connection, "disconnects")).toBe("0");

    const calls = mcpCallRows(NEVER_USED);
    expect(value(calls, "calls")).toBe("0");
    expect(value(calls, "total-time")).toBe(NONE_YET);
    expect(value(calls, "last-time")).toBe(NONE_YET);
    for (const row of [...connection, ...calls]) {
      expect(row.value, row.key).not.toMatch(/\b0 (ms|s|min|h)\b/);
    }
  });

  it("response time is unspecified under five calls, and no tool is most called yet", () => {
    const none = mcpCallRows(NEVER_USED);
    expect(value(none, "response-time")).toBe(NONE_YET);
    expect(value(none, "most-called")).toBe(NONE_YET);
    const few = mcpCallRows({ ...NEVER_USED, calls: 4 });
    expect(value(few, "response-time")).toBe("unspecified under five calls");
  });

  it("a status without counts (an older core) says unspecified, not a number", () => {
    const connection = mcpConnectionRows(server(), 50_000);
    for (const key of [
      "connected-for",
      "time-to-connect",
      "connects",
      "disconnects",
      "last-error",
      "list-changes",
    ]) {
      expect(value(connection, key), key).toBe(UNSPECIFIED);
    }
    for (const row of mcpCallRows(undefined)) {
      expect(row.value, row.key).toBe(UNSPECIFIED);
    }
  });

  it("reads the counts and the times core sent", () => {
    const health: MCPServerHealth = {
      ...NEVER_USED,
      since: 100_000,
      connects: 3,
      disconnects: 2,
      drops: 1,
      lastConnectedAt: 100_000,
      lastDisconnectedAt: 95_000,
      lastConnectMs: 1_840,
      lastError: "MCP server ghidra: The server stopped.",
      lastErrorAt: 95_000,
      calls: 12,
      callsFailed: 2,
      callsTimedOut: 1,
      callsWaited: 1,
      callsNotSent: 0,
      totalCallMs: 14_500,
      lastCallMs: 180,
      toolListChanges: 4,
      toolListReloads: 1,
      lastToolListChangeAt: 130_000,
    };
    const connection = mcpConnectionRows(server({ health }), 160_000);
    expect(value(connection, "state")).toBe("Active for 1 min");
    expect(value(connection, "connected-for")).toBe("1 min");
    expect(value(connection, "time-to-connect")).toBe("1.8 s");
    expect(value(connection, "connects")).toBe("3");
    expect(value(connection, "disconnects")).toBe(
      "2 (1 by itself), last 1 min ago",
    );
    expect(value(connection, "last-error")).toBe(
      "MCP server ghidra: The server stopped. (1 min ago)",
    );
    expect(value(connection, "list-changes")).toBe(
      "4 received, 1 reloaded the config, last 30 s ago",
    );
    expect(value(connection, "transport")).toBe("stdio: ghidra-mcp --port 9");

    const calls = mcpCallRows({
      ...health,
      medianCallMs: 210,
      slowestCallMs: 9_000,
      longestWaitMs: 2_500,
      topTools: [
        { name: "decompile", calls: 9 },
        { name: "list", calls: 3 },
      ],
    });
    expect(calls.map((r) => r.value)).toEqual([
      "12",
      "2",
      "1",
      "1, longest 2.5 s",
      "0",
      "15 s",
      "180 ms",
      "median 210 ms, slowest 9.0 s",
      "decompile (9), list (3)",
    ]);
  });
});

describe("the reconnecting state on the card", () => {
  it("has its own label, and a sentence from core's times", () => {
    const s = describeMcpStatus("reconnecting", 3);
    expect(s.state).toBe("reconnecting");
    expect(s.label).toBe("Reconnecting");
    expect(s.dotClass).toBe("bg-warning");
    expect(s.pendingCount).toBe(0);
    expect(
      mcpCardSentence(
        "reconnecting",
        { ...NEVER_USED, lastDisconnectedAt: 92_000, toolsHeldUntil: 122_000 },
        100_000,
      ),
    ).toBe(
      "Disconnected 8 s ago. Connecting again; its tools stay offered for 22 s more.",
    );
  });

  it("a server that never started keeps the card's own line", () => {
    expect(mcpCardSentence("error", NEVER_USED, 1)).toBeUndefined();
    expect(mcpCardSentence("connected", NEVER_USED, 1)).toBeUndefined();
  });
});

describe("McpServerCard: state and Details", () => {
  let m: MockIdeMessenger;
  let asked: number;
  let states: () => unknown[];

  beforeEach(() => {
    m = new MockIdeMessenger();
    asked = 0;
    states = () => [];
    (m.responseHandlers as any)["mcp/getStates"] = async () => {
      asked++;
      return states();
    };
  });

  async function show(s: MCPServerStatus) {
    const r = await renderWithProviders(<Card id={s.id} />, {
      mockIdeMessenger: m,
    });
    await act(async () => {
      r.store.dispatch(
        updateConfig({
          ...r.store.getState().config.config,
          mcpServerStatuses: [s],
        }),
      );
    });
    return r;
  }

  it("a state core sends between config loads shows at once, and the tools listed stay", async () => {
    const r = await show(server({ health: NEVER_USED }));
    expect(screen.getByTestId("mcp-status-dot").className).toContain(
      "bg-success",
    );
    expect(screen.queryByTestId("mcp-state-sentence")).toBeNull();
    const toolsBefore = r.store.getState().config.config.tools;

    const now = Date.now();
    await act(async () => {
      m.mockMessageToWebview("mcp/states", [
        {
          id: "ghidra",
          status: "reconnecting",
          errors: [],
          infos: [],
          health: {
            ...NEVER_USED,
            connects: 1,
            disconnects: 1,
            since: now,
            lastDisconnectedAt: now,
            toolsHeldUntil: now + 30_000,
          },
        },
      ]);
    });

    const sentence = await screen.findByTestId("mcp-state-sentence");
    expect(sentence.textContent).toMatch(
      /^Reconnecting\. Disconnected \d s ago\. Connecting again; its tools stay offered for \d+ s more\.$/,
    );
    expect(sentence.getAttribute("role")).toBe("status");
    expect(
      screen.getByTestId("mcp-status-dot").getAttribute("aria-label"),
    ).toBe("Status: Reconnecting");
    const after = r.store.getState().config.config;
    expect(after.tools).toBe(toolsBefore);
    expect(after.mcpServerStatuses[0].tools).toEqual(server().tools);
  });

  it("a server that was connected and stopped says so, not that it did not start", async () => {
    const now = Date.now();
    await show(
      server({
        status: "error",
        errors: ["MCP server ghidra: The server stopped."],
        health: {
          ...NEVER_USED,
          connects: 1,
          disconnects: 1,
          drops: 1,
          since: now,
          lastDisconnectedAt: now,
        },
      }),
    );
    const line = screen.getByTestId("mcp-failed-start").textContent ?? "";
    expect(line).toContain("starts it again");
    expect(line).not.toContain("did not start");
  });

  it("Details is closed and asks nothing; opened, it shows both tables from what core answers", async () => {
    const r = await show(server({ health: NEVER_USED }));
    const toggle = screen.getByRole("button", { name: "Details" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(asked).toBe(0);
    expect(screen.queryByTestId("mcp-detail-calls")).toBeNull();

    states = () => [
      {
        id: "ghidra",
        status: "connected",
        errors: [],
        infos: [],
        health: {
          ...NEVER_USED,
          connects: 1,
          since: Date.now() - 5_000,
          lastConnectedAt: Date.now() - 5_000,
          lastConnectMs: 420,
          calls: 7,
          callsFailed: 1,
          totalCallMs: 2_100,
          lastCallMs: 300,
        },
      },
    ];
    await r.user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() =>
      expect(screen.getByTestId("mcp-detail-calls").textContent).toBe("7"),
    );
    expect(asked).toBeGreaterThan(0);
    expect(screen.getByTestId("mcp-detail-failed").textContent).toBe("1");
    expect(screen.getByTestId("mcp-detail-last-time").textContent).toBe(
      "300 ms",
    );
    expect(screen.getByTestId("mcp-detail-time-to-connect").textContent).toBe(
      "420 ms",
    );
    expect(screen.getByTestId("mcp-detail-last-error").textContent).toBe(
      NONE_YET,
    );
    expect(screen.getByText("Connection")).toBeTruthy();
    expect(screen.getByText("Calls, since the editor started")).toBeTruthy();

    // Closed again: it stops asking
    await r.user.click(toggle);
    const at = asked;
    await new Promise((resolve) => setTimeout(resolve, 1300));
    expect(asked).toBe(at);
  });
});

/** The card of the server in the store, as the section renders it */
function Card({ id }: { id: string }) {
  const s = useAppSelector((store) =>
    store.config.config.mcpServerStatuses.find((x) => x.id === id),
  );
  return s ? (
    <McpServerCard
      server={s}
      allToolsOff={false}
      duplicateDetection={{}}
      allSaved={[]}
      onChanged={() => {}}
    />
  ) : null;
}
