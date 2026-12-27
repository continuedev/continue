#!/usr/bin/env node
// The nightly (scheduled) runs of PR Checks and CLI PR Checks (QA1, CI38; docs/ci-merge-gate.md).
//   node scripts/ci/nightly.mjs report   summary of this run's legs and failing tests (last job)
//   node scripts/ci/nightly.mjs moved    skip=true when this commit already has a green scheduled run
// Both read GitHub with the preinstalled `gh`; neither writes anything to the repository.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

export const NIGHTLY = [
  { name: "PR Checks", file: "pr-checks.yaml" },
  { name: "CLI PR Checks", file: "cli-pr-checks.yml" },
];

// Jobs that are not part of the suite, so their being skipped hides nothing: rerun tracking, the secrets-only smoke test, and the
// CI38 check itself (not run on a manual dispatch). Any other skipped job is one that did not run.
const HARMLESS_SKIPS = /(^|\/ )(track-rerun|smoke-api|main-moved)$/;
const SELF = /(^|\/ )require-all-checks-to-pass(-cli)?$/;
const NO_RUNNER = /was not acquired by Runner/i;
const MAX_TESTS_PER_LEG = 30;

/** "passed", "failed", "did not run", "cancelled", "skipped" or "not finished". */
export function classifyJob(job, annotations = []) {
  if (job.status !== "completed") return "not finished";
  if (job.conclusion === "success") return "passed";
  if (job.conclusion === "skipped") return "skipped";
  const neverStarted = !job.steps?.length;
  if (neverStarted && annotations.some((a) => NO_RUNNER.test(a.message ?? "")))
    return "did not run";
  return job.conclusion === "cancelled" ? "cancelled" : "failed";
}

const clean = (line) =>
  line
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z /, "");

/** Failing test names found in a job log: vitest, jest and node:test. */
export function failingTests(log) {
  const found = new Set();
  for (const raw of log.split(/\r?\n/)) {
    const line = clean(raw);
    const m =
      /^\s*FAIL\s+(\S+\.[cm]?[jt]sx?\s+[>[].*)$/.exec(line) ?? // vitest
      /^\s*●\s+(?!Console\b)(.+)$/.exec(line) ?? // jest
      /^\s*not ok \d+ - (.+)$/.exec(line) ?? // node --test, TAP
      /^\s*✖ (?!failing tests)(.+?) \([\d.]+ms\)$/.exec(line); // node --test, spec
    if (m) found.add(m[1].trim());
  }
  return [...found];
}

/**
 * The run's verdict from its legs. `onlyUnrun` is true only when the single thing wrong is that
 * some legs never got a runner: nothing failed or was cancelled, nothing else was skipped or is
 * still running, and something did pass.
 */
export function verdict(legs) {
  const others = legs.filter((l) => !SELF.test(l.name));
  const by = (state) => others.filter((l) => l.state === state);
  const failed = [...by("failed"), ...by("cancelled")];
  const unrun = by("did not run");
  const skipped = by("skipped").filter((l) => !HARMLESS_SKIPS.test(l.name));
  return {
    failed,
    unrun,
    passed: by("passed").filter((l) => !HARMLESS_SKIPS.test(l.name)),
    onlyUnrun:
      unrun.length > 0 &&
      failed.length === 0 &&
      skipped.length === 0 &&
      by("not finished").length === 0 &&
      by("passed").some((l) => !HARMLESS_SKIPS.test(l.name)),
  };
}

const code = (s) => "`" + s.replace(/`/g, "'") + "`";

export function formatSummary(v, { allowUnrun = false } = {}) {
  const out = ["### Legs of this run", ""];
  out.push(
    `${v.passed.length} passed, ${v.failed.length} failed or cancelled, ${v.unrun.length} did not run.`,
  );
  if (v.failed.length) {
    out.push("", "#### Failed or cancelled");
    for (const leg of v.failed) {
      out.push("", `**${leg.name}** (${leg.state})`, "");
      for (const step of leg.failedSteps ?? []) out.push(`- step: ${step}`);
      const tests = leg.tests ?? [];
      for (const t of tests.slice(0, MAX_TESTS_PER_LEG))
        out.push(`- ${code(t)}`);
      if (tests.length > MAX_TESTS_PER_LEG)
        out.push(`- and ${tests.length - MAX_TESTS_PER_LEG} more`);
      if (leg.logError)
        out.push(`- the log could not be read: ${leg.logError}`);
      else if (!tests.length)
        out.push("- no failing test name found in the log; open the job");
    }
  }
  if (v.unrun.length) {
    out.push("", "#### Did not run (no hosted runner took the job)", "");
    for (const leg of v.unrun) out.push(`- ${leg.name}`);
    out.push(
      "",
      v.onlyUnrun && allowUnrun
        ? "These legs were neither passed nor failed. The gate accepts them because the repository variable `CI_ALLOW_UNRUN_LEGS` is `on`."
        : "These legs were neither passed nor failed. Re-run them with `gh run rerun <run id> --failed`.",
    );
  }
  return out.join("\n") + "\n";
}

/** `api(path)` returns parsed JSON, `api(path, { raw: true })` the body as text. */
export function ghApi(path, { raw = false } = {}) {
  const out = execFileSync("gh", ["api", path], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  return raw ? out : JSON.parse(out);
}

/** The jobs of a run with their state; failing test names too when `logs` is set. */
export function runLegs(api, repo, runId, { logs = false } = {}) {
  const jobs = [];
  for (let page = 1; ; page++) {
    const data = api(
      `repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100&page=${page}`,
    );
    jobs.push(...data.jobs);
    if (data.jobs.length < 100) break;
  }
  return jobs.map((job) => {
    let annotations = [];
    if (job.status === "completed" && !job.steps?.length) {
      try {
        annotations = api(`repos/${repo}/check-runs/${job.id}/annotations`);
      } catch {
        // Unknown reason: it stays "failed" or "cancelled", never "did not run".
      }
    }
    const leg = { name: job.name, state: classifyJob(job, annotations) };
    if (logs && (leg.state === "failed" || leg.state === "cancelled")) {
      leg.failedSteps = (job.steps ?? [])
        .filter((s) => s.conclusion === "failure")
        .map((s) => s.name);
      try {
        leg.tests = failingTests(
          api(`repos/${repo}/actions/jobs/${job.id}/logs`, { raw: true }),
        );
      } catch (e) {
        leg.logError = String(e.message ?? e).split("\n")[0];
      }
    }
    return leg;
  });
}

const scheduledRuns = (api, repo, file, query) =>
  api(
    `repos/${repo}/actions/workflows/${file}/runs?event=schedule&branch=main&${query}`,
  ).workflow_runs;

/** CI38: the green scheduled run that already covers `sha`, or null when the suite has to run. */
export function greenRunFor(api, repo, file, sha) {
  const [last] = scheduledRuns(api, repo, file, "status=success&per_page=1");
  return last && last.head_sha === sha ? last : null;
}

/** QA1: the last finished scheduled run of each nightly workflow, as printable lines. */
export function nightlyState(api, repo) {
  const lines = [];
  for (const { name, file } of NIGHTLY) {
    try {
      const [run] = scheduledRuns(
        api,
        repo,
        file,
        "status=completed&per_page=1",
      );
      if (!run) {
        lines.push(`${name}: no scheduled run found`);
        continue;
      }
      const legs = runLegs(api, repo, run.id);
      const v = verdict(legs);
      // A CI38 skip is a green run in which no suite ran: say so, not just "success".
      const skippedAll =
        run.conclusion === "success" &&
        !legs.some(
          (l) =>
            l.state === "passed" &&
            !SELF.test(l.name) &&
            !HARMLESS_SKIPS.test(l.name),
        );
      const state = skippedAll
        ? "success (suite skipped: main unchanged since a green run)"
        : run.conclusion === "success"
          ? "success"
          : `RED (${run.conclusion})`;
      lines.push(
        `${name}: ${state} ${run.created_at.slice(0, 10)} ${run.head_sha.slice(0, 8)} ${run.html_url}`,
      );
      if (run.conclusion !== "success") {
        for (const l of v.failed) lines.push(`    ${l.state}: ${l.name}`);
        for (const l of v.unrun) lines.push(`    did not run: ${l.name}`);
      }
    } catch (e) {
      lines.push(
        `${name}: state unknown (${String(e.message ?? e).split("\n")[0]})`,
      );
    }
  }
  return lines;
}

function output(env, name, value) {
  if (env.GITHUB_OUTPUT)
    fs.appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`);
  console.log(`${name}=${value}`);
}

function summary(env, text) {
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  console.log(text);
}

export function main(command, env = process.env, api = ghApi) {
  const repo = env.GITHUB_REPOSITORY ?? "b1tninja/continuous";
  if (command === "report") {
    const v = verdict(runLegs(api, repo, env.GITHUB_RUN_ID, { logs: true }));
    const allowUnrun = env.ALLOW_UNRUN_LEGS === "on";
    summary(env, formatSummary(v, { allowUnrun }));
    output(env, "only_unrun", v.onlyUnrun);
    if (v.onlyUnrun && allowUnrun)
      console.log(
        `::warning::${v.unrun.length} leg(s) did not run and are accepted (CI_ALLOW_UNRUN_LEGS=on): ${v.unrun.map((l) => l.name).join(", ")}`,
      );
  } else if (command === "moved") {
    const green = greenRunFor(api, repo, env.WORKFLOW_FILE, env.GITHUB_SHA);
    output(env, "skip", green !== null);
    summary(
      env,
      green
        ? `Suite skipped: main has not moved since the green scheduled run ${green.html_url} (${env.GITHUB_SHA}). A manual dispatch always runs.\n`
        : `main has no green scheduled run at ${env.GITHUB_SHA}: running the suite.\n`,
    );
  } else {
    console.error("usage: nightly.mjs report|moved");
    return 2;
  }
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv[2]);
}
