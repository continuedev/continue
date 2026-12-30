/**
 * The chats that went on off screen when an earlier page of this window ended
 * (plans/design/session-runtime.md, section 4.5): which ones to tell the person
 * about, and Resume for one of them. Nothing here starts work by itself.
 *
 * A reload, a crash and a closed window look the same from here: a page that is
 * gone left a record (`backgroundRecord.ts`), and they are treated alike. A
 * record is not believed alone. Core says what became of each chat meanwhile,
 * and whether another window or terminal agent has it open.
 */
import type { ChatHistoryItem } from "core";
import { copyOf } from "core/util";
import type { SessionLookup } from "core/util/history";
import { shortChatTitle } from "core/util/attention";
import { NEW_SESSION_TITLE } from "core/util/constants";
import type { IIdeMessenger } from "../../context/IdeMessenger";
import { findResumableTurn } from "../../util/resumeTurn";
import { workspaceKey } from "../../util/sessionWorkspace";
import { addTab } from "../slices/tabsSlice";
import type { RootState } from "../store";
import { resumeTurn } from "../thunks/resumeTurn";
import {
  getSession,
  isMissingSession,
  refreshSessionMetadata,
  selectChatModelForProfile,
  workspaceDirsOf,
} from "../thunks/session";
import { findAllCurToolCalls } from "../util";
import {
  forgetInRecord,
  isDealtWith,
  readRecords,
  type BackgroundRecorder,
  type StoppedChat,
} from "./backgroundRecord";
import {
  dropStoppedChats,
  parkSavedSession,
  runtimeFromSession,
  setStoppedChats,
} from "./runtimesSlice";
import { windowFieldsOf } from "./runtime";
import { selectRuntime, withSession } from "./scope";
import type { AppThunk } from "./thunkType";

const NONE: StoppedChat[] = [];
export const selectStoppedChats = (state: RootState): StoppedChat[] =>
  state.runtimes.stopped ?? NONE;

async function lookUp(
  ideMessenger: IIdeMessenger,
  ids: string[],
): Promise<Map<string, SessionLookup>> {
  const reply = await ideMessenger.request("history/lookup", { ids });
  if (reply.status !== "success") throw new Error(reply.error);
  return new Map(reply.content.map((found) => [found.entry.sessionId, found]));
}

/** Whether the chat is still as the record says, by what core holds of it */
function stillStopped(
  state: RootState,
  chat: StoppedChat,
  found: SessionLookup | undefined,
): found is SessionLookup {
  if (!found || found.entry.archived) return false;
  if (state.ui.archivedSessions?.[chat.id] !== undefined) return false;
  if (selectRuntime(state, chat.id)) return false;
  const { status, statusAt = 0 } = found.entry;
  const ended =
    status === "done" || status === "failed" || status === "stopped";
  return !(ended && statusAt > (chat.checkedAt ?? chat.since));
}

/** What opening the chat would show: these ended, and the others still wait */
const ENDED = new Set<StoppedChat["doing"]>([
  "working",
  "queued",
  "paused",
  "messages",
  "unsaved",
]);

function hasEnded(
  { id, doing }: StoppedChat,
  found: Map<string, SessionLookup>,
): boolean {
  if (doing !== "loop") return ENDED.has(doing);
  // A loop that waited for the person still does; one that ran is stopped
  const status = found.get(id)?.entry.status;
  return !!status && status !== "needs-you";
}

/**
 * History and the tabs then say Stopped. A chat whose first turn was cut off can
 * have no status yet: it was not saved when the turn began.
 */
async function writeStopped(
  ideMessenger: IIdeMessenger,
  chats: StoppedChat[],
  found: Map<string, SessionLookup>,
): Promise<void> {
  await Promise.all(
    chats
      .filter((chat) => hasEnded(chat, found) && chat.checkedAt)
      .map((chat) =>
        ideMessenger
          .request("history/setRunFields", {
            id: chat.id,
            fields: { status: "stopped", statusAt: chat.checkedAt },
            ...(found.get(chat.id)?.entry.status && { onlyLeftOver: true }),
          })
          .catch(() => {
            // History says "Was working" until the chat is opened
          }),
      ),
  );
}

export interface AdoptResult {
  /** Chats another process still has open; asked about again later */
  heldElsewhere: string[];
}

/**
 * Takes over what earlier pages of this workspace left. `only`: just these
 * chats, the ones that were open elsewhere the first time. The extension host
 * that ended with the last page can still be on its way out then, and one of
 * another window of this folder may be running them.
 *
 * Rejects when core does not answer; everything is then left as it was.
 */
export const adoptStoppedChats =
  (
    recorder: BackgroundRecorder,
    only?: ReadonlySet<string>,
    now: () => number = Date.now,
  ): AppThunk<Promise<AdoptResult>> =>
  async (dispatch, getState, { ideMessenger }) => {
    const workspace = workspaceKey(await workspaceDirsOf(ideMessenger));
    recorder.setWorkspace(workspace);
    const records = readRecords(workspace, recorder.key, now()).map(
      ({ key, record }) => ({
        key,
        chats: record.chats.filter((chat) => !only || only.has(chat.id)),
      }),
    );
    // The newest word on a chat that two pages left
    const left = new Map<string, StoppedChat>();
    for (const chat of records.flatMap((r) => r.chats)) {
      const known = left.get(chat.id);
      if (!known || known.since < chat.since) left.set(chat.id, chat);
    }
    if (left.size === 0) return { heldElsewhere: [] };

    const found = await lookUp(ideMessenger, [...left.keys()]);
    const state = getState();
    const held = new Set<string>();
    const adopted: StoppedChat[] = [];
    for (const chat of left.values()) {
      const there = found.get(chat.id);
      if (!stillStopped(state, chat, there)) continue;
      if (there.openElsewhere) {
        held.add(chat.id);
        continue;
      }
      const { title } = there.entry;
      adopted.push({
        ...chat,
        checkedAt: now(),
        ...(title &&
          title !== NEW_SESSION_TITLE && { title: shortChatTitle(title) }),
      });
    }

    if (adopted.length > 0) {
      const ids = new Set(adopted.map((chat) => chat.id));
      // This page's record holds them from here, before the old one lets go
      dispatch(
        setStoppedChats([
          ...selectStoppedChats(state).filter((chat) => !ids.has(chat.id)),
          ...adopted.sort((a, b) => b.since - a.since),
        ]),
      );
    }
    // One that core does not list can be a first turn that is not saved yet, in
    // another window that runs it: its record stays, until it is too old
    const settled = (id: string) => found.has(id) && !held.has(id);
    for (const { key, chats } of records) {
      forgetInRecord(key, new Set(chats.map((c) => c.id).filter(settled)));
    }
    if (adopted.length > 0) {
      dispatch(giveTabs(adopted));
      await writeStopped(ideMessenger, adopted, found);
      void dispatch(refreshSessionMetadata({}));
    }
    return { heldElsewhere: [...held] };
  };

/** With the tabs setting on, each has its tab, as it had before */
const giveTabs =
  (chats: StoppedChat[]): AppThunk =>
  (dispatch, getState) => {
    if (!getState().config.config.ui?.showSessionTabs) return;
    for (const { id, title, noTab } of chats) {
      if (noTab || getState().tabs.tabs.some((t) => t.sessionId === id)) {
        continue;
      }
      dispatch(
        addTab({ id: `stopped-${id}`, title, isActive: false, sessionId: id }),
      );
    }
  };

/**
 * Drops the chats that were deleted, archived or finished somewhere since they
 * were taken over, or dealt with in another window. One that is only open
 * elsewhere stays: that window may let go of it untouched, and until then Resume
 * refuses.
 */
export const checkStoppedChats =
  (): AppThunk<Promise<void>> =>
  async (dispatch, getState, { ideMessenger }) => {
    const chats = selectStoppedChats(getState());
    if (chats.length === 0) return;
    let found: Map<string, SessionLookup>;
    try {
      found = await lookUp(
        ideMessenger,
        chats.map((chat) => chat.id),
      );
    } catch {
      return;
    }
    const gone = chats.filter(
      (chat) =>
        isDealtWith(chat) ||
        !stillStopped(getState(), chat, found.get(chat.id)),
    );
    if (gone.length > 0) dispatch(dropStoppedChats(gone.map((c) => c.id)));
  };

export type ResumeOutcome =
  /** It goes on in the background */
  | "resumed"
  /** It is back, and a tool call in it waits for the person */
  | "waiting"
  /** Another window or terminal agent has it open */
  | "open-elsewhere"
  /** Deleted, archived or finished meanwhile */
  | "gone"
  /** The turn that was cut off is not in its file. It stays, with Open alone */
  | "unsaved"
  /** A loop in it is under way. It stays, with Open alone */
  | "loop"
  /** Its file could not be read */
  | "unreadable"
  /** A Resume for it is under way, or it is alive here already */
  | "ignored";

const resuming = new Set<string>();

/**
 * Whether the last turn in the file is the one the page ended. One that ends as
 * stopped or failed is an earlier turn: the chat was at work on a later one.
 */
function holdsCutOffTurn(history: ChatHistoryItem[]): boolean {
  const end = history.at(-1)?.interrupted;
  return end !== "stopped" && end !== "failed" && !!findResumableTurn(history);
}

/** Its file says something else than the record did: the list says that */
const relabel =
  (id: string, doing: "unsaved" | "loop"): AppThunk<StoppedChat[]> =>
  (dispatch, getState) => {
    const all = selectStoppedChats(getState()).map((chat) =>
      chat.id === id ? { ...chat, doing } : chat,
    );
    dispatch(setStoppedChats(all));
    return all.filter((chat) => chat.id === id);
  };

/**
 * Resume for one chat, without touching the one on screen: it is read from its
 * file, parked, and its turn goes on through `resumeTurn`, as the button under
 * the turn does. From there it is a background chat like any other.
 */
export const resumeStoppedChat =
  (id: string): AppThunk<Promise<ResumeOutcome>> =>
  async (dispatch, getState, { ideMessenger }) => {
    const chat = selectStoppedChats(getState()).find((c) => c.id === id);
    if (!chat || resuming.has(id)) return "ignored";
    resuming.add(id);
    try {
      // Opened before it is asked about, so that of two windows that resume the
      // same chat at once at least one sees the other
      await ideMessenger.request("history/open", { id });
      const found = (await lookUp(ideMessenger, [id])).get(id);
      if (selectRuntime(getState(), id)) return "ignored";
      if (!stillStopped(getState(), chat, found)) {
        dispatch(dropStoppedChats([id]));
        return "gone";
      }
      if (found.openElsewhere) return "open-elsewhere";
      const load = await getSession(ideMessenger, id);
      if (selectRuntime(getState(), id)) return "ignored";
      if (isMissingSession(load)) {
        dispatch(dropStoppedChats([id]));
        return "gone";
      }

      // As it will be once it is loaded (a copy: loading marks the calls cut off)
      const runtime = runtimeFromSession(
        windowFieldsOf(getState().session),
        copyOf(load),
        id,
      );
      const waits = findAllCurToolCalls(runtime.history).some(
        (call) => call.status === "generated",
      );
      // A loop would take its next step by itself once it is alive
      if (runtime.loop && runtime.loop.status !== "stopped") {
        dispatch(relabel(id, "loop"));
        return "loop";
      }
      // With the session log off a turn is not saved while it runs
      if (!waits && !holdsCutOffTurn(runtime.history)) {
        const unsaved = dispatch(relabel(id, "unsaved"));
        await writeStopped(ideMessenger, unsaved, new Map([[id, found]]));
        return "unsaved";
      }
      dispatch(parkSavedSession({ load, at: Date.now() }));
      if (load.chatModelTitle) {
        const title = load.chatModelTitle;
        await dispatch(
          withSession(id, (d) => d(selectChatModelForProfile(title))),
        );
      }
      if (waits) return "waiting";
      void dispatch(withSession(id, (d) => d(resumeTurn())));
      return "resumed";
    } catch (error) {
      console.error(`Chat ${id} was not resumed`, error);
      return "unreadable";
    } finally {
      resuming.delete(id);
      if (!selectRuntime(getState(), id)) {
        void Promise.resolve(
          ideMessenger.request("history/close", { id }),
        ).catch(() => {
          // the lease ages out by itself
        });
      }
    }
  };
