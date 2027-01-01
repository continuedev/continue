import { describe, expect, it } from "vitest";

import { maskForSupervisor } from "./maskForSupervisor.js";

describe("maskForSupervisor: a call's arguments", () => {
  it("are hidden by name, parsed or as their text", () => {
    const args = { password: 90817263, credentials: { value: "zq7child" } };
    const shown = JSON.stringify(
      maskForSupervisor({
        pendingPermission: { toolArgs: args },
        history: [
          {
            toolCallStates: [
              {
                parsedArgs: args,
                toolCall: { function: { arguments: JSON.stringify(args) } },
              },
            ],
          },
        ],
        usage: { promptTokens: 12, sessionId: "s-1" },
      }),
    );
    expect(shown).not.toContain("zq7");
    expect(shown).not.toContain("90817263");
    expect(shown).toContain('"promptTokens":12');
    expect(shown).toContain("s-1");
  });
});
