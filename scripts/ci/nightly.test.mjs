// node --test scripts/ci/nightly.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  classifyJob,
  failingTests,
  formatSummary,
  greenRunFor,
  main,
  nightlyState,
  runLegs,
  verdict,
} from "./nightly.mjs";

const NOT_ACQUIRED = {
  message:
    "The job was not acquired by Runner of type hosted even after multiple attempts",
};
const job = (id, name, conclusion, extra = {}) => ({
  id,
  name,
  status: "completed",
  conclusion,
  steps: [{ name: "Run tests", conclusion }],
  ...extra,
});
const unrun = (id, name) => job(id, name, "cancelled", { steps: [] });

test("a leg no runner took did not run; other ends without success do not count as that", () => {
  assert.equal(classifyJob(unrun(1, "a"), [NOT_ACQUIRED]), "did not run");
  assert.equal(
    classifyJob(unrun(1, "a"), [{ message: "The run was canceled by @x." }]),
    "cancelled",
  );
  assert.equal(classifyJob(unrun(1, "a"), []), "cancelled");
  // Steps ran, so whatever the annotation says, this is not a leg that never started.
  assert.equal(classifyJob(job(1, "a", "failure"), [NOT_ACQUIRED]), "failed");
  assert.equal(classifyJob({ status: "in_progress" }), "not finished");
});

test("failing test names from vitest, jest and node:test logs", () => {
  const log = [
    "2026-12-25T05:56:43.8619309Z \u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m src/a.test.ts\u001b[2m > \u001b[22msuite\u001b[2m > \u001b[22mname",
    "2026-12-25T05:56:43.8619309Z   ● LLM › streams",
    "2026-12-25T05:56:43.8619309Z   ● Console",
    "2026-12-25T05:56:43.8619309Z not ok 3 - merges cleanly",
    "2026-12-25T05:56:43.8619309Z ✖ reads the file (3.5ms)",
    "2026-12-25T05:56:43.8619309Z ✖ failing tests:",
    "2026-12-25T05:56:43.8619309Z  FAIL  src/a.test.ts > suite > name",
  ].join("\n");
  assert.deepEqual(failingTests(log), [
    "src/a.test.ts > suite > name",
    "LLM › streams",
    "merges cleanly",
    "reads the file",
  ]);
});

const legs = (...states) => states.map(([name, state]) => ({ name, state }));
const ok = ["test (ubuntu-latest, 22)", "passed"];
const gone = ["test (macos-latest, 22)", "did not run"];

test("onlyUnrun needs unrun legs to be the single thing wrong", () => {
  const harmless = legs(
    ok,
    gone,
    ["smoke-api", "skipped"],
    ["track-rerun", "skipped"],
    ["main-moved", "skipped"],
    ["require-all-checks-to-pass-cli", "not finished"],
  );
  assert.equal(verdict(harmless).onlyUnrun, true);
  for (const extra of [
    ["lint", "failed"],
    ["lint", "cancelled"],
    ["lint", "not finished"],
    ["vscode-e2e-tests", "skipped"],
  ])
    assert.equal(verdict(legs(ok, gone, extra)).onlyUnrun, false, extra[1]);
  assert.equal(verdict(legs(gone)).onlyUnrun, false, "nothing passed");
  assert.equal(
    verdict(legs(gone, ["main-moved", "passed"])).onlyUnrun,
    false,
    "the CI38 check passing is not a suite passing",
  );
  assert.equal(verdict(legs(ok)).onlyUnrun, false, "nothing unrun");
});

test("the summary names failed tests and keeps did-not-run apart", () => {
  const v = verdict([
    ...legs(ok, gone),
    {
      name: "lint",
      state: "failed",
      failedSteps: ["Run linting"],
      tests: ["a.test.ts > x"],
    },
  ]);
  const text = formatSummary(v);
  assert.match(text, /1 passed, 1 failed or cancelled, 1 did not run/);
  assert.match(text, /- step: Run linting\n- `a\.test\.ts > x`/);
  assert.match(text, /#### Did not run[^\n]*\n\n- test \(macos-latest, 22\)/);
  assert.doesNotMatch(text, /CI_ALLOW_UNRUN_LEGS/);
  const accepted = verdict(legs(ok, gone));
  assert.match(
    formatSummary(accepted, { allowUnrun: true }),
    /CI_ALLOW_UNRUN_LEGS/,
  );
  assert.doesNotMatch(formatSummary(accepted), /CI_ALLOW_UNRUN_LEGS/);
});

/** A fake `gh api`: one scheduled run per workflow with the given jobs. */
function fakeApi({ run, jobs, logs = {} }) {
  return (url, { raw = false } = {}) => {
    if (url.includes("/workflows/")) return { workflow_runs: run ? [run] : [] };
    if (url.includes("/annotations")) {
      const id = Number(url.match(/check-runs\/(\d+)/)[1]);
      return jobs.find((j) => j.id === id).unrun ? [NOT_ACQUIRED] : [];
    }
    if (url.endsWith("/logs")) {
      const id = Number(url.match(/jobs\/(\d+)/)[1]);
      assert.ok(raw);
      if (!(id in logs)) throw new Error("HTTP 410");
      return logs[id];
    }
    return { jobs };
  };
}

const RUN = {
  id: 9,
  head_sha: "abcdef1234567890",
  conclusion: "failure",
  created_at: "2026-12-25T05:45:27Z",
  html_url: "https://example.test/9",
};
const JOBS = [
  job(1, "lint", "success"),
  job(2, "test (windows-latest, 22)", "failure"),
  { ...unrun(3, "test (macos-latest, 22)"), unrun: true },
  job(4, "test (ubuntu-latest, 22)", "failure"),
];

test("runLegs reads logs for failed legs and reports one it cannot read", () => {
  const api = fakeApi({ jobs: JOBS, logs: { 2: " FAIL  a.test.ts > x" } });
  const out = runLegs(api, "o/r", 9, { logs: true });
  assert.deepEqual(
    out.map((l) => l.state),
    ["passed", "failed", "did not run", "failed"],
  );
  assert.deepEqual(out[1].tests, ["a.test.ts > x"]);
  assert.deepEqual(out[1].failedSteps, ["Run tests"]);
  assert.equal(out[3].logError, "HTTP 410");
});

test("greenRunFor skips only the commit of the last green scheduled run", () => {
  const api = fakeApi({ run: RUN });
  assert.equal(greenRunFor(api, "o/r", "x.yml", RUN.head_sha), RUN);
  assert.equal(greenRunFor(api, "o/r", "x.yml", "other"), null);
  assert.equal(greenRunFor(fakeApi({}), "o/r", "x.yml", "other"), null);
  let asked;
  greenRunFor(
    (url) => ((asked = url), { workflow_runs: [] }),
    "o/r",
    "x.yml",
    "s",
  );
  assert.match(asked, /event=schedule&branch=main&status=success/);
});

test("nightlyState shows red runs with their legs", () => {
  const lines = nightlyState(fakeApi({ run: RUN, jobs: JOBS }), "o/r");
  assert.match(lines[0], /^PR Checks: RED \(failure\) 2026-12-25 abcdef12 /);
  assert.ok(lines.includes("    failed: test (windows-latest, 22)"));
  assert.ok(lines.includes("    did not run: test (macos-latest, 22)"));
});

test("nightlyState does not pass off a skipped suite as a tested one", () => {
  const api = fakeApi({
    run: { ...RUN, conclusion: "success" },
    jobs: [job(1, "main-moved", "success"), job(2, "lint", "skipped")],
  });
  assert.match(nightlyState(api, "o/r")[0], /success \(suite skipped/);
});

test("nightlyState says unknown, not green, when GitHub cannot be read", () => {
  const lines = nightlyState(() => {
    throw new Error("rate limit");
  }, "o/r");
  assert.equal(lines[0], "PR Checks: state unknown (rate limit)");
});

test("the commands write the step outputs the workflows read", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightly-"));
  const env = {
    GITHUB_OUTPUT: path.join(dir, "out"),
    GITHUB_STEP_SUMMARY: path.join(dir, "summary"),
    GITHUB_SHA: RUN.head_sha,
    WORKFLOW_FILE: "pr-checks.yaml",
  };
  const jobs = [JOBS[0], JOBS[2]];
  try {
    main("moved", env, fakeApi({ run: RUN }));
    main("report", env, fakeApi({ jobs }));
    assert.equal(
      fs.readFileSync(env.GITHUB_OUTPUT, "utf8"),
      "skip=true\nonly_unrun=true\n",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** The steps of one job, as text blocks. */
function stepsOf(file, jobId) {
  const url = new URL(`../../.github/workflows/${file}`, import.meta.url);
  const lines = fs.readFileSync(url, "utf8").split(/\r?\n/);
  const start = lines.indexOf(`  ${jobId}:`);
  assert.ok(start >= 0, `${file} has no job ${jobId}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^ {0,2}[^\s#]/.test(l));
  const body = rest.slice(0, end < 0 ? rest.length : end).join("\n");
  const steps = body.split(/^ {4}steps:$/m)[1];
  return steps.split(/^ {6}- /m).slice(1);
}

const mayFail = (step) => /^ {8}continue-on-error: true$/m.test(step);
const WORKFLOWS = [
  ["pr-checks.yaml", "require-all-checks-to-pass"],
  ["cli-pr-checks.yml", "require-all-checks-to-pass-cli"],
];

test("a failing main-moved check cannot turn the nightly red", () => {
  for (const [file] of WORKFLOWS) {
    const steps = stepsOf(file, "main-moved");
    assert.equal(steps.length, 2, file);
    for (const step of steps) assert.ok(mayFail(step), `${file}: ${step}`);
  }
});

/** Every job of a workflow: its id and the lines of its header, down to `steps:`. */
function jobsOf(file) {
  const url = new URL(`../../.github/workflows/${file}`, import.meta.url);
  const lines = fs.readFileSync(url, "utf8").split(/\r?\n/);
  const from = lines.indexOf("jobs:");
  assert.ok(from >= 0, `${file} has no jobs`);
  const jobs = [];
  for (const line of lines.slice(from + 1)) {
    const id = /^ {2}([\w-]+):\s*$/.exec(line)?.[1];
    if (id) jobs.push({ id, head: [], open: true });
    else if (/^ {4}steps:\s*$/.test(line)) jobs.at(-1).open = false;
    else if (jobs.at(-1)?.open) jobs.at(-1).head.push(line);
  }
  return jobs;
}

// A job main added after CI38 was written merged cleanly without the skip, and ran its three
// 40-minute legs on every scheduled run of an unchanged main.
test("a scheduled run of an unchanged main skips every suite job", () => {
  const SKIP = "needs.main-moved.outputs.skip != 'true'";
  for (const [file, judge] of WORKFLOWS) {
    const jobs = jobsOf(file);
    const gated = new Set();
    const pending = [];
    for (const { id, head } of jobs) {
      if (id === "main-moved" || id === "track-rerun") continue;
      const text = head.join("\n");
      const cond = /^ {4}if: (.*)$/m.exec(text)?.[1] ?? "";
      const needs = /^ {4}needs: ([\w-]+)$/m.exec(text)?.[1];
      if (needs === "main-moved" && cond.includes(SKIP)) gated.add(id);
      else pending.push({ id, cond, needs });
    }
    // A job that runs only when a gated job succeeded is skipped with it.
    for (const { id, cond, needs } of pending) {
      const follows =
        gated.has(needs) && cond.includes(`needs.${needs}.result == 'success'`);
      assert.ok(
        follows || (id === judge && cond.includes(SKIP)),
        `${file}: ${id}`,
      );
    }
    assert.ok(gated.size > 0, file);
  }
});

test("only alls-green can fail the last job", () => {
  for (const [file, jobId] of WORKFLOWS) {
    const steps = stepsOf(file, jobId);
    const judge = steps.pop();
    assert.match(judge, /re-actors\/alls-green@/);
    assert.ok(!mayFail(judge), file);
    for (const step of steps) assert.ok(mayFail(step), `${file}: ${step}`);
  }
});
