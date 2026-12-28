import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { commandInvocation } from "./commandInvocation.js";
import { runHooks } from "./hookRunner.js";
import { fingerprintProjectHooks, listProjectHandlers } from "./hookTrust.js";
import type {
  CommandHookHandler,
  HooksConfig,
  PreToolUseInput,
} from "./types.js";

const input: PreToolUseInput = {
  session_id: "s",
  transcript_path: "",
  cwd: process.cwd(),
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: {},
  tool_use_id: "id",
};

const hook = (rest: Partial<CommandHookHandler>): CommandHookHandler => ({
  type: "command",
  command: process.execPath,
  ...rest,
});

const run = (cwd: string, ...handlers: CommandHookHandler[]) =>
  runHooks({ PreToolUse: [{ hooks: handlers }] }, input, cwd);

describe("command hooks, Claude Code compatibility", () => {
  let root: string;
  let echo: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "hook compat-"));
    echo = path.join(root, "echo.js");
    fs.writeFileSync(
      echo,
      "process.stdout.write(JSON.stringify({a: process.argv.slice(2), p: process.env.CONTINUOUS_PROJECT_DIR}));",
    );
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  it("gives the hook CONTINUOUS_PROJECT_DIR", async () => {
    const res = (await run(root, hook({ args: [echo] }))).results[0];
    expect(JSON.parse(res.stdout).p).toBe(root);
  });

  it("fills the project dir placeholders in exec form", async () => {
    const res = (
      await run(
        root,
        hook({
          args: [
            "${CLAUDE_PROJECT_DIR}/echo.js",
            "${CONTINUOUS_PROJECT_DIR}",
            "${CONTINUE_PROJECT_DIR}",
            "${HOME}",
          ],
        }),
      )
    ).results[0];
    expect(res.stderr).toBe("");
    expect(JSON.parse(res.stdout).a).toEqual([root, root, "${HOME}"]);
  });

  it("runs both hooks that differ only in their args", async () => {
    const res = await run(
      root,
      hook({ args: [echo, "one"] }),
      hook({ args: [echo, "two"] }),
    );
    expect(res.results.map((r) => JSON.parse(r.stdout).a)).toEqual([
      ["one"],
      ["two"],
    ]);
  });

  it("uses command_windows on Windows only", () => {
    const h = hook({ command: "./a.sh", command_windows: "a.cmd" });
    expect(commandInvocation(h, true, "cmd.exe").args.at(-1)).toBe('"a.cmd"');
    expect(commandInvocation(h, false, undefined).args.at(-1)).toBe("./a.sh");
    const exec = hook({ command: "a", command_windows: "b.exe", args: ["x"] });
    expect(commandInvocation(exec, true, undefined).file).toBe("b.exe");
    expect(commandInvocation(exec, false, undefined).file).toBe("a");
  });

  it("runs the command for this platform", async () => {
    const mine = `"${process.execPath}" "${echo}" mine`;
    const h =
      process.platform === "win32"
        ? hook({ command: "exit 1", command_windows: mine })
        : hook({ command: mine, command_windows: "exit 1" });
    const res = (await run(root, h)).results[0];
    expect(JSON.parse(res.stdout).a).toEqual(["mine"]);
  });

  it("fills ${...PROJECT_DIR} in a cmd.exe line, unless the path could be read as a command", () => {
    const h = hook({ command: 'node "${CLAUDE_PROJECT_DIR}/a.js"' });
    expect(
      commandInvocation(h, true, undefined, "C:\\my repo").args.at(-1),
    ).toBe('"node "C:\\my repo/a.js""');
    expect(commandInvocation(h, true, undefined, "C:\\a&b").args.at(-1)).toBe(
      '"node "${CLAUDE_PROJECT_DIR}/a.js""',
    );
    // sh expands the variable itself.
    expect(commandInvocation(h, false, undefined, "/r").args.at(-1)).toBe(
      h.command,
    );
  });

  it("leaves ${...PROJECT_DIR} to the sh or bash that a cmd.exe line hands its script to", () => {
    const dir = "C:\\Users\\me\\proj";
    const line = (command: string) =>
      commandInvocation(hook({ command }), true, undefined, dir).args.at(-1);
    for (const command of [
      'bash -c "${CLAUDE_PROJECT_DIR}/x.sh"',
      'sh -c "cd ${CONTINUOUS_PROJECT_DIR} && ./x.sh"',
      'bash --login -c "${CONTINUE_PROJECT_DIR}/x.sh"',
      'bash -euo pipefail -c "${CLAUDE_PROJECT_DIR}/x.sh"',
      '"C:\\Program Files\\Git\\bin\\bash.exe" -lc "${CLAUDE_PROJECT_DIR}/x.sh"',
    ]) {
      expect(line(command)).toBe(`"${command}"`);
    }
    // Before the script, cmd.exe is still the only one reading the line.
    expect(
      line(
        'node "${CLAUDE_PROJECT_DIR}/a.js" && bash -c "ls ${CLAUDE_PROJECT_DIR}"',
      ),
    ).toBe(`"node "${dir}/a.js" && bash -c "ls \${CLAUDE_PROJECT_DIR}""`);
    // A script file is an argument, which that shell does not expand.
    expect(line('bash "${CLAUDE_PROJECT_DIR}/x.sh" -c')).toBe(
      `"bash "${dir}/x.sh" -c"`,
    );
    // PowerShell reads ${NAME} as its own variable, so it is filled in.
    expect(line('pwsh -c "${CLAUDE_PROJECT_DIR}/x.ps1"')).toBe(
      `"pwsh -c "${dir}/x.ps1""`,
    );
  });

  it("fills ${...PROJECT_DIR} in a cmd.exe line again after the script of an sh -c", () => {
    const dir = "C:\\Users\\me\\proj";
    const line = (command: string) =>
      commandInvocation(hook({ command }), true, undefined, dir).args.at(-1);
    expect(line('bash -c "true" && node "${CLAUDE_PROJECT_DIR}/a.js"')).toBe(
      `"bash -c "true" && node "${dir}/a.js""`,
    );
    // Each script is left alone, and the cmd.exe parts between them are filled.
    expect(
      line(
        'sh -c "echo ${CLAUDE_PROJECT_DIR}" && node "${CLAUDE_PROJECT_DIR}/a.js" && bash -c "ls ${CLAUDE_PROJECT_DIR}" > "${CLAUDE_PROJECT_DIR}/out.txt"',
      ),
    ).toBe(
      `"sh -c "echo \${CLAUDE_PROJECT_DIR}" && node "${dir}/a.js" && bash -c "ls \${CLAUDE_PROJECT_DIR}" > "${dir}/out.txt""`,
    );
    // An escaped quote does not end the script.
    expect(
      line(
        'sh -c "echo \\"${CLAUDE_PROJECT_DIR}\\" done" & node ${CLAUDE_PROJECT_DIR}/a.js',
      ),
    ).toBe(
      `"sh -c "echo \\"\${CLAUDE_PROJECT_DIR}\\" done" & node ${dir}/a.js"`,
    );
    // A script without quotes is one word.
    expect(
      line(
        "sh -c ${CLAUDE_PROJECT_DIR}/x.sh&& node ${CLAUDE_PROJECT_DIR}/a.js",
      ),
    ).toBe(`"sh -c \${CLAUDE_PROJECT_DIR}/x.sh&& node ${dir}/a.js"`);
    // A script in single quotes, and one whose quote never closes.
    expect(
      line(
        "sh -c 'ls ${CLAUDE_PROJECT_DIR}' && node ${CLAUDE_PROJECT_DIR}/a.js",
      ),
    ).toBe(`"sh -c 'ls \${CLAUDE_PROJECT_DIR}' && node ${dir}/a.js"`);
    const open =
      'sh -c "ls ${CLAUDE_PROJECT_DIR} && node ${CLAUDE_PROJECT_DIR}';
    expect(line(open)).toBe(`"${open}"`);
  });

  it("reads -c inside a group of sh options, whatever its place in the group", () => {
    const dir = "C:\\Users\\me\\proj";
    const line = (command: string) =>
      commandInvocation(hook({ command }), true, undefined, dir).args.at(-1);
    for (const command of [
      'sh -ce "echo ${CLAUDE_PROJECT_DIR}"',
      'bash -cx "ls ${CLAUDE_PROJECT_DIR}"',
      'bash -ecu "ls ${CLAUDE_PROJECT_DIR}"',
    ]) {
      expect(line(command)).toBe(`"${command}"`);
    }
    // Not an option group: a long option is still an argument for cmd.exe.
    expect(line('bash --rcfile "${CLAUDE_PROJECT_DIR}/rc" x.sh')).toBe(
      `"bash --rcfile "${dir}/rc" x.sh"`,
    );
  });

  it("takes the first word that is not an option as the script of an sh -c", () => {
    const dir = "C:\\Users\\me\\proj";
    const line = (command: string) =>
      commandInvocation(hook({ command }), true, undefined, dir).args.at(-1);
    // bash reads options after -c too, and -o takes the word after it.
    for (const command of [
      'bash -c -e "ls ${CLAUDE_PROJECT_DIR}"',
      'bash -c -o pipefail "ls ${CLAUDE_PROJECT_DIR} | cat"',
      'bash -c -- "ls ${CLAUDE_PROJECT_DIR}"',
      'bash -c +e -x "ls ${CLAUDE_PROJECT_DIR}"',
      'bash -co pipefail "ls ${CLAUDE_PROJECT_DIR} | cat"',
    ]) {
      expect(line(command)).toBe(`"${command}"`);
    }
    // After the script the line is filled as before.
    expect(
      line(
        'bash -c -e "ls ${CLAUDE_PROJECT_DIR}" && node "${CLAUDE_PROJECT_DIR}/a.js"',
      ),
    ).toBe(`"bash -c -e "ls \${CLAUDE_PROJECT_DIR}" && node "${dir}/a.js""`);
    // The file an option names is not the script.
    expect(
      line(
        'bash --rcfile "${CLAUDE_PROJECT_DIR}/rc" -c "ls ${CLAUDE_PROJECT_DIR}"',
      ),
    ).toBe(`"bash --rcfile "${dir}/rc" -c "ls \${CLAUDE_PROJECT_DIR}""`);
  });

  it("does not read a long bash option with a c in it as -c", () => {
    const dir = "C:\\Users\\me\\proj";
    const line = (command: string) =>
      commandInvocation(hook({ command }), true, undefined, dir).args.at(-1);
    // No -c: both words are arguments, which that shell does not expand.
    expect(
      line('bash -norc "${CLAUDE_PROJECT_DIR}/a.sh" "${CLAUDE_PROJECT_DIR}/b"'),
    ).toBe(`"bash -norc "${dir}/a.sh" "${dir}/b""`);
    expect(line('bash -- "${CLAUDE_PROJECT_DIR}/a.sh"')).toBe(
      `"bash -- "${dir}/a.sh""`,
    );
    // With a -c after it, the script is still left alone.
    const withScript = 'bash -norc -c "ls ${CLAUDE_PROJECT_DIR}"';
    expect(line(withScript)).toBe(`"${withScript}"`);
  });

  const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe";
  it.runIf(process.platform === "win32" && fs.existsSync(gitBash))(
    "runs a bash -c line that names the project folder",
    async () => {
      // No space in the name: bash splits an unquoted variable on spaces.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hookbash-"));
      try {
        fs.writeFileSync(path.join(dir, "x.sh"), "echo ran-it\n");
        for (const options of ["-c", "-c -e", "-c -o pipefail"]) {
          const command = `"${gitBash}" ${options} "sh \${CLAUDE_PROJECT_DIR}/x.sh"`;
          const res = (await run(dir, hook({ command }))).results[0];
          expect(res.stderr).toBe("");
          expect(res.stdout.trim()).toBe("ran-it");
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      }
    },
  );

  it.runIf(process.platform === "win32")(
    "reports a .cmd file in exec form as a failed hook, not a crash",
    async () => {
      const cmd = path.join(root, "x.cmd");
      fs.writeFileSync(cmd, "@exit /b 0\r\n");
      const res = await run(root, hook({ command: cmd, args: [] }));
      expect(res.results[0].failureReason).toContain("could not start");
      expect(res.blocked).toBe(true);
    },
  );

  it("trusts and shows command_windows and the script it runs", () => {
    fs.writeFileSync(path.join(root, "w.js"), "1");
    const files = () => [
      {
        path: path.join(root, "settings.json"),
        hooks: {
          PreToolUse: [
            {
              hooks: [
                hook({ command: "./a.sh", command_windows: "node w.js" }),
              ],
            },
          ],
        } as HooksConfig,
      },
    ];
    expect(listProjectHandlers(files(), root)[0]).toContain(
      "on Windows: node w.js",
    );
    const before = fingerprintProjectHooks(root, files());
    fs.writeFileSync(path.join(root, "w.js"), "2");
    expect(fingerprintProjectHooks(root, files())).not.toBe(before);
  });
});
