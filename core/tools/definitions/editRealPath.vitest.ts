import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IDE, Tool, ToolExtras } from "../..";
import { sinkOfCall } from "../permissions/taint/taintSinks";
import { editFileTool } from "./editFile";
import { multiEditTool } from "./multiEdit";
import { singleFindAndReplaceTool } from "./singleFindAndReplace";

let root: string;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "edit-real-"));
  const rules = path.join(root, ".continuous", "rules");
  fs.mkdirSync(rules, { recursive: true });
  fs.writeFileSync(path.join(rules, "a.md"), "one");
  // a junction on Windows, which needs no privilege; a symlink elsewhere
  fs.symlinkSync(rules, path.join(root, "notes"), "junction");
});

afterAll(() => fs.rmSync(path.join(root, "notes"), { force: true }));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const ide = () =>
  ({
    getWorkspaceDirs: async () => [pathToFileURL(root).href],
    fileExists: async (uri: string) => fs.existsSync(fileURLToPath(uri)),
    readFile: async (uri: string) =>
      fs.readFileSync(fileURLToPath(uri), "utf8"),
  }) as unknown as IDE;

const edit = { old_string: "one", new_string: "two" };

describe("an edit through a link is an instruction write in the editor", () => {
  it.each<[Tool, Record<string, unknown>]>([
    [editFileTool, { changes: "two" }],
    [singleFindAndReplaceTool, edit],
    [multiEditTool, { edits: [edit] }],
  ])("$function.name", async (tool, args) => {
    const parsedArgs = { filepath: "notes/a.md", ...args };
    const processed = await tool.preprocessArgs?.(parsedArgs, {
      ide: ide(),
    } as ToolExtras);
    const sink = sinkOfCall({
      toolName: tool.function.name,
      parsedArgs,
      resolved: processed?.resolvedPath as never,
    });
    expect(sink).toEqual({ class: "instruction-write", detail: "a.md" });
  });

  it("sees an alternate stream spelling of an instruction file", () => {
    expect(
      sinkOfCall({
        toolName: "create_new_file",
        parsedArgs: { filepath: "AGENTS.md::$DATA" },
      })?.class,
    ).toBe("instruction-write");
  });
});
