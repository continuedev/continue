/**
 * `continuous secrets scan --history` (ROADMAP X15): which stores to scan and
 * what to tell the person afterwards. Node only. Everything is READ-ONLY: a
 * file under `~/.claude/projects` is opened for reading and never written.
 * Output carries counts, rule ids, paths and fingerprints, never a value.
 */
import path from "node:path";

import { checkSharing, type SharingCheck } from "../privateFiles";

import { countByRule } from "./scan";
import type { ScanReport } from "./scanFiles";

export const HISTORY_MAX_BYTES = 64 * 1024 * 1024;

/** Our own stores under the global folder, and (opt in) Claude Code transcripts. */
export function historyRoots(opts: {
  globalDir: string;
  includeClaudeCode?: boolean;
  home?: string;
}): string[] {
  const roots = ["sessions", "dev_data", "logs"].map((d) =>
    path.join(opts.globalDir, d),
  );
  if (opts.includeClaudeCode && opts.home) {
    roots.push(path.join(opts.home, ".claude", "projects"));
  }
  return roots;
}

/** Files other accounts can reach: by mode bits (POSIX) or by ACL (Windows). */
export function looseFiles(files: readonly string[]): SharingCheck {
  return checkSharing(files);
}

/** Says that some files were not checked, and how to look at them by hand. */
export function uncheckedFilesLine(
  unchecked: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string {
  const folders = [...new Set(unchecked.map((f) => path.dirname(f)))];
  const more = folders.length > 5 ? ", ..." : "";
  const shown = folders.slice(0, 5);
  const head = `${unchecked.length} file(s) in ${folders.length} folder(s) could not be checked for access by other accounts`;
  return platform === "win32"
    ? `${head} (reading the access list failed or timed out). Look at them yourself: ${shown.map((d) => `icacls "${path.join(d, "*")}"`).join(", ")}${more}`
    : `${head} (their permissions could not be read). Look at them yourself: ${shown.map((d) => `ls -l "${d}"`).join(", ")}${more}`;
}

/** What to do about a loosely shared file, for the platform's own tool. */
export function looseFilesLine(
  loose: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string {
  const names = `${loose.slice(0, 5).join(", ")}${loose.length > 5 ? ", ..." : ""}`;
  return platform === "win32"
    ? `${loose.length} file(s) open to other accounts on this machine (for each, run: icacls "<file>" /inheritance:r /grant:r "<your account>:F"; if icacls "<file>" still lists another account, also run: icacls "<file>" /remove:g "<that account>"): ${names}`
    : `${loose.length} file(s) readable by group or others (chmod 600 them): ${names}`;
}

export const ROTATION_GUIDANCE = [
  "A finding means a credential was written to a file on this disk. Treat it as exposed to anything that can read that file (other local users, backups, sync clients, a support bundle).",
  "Rotate it at the issuer, then delete or clean the file: `continuous clean --older-than 0.001d --yes` removes our own stores; a Claude Code transcript is Claude Code's file, so delete it with that tool's own cleanup (`cleanupPeriodDays`) or by hand.",
  "Fingerprints are salted per run unless you pass --salt: use the same --salt to compare two runs. Rule ids name the kind of credential; no value is printed anywhere.",
];

export function formatHistorySummary(
  report: ScanReport,
  sharing: SharingCheck,
): string[] {
  const out: string[] = [];
  const counts = countByRule(report.findings as never);
  const rules = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([id, n]) => `${id}=${n}`);
  out.push(
    `History: ${report.findings.length} finding(s) in ${report.filesScanned} file(s)${rules.length ? ` (${rules.join(", ")})` : ""}.`,
  );
  if (sharing.loose.length) out.push(looseFilesLine(sharing.loose));
  if (sharing.unchecked.length) {
    out.push(uncheckedFilesLine(sharing.unchecked));
  }
  if (report.findings.length) out.push(...ROTATION_GUIDANCE);
  return out;
}
