import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetUserNotices, setUserNoticeSink } from "../util/userNotice.js";

import { noticeHookFailure } from "./failureNotice.js";
import { HookService } from "./HookService.js";
import type { CommandHookHandler, HookInput } from "./types.js";

const common = { session_id: "s", transcript_path: "", cwd: process.cwd() };
const postToolUse: HookInput = {
  ...common,
  hook_event_name: "PostToolUse",
  tool_name: "Bash",
  tool_input: {},
  tool_response: "",
  tool_use_id: "id",
};
const preToolUse: HookInput = {
  ...common,
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: {},
  tool_use_id: "id",
};

// Built from pieces so secret scanners do not read this file as a leak.
const SECRET = ["ghp", "_", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("");

describe("a failed hook is told to the person", () => {
  let root: string;
  let notices: string[];
  const oldGlobal = process.env.CONTINUOUS_GLOBAL_DIR;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "hook-notice-"));
    fs.mkdirSync(path.join(root, "project"));
    resetUserNotices();
    notices = [];
    setUserNoticeSink((text) => notices.push(text));
  });

  afterEach(async () => {
    resetUserNotices();
    if (oldGlobal === undefined) delete process.env.CONTINUOUS_GLOBAL_DIR;
    else process.env.CONTINUOUS_GLOBAL_DIR = oldGlobal;
    // A killed hook holds its folder for a moment on Windows.
    await vi.waitFor(() => fs.rmSync(root, { recursive: true, force: true }), {
      timeout: 20_000,
      interval: 250,
    });
  });

  function script(name: string, body: string): string {
    const file = path.join(root, name);
    fs.writeFileSync(file, body);
    return file;
  }

  async function service(
    event: "PostToolUse" | "PreToolUse",
    handler: Partial<CommandHookHandler>,
  ): Promise<HookService> {
    const globalDir = path.join(root, "global");
    fs.mkdirSync(globalDir, { recursive: true });
    fs.writeFileSync(
      path.join(globalDir, "settings.json"),
      JSON.stringify({
        hooks: {
          [event]: [
            {
              hooks: [
                { type: "command", command: process.execPath, ...handler },
              ],
            },
          ],
        },
      }),
    );
    process.env.CONTINUOUS_GLOBAL_DIR = globalDir;
    const hooks = new HookService();
    await hooks.initialize(path.join(root, "project"));
    return hooks;
  }

  const told = () =>
    vi.waitFor(() => expect(notices.length).toBeGreaterThan(0), {
      timeout: 30_000,
    });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 3000));

  it("tells once when an async hook exits with an error", async () => {
    const file = script("boom.js", "process.exit(3);");
    const hooks = await service("PostToolUse", { args: [file], async: true });
    await hooks.fireEvent(postToolUse);
    await told();
    await hooks.fireEvent(postToolUse);
    await settle();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("boom.js");
    expect(notices[0]).toContain("exited with code 3");
    expect(notices[0]).toContain("continuous hooks test PostToolUse");
    expect(notices[0]).not.toMatch(/try again|retry/i);
  }, 60_000);

  it("tells when an async hook times out", async () => {
    const file = script("slow.js", "setTimeout(() => {}, 60000);");
    const hooks = await service("PostToolUse", {
      args: [file],
      async: true,
      timeout: 1,
    });
    await hooks.fireEvent(postToolUse);
    await told();
    expect(notices[0]).toContain("timed out after 1 s");
    expect(notices[0]).toContain('"timeout"');
  }, 60_000);

  it("tells when a hook on an event that cannot block fails", async () => {
    const hooks = await service("PostToolUse", {
      command: path.join(root, "no-such-program"),
      args: [],
    });
    await hooks.fireEvent(postToolUse);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("no-such-program");
    expect(notices[0]).toContain("could not start");
  }, 60_000);

  it("shows only a short masked end of stderr, and never stdout", async () => {
    const file = script(
      "leak.js",
      `process.stdout.write("STDOUT-TEXT");
       process.stderr.write("HEAD-TEXT " + "x".repeat(5000) + " token ${SECRET} END-TEXT");
       process.exitCode = 1;`,
    );
    const hooks = await service("PostToolUse", { args: [file] });
    await hooks.fireEvent(postToolUse);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("END-TEXT");
    expect(notices[0]).not.toContain("HEAD-TEXT");
    expect(notices[0]).not.toContain("STDOUT-TEXT");
    expect(notices[0]).not.toContain(SECRET);
    expect(notices[0].length).toBeLessThan(700);
  }, 60_000);

  it("says the action went ahead under onFailure continue", async () => {
    const file = script("boom.js", "process.exit(1);");
    const hooks = await service("PreToolUse", {
      args: [file],
      onFailure: "continue",
    });
    const result = await hooks.fireEvent(preToolUse);
    expect(result.blocked).toBe(false);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("went ahead");
  }, 60_000);

  it("says the action was blocked when the hook fails closed", async () => {
    const file = script("boom.js", "process.exit(1);");
    const hooks = await service("PreToolUse", { args: [file] });
    const result = await hooks.fireEvent(preToolUse);
    expect(result.blocked).toBe(true);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("was blocked");
  }, 60_000);

  it("tells again when the same hook fails for another reason", async () => {
    const file = script(
      "count.js",
      `const fs = require("fs");
       const f = __filename + ".n";
       const n = fs.existsSync(f) ? 2 : 1;
       fs.writeFileSync(f, "x");
       process.exit(n);`,
    );
    const hooks = await service("PostToolUse", { args: [file] });
    await hooks.fireEvent(postToolUse);
    await hooks.fireEvent(postToolUse);
    await hooks.fireEvent(postToolUse);
    // exit 1, then exit 2 (a deliberate block, not a failure), then exit 2.
    expect(notices).toHaveLength(1);
    fs.writeFileSync(file, "process.exit(4);");
    await hooks.fireEvent(postToolUse);
    expect(notices).toHaveLength(2);
  }, 60_000);

  it("names the tool in the test command when the hook is not about Bash", async () => {
    const file = script("boom.js", "process.exit(1);");
    const hooks = await service("PreToolUse", { args: [file] });
    await hooks.fireEvent({ ...preToolUse, tool_name: "Edit" } as HookInput);
    expect(notices[0]).toContain(
      "`continuous hooks test PreToolUse --tool Edit`",
    );
  }, 60_000);

  const failed = {
    failed: true,
    failureKind: "error",
    failureSummary: "exited with code 1",
  } as Parameters<typeof noticeHookFailure>[2];
  const noticeFor = (input: Record<string, unknown>) => {
    noticeHookFailure(
      { type: "command", command: JSON.stringify(input) },
      input.hook_event_name as HookInput["hook_event_name"],
      failed,
      "blocking",
      { ...common, ...input } as HookInput,
    );
    return notices.at(-1);
  };

  it("names the MCP server, and quotes a name with a space", () => {
    expect(
      noticeFor({
        hook_event_name: "PostToolUse",
        tool_name: "search",
        server: "My Docs",
      }),
    ).toContain(
      '`continuous hooks test PostToolUse --tool search --server "My Docs"`',
    );
  });

  it("does not put a name a shell would read into the command", () => {
    const text = noticeFor({
      hook_event_name: "PreToolUse",
      tool_name: "x$(boom)",
    });
    expect(text).toContain("--tool <name>");
    expect(text).not.toContain("--tool x");
  });

  it("says which --input field to set when the sample would not match", () => {
    expect(
      noticeFor({ hook_event_name: "SessionStart", source: "resume" }),
    ).toContain(
      'run `continuous hooks test SessionStart` with `--input` JSON that sets "source" to "resume"',
    );
    expect(
      noticeFor({ hook_event_name: "SessionStart", source: "startup" }),
    ).not.toContain("--input");
  });

  it("says nothing for a hook that succeeds", async () => {
    const file = script("ok.js", "");
    const hooks = await service("PostToolUse", { args: [file] });
    await hooks.fireEvent(postToolUse);
    expect(notices).toEqual([]);
  }, 60_000);
});
