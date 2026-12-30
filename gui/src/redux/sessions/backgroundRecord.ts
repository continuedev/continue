/**
 * What this window remembers of the chats that go on off screen, so that the
 * page that comes after a reload, a crash or a closed window can say which ones
 * ended with it (plans/design/session-runtime.md, section 4.5; `restore.ts`
 * reads it back).
 *
 * Each page keeps its own key in the webview's local storage,
 * `continuous.backgroundChats.v1:<page>`, as the drafts do. It is not part of
 * the state `store.ts` persists: that is one value for every window, and each
 * window writes the whole of it from its own memory, so one window would write
 * over what another remembers.
 *
 * Only what is needed to show a chat is kept, never a runtime, an aborter or run
 * control. The key is written when one of those facts changes, in the same tick,
 * and removed when nothing is left. A window that parks nothing writes nothing.
 */
import { shortChatTitle } from "core/util/attention";
import { v4 as uuidv4 } from "uuid";
import {
  currentWorkspaceDirs,
  workspaceKey,
} from "../../util/sessionWorkspace";
import type { RootState } from "../store";
import type { SessionRuntime } from "./runtime";
import { shownTitle } from "./sessionView";
import { deriveStatus, liveFlagsOf, waitOf } from "./status";

export const RECORD_KEY_PREFIX = "continuous.backgroundChats.v1:";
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
}

export interface StoppedChat extends BackgroundChat {
  /**
   * When this window took it over. A status core holds that is newer says the
   * chat was opened or finished somewhere since
   */
  checkedAt?: number;
}

export interface BackgroundRecord {
  v: 1;
  /** `workspaceKey` of the window */
  workspace: string;
  chats: StoppedChat[];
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

type RecordStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem" | "key" | "length"
>;

function defaultStorage(): RecordStorage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function isChat(value: unknown): value is StoppedChat {
  const chat = value as Partial<StoppedChat> | null;
  return (
    !!chat &&
    typeof chat === "object" &&
    typeof chat.id === "string" &&
    chat.id !== "" &&
    typeof chat.title === "string" &&
    typeof chat.since === "number" &&
    (chat.checkedAt === undefined || typeof chat.checkedAt === "number") &&
    DOINGS.includes(chat.doing as Doing)
  );
}

/** A stored value as a record; undefined for one that is not of this version */
export function parseRecord(raw: string | null): BackgroundRecord | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<BackgroundRecord> | null;
    if (
      value?.v !== 1 ||
      typeof value.workspace !== "string" ||
      !Array.isArray(value.chats)
    ) {
      return undefined;
    }
    return {
      v: 1,
      workspace: value.workspace,
      chats: value.chats.filter(isChat),
    };
  } catch {
    return undefined;
  }
}

/** Writes a record, or removes its key when no chat is left in it */
export function writeRecord(
  key: string,
  record: BackgroundRecord,
  storage: RecordStorage | undefined = defaultStorage(),
): void {
  try {
    if (record.chats.length === 0) storage?.removeItem(key);
    else storage?.setItem(key, JSON.stringify(record));
  } catch {
    // Storage full or refused: History still lists the chats
  }
}

function recordKeys(storage: RecordStorage, ownKey: string): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(RECORD_KEY_PREFIX) && key !== ownKey) keys.push(key);
  }
  return keys;
}

/**
 * The chats earlier pages of this workspace left, with the keys that hold them.
 * Values that cannot be read and chats that are too old go from storage, of any
 * workspace: the window that wrote them may never come back.
 */
export function readRecords(
  workspace: string,
  ownKey: string,
  now: number = Date.now(),
  storage: RecordStorage | undefined = defaultStorage(),
): { key: string; record: BackgroundRecord }[] {
  const found: { key: string; record: BackgroundRecord }[] = [];
  try {
    if (!storage) return [];
    for (const key of recordKeys(storage, ownKey)) {
      const record = parseRecord(storage.getItem(key));
      const chats = (record?.chats ?? []).filter(
        (chat) => now - chat.since < RECORD_MAX_AGE_MS,
      );
      if (!record || chats.length === 0) {
        storage.removeItem(key);
        continue;
      }
      if (record.workspace === workspace) {
        found.push({ key, record: { ...record, chats } });
      }
    }
  } catch {
    // As much as could be read
  }
  return found;
}

/** Takes chats out of the record an earlier page left */
export function forgetInRecord(
  key: string,
  ids: ReadonlySet<string>,
  storage: RecordStorage | undefined = defaultStorage(),
): void {
  try {
    const record = parseRecord(storage?.getItem(key) ?? null);
    if (!record) return;
    writeRecord(
      key,
      { ...record, chats: record.chats.filter((chat) => !ids.has(chat.id)) },
      storage,
    );
  } catch {
    // It is looked at again at the next start
  }
}

export interface RecorderStore {
  getState(): RootState;
  subscribe(listener: () => void): () => void;
}

export interface BackgroundRecorder {
  /** The key of this page's record */
  readonly key: string;
  /** This window's workspace, once the editor has said it */
  setWorkspace(workspace: string): void;
  dispose(): void;
}

/**
 * Keeps this page's record: the chats off screen that would end with the page,
 * and the ones an earlier page left that were not dealt with yet.
 */
export function startBackgroundRecorder(
  store: RecorderStore,
  {
    now = Date.now,
    storage = defaultStorage(),
  }: { now?: () => number; storage?: RecordStorage } = {},
): BackgroundRecorder {
  const key = `${RECORD_KEY_PREFIX}${uuidv4()}`;
  let workspace: string | undefined;
  let written = "";
  let last: [unknown, unknown, unknown] | undefined;
  /** By runtime, which is a new object whenever anything in it changes */
  let facts = new Map<string, { of: SessionRuntime; chat?: BackgroundChat }>();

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
    const chats: StoppedChat[] = [];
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
        };
      }
      next.set(id, { of: runtime, chat });
      if (!chat) continue;
      const noTab = tabs.closedLive?.includes(id);
      chats.push(noTab ? { ...chat, noTab } : chat);
    }
    facts = next;
    for (const chat of runtimes.stopped ?? []) {
      if (!next.has(chat.id)) chats.push(chat);
    }
    const record: BackgroundRecord = {
      v: 1,
      workspace: workspace ?? workspaceKey(currentWorkspaceDirs()),
      chats,
    };
    const text = chats.length > 0 ? JSON.stringify(record) : "";
    if (text === written) return;
    written = text;
    writeRecord(key, record, storage);
  }

  look();
  const unsubscribe = store.subscribe(() => look());
  return {
    key,
    setWorkspace: (value) => {
      workspace = value;
      look(true);
    },
    // What is written stays: the page is going away, and the next one reads it
    dispose: unsubscribe,
  };
}
