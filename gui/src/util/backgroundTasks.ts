import type { AgentView } from "core/agents/project";
import { isAgentStateTerminal, type AgentState } from "core/agents/types";
import type { CommandSummary } from "core/util/commandSummary";
import {
  loopWorkerItemId,
  subagentToolCallId,
} from "../components/BackgroundMode/agentsPanelModel";
import type { ShownStatus } from "../redux/sessions/sessionView";
import { FINISHED_LISTED_MS, stateLabel } from "./commandRows";
import type { WindowCommand } from "./commandsStore";

/**
 * One row of the background-tasks list: a command, a subagent, a Loop
 * worker, or a chat that is still going off screen. Pure, so the order and
 * the words can be tested without rendering.
 */

export type BackgroundTaskKind =
  "chat" | "subagent" | "loop-worker" | "command";

export interface BackgroundTask {
  key: string;
  kind: BackgroundTaskKind;
  name: string;
  state: string;
  running: boolean;
  needsYou: boolean;
  sessionId: string;
  chatTitle: string;
  startedAt?: number;
  endedAt?: number;
  canStop: boolean;
  canOpen: boolean;
  lastLine?: string;
  command?: CommandSummary;
  toolCallId?: string;
  itemId?: string;
}

export interface ChatTaskInput {
  sessionId: string;
  title: string;
  status: ShownStatus;
  canStop: boolean;
}

export interface AgentTaskInput {
  sessionId: string;
  chatTitle: string;
  agent: AgentView;
  live: boolean;
}

const KIND_LABEL: Record<BackgroundTaskKind, string> = {
  chat: "Chat",
  subagent: "Agent",
  "loop-worker": "Loop",
  command: "Command",
};

const AGENT_STATE: Record<AgentState, string> = {
  running: "Running",
  "waiting-approval": "Needs you",
  blocked: "Blocked",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  "over-budget": "Over budget",
};

const CHAT_STATE: Partial<Record<ShownStatus, string>> = {
  working: "Working",
  pausing: "Pausing",
  "needs-you": "Needs you",
  queued: "Queued",
  paused: "Paused",
};

const LIVE_CHAT: ReadonlySet<ShownStatus> = new Set([
  "working",
  "pausing",
  "needs-you",
  "queued",
  "paused",
]);

export function kindLabel(kind: BackgroundTaskKind): string {
  return KIND_LABEL[kind];
}

function agentState(agent: AgentView): string {
  if (agent.interrupted && agent.state === "stopped") return "Interrupted";
  return AGENT_STATE[agent.state];
}

function commandListed(row: CommandSummary, now: number): boolean {
  if (!row.background) return false;
  if (row.state === "running") return true;
  return now - (row.endedAt ?? row.startedAt) <= FINISHED_LISTED_MS;
}

/**
 * The rows of every live chat in this window: parked chats that are still
 * going, their agents and commands, and the shown chat's own agents and
 * commands. Housekeeping (compaction, indexing) stays on its own surface.
 */
export function backgroundTasks(input: {
  shownId: string;
  chats: readonly ChatTaskInput[];
  agents: readonly AgentTaskInput[];
  commands: readonly WindowCommand[];
  now: number;
}): BackgroundTask[] {
  const tasks: BackgroundTask[] = [];
  const titles = new Map(input.chats.map((c) => [c.sessionId, c.title]));

  for (const chat of input.chats) {
    if (chat.sessionId === input.shownId) continue;
    if (!LIVE_CHAT.has(chat.status)) continue;
    tasks.push({
      key: `chat:${chat.sessionId}`,
      kind: "chat",
      name: chat.title,
      state: CHAT_STATE[chat.status] ?? chat.status,
      running: true,
      needsYou: chat.status === "needs-you",
      sessionId: chat.sessionId,
      chatTitle: chat.title,
      canStop: chat.canStop,
      canOpen: true,
    });
  }

  for (const { sessionId, chatTitle, agent, live } of input.agents) {
    if (agent.kind === "main") continue;
    // Ended subagents stay in the history; this list is work that is still
    // going. Loop workers leave `loop.parallel` when they end.
    if (isAgentStateTerminal(agent.state)) continue;
    const toolCallId = subagentToolCallId(agent);
    const itemId = loopWorkerItemId(agent);
    tasks.push({
      key: `agent:${sessionId}:${agent.id}`,
      kind: agent.kind === "loop-worker" ? "loop-worker" : "subagent",
      name: agent.role,
      state: agentState(agent),
      running: true,
      needsYou: agent.needsYou || agent.state === "waiting-approval",
      sessionId,
      chatTitle,
      startedAt: agent.startedAt,
      endedAt: agent.endedAt,
      canStop: live,
      canOpen: true,
      toolCallId,
      itemId,
    });
  }

  for (const row of input.commands) {
    if (!commandListed(row, input.now)) continue;
    const chatTitle = titles.get(row.sessionId) ?? row.sessionId;
    const running = row.state === "running";
    tasks.push({
      key: `command:${row.sessionId}:${row.id}`,
      kind: "command",
      name: row.command,
      state: stateLabel(row),
      running,
      needsYou: false,
      sessionId: row.sessionId,
      chatTitle,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      canStop: running,
      canOpen: row.sessionId !== input.shownId,
      lastLine: row.lastLine,
      command: row,
    });
  }

  return orderTasks(tasks);
}

/** Needs you first, then running, then ended; newest end first among ended. */
export function orderTasks(tasks: readonly BackgroundTask[]): BackgroundTask[] {
  const rank = (t: BackgroundTask) => (t.needsYou ? 0 : t.running ? 1 : 2);
  return [...tasks].sort((a, b) => {
    const d = rank(a) - rank(b);
    if (d !== 0) return d;
    if (a.running) return (a.startedAt ?? 0) - (b.startedAt ?? 0);
    return (b.endedAt ?? b.startedAt ?? 0) - (a.endedAt ?? a.startedAt ?? 0);
  });
}

export function runningTaskCount(tasks: readonly BackgroundTask[]): number {
  return tasks.filter((t) => t.running).length;
}

export function taskSummary(tasks: readonly BackgroundTask[]): string {
  const running = runningTaskCount(tasks);
  if (running > 0) {
    return `${running} background task${running === 1 ? "" : "s"}`;
  }
  return `${tasks.length} background task${tasks.length === 1 ? "" : "s"} ended`;
}
