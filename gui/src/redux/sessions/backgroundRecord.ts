/**
 * What this window has core remember of the chats that go on off screen, so that
 * the page that comes after a reload, a crash, a kill or a closed window can say
 * which ones ended with it (plans/design/session-runtime.md, section 4.5;
 * `restore.ts` reads it back).
 *
 * It is a mark on the chat's entry in core's session list (`SessionBackground`),
 * the only place it is kept. The webview's local storage is not used: Chromium
 * holds its writes back for many seconds, and a killed editor loses them. Core
 * writes the list before it answers.
 *
 * Only what is needed to show a chat is kept, never a runtime, an aborter or run
 * control. The mark is written when one of those facts changes, in the same tick,
 * and removed when the chat has nothing under way any more, is shown, or was dealt
 * with. A window that parks nothing sets no mark. For a chat that is not saved yet
 * core writes the mark with its first save.
 */
import type { SessionBackground } from "core";
import { shortChatTitle } from "core/util/attention";
import type { IIdeMessenger } from "../../context/IdeMessenger";
import {
  currentWorkspaceDirs,
  workspaceKey,
} from "../../util/sessionWorkspace";
import type { RootState } from "../store";
import type { SessionRuntime } from "./runtime";
import { shownTitle } from "./sessionView";
import { deriveStatus, liveFlagsOf, waitOf } from "./status";

/** A chat whose last change is older than this is no longer offered */
export const RECORD_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** What a chat was doing, by what the person needs to know of it afterwards */
export const DOINGS = [
  "working",
  /** Its next request waited for one of the window's places or the server */
  "queued",
  "paused",
  "approval",
  "plan",
  /** A loop ran, or waited for the person */
  "loop",
  /** A message waited for the person's choice about compaction */
  "hold",
  /** Nothing ran, and the person's messages waited to be sent */
  "messages",
  /** Found at Resume: its last turn is not in its file */
  "unsaved",
] as const;
export type Doing = (typeof DOINGS)[number];

/** The ones Resume can carry on. The rest go on from the chat itself */
export const RESUMABLE: ReadonlySet<Doing> = new Set<Doing>([
  "working",
  "queued",
  "paused",
  "approval",
]);

export interface BackgroundChat {
  id: string;
  title: string;
  doing: Doing;
  /** When it began doing that */
  since: number;
  /** The person had closed its tab */
  noTab?: true;
  /** Messages were queued behind what it was doing */
  heldMessages?: true;
}

export interface StoppedChat extends BackgroundChat {
  /**
   * When this window took it over. A status core holds that is newer says the
   * chat was opened or finished somewhere since
   */
  checkedAt?: number;
}

/**
 * What a chat off screen is doing that would end with the page, or undefined
 * when a reload takes nothing from it.
 */
export function doingOf(rt: SessionRuntime): Doing | undefined {
  const status = deriveStatus(rt, liveFlagsOf(rt));
  if (
    status !== "working" &&
    status !== "needs-you" &&
    status !== "queued" &&
    status !== "paused"
  ) {
    return undefined;
  }
  if (rt.loop && rt.loop.status !== "stopped") return "loop";
  const wait = waitOf(rt)?.kind;
  if (wait === "approval" || wait === "plan" || wait === "hold") return wait;
  if (status === "working") return "working";
  if (rt.run?.waitingForSlotSince !== undefined) return "queued";
  // Paused in the middle of a turn, not after one
  if (rt.run?.resumeAs) return "paused";
  return rt.queuedMessages?.length ? "messages" : undefined;
}

/** The mark of a chat, for a window of this workspace */
export function markOf(
  { id: _id, ...chat }: StoppedChat,
  workspace: string,
): SessionBackground {
  return { workspace, ...chat };
}

/**
 * The chat a mark is of; undefined without one, for one that is too old, and for
 * one that a newer version wrote in words this one does not know.
 */
export function chatOf(
  entry: { sessionId: string; background?: SessionBackground },
  now: number = Date.now(),
): StoppedChat | undefined {
  if (!entry.background) return undefined;
  const { workspace: _workspace, doing, ...mark } = entry.background;
  if (!DOINGS.includes(doing as Doing)) return undefined;
  if (!(now - mark.since < RECORD_MAX_AGE_MS)) return undefined;
  return { id: entry.sessionId, ...mark, doing: doing as Doing };
}

/** Where the marks go: the one place that talks to core */
export interface MarkSink {
  set(id: string, mark: SessionBackground): void;
  /** Removes a mark that began at `upTo` or before. Newer work keeps its own */
  remove(id: string, upTo: number): void;
}

export function coreMarkSink(ideMessenger: IIdeMessenger): MarkSink {
  const send = (
    id: string,
    background: SessionBackground | null,
    backgroundUpTo?: number,
  ) =>
    void Promise.resolve(
      ideMessenger.request("history/setRunFields", {
        id,
        fields: { background },
        ...(backgroundUpTo !== undefined && { backgroundUpTo }),
      }),
    ).catch(() => {
      // The next change writes again, and History still lists the chat
    });
  return { set: send, remove: (id, upTo) => send(id, null, upTo) };
}

export interface RecorderStore {
  getState(): RootState;
  subscribe(listener: () => void): () => void;
}

export interface BackgroundRecorder {
  /** This window's workspace, once the editor has said it */
  setWorkspace(workspace: string): void;
  dispose(): void;
}

/**
 * Keeps the marks of the chats off screen that would end with the page, and takes
 * them off the chats an earlier page left once each was dealt with.
 */
export function startBackgroundRecorder(
  store: RecorderStore,
  sink: MarkSink,
  now: () => number = Date.now,
): BackgroundRecorder {
  let workspace: string | undefined;
  let last: [unknown, unknown, unknown] | undefined;
  let offered: StoppedChat[] = [];
  /** By runtime, which is a new object whenever anything in it changes */
  let facts = new Map<string, { of: SessionRuntime; chat?: BackgroundChat }>();
  /** The marks this page set, as text to compare */
  const marked = new Map<string, { since: number; text: string }>();

  function look(force = false): void {
    const { runtimes, tabs } = store.getState();
    const inputs: typeof last = [
      runtimes.parked,
      runtimes.stopped,
      tabs.closedLive,
    ];
    if (!force && last && inputs.every((value, i) => value === last![i])) {
      return;
    }
    last = inputs;
    const next: typeof facts = new Map();
    const chats = new Map<string, StoppedChat>();
    for (const [id, runtime] of Object.entries(runtimes.parked)) {
      const before = facts.get(id);
      let chat = before?.chat;
      if (before?.of !== runtime) {
        const doing = doingOf(runtime);
        chat = doing && {
          id,
          title: shortChatTitle(shownTitle(runtime)),
          doing,
          since: before?.chat?.doing === doing ? before.chat.since : now(),
          ...(doing !== "messages" &&
            runtime.queuedMessages?.length && { heldMessages: true }),
        };
      }
      next.set(id, { of: runtime, chat });
      if (!chat) continue;
      const noTab = tabs.closedLive?.includes(id);
      chats.set(id, noTab ? { ...chat, noTab } : chat);
    }
    facts = next;

    const stopped = runtimes.stopped ?? [];
    const dealtWith = offered.filter(
      ({ id }) => !stopped.some((chat) => chat.id === id),
    );
    offered = stopped;
    for (const { id, since } of dealtWith) {
      if (!chats.has(id)) sink.remove(id, since);
    }
    for (const [id, { since }] of marked) {
      if (chats.has(id)) continue;
      marked.delete(id);
      sink.remove(id, since);
    }
    for (const [id, chat] of chats) {
      const mark = markOf(
        chat,
        workspace ?? workspaceKey(currentWorkspaceDirs()),
      );
      const text = JSON.stringify(mark);
      if (marked.get(id)?.text === text) continue;
      marked.set(id, { since: chat.since, text });
      sink.set(id, mark);
    }
  }

  look();
  const unsubscribe = store.subscribe(() => look());
  return {
    setWorkspace: (value) => {
      workspace = value;
      look(true);
    },
    // The marks stay: the page is going away, and the next one reads them
    dispose: unsubscribe,
  };
}
