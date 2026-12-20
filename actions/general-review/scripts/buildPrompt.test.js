const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

function build(t, diff, flags = ["--line-numbers"]) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "continue-review-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cwd, "pr_data.json"), '{"title":"Example"}');
  const patch = path.join(cwd, "pr_diff.txt");
  fs.writeFileSync(patch, diff);
  execFileSync(
    process.execPath,
    [path.join(__dirname, "buildPrompt.js"), "12", ...flags],
    { cwd },
  );
  assert.equal(fs.readFileSync(patch, "utf8"), diff);
  return fs.readFileSync(path.join(cwd, "review_prompt.txt"), "utf8");
}

test("annotates source lines across edits, markers, hunks and files", (t) => {
  const diff = [
    "diff --git a/a.js b/a.js",
    "--- a/a.js",
    "+++ b/a.js",
    "@@ -9,2 +9,3 @@",
    " context",
    "-old",
    "\\ No newline at end of file",
    "+new",
    "+extra",
    "@@ -99 +100 @@",
    "-gone",
    "+replacement",
    "diff --git a/b.js b/b.js",
    "--- /dev/null",
    "+++ b/b.js",
    "@@ -0,0 +1 @@",
    "+++counter",
  ].join("\n");
  const prompt = build(t, diff);
  assert.ok(prompt.includes("9:9 |  context\n10:- | -old"));
  assert.ok(
    prompt.includes("\\ No newline at end of file\n-:10 | +new\n-:11 | +extra"),
  );
  assert.ok(
    prompt.includes("@@ -99 +100 @@\n99:- | -gone\n-:100 | +replacement"),
  );
  assert.ok(prompt.includes("+++ b/b.js\n@@ -0,0 +1 @@\n-:1 | +++counter"));
});

test("leaves binary metadata alone and stops at a hunk's declared length", (t) => {
  const diff =
    "@@ -4 +4,0 @@\n-removed\n-extra\ndiff --git a/x b/x\nBinary files a/x and b/x differ";
  assert.ok(
    build(t, diff).includes(
      "4:- | -removed\n-extra\ndiff --git a/x b/x\nBinary files a/x and b/x differ",
    ),
  );
});

test("a truncated hunk never numbers the next file's headers", (t) => {
  const diff = [
    "@@ -0,0 +1,4 @@",
    "+partial",
    "diff --git a/x b/x",
    "--- a/x",
    "+++ b/x",
    "@@ -3 +3 @@",
    " context",
  ].join("\r\n");
  assert.ok(
    build(t, diff).includes("+++ b/x\r\n@@ -3 +3 @@\r\n3:3 |  context"),
  );
});

test("older actions can still run the standalone prompt script", (t) => {
  const diff = "@@ -1 +1 @@\n-old\n+new";
  assert.ok(build(t, diff, []).includes(diff));
});
