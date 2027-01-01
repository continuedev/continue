// File name: gitCommit.vitest.ts
// © 2026 Schwarzemona All rights reserved.
import { expect, test } from "vitest";
import { gitCommitImpl } from "./gitCommit";
import { gitCommands, makeGitExtras } from "./gitTestMocks";

const STATUS = "status --porcelain";
const STAGED_NAMES = "diff --staged --name-only";

function makeCommitExtras(status: string, stagedNames = "") {
  return makeGitExtras((command) => {
    if (command.includes(STATUS)) {
      return [status, ""];
    }
    if (command.includes(STAGED_NAMES)) {
      return [stagedNames, ""];
    }
    if (command.includes("log -1")) {
      return ["abc1234 feat: add the thing", ""];
    }
    return ["", ""];
  });
}

test("gitCommitImpl refuses to stage untracked files without explicit paths", async () => {
  const { extras, calls } = makeCommitExtras(" M src/a.ts\n?? secret.env");

  await expect(gitCommitImpl({ message: "feat: x" }, extras)).rejects.toThrow(
    "未追跡ファイルがあります: secret.env",
  );

  expect(
    gitCommands(calls).some((command) => command.includes("commit -F")),
  ).toBe(false);
});

test("gitCommitImpl stages only the requested paths and commits", async () => {
  const { extras, calls, writes } = makeCommitExtras(
    " M src/a.ts\n?? other.ts",
    "src/a.ts\n",
  );

  const result = await gitCommitImpl(
    { message: "feat: add the thing", paths: ["src/a.ts"] },
    extras,
  );

  const commands = gitCommands(calls);
  expect(commands.some((c) => c.includes(`add -- src/a.ts`))).toBe(true);
  expect(commands.some((c) => c.includes("commit -F"))).toBe(true);
  expect(writes[0].contents).toBe("feat: add the thing\n");
  expect(result[0].content).toContain("abc1234 feat: add the thing");
  expect(result[0].content).toContain("changed files:\nsrc/a.ts");
});

test("gitCommitImpl feeds a multiline message through a file, not the shell", async () => {
  const message = [
    'chore: group "quoted" args & pipes | done',
    "",
    "- 変更点の一つ目",
    "- $(echo x) `id`",
  ].join("\n");
  const { extras, calls, writes } = makeCommitExtras(" M src/a.ts", "src/a.ts");

  await gitCommitImpl({ message }, extras);

  expect(writes[0].contents).toBe(`${message}\n`);
  for (const command of gitCommands(calls)) {
    expect(command).not.toContain("quoted");
    expect(command).not.toContain("変更点");
  }
});

test("gitCommitImpl stages tracked changes when paths are omitted", async () => {
  const { extras, calls } = makeCommitExtras(
    " M src/a.ts\nM  src/b.ts",
    "src/a.ts",
  );

  await gitCommitImpl({ message: "fix: x" }, extras);

  expect(
    gitCommands(calls).some((command) => command.includes("add -u --")),
  ).toBe(true);
});

test("gitCommitImpl skips the commit when nothing is staged", async () => {
  const { extras, calls } = makeCommitExtras(" M src/a.ts", "");

  const result = await gitCommitImpl({ message: "feat: x" }, extras);

  expect(result[0].content).toContain("ステージされた変更がありません");
  expect(
    gitCommands(calls).some((command) => command.includes("commit -F")),
  ).toBe(false);
});

test("gitCommitImpl refuses to commit during a conflict", async () => {
  const { extras } = makeCommitExtras("UU src/a.ts");

  await expect(gitCommitImpl({ message: "feat: x" }, extras)).rejects.toThrow(
    "コンフリクト中のファイルがあります",
  );
});

test("gitCommitImpl rejects a non-array paths value", async () => {
  const { extras } = makeCommitExtras(" M src/a.ts");

  await expect(
    gitCommitImpl({ message: "x", paths: "src/a.ts" }, extras),
  ).rejects.toThrow("pathsは文字列の配列で指定してください");
});
