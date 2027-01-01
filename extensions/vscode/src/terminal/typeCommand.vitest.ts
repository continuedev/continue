import { beforeEach, describe, expect, it, vi } from "vitest";

const terminals: FakeTerminal[] = [];
let activeTerminal: FakeTerminal | undefined;
const created: FakeTerminal[] = [];

type FakeTerminal = {
  name: string;
  exitStatus: { code: number } | undefined;
  show: ReturnType<typeof vi.fn>;
  sendText: ReturnType<typeof vi.fn>;
};

function fakeTerminal(
  name: string,
  exitStatus?: { code: number },
): FakeTerminal {
  return {
    name,
    exitStatus,
    show: vi.fn(),
    sendText: vi.fn(),
  };
}

vi.mock("vscode", () => ({
  window: {
    get terminals() {
      return terminals;
    },
    get activeTerminal() {
      return activeTerminal;
    },
    createTerminal: (name?: string) => {
      const terminal = fakeTerminal(name ?? "Continuous");
      created.push(terminal);
      terminals.push(terminal);
      return terminal;
    },
  },
}));

describe("typeCommandInTerminal", () => {
  beforeEach(() => {
    terminals.length = 0;
    created.length = 0;
    activeTerminal = undefined;
  });

  it("creates a terminal when none is open and types without Enter", async () => {
    const { typeCommandInTerminal } = await import("./typeCommand");
    await typeCommandInTerminal("Get-ChildItem");
    expect(created).toHaveLength(1);
    expect(created[0].show).toHaveBeenCalled();
    expect(created[0].sendText).toHaveBeenCalledWith("Get-ChildItem", false);
  });

  it("reuses an open terminal and keeps quotes in the command", async () => {
    const existing = fakeTerminal("pwsh");
    terminals.push(existing);
    activeTerminal = existing;
    const { typeCommandInTerminal } = await import("./typeCommand");
    await typeCommandInTerminal('git commit -m "two  spaces"');
    expect(created).toHaveLength(0);
    expect(existing.sendText).toHaveBeenCalledWith(
      'git commit -m "two  spaces"',
      false,
    );
  });

  it("opens a new terminal when the reused one has already exited", async () => {
    const dead = fakeTerminal("old", { code: 0 });
    terminals.push(dead);
    activeTerminal = dead;
    const { typeCommandInTerminal } = await import("./typeCommand");
    await typeCommandInTerminal("npm test");
    expect(created).toHaveLength(1);
    expect(dead.sendText).not.toHaveBeenCalled();
    expect(created[0].sendText).toHaveBeenCalledWith("npm test", false);
  });
});
