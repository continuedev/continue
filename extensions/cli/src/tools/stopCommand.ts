import { spawn, spawnSync, type ChildProcess } from "child_process";
import fs from "fs";

import { endWindowsTree } from "./windowsProcessTree.js";

/*
 * Ending a command the turn started, with everything it started.
 *
 * The command stays in the CLI's own process group and session: the terminal's
 * Ctrl+C reaches it and it can prompt on /dev/tty. Node can only give a child
 * a group of its own together with a new session, so at stop time the tree is
 * found by parent pid instead. Windows: taskkill /T /F walks the tree.
 */

/** How long the processes get after SIGTERM before SIGKILL. */
const KILL_GRACE_MS = 2000;
/** The longest a stop is waited for. */
const STOP_WAIT_MS = 5000;
/** The same, from when Windows has to list the tree because taskkill failed. */
const WALK_WAIT_MS = 10000;
const POLL_MS = 100;

/** Where the command's shell runs (core/util/commandExecutor.ts). */
export interface CommandPlace {
  kind: "local" | "wsl" | "container";
  executable: string;
}

export interface StopOutcome {
  /** True only when the processes are known to be gone */
  confirmed: boolean;
  /** Process ids still seen running */
  survivors: number[];
  /** The ended shell's id, when what it started could not be listed */
  orphanedFrom?: number;
  /** Running processes that may be the command's and were left alone */
  maybe?: number[];
}

const hasExited = (child: ChildProcess) =>
  child.exitCode !== null || child.signalCode !== null;

export interface ProcessRow {
  pid: number;
  ppid: number;
  dead: boolean;
  /** When it started: tells a reused pid from the process that had it */
  start?: string;
}

function procTable(): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const name of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${name}/stat`, "utf8");
      // "pid (name) state ppid ...": the name may itself hold ")" and spaces
      // The start time is field 22, the twentieth after the name
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const [state, ppid] = fields;
      rows.push({
        pid: Number(name),
        ppid: Number(ppid),
        dead: state === "Z",
        start: fields[19],
      });
    } catch {
      // ended while we were reading
    }
  }
  return rows;
}

/**
 * The rows of `ps -o pid= -o ppid= -o stat= -o lstart=`. Undefined when a line has no
 * parent column: a listing that cannot name parents finds no child, and must
 * not be read as "nothing is left running".
 */
export function parsePsRows(stdout: string): ProcessRow[] | undefined {
  const rows: ProcessRow[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    // lstart is a date with spaces in it, so it is last and takes the rest
    const [pid, ppid, stat, ...started] = line.trim().split(/\s+/);
    if (!/^\d+$/.test(pid ?? "") || !/^\d+$/.test(ppid ?? "")) return undefined;
    rows.push({
      pid: Number(pid),
      ppid: Number(ppid),
      dead: !!stat?.startsWith("Z"),
      ...(started.length > 0 && { start: started.join(" ") }),
    });
  }
  return rows.length > 0 ? rows : undefined;
}

/** Undefined when the processes cannot be listed. */
function processTable(): ProcessRow[] | undefined {
  try {
    if (process.platform === "linux") return procTable();
    // One -o for each column: BSD ps (macOS) reads everything after the first
    // "=" of "pid=,ppid=,stat=" as the header of the pid column and prints
    // the pid alone, so no child would ever be found
    const ps = spawnSync(
      "ps",
      ["-A", "-o", "pid=", "-o", "ppid=", "-o", "stat=", "-o", "lstart="],
      { encoding: "utf8", timeout: 2000 },
    );
    if (ps.status !== 0) return undefined;
    return parsePsRows(ps.stdout);
  } catch {
    return undefined;
  }
}

/**
 * Brings `tracked` (pid to start time) up to date with a listing: adds the
 * children of the processes in it and drops those that have gone. A pid whose
 * start time changed is another process now: it is dropped before anything is
 * looked for under it, so neither it nor its children are signalled.
 */
export function followTree(
  tracked: Map<number, string | undefined>,
  table: ProcessRow[],
): void {
  for (const row of table) {
    if (!tracked.has(row.pid)) continue;
    const start = tracked.get(row.pid);
    if (start === undefined) tracked.set(row.pid, row.start);
    else if (start !== row.start) tracked.delete(row.pid);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of table) {
      if (tracked.has(row.ppid) && !tracked.has(row.pid)) {
        tracked.set(row.pid, row.start);
        grew = true;
      }
    }
  }
  const live = new Set(table.filter((r) => !r.dead).map((r) => r.pid));
  for (const pid of tracked.keys()) if (!live.has(pid)) tracked.delete(pid);
}

/** False when the processes cannot be listed. */
function rescan(
  child: ChildProcess,
  tracked: Map<number, string | undefined>,
): boolean {
  const table = processTable();
  if (table) followTree(tracked, table);
  if (hasExited(child)) tracked.delete(child.pid!);
  return !!table;
}

function signalAll(pids: Iterable<number>, signal: NodeJS.Signals): void {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {
      // gone, or not ours to signal: the next scan tells which
    }
  }
}

function stopPosixTree(
  child: ChildProcess,
  closed: () => boolean,
): Promise<StopOutcome> {
  return new Promise((resolve) => {
    const tracked = new Map<number, string | undefined>(
      hasExited(child) ? [] : [[child.pid!, undefined]],
    );
    let listed = rescan(child, tracked);
    signalAll(tracked.keys(), "SIGTERM");
    // Without a list only the shell is known, and what it started is not
    if (!listed && !hasExited(child)) child.kill("SIGTERM");
    const started = Date.now();
    const poll = setInterval(() => {
      const waited = Date.now() - started;
      listed = rescan(child, tracked) && listed;
      if (waited >= KILL_GRACE_MS) signalAll(tracked.keys(), "SIGKILL");
      // Open output pipes mean something the tree walk lost still runs
      const gone = listed && tracked.size === 0 && hasExited(child) && closed();
      if (gone || waited >= STOP_WAIT_MS) {
        clearInterval(poll);
        resolve({ confirmed: gone, survivors: [...tracked.keys()] });
      }
    }, POLL_MS);
  });
}

function stopWindowsTree(
  child: ChildProcess,
  closed: () => boolean,
  startedAfter: number,
): Promise<StopOutcome> {
  return new Promise((resolve) => {
    const root = child.pid!;
    const stopAt = Date.now();
    const endShell = () => {
      if (!hasExited(child)) child.kill("SIGTERM");
    };
    // Set once the tree is known to be ended; the pipes then confirm it
    let ended = false;
    let walking = false;
    let settled = false;
    let survivors: number[] | undefined;
    let maybe: number[] = [];
    let killedSome = false;
    let timer: NodeJS.Timeout;
    const done = (confirmed: boolean, orphanedFrom?: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      const left = survivors ?? (hasExited(child) ? [] : [root]);
      resolve({
        confirmed,
        survivors: confirmed ? [] : left,
        ...(orphanedFrom !== undefined && { orphanedFrom }),
        ...(!confirmed && maybe.length > 0 && { maybe }),
      });
    };
    timer = setTimeout(() => {
      // A taskkill that hangs must not keep the shell alive
      endShell();
      done(false);
    }, STOP_WAIT_MS);
    // "close": nothing holds the output pipes any more
    const poll = setInterval(() => {
      if (ended && hasExited(child) && closed()) done(true);
    }, POLL_MS);
    const walk = async () => {
      if (walking) return;
      // Too late to look for the rest, but never too late to end the shell
      if (settled) return endShell();
      walking = true;
      clearTimeout(timer);
      timer = setTimeout(() => done(false), WALK_WAIT_MS);
      const outcome = await endWindowsTree(
        { pid: root, startedAfter, stopAt },
        endShell,
        Date.now() + WALK_WAIT_MS - 1000,
        killedSome,
      );
      survivors = outcome.survivors;
      maybe = outcome.maybe;
      // Without a list nobody can say the shell had started nothing
      if (!outcome.listed) done(false, root);
      else if (survivors.length > 0 || maybe.length > 0) done(false);
      else ended = true;
    };
    const killer = spawn("taskkill", ["/pid", String(root), "/T", "/F"], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    // It prints a line for each process it ended, and its errors elsewhere
    killer.stdout?.on("data", () => (killedSome = true));
    killer.stdout?.on("error", () => {});
    killer.on("error", () => void walk());
    killer.on("exit", (code) => {
      // A failure can leave part of the tree running, also when the shell is
      // gone: only a listing can say that nothing is left
      if (code === 0) ended = true;
      else void walk();
    });
  });
}

/**
 * Ends the command's processes and says whether they are known to be gone.
 * For WSL and a container only the client on this side can be signalled, so
 * their end is never confirmed. The caller must not pass a command whose
 * shell has already exited. `startedAfter` is a time (ms since 1970) the
 * command was not yet running at: Windows needs it to tell the command's
 * processes from older ones that carry a reused id.
 */
export async function stopCommandTree(
  child: ChildProcess,
  kind: CommandPlace["kind"] = "local",
  startedAfter = 0,
): Promise<StopOutcome> {
  if (!child.pid) return { confirmed: false, survivors: [] };
  let isClosed = false;
  child.once("close", () => (isClosed = true));
  const closed = () => isClosed;
  const outcome = await (process.platform === "win32"
    ? stopWindowsTree(child, closed, startedAfter)
    : stopPosixTree(child, closed));
  return kind === "local" ? outcome : { confirmed: false, survivors: [] };
}

/** What the model reads for a command that Stop kept from starting. */
export const NOT_RUN_STOPPED =
  "Not run: the person stopped the turn before this command started. Do not run it unless they ask for it.";

function howToEnd(place: CommandPlace, outcome: StopOutcome): string {
  const { survivors, orphanedFrom } = outcome;
  if (place.kind === "container") {
    const runtime = place.executable;
    return `Its container may still be running. Ask the person to find it with \`${runtime} ps\` on the host and end it with \`${runtime} kill <id>\`.`;
  }
  if (place.kind === "wsl") {
    return "Its processes in WSL may still be running. Find them with `ps -ef` and end them with `kill <pid>`.";
  }
  if (orphanedFrom !== undefined) {
    return `Its shell (pid ${orphanedFrom}) was ended, but what it had started could not be listed and may still run. Those processes still name ${orphanedFrom} as their parent: find them with \`Get-CimInstance Win32_Process -Filter "ParentProcessId=${orphanedFrom}"\` (if that fails, look through \`Get-Process\`) and end each with \`Stop-Process -Id <pid>\`.`;
  }
  const [list, end] =
    process.platform === "win32"
      ? ["Get-Process", "Stop-Process -Id <pid>"]
      : ["ps -ef", "kill -9 <pid>"];
  const seen = survivors.length
    ? ` Still seen running: ${survivors.join(", ")}.`
    : "";
  const unsure = outcome.maybe?.length
    ? ` These started while the command ran and have no parent left, so they may be its and were left alone: ${outcome.maybe.join(", ")}.`
    : "";
  return `Find what is left with \`${list}\` and end it with \`${end}\`.${seen}${unsure}`;
}

/** What the model reads for a command Stop was asked to end. */
export function stoppedResult(
  outputSoFar: string,
  outcome: StopOutcome,
  place: CommandPlace,
): string {
  const head = outcome.confirmed
    ? "Stopped by the person before the command finished. It did not complete; do not run it again unless they ask for it."
    : `The person asked to stop this command, but it could not be confirmed that it ended: it may still be running and changing files. Do not start it again. Before going on, check: ${howToEnd(place, outcome)}`;
  const body = outputSoFar.replace(/^\n/, "");
  return body
    ? `${head}\nOutput so far:\n${body}`
    : `${head}\nIt had printed nothing.`;
}
