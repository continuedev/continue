import { spawn } from "child_process";

/*
 * The second way through a Windows process tree, for when `taskkill /T` fails:
 * the processes are listed and each is ended by its own id.
 */

export interface WindowsRow {
  pid: number;
  ppid: number;
  /** When it started (ms since 1970); 0 when Windows will not say */
  created: number;
}

/*
 * taskkill and Get-CimInstance both ask WMI, which answers "Call cancelled"
 * on a busy machine, so a second attempt through WMI fails with the first.
 * This reads the kernel's own snapshot instead. It prints one process a line:
 * pid, parent pid, start time.
 */
const LIST_SOURCE = `
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class CnProcessList {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Entry {
    public uint size, usage, pid; public IntPtr heap; public uint module, threads, ppid;
    public int priority; public uint flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string exe;
  }
  [DllImport("kernel32")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap, ref Entry e);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap, ref Entry e);
  [DllImport("kernel32")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32")] static extern bool GetProcessTimes(IntPtr p, out long created, out long exited, out long kernel, out long user);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr h);
  public static string List() {
    var sb = new StringBuilder();
    IntPtr snap = CreateToolhelp32Snapshot(2, 0);
    if (snap == new IntPtr(-1)) return "";
    var e = new Entry(); e.size = (uint)Marshal.SizeOf(typeof(Entry));
    for (bool ok = Process32FirstW(snap, ref e); ok; ok = Process32NextW(snap, ref e)) {
      long ms = 0, c, x, k, u;
      IntPtr p = OpenProcess(0x1000, false, e.pid);
      if (p != IntPtr.Zero) {
        if (GetProcessTimes(p, out c, out x, out k, out u)) ms = (c - 116444736000000000L) / 10000;
        CloseHandle(p);
      }
      sb.Append(e.pid).Append(' ').Append(e.ppid).Append(' ').Append(ms).Append('\\n');
    }
    CloseHandle(snap);
    return sb.ToString();
  }
}`;
// Lists once at once, and again for each line it is sent: compiling the type
// is most of a listing's cost, so one process serves every pass
const LIST_SCRIPT = `$ErrorActionPreference='Stop'; Add-Type -TypeDefinition @'\n${LIST_SOURCE}\n'@; do { [Console]::Out.Write([CnProcessList]::List() + 'end' + [char]10) } while ($null -ne [Console]::In.ReadLine())`;
/** Marks the listing among spawned commands (tests look for it). */
export const LIST_COMMAND = Buffer.from(LIST_SCRIPT, "utf16le").toString(
  "base64",
);

export interface ProcessLister {
  /** Undefined when the processes cannot be listed, or not in that time. */
  list(timeoutMs: number): Promise<WindowsRow[] | undefined>;
  close(): void;
}

export function openProcessLister(): ProcessLister {
  let out = "";
  let asked = false;
  let failed = false;
  let waiting: ((rows: WindowsRow[] | undefined) => void) | undefined;
  const settle = (rows: WindowsRow[] | undefined) => {
    const resolve = waiting;
    waiting = undefined;
    resolve?.(rows);
  };
  const ps = spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", LIST_COMMAND],
    { stdio: ["pipe", "pipe", "ignore"], windowsHide: true },
  );
  const fail = () => {
    failed = true;
    settle(undefined);
  };
  ps.on("error", fail);
  ps.on("close", fail);
  ps.stdin?.on("error", fail);
  ps.stdout?.on("error", fail);
  ps.stdout?.on("data", (data) => {
    out += data;
    const end = /(^|\n)end\r?\n/.exec(out);
    if (!end) return;
    const rows = out
      .slice(0, end.index)
      .split("\n")
      .map((line) => line.trim().split(/\s+/).map(Number))
      .filter((f) => f.length === 3 && f.every(Number.isFinite))
      .map(([pid, ppid, created]) => ({ pid, ppid, created }));
    out = out.slice(end.index + end[0].length);
    settle(rows.length > 0 ? rows : undefined);
  });
  return {
    list(timeoutMs) {
      if (failed) return Promise.resolve(undefined);
      // An answer that came too late belongs to no question
      out = "";
      if (asked) ps.stdin?.write("\n");
      asked = true;
      return new Promise((resolve) => {
        const timer = setTimeout(fail, timeoutMs);
        waiting = (rows) => {
          clearTimeout(timer);
          resolve(rows);
        };
      });
    },
    close() {
      failed = true;
      ps.stdin?.end();
      ps.kill();
    },
  };
}

/** The command's shell, as the CLI knows it without asking Windows. */
export interface TreeRoot {
  pid: number;
  /** The shell was started no earlier than this (ms since 1970) */
  startedAfter: number;
  /** When Stop was asked: the shell was running then, so it is older */
  stopAt: number;
  /** The shell was gone by this time, when the walk knows one */
  endedBy?: number;
}

/** One process: an id alone names whichever process holds it now. */
export interface Tracked {
  pid: number;
  created: number;
  /** When a listing first did not have it */
  goneAt?: number;
}

export type TrackedSet = Map<string, Tracked>;

const key = (pid: number, created: number) => `${pid}:${created}`;

/** Windows' clock for a process start is coarser than Date.now(). */
const CLOCK_SLACK_MS = 100;

/** The shell's own row, if this listing has it. */
function shellRow(rows: WindowsRow[], root: TreeRoot): WindowsRow | undefined {
  // A holder of the shell's id that started after Stop is another process
  return rows.find(
    (row) =>
      row.pid === root.pid &&
      row.created >= root.startedAfter - CLOCK_SLACK_MS &&
      row.created <= root.stopAt,
  );
}

/**
 * Adds to `tracked` the shell and what it started. Windows keeps the parent
 * id of a process whose parent has ended, and hands ids out again. So a
 * process counts as a child only if it started while a tracked process held
 * its parent id: not before that one started, and not after it was gone or a
 * later process took the id.
 *
 * Returns the ids that name a tracked parent but whose start time Windows
 * will not give: they cannot be told from an older process, so they are not
 * ended, and the stop cannot be confirmed while they are there.
 */
export function addDescendants(
  tracked: TrackedSet,
  rows: WindowsRow[],
  root: TreeRoot,
  now = Date.now(),
): number[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const shell = shellRow(rows, root);
  if (shell) tracked.set(key(shell.pid, shell.created), { ...shell });
  for (const one of tracked.values()) {
    if (byPid.get(one.pid)?.created !== one.created) one.goneAt ??= now;
  }
  /** The times in which a process naming `pid` as parent is the command's. */
  const spans = (pid: number): [number, number][] => {
    const holder = byPid.get(pid);
    const until = (goneBy: number) =>
      holder && holder.created > 0 ? Math.min(goneBy, holder.created) : goneBy;
    const found: [number, number][] = [];
    if (pid === root.pid && !shell) {
      const floor = root.startedAfter - CLOCK_SLACK_MS;
      found.push([floor, until(root.endedBy ?? now)]);
    }
    for (const one of tracked.values()) {
      if (one.pid !== pid) continue;
      found.push([
        one.created,
        one.goneAt === undefined ? Infinity : until(one.goneAt),
      ]);
    }
    return found;
  };
  const unsure = new Set<number>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of rows) {
      if (tracked.has(key(row.pid, row.created))) continue;
      const parent = spans(row.ppid);
      if (parent.length === 0) continue;
      if (row.created === 0) {
        unsure.add(row.pid);
        continue;
      }
      if (!parent.some(([from, to]) => row.created >= from && row.created < to))
        continue;
      tracked.set(key(row.pid, row.created), { ...row });
      grew = true;
    }
  }
  return [...unsure];
}

/**
 * Processes that started since the command did and whose parent is gone. A
 * taskkill that ended part of the tree can leave such a process without any
 * trace of whose it was, so these are named and not ended.
 */
export function orphansSince(
  rows: WindowsRow[],
  tracked: TrackedSet,
  root: TreeRoot,
): number[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  return rows
    .filter((row) => {
      if (row.created < root.startedAfter - CLOCK_SLACK_MS) return false;
      if (row.ppid === 0 || tracked.has(key(row.pid, row.created)))
        return false;
      const parent = byPid.get(row.ppid);
      return !parent || (parent.created > 0 && parent.created > row.created);
    })
    .map((row) => row.pid);
}

const kill = (pid: number) => {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // gone, or not ours to end: the next listing tells which
  }
};

export interface WalkOutcome {
  /** False when the processes could not be listed: only the shell was ended */
  listed: boolean;
  /** The command's processes seen running by the last listing */
  survivors: number[];
  /** Processes that may be the command's and were left alone */
  maybe: number[];
}

/**
 * Ends the shell and everything found under it, listing again until nothing
 * is left or `deadline` passes. The shell is ended first: what it started
 * still names it as parent afterwards, and the first listing takes seconds.
 * `partlyEnded` says that taskkill ended some of the tree before it failed,
 * so a process may have lost the parent that tied it to the command.
 */
export async function endWindowsTree(
  root: TreeRoot,
  endShell: () => void,
  deadline: number,
  partlyEnded: boolean,
): Promise<WalkOutcome> {
  const tracked: TrackedSet = new Map();
  let survivors: number[] = [];
  let maybe: number[] = [];
  endShell();
  // Ending a process takes a moment
  root = { ...root, endedBy: Date.now() + 2000 };
  const lister = openProcessLister();
  try {
    for (let first = true; ; first = false) {
      const rows = await lister.list(Math.max(1000, deadline - Date.now()));
      if (!rows) return { listed: false, survivors, maybe };
      const unsure = addDescendants(tracked, rows, root);
      if (first && partlyEnded) maybe = orphansSince(rows, tracked, root);
      const running = new Set(rows.map((r) => r.pid));
      maybe = [...new Set([...maybe, ...unsure])].filter((pid) =>
        running.has(pid),
      );
      const shell = shellRow(rows, root);
      const alive = rows.filter((r) => tracked.has(key(r.pid, r.created)));
      survivors = alive.map((r) => r.pid);
      if (survivors.length === 0) return { listed: true, survivors, maybe };
      // The shell is ended through its handle, never by its id
      alive.filter((r) => r !== shell).forEach((r) => kill(r.pid));
      if (Date.now() >= deadline) return { listed: true, survivors, maybe };
      // Ending a process takes a moment to show
      await new Promise((r) => setTimeout(r, 100));
    }
  } finally {
    lister.close();
  }
}
