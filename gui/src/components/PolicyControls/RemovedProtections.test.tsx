import { act, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { PendingToolCallToolbar } from "../mainInput/Lump/LumpToolbar/PendingToolCallToolbar";
import { PermissionsSection } from "../../pages/config/sections/permissions/PermissionsSection";
import { EMPTY_CONFIG, updateConfig } from "../../redux/slices/configSlice";
import { newSession } from "../../redux/slices/sessionSlice";
import { setPolicyExtras, setPolicyLevels } from "../../redux/slices/uiSlice";
import { setupStore } from "../../redux/store";
import { renderWithProviders } from "../../util/test/render";

const SANDBOX =
  "no level or preset skips a question because a command is sandboxed";

async function setup(ui: React.ReactElement) {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  await renderWithProviders(ui, { store, mockIdeMessenger: ideMessenger });
  await act(async () => {});
  return { store };
}

const waiting = (name: string) =>
  ({
    toolCallId: "a",
    toolCall: {
      id: "a",
      type: "function",
      function: { name, arguments: "{}" },
    },
    parsedArgs: { filepath: ".env" },
    status: "generated",
  }) as any;

async function prompt(tool = "read_file") {
  const { store } = await setup(<PendingToolCallToolbar />);
  await act(async () => {
    store.dispatch(updateConfig({ ...EMPTY_CONFIG }));
    store.dispatch(
      newSession({
        sessionId: "s",
        title: "t",
        workspaceDirectory: "",
        history: [
          {
            message: { role: "assistant", content: "" },
            contextItems: [],
            toolCallStates: [waiting(tool)],
          },
        ],
      } as any),
    );
  });
  return { store };
}

describe("Permissions page: what the settings remove", () => {
  it("shows the default levels and checks, the sandbox line and each preset", async () => {
    await setup(<PermissionsSection />);
    const now = screen.getByTestId("removed-now").textContent!;
    expect(now).toContain(
      "Context use (Permissive): calls that no rule or safety check stops run without asking you.",
    );
    expect(now).toContain("Safety checks: none is switched off.");
    expect(now).toContain(SANDBOX);
    expect(screen.getByTestId("removed-preset-careful").textContent).toContain(
      "Safety checks: none is switched off.",
    );
    expect(screen.getByTestId("removed-preset-idgaf").textContent).toContain(
      "your Never, Ask and floor rules are not read",
    );
    expect(screen.getByTestId("removed-preset-handsOff").textContent).toMatch(
      /Safety checks switched off \(\d+\): /,
    );
  });

  it("follows the levels and switches as they change", async () => {
    const { store } = await setup(<PermissionsSection />);
    await act(async () => {
      store.dispatch(
        setPolicyLevels({
          ...store.getState().ui.policyLevels,
          tools: "idgaf",
        }),
      );
      store.dispatch(
        setPolicyExtras({ builtin: { "ask-large-change": false } }),
      );
    });
    const now = screen.getByTestId("removed-now").textContent!;
    expect(now).toContain(
      "Tool use (IDGAF): your Never, Ask and floor rules are not read.",
    );
    expect(now).toContain(
      "Safety checks switched off (1): Ask before a large change.",
    );
  });
});

describe("approval prompt: what the settings remove", () => {
  it("says nothing while every check is on", async () => {
    await prompt();
    expect(screen.queryByTestId("removed-note")).toBeNull();
  });

  it("names a switched-off check of this call, with the whole list behind it", async () => {
    const { store } = await prompt();
    await act(async () => {
      store.dispatch(
        setPolicyExtras({
          // An edits-only check says nothing about a read
          builtin: { "ask-large-change": false, "ask-odd-paths": false },
        }),
      );
    });
    const note = screen.getByTestId("removed-note");
    expect(note.querySelector("summary")!.textContent).toBe(
      "Removed by your settings: safety check: Ask before an oddly spelled file name.",
    );
    expect(note.textContent).not.toContain("large change");
    expect(note.textContent).toContain(SANDBOX);
  });
});

describe("a Web level from the deprecated web.policy", () => {
  const withWebPolicy = {
    ...EMPTY_CONFIG,
    webLevel: { policyAlias: "idgaf" },
  };
  const unread = "your Never, Ask and floor rules";

  it("is on the page, and under each preset since none sets levels.web", async () => {
    const { store } = await setup(<PermissionsSection />);
    await act(async () => {
      store.dispatch(updateConfig(withWebPolicy));
    });
    for (const id of ["removed-now", "removed-preset-careful"]) {
      expect(screen.getByTestId(id).textContent).toContain(
        `Web (IDGAF): ${unread} are not read.`,
      );
    }
  });

  it("is on the prompt for a fetch, and not for a read", async () => {
    const { store } = await prompt("fetch_url_content");
    await act(async () => {
      store.dispatch(updateConfig(withWebPolicy));
    });
    expect(
      screen.getByTestId("removed-note").querySelector("summary")!.textContent,
    ).toBe(`Removed by your settings: ${unread}.`);
  });
});
