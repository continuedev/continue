import { act, fireEvent, screen } from "@testing-library/react";
import type { MCPServerStatus } from "core";
import { describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import { renderWithProviders } from "../../../util/test/render";
import { McpServerCard } from "./McpServerCard";

/** Reload stays available while an automatic restart waits for its time. */

const reconnecting = (at: number | undefined) =>
  ({
    id: "docs",
    name: "docs",
    type: "stdio",
    command: "npx",
    args: [],
    status: "reconnecting",
    health: {
      connects: 1,
      disconnects: 1,
      reconnect: { attempt: 2, of: 5, at },
    },
    errors: [],
    infos: [],
    prompts: [],
    resources: [],
    resourceTemplates: [],
    tools: [],
    isProtectedResource: false,
    configSource: "user",
  }) as unknown as MCPServerStatus;

async function openMenu(server: MCPServerStatus) {
  const messenger = new MockIdeMessenger();
  (messenger.responseHandlers as any)["mcp/reloadServer"] = async () => {};
  const request = vi.spyOn(messenger, "request");
  await renderWithProviders(
    <McpServerCard
      server={server}
      allToolsOff={false}
      duplicateDetection={{}}
      allSaved={[]}
      onChanged={() => {}}
    />,
    { mockIdeMessenger: messenger },
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Actions for docs" }));
  });
  return request;
}

describe("McpServerCard: Reload while reconnecting", () => {
  it("is offered while the next try waits, and starts it", async () => {
    const request = await openMenu(reconnecting(Date.now() + 20_000));
    await act(async () => {
      fireEvent.click(screen.getByRole("option", { name: "Reload" }));
    });
    expect(request).toHaveBeenCalledWith("mcp/reloadServer", { id: "docs" });
  });

  it("is not offered while a try is running", async () => {
    await openMenu(reconnecting(undefined));
    expect(screen.queryByRole("option", { name: "Reload" })).toBeNull();
  });
});
