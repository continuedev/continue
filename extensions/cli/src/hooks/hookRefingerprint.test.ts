/**
 * Project hooks are checked again before every event (ROADMAP DS6): a hook
 * file or a script it runs that changed after it was trusted does not run, an
 * event that can block is blocked, and the person is told once.
 *
 * The real HookService and hook runner are used; only the service container,
 * the session and the home folder are replaced.
 */

import * as fs from "fs";
import * as path from "path";

import { removeTestTempDir, testTempDir } from "core/util/testTempDir.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { classifyHeadlessFailure } from "../headless/exitCodes.js";
import { resetUserNotices } from "../util/userNotice.js";

import {
  firePostToolUse,
  firePreToolUse,
  fireUserPromptSubmit,
  resetProjectHooksSync,
} from "./fireHook.js";
import {
  getClaudeUserSettingsPath,
  getProjectHookFiles,
  projectHooksChangedSinceLoad,
  resetProjectHooksLock,
} from "./hookConfig.js";
import { HookService } from "./HookService.js";
import {
  fingerprintProjectHooks,
  setTrustProjectHooksForRun,
  trustProject,
} from "./hookTrust.js";
import {
  describePromptBlocked,
  runUserPromptSubmitHooks,
} from "./promptHook.js";

const h = vi.hoisted(() => ({
  home: "",
  services: {
    hooks: undefined as any,
    toolPermissions: { isReady: () => false },
    model: { getModelId: () => null },
  },
}));

vi.mock("../services/index.js", () => ({ services: h.services }));
vi.mock("../session.js", () => ({
  getCurrentSession: () => ({ sessionId: "s1" }),
}));
// `~/.claude/settings.json` is looked at on every load: keep it off the real
// home folder.
vi.mock("os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("os")>();
  const homedir = () => h.home || actual.homedir();
  return { ...actual, homedir, default: { ...actual, homedir } };
});

const TIMEOUT = 120_000;

let root: string;
let project: string;
let log: string;
let stderr: string[];
const saved: Record<string, string | undefined> = {};

function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** A script that appends `word` to the log when it runs. */
const logs = (word: string) =>
  `require("fs").appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(word + "\n")});`;

const ran = () =>
  fs.existsSync(log)
    ? fs.readFileSync(log, "utf-8").split("\n").filter(Boolean)
    : [];

const settings = () => path.join(project, ".continue", "settings.json");
const script = () => path.join(project, "scripts", "guard.js");

function writeProjectSettings(command = "node scripts/guard.js") {
  const group = [{ hooks: [{ type: "command", command }] }];
  write(
    settings(),
    JSON.stringify({ hooks: { PreToolUse: group, PostToolUse: group } }),
  );
}

function writeUserHook() {
  const file = path.join(h.home, "user-hook.js");
  write(file, logs("user"));
  const command = `node "${file.split(path.sep).join("/")}"`;
  write(
    path.join(h.home, ".continuous", "settings.json"),
    JSON.stringify({
      hooks: { PostToolUse: [{ hooks: [{ type: "command", command }] }] },
    }),
  );
}

const fingerprint = () =>
  fingerprintProjectHooks(project, getProjectHookFiles(project));

type TrustMode = "stored trust" | "--trust-project-hooks";

/** A project with one trusted hook script, and a started hook service. */
async function start(mode: TrustMode) {
  write(script(), logs("project-v1"));
  writeProjectSettings();
  if (mode === "stored trust") trustProject(project, fingerprint());
  else setTrustProjectHooksForRun(true);
  await startService();
}

async function startService() {
  const service = new HookService();
  await service.initialize(project);
  h.services.hooks = service;
}

const notices = () =>
  stderr.filter((line) => line.includes("changed after they were trusted"));

beforeEach(() => {
  root = testTempDir("hook-refingerprint-");
  h.home = path.join(root, "home");
  project = path.join(root, "project");
  log = path.join(root, "ran.log");
  fs.mkdirSync(h.home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  for (const name of ["CONTINUE_GLOBAL_DIR", "CONTINUOUS_GLOBAL_DIR"]) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  process.env.CONTINUOUS_GLOBAL_DIR = path.join(h.home, ".continuous");
  expect(getClaudeUserSettingsPath().startsWith(h.home)).toBe(true);
  setTrustProjectHooksForRun(false);
  resetProjectHooksLock();
  resetProjectHooksSync?.();
  resetUserNotices();
  h.services.hooks = undefined;
  stderr = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
    stderr.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  setTrustProjectHooksForRun(false);
  resetProjectHooksLock();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  h.home = "";
  removeTestTempDir(root);
});

describe.each<TrustMode>(["stored trust", "--trust-project-hooks"])(
  "project hooks trusted by %s",
  (mode) => {
    it(
      "runs the trusted hook while nothing changed",
      async () => {
        await start(mode);
        const reload = vi.spyOn(
          h.services.hooks as HookService,
          "reloadConfig",
        );
        const result = await firePreToolUse("Bash", {}, "t1");
        expect(result.blocked).toBe(false);
        expect(ran()).toEqual(["project-v1"]);
        expect(notices()).toEqual([]);
        expect(reload).not.toHaveBeenCalled();
      },
      TIMEOUT,
    );

    it(
      "blocks PreToolUse and does not run a script edited after the load",
      async () => {
        await start(mode);
        write(script(), logs("project-v2"));

        const result = await firePreToolUse("Bash", {}, "t1");
        expect(result.blocked).toBe(true);
        expect(result.blockReason).toMatch(/changed since they were trusted/);
        expect(result.blockReason).toMatch(/fail closed/);
        expect(result.blockReason).toContain(".continue/settings.json");
        expect(ran()).toEqual([]);

        const prompt = await fireUserPromptSubmit("hello");
        expect(prompt.blocked).toBe(true);
      },
      TIMEOUT,
    );

    it(
      "blocks PreToolUse when the command in the settings file was edited",
      async () => {
        await start(mode);
        write(path.join(project, "scripts", "other.js"), logs("other"));
        writeProjectSettings("node scripts/other.js");

        const result = await firePreToolUse("Bash", {}, "t1");
        expect(result.blocked).toBe(true);
        expect(result.blockReason).toMatch(/changed since they were trusted/);
        expect(ran()).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      "blocks PreToolUse when the settings file was deleted",
      async () => {
        await start(mode);
        fs.rmSync(settings());

        const result = await firePreToolUse("Bash", {}, "t1");
        expect(result.blocked).toBe(true);
        expect(ran()).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      "on an event that cannot block, skips the changed project hook and still runs the user's",
      async () => {
        writeUserHook();
        await start(mode);
        write(script(), logs("project-v2"));

        const result = await firePostToolUse("Bash", {}, "ok", "t1");
        expect(result.blocked).toBe(false);
        expect(ran()).toEqual(["user"]);

        // The project's hooks were dropped by that reload; the next tool call
        // is still blocked, not waved through.
        expect((await firePreToolUse("Bash", {}, "t2")).blocked).toBe(true);
        expect(ran()).toEqual(["user"]);
      },
      TIMEOUT,
    );

    it(
      "runs again once the trusted content is back",
      async () => {
        await start(mode);
        write(script(), logs("project-v2"));
        expect((await firePostToolUse("Bash", {}, "ok", "t1")).blocked).toBe(
          false,
        );
        expect((await firePreToolUse("Bash", {}, "t2")).blocked).toBe(true);

        write(script(), logs("project-v1"));
        const result = await firePreToolUse("Bash", {}, "t3");
        expect(result.blocked).toBe(false);
        expect(ran()).toEqual(["project-v1"]);
      },
      TIMEOUT,
    );

    it(
      "runs the new content once it has been trusted",
      async () => {
        await start(mode);
        write(script(), logs("project-v2"));
        expect((await firePreToolUse("Bash", {}, "t1")).blocked).toBe(true);

        // What `continuous hooks trust` records, from another terminal.
        trustProject(project, fingerprint());
        const result = await firePreToolUse("Bash", {}, "t2");
        expect(result.blocked).toBe(false);
        expect(ran()).toEqual(["project-v2"]);
        expect(projectHooksChangedSinceLoad(project).changed).toBe(false);
      },
      TIMEOUT,
    );

    it(
      "keeps running a hook whose output is redirected into the project",
      async () => {
        write(script(), 'console.log("ran");');
        const command = "node scripts/guard.js >> .continue/hook.log";
        writeProjectSettings(command);
        if (mode === "stored trust") trustProject(project, fingerprint());
        else setTrustProjectHooksForRun(true);
        await startService();

        for (const id of ["t1", "t2", "t3"]) {
          expect((await firePreToolUse("Bash", {}, id)).blocked).toBe(false);
        }
        const out = path.join(project, ".continue", "hook.log");
        expect(fs.readFileSync(out, "utf-8").match(/ran/g)).toHaveLength(3);
      },
      TIMEOUT,
    );

    it(
      "names the changed script and says to move a hook's own output",
      async () => {
        await start(mode);
        write(script(), logs("project-v2"));
        const result = await firePreToolUse("Bash", {}, "t1");
        expect(result.blockReason).toContain("scripts/guard.js");
        expect(result.blockReason).toContain("outside the project");
      },
      TIMEOUT,
    );

    it(
      "tells the person about each later change too",
      async () => {
        await start(mode);
        write(script(), logs("project-v2"));
        await firePreToolUse("Bash", {}, "t1");
        write(script(), logs("project-v1"));
        await firePreToolUse("Bash", {}, "t2");
        write(script(), logs("project-v2"));
        await firePreToolUse("Bash", {}, "t3");
        expect(notices()).toHaveLength(2);
        write(script(), logs("project-v3"));
        await firePreToolUse("Bash", {}, "t4");
        await firePreToolUse("Bash", {}, "t5");
        expect(notices()).toHaveLength(3);
      },
      TIMEOUT,
    );

    it(
      "tells the person their prompt was held without saying a hook blocked it",
      async () => {
        await start(mode);
        write(script(), logs("project-v2"));
        const outcome = await runUserPromptSubmitHooks("hello");
        const shown = describePromptBlocked(outcome.blockedReason!);
        expect(shown).toMatch(/^Your message was not sent: /);
        expect(shown).not.toContain("a hook blocked it");
        expect(shown).not.toContain("the person");
        expect(shown).not.toContain("Calling again");
        expect(shown).toContain("continuous hooks trust");
        expect(classifyHeadlessFailure(new Error(shown)).kind).toBe("refused");
      },
      TIMEOUT,
    );

    it(
      "tells the person once, not on every call",
      async () => {
        await start(mode);
        write(script(), logs("project-v2"));
        await firePreToolUse("Bash", {}, "t1");
        await firePreToolUse("Bash", {}, "t2");
        await firePostToolUse("Bash", {}, "ok", "t2");

        expect(notices()).toHaveLength(1);
        expect(notices()[0]).toContain("continuous hooks trust");
        expect(notices()[0]).toContain(".continue/settings.json");
      },
      TIMEOUT,
    );
  },
);

describe("--trust-project-hooks", () => {
  it(
    "does not approve content that changed after the first load",
    async () => {
      await start("--trust-project-hooks");
      write(script(), logs("project-v2"));
      // A fresh service in the same process, as a reload would do.
      await startService();
      const result = await firePreToolUse("Bash", {}, "t1");
      expect(result.blocked).toBe(true);
      expect(ran()).toEqual([]);
    },
    TIMEOUT,
  );
});

describe("without project hooks", () => {
  it(
    "blocks nothing and runs the user's hooks",
    async () => {
      writeUserHook();
      write(script(), logs("project-v1"));
      await startService();
      write(script(), logs("project-v2"));

      expect((await firePreToolUse("Bash", {}, "t1")).blocked).toBe(false);
      expect((await firePostToolUse("Bash", {}, "ok", "t1")).blocked).toBe(
        false,
      );
      expect(ran()).toEqual(["user"]);
      expect(notices()).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "blocks nothing for project hooks that were never trusted",
    async () => {
      write(script(), logs("project-v1"));
      writeProjectSettings();
      await startService();
      write(script(), logs("project-v2"));

      expect((await firePreToolUse("Bash", {}, "t1")).blocked).toBe(false);
      expect(ran()).toEqual([]);
      expect(notices()).toEqual([]);
    },
    TIMEOUT,
  );
});
