# MS1: a runtime per session in the webview

Status: pull requests 0 to 11 are built, 12 in part (section 0.2, 2026-12-30). Written 2026-12-20 for phase MS1 (rows MS1a, MS1b, MS1c) of `plans/multi-session.md`.

**Which code was read.** The main checkout at `D:\code\continuous` is on `203c9dc897` (2.70.0). `origin/main` is `c97a1cf2e7` (2.72.0), and 2.72.0 adds `streamActivity`, `retryNotice`, `approvalAttention` and `compactionStatus`, which the brief names. Every `file:line` below is from `origin/main` (2.72.0), read from a `git archive` copy outside the repository. Files 2.72.0 did not change (`store.ts`, `session.ts`, `sessionDelta.ts`, `cancelStream.ts`, `callToolById.ts`, `streamThunkWrapper.tsx`, `streamResponseAfterToolCall.ts`, `interruptConfirm.ts`, `ParallelListeners.tsx`, `registry.ts`, `loopWorkers.ts`) have the same line numbers on both. Statements marked **(inferred)** were reasoned out, not read in the code.

## 0. Summary

- **Recommendation: B, with the hidden runtimes held in the store.** `state.session` stays the session the chat shows, so the 513 reads in product code and the 531 reads in tests stay as they are. Sessions that are not shown live in a new store key, `parkedSessions: Record<id, SessionRuntime>`. They are driven by the same `sessionSlice.reducer` and are never persisted.
- **Every thunk runs under a session scope taken when it starts.** Plain `session/*` actions dispatched in a scope carry `meta.sessionId`. A small root reducer wrapper sends a stamped action to `state.session` when that id is shown, to `parkedSessions[id]` when it is parked, and drops it when the session is closed. `getState()` inside the scope returns the root state with that runtime in the `session` slot. A middleware gives a thunk dispatched from the UI the scope of the session shown at dispatch time.
- **A switch is one reducer, `switchSession`.** It parks the runtime on screen and puts the target in its place in one synchronous step. It neither aborts nor saves. `newSession` keeps its current meaning: it replaces the conversation in place and stops it, which is what `onSwitch: stop`, compaction and Edit use.
- **The rewrite is small where it is risky and new where it is large.** About ten files change behaviour, five UI-hosted drivers are made headless, and the rest is new modules. The work splits into 13 pull requests, each of which leaves one session working.

## 0.1 Corrections from the build (2026-12-20)

Pull requests 0, 1 and 2 are built on branches. Building them showed two statements in this note to be wrong. The code on those branches is right; where this note disagrees with the points below, follow these.

- **`sessionWorkspaceDirectory` is a field of the session, not of the window.** Sections 1.3, 1.7 and the `SESSION_FIELD_SCOPE` listing in 3.1 call it a window field. `newSession` sets it from the loaded session's own folder, and start-up uses it beside `id` to tell whether the stored session belongs to this window. Left as a window field it would keep showing the previous session's folder after a switch. The window has 6 fields and the session 50.
- **The environment freeze stays one value in the webview.** The row for it in 1.4 proposes a `Set<string>` and marks its reasoning as inferred. Core freezes one terminal shell per process (`setSessionTerminalShell`, `core/util/environmentSession.ts`), so a session that sends after another was asked about must ask core again. With a set, switching A, B, A would leave B's shell in force for A. The real fix is for core to key the freeze by session id and for the request to carry that id; only then can the webview state become per session. That is a later pull request, not part of 2.
- **Call sites pull request 2 left on today's behaviour**, for pull request 3 and later to pass a session id to: `abortLoopWorkers` in `newSession` (`sessionSlice.ts`) and in Loop's Stop and "Stop now" (`loop.ts`); `runLoopItemSubagent` in `advanceLoop` (`loop.ts`); `isLoopWorkerLive` and `stopLoopWorker` in `AgentsList.tsx` and `LoopItemList.tsx`. Closing a runtime must call `forgetSessionDelta(id)`.
- **Pull request 1 did not build an empty runtime.** `switchSession`'s "or new" case in pull request 3 needs one.

## 0.2 What is built and what is not (2026-12-29)

Updated 2026-12-30. Pull requests 0 to 9, 11 and most of 12 are on main (released in 2.82.0). 10 is on the branch `wf12/reload-restore`. The sections below are the design as written; where the code differs, the code is right, as listed here.

**Built, and different from the design**

- **The setting (7)** is `ui.sessionsOnSwitch`, not `sessions.onSwitch`. Its default is `stop`.
- **Evicted sessions** are saved, then closed. One that cannot be saved stays open. A session with queued messages, a compaction under way or an open edit does not count as idle.
- **The notice of a hidden session (12)** goes through `attention/notify`, not `showToast`: VS Code does not return a toast's button to the webview. `useApprovalAttention` is mounted once per live session instead of becoming `useApprovalAttentionAll`.
- **The request cap (9)** is `redux/sessions/slots.ts`:
  - A request that goes on after its session is left still counts, now as a background one. The cap is therefore on starting background requests: a person who leaves several chats while they are being answered can have more than 3 in flight until those replies end. No new background request starts until fewer than two are running.
  - **The session on screen never waits, on a one-slot local server either.** This replaces the exception in question 1. A subagent holds its server slot for its whole run, also while it waits for an approval, so a shown session that waited could be held up by its own subagent or by a hidden chat's approval. It takes a server slot beyond the limit instead. Others wait for it, and the server queues what it cannot serve. The cost is that a one-slot server may drop the background conversation from its cache.
  - A background request waits for the server's slot first and for one of the window's second. It does not wait for the server while its own subagents or Loop workers are live.
  - With one live session the server is not asked for its slot count and nothing is awaited. When a second session appears, a request already in flight is counted from then on.
  - A pause asked for while a request waits holds the session before that request, and gives up its place.
  - Subagents, Loop workers, compaction and titles do not count against the 3. Each editor window has its own 3.

- **Archiving** a session that works, waits or is paused stops it, after a question, whatever the setting is: its tab goes and its History row is folded away, so nobody would see it go on (`components/sessions/useStopBeforeArchive.tsx`).
- **The background compaction summary** runs under the scope of the session it is made for. Leaving that session aborts it and clears `preparedCompaction`, so the next idle there makes it again.

- **Reload recovery (10)** is `redux/sessions/backgroundRecord.ts` (what is remembered), `redux/sessions/restore.ts` (what is made of it), `hooks/useStoppedChats.ts` and `components/sessions/StoppedChatsNotice.tsx`:
  - **What is remembered is a mark in core's session list, and nothing in the webview.** There is no `runtimes.index` in the persisted store. The entry of a chat in `sessions.json` has `background` (`SessionBackground`: workspace, title, what it was doing, since when) while the chat has something under way off screen. The recorder sends it with `history/setRunFields` when a fact in it changes, and core writes the list before it answers. With `stop` nothing is parked, so no mark is written.
  - **Why not localStorage.** The first build kept a record per page there. In a trial VS Code was killed, once right after the last change and once 40 seconds after it, and both times the record was not on disk: Chromium holds those writes back. Nothing is left there now, so there are no two sources to weigh.
  - **The mark is in the list entry only,** not in the session's file or log: it is about a window, not the conversation. An older build changes entries in place, so it keeps the field and does not read it. When `sessions.json` is damaged and rebuilt from the files, the marks are lost.
  - **Who removes a mark:** the window that set it, when the chat has nothing under way any more, is shown or is closed; any window, when the person resumes, opens or dismisses the chat; an archive and the trash; and the first status a chat on screen writes, so that a chat that was opened from History and works on screen is not taken for a background chat after a crash.
  - **A mark is not believed alone.** The new request `history/lookup` gives the list entries with a mark of this workspace, or the ones named, and whether another process has each one open. One that is archived, or has a newer status that says it ended, is dropped. The window that takes a chat over writes `stopped` and `checkedAt` in the mark in one write, so that its own `stopped` is not read as an end.
  - **A chat that another process has open** at the start is not shown. It is asked about again after 2, 5, 15 and 60 seconds and with each new session list, because the extension host of the page that ended can still be going away. Resume opens the lease first and asks then, so two windows that resume one chat at once cannot both go on.
  - **A call that waited for approval was not cancelled.** It is saved as waiting, and a load leaves it so. Resume therefore brings it back to be approved, and asks the model for nothing. When the page ended before that save, the call is loaded as cancelled and Resume asks the model, which is told so.
  - **The countdown of such a call is dropped when the session is read** (`getSession`). It had run out while the window was closed, and one that lets the call run would have run it as soon as the chat was opened.
  - A loop, a plan, a held message and queued messages without a turn offer Open alone.
  - **Open elsewhere means held open, not read.** `history/load` no longer marks a session as open: a starting window reads the session id every window shares before it knows the folder, and that alone made the chat look open for two hours. `history/lookup` and the correction of a leftover status also ignore what a process merely read when it has an open set of its own.
  - **A chat the person dealt with stays dealt with in every window,** because there is one mark. Another window drops the chat with its next session list. A removal says how new the mark is that it knows (`backgroundUpTo`), so dismissing an old list does not take the mark of newer work in the same chat.
  - **A chat that is not saved yet** has no list entry. Core keeps its status and its mark in memory and writes them with its first save.
  - **A killed process does not count as having a chat open.** Its lease file stays, and core asks the system whether the process id is alive. Another program can have that id by then, so for this question a lease from before the last boot, or one with an open set and no heartbeat for 30 minutes, counts as gone. A cleanup, a delete and the trash do not go by that. A computer that slept can make a live window's lease look as old until its next heartbeat, at most 10 minutes later.
  - **With the session log off** a turn is not saved while it runs. Resume finds no turn that was cut off in the file, says so, and leaves Open. Saving the chat once when it is parked was not done: Resume would go on from that old point and could run tools again that ran after it.
  - A reload, a crash, a kill and a closed window are not told apart: each is a page that left marks. A kill loses at most the change under way.
  - A mark is no longer offered 14 days after the chat last changed what it was doing.

**Not built**

- **From 10:** a message held for the choice about compaction is lost with the page, on screen or not. It is only in memory.
- **The rest of 12:** the Sessions group in the agents panel, live sessions listed first in History, and `keep` as the default. The flip is `SESSION_SWITCH_DEFAULT` in `core/util/sessionSwitch.ts`, with the docs table, the release note and the tests of the default.
- **Question 7, one writer per checkout.** Two sessions can edit the same files. The setting says so.
- **The scope middleware** of section 3.3. Entry points are scoped one by one, because scoping every thunk would change what late actions do under `stop`.

## 1. Inventory: everything that assumes one active session

Counts are from Grep on `gui/src` with the pattern `\bgetState\(\)\.session\b|\bstate\.session\b|\b(s|store)\.session\b`.

- Product code: **513 reads in 145 files**.
- Tests: **531 reads in 100 files**.
- Product files that import from `sessionSlice`: **85** (a measurement on 2.70.0; 2.72.0 adds about three).

### 1.1 Reads by kind (product code)

| Kind                                                                     | Files | Reads | Top files (reads)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------ | ----- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stream pipeline (request build, stream, retry, compaction during a turn) | 14    | 136   | `redux/thunks/prepareCompaction.ts` (27), `redux/thunks/streamNormalInput.ts` (24), `redux/util/buildChatRequest.ts` (17), `redux/thunks/compactAtToolRound.ts` (6), `redux/thunks/streamThunkWrapper.tsx` (6), `util/toolListHold.ts` (6), `redux/thunks/capacityRecovery.ts` (5), `redux/util/describeChatRequest.ts` (5), `redux/thunks/streamResponse.ts` (5), `util/compactionPrefix.ts` (5), `redux/thunks/sessionEnvironment.ts` (5), `redux/thunks/turnContext.ts` (4), `util/compactionHold.ts` (4), `redux/thunks/nudgeLeakedToolCall.ts` (2)        |
| Tool pipeline (approval, call, result, next request)                     | 12    | 45    | `redux/selectors/selectToolCalls.ts` (8), `redux/thunks/streamResponseAfterToolCall.ts` (6), `pages/gui/ToolCallDiv/mcpAppToolCall.ts` (6), `redux/thunks/callToolById.ts` (5), `redux/thunks/handleApplyStateUpdate.ts` (4), `redux/selectors/selectActiveTools.ts` (4), `util/clientTools/taskListImpl.ts` (3), `redux/thunks/interruptConfirm.ts` (3), `redux/thunks/cancelStream.ts` (2), `redux/thunks/cancelToolCall.ts` (1), `redux/thunks/lapseToolCall.ts` (1), `redux/thunks/moveTerminalProcessToBackground.ts` (1)                                 |
| Loop and subagents                                                       | 9     | 86    | `redux/thunks/loop.ts` (35), `redux/thunks/loopHolds.ts` (17), `util/subagents/runSubagent.ts` (12), `hooks/useLoopDriver.ts` (11), `redux/thunks/loopBudget.ts` (5), `redux/thunks/loopChecks.ts` (4), `util/subagents/runLoopItemSubagent.ts` (2), `redux/util/loopCommit.ts` (2), `util/clientTools/loopToolsImpl.ts` (2)                                                                                                                                                                                                                                   |
| Save, load, switch, checkpoint                                           | 6     | 33    | `redux/thunks/session.ts` (18), `redux/thunks/editCopy.ts` (6), `util/restoreCheckpoint.tsx` (3), `redux/thunks/edit.ts` (3), `util/compactConversation.ts` (2), `redux/thunks/forkSession.ts` (1)                                                                                                                                                                                                                                                                                                                                                             |
| UI reads (components, hooks, selectors for display)                      | 96    | 196   | `pages/gui/Chat.tsx` (12), `components/mainInput/ContextMeter.tsx` (10), `hooks/useCompactionEstimate.ts` (8), `hooks/ParallelListeners.tsx` (7), `components/StepContainer/ResponseActions.tsx` (7), `pages/gui/ToolCallDiv/PlanCard.tsx` (6), `components/mainInput/CompactionPreparedNotice.tsx` (5), `components/mainInput/Toolbox/Toolbox.tsx` (4), `components/mainInput/TipTapEditor/TipTapEditor.tsx` (4), `components/mainInput/Lump/LumpToolbar/LumpToolbar.tsx` (4), `pages/gui/ResumingSessionBody.tsx` (4), `redux/selectors/selectAgents.ts` (4) |
| Store plumbing                                                           | 3     | 4     | `redux/slices/sessionSlice.ts` (2), `redux/chatDebugMiddleware.ts:29` (1), `util/streamActivity.ts:473-474` (1)                                                                                                                                                                                                                                                                                                                                                                                                                                                |

The kind of each file was assigned by reading its name and its matched lines **(inferred for the smaller files)**. The per-file counts come from Grep.

Line lists for the files that matter most:

- `streamNormalInput.ts`: 207, 221, 224, 253, 254, 396, 406, 411 (`const streamAborter = state.session.streamAborter`), 516, 580, 597, 605, 615, 691, 694, 695, 733, 766, 828, 850, 962, 988, 1020, 1054.
- `buildChatRequest.ts`: 159, 161, 162, 171, 189, 202, 210, 228, 255, 264, 274, 291, 300, 302, 303, 449, 460.
- `loop.ts`: 129, 133, 183, 221, 283, 290, 311, 330, 331, 379, 383, 394, 412, 431, 439, 462, 477, 493, 534, 566, 593, 744, 788, 863, 886, 891, 899, 951, 961, 981, 1016, 1053, 1151, 1154, 1176.
- `Chat.tsx`: 141, 152, 166, 185, 187, 189, 192, 207, 348, 355, 380, 406.
- `session.ts`: 77, 90, 123, 162, 263, 286, 334, 435, 466, 514, 515, 520, 532, 553, 564, 569, 570, 685.

### 1.2 Where a running turn reads "the" session

These are the reads that would put chunks, results or saves in the wrong place if a turn outlived a switch.

| Place                                                                                                                         | What it reads                                                                        | Effect after a switch today                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `streamNormalInput.ts:411`                                                                                                    | `state.session.streamAborter`, captured once                                         | The captured aborter is the old session's, so checks such as `:1034` and `:1065` stay correct. The `streamUpdate` dispatches still go to whichever session is now in `state.session`. |
| `streamNormalInput.ts:431-439`                                                                                                | `llmStreamChat(..., streamAborter.signal)`                                           | Core aborts by message id (`context/IdeMessenger.tsx:215`). No change is needed below the webview.                                                                                    |
| `streamNormalInput.ts:172`, `:190`                                                                                            | `selectSelectedChatModel(state)`, `buildChatRequest(state)`                          | Model, tools, rules and reasoning are window-global (`config`, `ui`). A background session's next request would use whatever the person picked in another session.                    |
| `streamNormalInput.ts:629`, `streamResponseAfterToolCall.ts:95`, `compactAtToolRound.ts:153/178/207`, `streamResponse.ts:109` | `checkpointSession(getState, ...)` reads `getState().session` (`session.ts:652-653`) | Saves the session on screen with the running session's id missing.                                                                                                                    |
| `streamThunkWrapper.tsx:41-48`, `:95-98`, `:136-142`                                                                          | `saveCurrentSession` reads `getState().session` (`session.ts:685`)                   | Same as the previous row.                                                                                                                                                             |
| `streamResponseAfterToolCall.ts:65`, `:104`, `:123`, `:131`, `:152`                                                           | history, queue and aborter                                                           | Tool result appended to the wrong history, and the wrong session's steered messages sent.                                                                                             |
| `callToolById.ts:52-55`, `:86`, `:145`                                                                                        | finds the call in `state.session.history`, the aborter, the audit `sessionId`        | An approval clicked after a switch finds no call and only warns (`:55`). The audit record names the wrong session.                                                                    |
| `cancelStream.ts:37-61`                                                                                                       | `abortStream` on `state.session`; `abortLoopWorkers()` with no key                   | Stop in one session would end every session's Loop workers.                                                                                                                           |
| `runSubagent.ts:986-990`                                                                                                      | the parent signal is `getState().session.streamAborter.signal`                       | Correct only if the scope is right when the tool starts.                                                                                                                              |
| `interruptConfirm.ts:30-41`                                                                                                   | `selectRunningWork` on `state.session`                                               | Offers only "stop it" or "don't switch" (`:124-134`).                                                                                                                                 |

### 1.3 Window-global fields inside the session slice

`SessionState` (`sessionSlice.ts:381-558`) mixes fields of the window with fields of one conversation. The fields of the window are `lastSessionId`, `lastSessionIdByWorkspace`, `sessionWorkspaceDirectory`, `loadingSessionId`, `sessionLoadNotice`, `isSessionMetadataLoading` and `allSessionMetadata`. They are read 94 times in 13 product files: `session.ts` (17), `Chat.tsx` (15), `ResumingSessionBody.tsx` (12), `History/index.tsx` (9), `resumingSession.ts` (8) and others. Classifying them (section 3.1) is cheaper than moving them out.

### 1.4 Module-level state

| Singleton                                       | Where                                                                                                          | Keyed by                                                            | Problem with several sessions                                                                                                                                 | Change                                                                            |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Delta-save base                                 | `redux/util/sessionDelta.ts:38-41`, `:93-94`                                                                   | one `lastSaved`                                                     | Saving two sessions alternately throws away the base each time, so every save is sent whole. That is correct but costs the full write each time (STOR6 lost). | `Map<sessionId, LastSaved>`. Keep the single queue `:41`, which serializes saves. |
| Environment freeze                              | `redux/thunks/sessionEnvironment.ts:13`, `:24-25`, `:44-46`                                                    | one `askedFor`                                                      | Each switch asks core again **(inferred: a frozen environment is kept, so this costs a round trip, not a wrong prompt)**                                      | `Set<string>`                                                                     |
| Loop workers                                    | `util/subagents/loopWorkers.ts:7`, `:31-38`                                                                    | item id, with no session                                            | `abortLoopWorkers()` with no argument ends every session's workers (`cancelStream.ts:48`, `sessionSlice.ts:1458`)                                             | Register with a session id, and abort by session                                  |
| Subagent runs, approvals, inboxes, interrupters | `util/subagents/registry.ts:18-19`, `:70`, `:118`, `:164`                                                      | parent tool call id                                                 | None: tool call ids are unique across sessions **(inferred from their provider-generated form)**                                                              | Add `sessionId` to `registerSubagentRun` for the panel only                       |
| Subagent slots, prefix gate, server slots       | `registry.ts:22-23`, `:32`                                                                                     | window                                                              | Several sessions' children share `MAX_CONCURRENT_SUBAGENTS = 3` (`core/subagents/scheduling.ts:7`). That is acceptable as a window cap.                       | None in MS1; MS5 budgets                                                          |
| Capacity retries                                | `redux/thunks/capacityRecovery.ts:54`, `:61-65`                                                                | session id and user message                                         | None                                                                                                                                                          | None                                                                              |
| Answering guard                                 | `redux/thunks/streamResponseAfterToolCall.ts:52`, `:69-70`                                                     | tool call id                                                        | None                                                                                                                                                          | None                                                                              |
| Turn context told                               | `redux/thunks/turnContext.ts:26`                                                                               | session id                                                          | None                                                                                                                                                          | None                                                                              |
| Loop settle chain                               | `redux/thunks/loop.ts:723`, `:850`                                                                             | window                                                              | Serializes settles across sessions. It is slower but correct.                                                                                                 | None                                                                              |
| Interrupt question                              | `redux/thunks/interruptConfirm.ts:64`                                                                          | question id                                                         | None                                                                                                                                                          | It gains choices (section 4)                                                      |
| File write lock                                 | `util/clientTools/fileLock.ts:10`                                                                              | path                                                                | Already serializes two sessions writing the same file                                                                                                         | None                                                                              |
| Kept-open UI state                              | `redux/keptOpenStateMiddleware.ts:9-20`                                                                        | clears when `session.id` changes                                    | Fine: the UI state belongs to the session on screen                                                                                                           | None                                                                              |
| Stream activity, compaction status              | `util/streamActivity.ts:473` (`selectActivityInput(state)`), `components/StepContainer/compactionStatus.ts:10` | pure functions                                                      | None. Under a scoped `getState` they describe any runtime.                                                                                                    | Reuse for status lines                                                            |
| Approval attention                              | `components/a11y/useApprovalAttention.ts:26-69` and `approvalAttention.ts:33-40`                               | the shown session only (`:31-35`); it clears on a switch (`:47-52`) | An approval in a hidden session raises no notice                                                                                                              | Feed it every runtime (section 5)                                                 |
| Prompt cache record                             | `sessionSlice.ts` field `promptCache`; `util/promptPartsMemory.ts:12` `requestPartsKey(sessionId, model)`      | per session                                                         | Safe while each runtime keeps its own slice copy                                                                                                              | None                                                                              |
| Compaction preparer                             | `redux/thunks/prepareCompaction.ts:630-699` (`store.getState().session`)                                       | the shown session                                                   | Prepares only the session on screen. That is fine: parked sessions still compact at tool rounds (`streamResponseAfterToolCall.ts:145-153`).                   | None in MS1                                                                       |

### 1.5 Work driven by mounted UI (it stops when the session is not on screen)

These are the drivers that make a hidden session hang even if every write is addressed correctly. None of them is named in `multi-session.md`.

| Driver                                  | Where                                                                          | What stops in a hidden session                   |
| --------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------ |
| Queue send at turn end                  | `pages/gui/Chat.tsx:347-420` (effect at `:416-420`, `sendInput` at `:226-342`) | Messages queued in the background are never sent |
| Loop driver                             | `hooks/useLoopDriver.ts:16-85`, mounted at `Chat.tsx:140`                      | The Loop never takes its next step               |
| Decision timers (lapse to auto-approve) | `components/mainInput/Lump/LumpToolbar/useToolTimers.ts:47`                    | A timed approval never lapses                    |
| Queue save                              | `hooks/ParallelListeners.tsx:103-122`                                          | Queue changes in a parked session are not saved  |
| Approval notice                         | `components/a11y/useApprovalAttention.ts`                                      | No notice for hidden sessions                    |

### 1.6 Messages from the extension host

| Message                                                                    | Where                                                                                                                                                                                                                                     | What it means with several sessions                                                                                                                                     |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getCurrentSessionId`                                                      | answered at `ParallelListeners.tsx:306-312`; asked by `extensions/vscode/src/commands.ts:458-463` (share) and `:802-808` (open in new window); passed through by IntelliJ `MessageTypes.kt:66-67`; protocol `core/protocol/webview.ts:41` | "Current" is the session on screen. Keep it that way.                                                                                                                   |
| `getWebviewHistoryLength`                                                  | `ParallelListeners.tsx:298-304`; `commands.ts:314-318`                                                                                                                                                                                    | The session on screen                                                                                                                                                   |
| `newSession`, `focusContinueInputWithNewSession`, `focusContinueSessionId` | `Layout.tsx:69-70`, `:100-101`; `useMainEditorWebviewListeners.ts:106-107`, `:195-196`, `:213-214`; `commands.ts:325`, `:337`, `:443`, `:505`                                                                                             | These become switches and follow `sessions.onSwitch`                                                                                                                    |
| `openInNewWindow`                                                          | `commands.ts:802-819` asks for the id, then runs `continuous.newSession` in the sidebar                                                                                                                                                   | Under `keep`, the sidebar would park a running session while the full-screen panel loads the same id from disk. That gives two runtimes of one session in two webviews. |
| `setInactive` (IDE asks to stop)                                           | `ParallelListeners.tsx:344-346`                                                                                                                                                                                                           | The session on screen                                                                                                                                                   |
| `updateApplyState`                                                         | `ParallelListeners.tsx:365-371` leads to `handleApplyStateUpdate.ts:59-80`                                                                                                                                                                | Carries `toolCallId`; it must be routed to the session that owns the call                                                                                               |
| `toolCallPartialOutput`                                                    | `Chat.tsx:450-462`                                                                                                                                                                                                                        | Carries `toolCallId`; it must be routed, and it is mounted only with Chat                                                                                               |
| `addContextItem`                                                           | `ParallelListeners.tsx:352-359`                                                                                                                                                                                                           | Has a `historyIndex`; it goes to the session on screen                                                                                                                  |
| `web/closeSession` (webview to core)                                       | `ParallelListeners.tsx:244-251` on every id change; core `core.ts:1612`                                                                                                                                                                   | Would drop a parked session's fetched pages. It must be posted only when a runtime closes.                                                                              |

### 1.7 Persistence and tabs

- `store.ts:138-145`: the persist config has **no whitelist or blacklist**. Filters narrow only the slices they name (`store.ts:44-81`), and `blockedCalls` and any new key are persisted whole. A `parkedSessions` key would be written to localStorage whole, AbortControllers included, unless it is blacklisted.
- The `session` filter keeps `id`, `lastSessionId`, `lastSessionIdByWorkspace`, `title`, `sessionWorkspaceDirectory` and `mode` (`store.ts:45-59`). The history comes back from core.
- `tabsSlice.ts:3-7`: `Tab { id, title, isActive, sessionId? }` is persisted (`store.ts:79`). Tabs switch with `loadSession` from disk (`TabBar.tsx:269-284`), and tabs are off by default (`ui.showSessionTabs`, per NI9).

## 2. Two architectures

### A. `sessions: Record<id, SessionRuntime>` plus `activeSessionId`

**What changes.** `state.session` goes away. Every reducer takes a `sessionId` (or a wrapper reducer applies it), and every selector becomes `(state, id)`. Each of the 513 product reads and 531 test reads becomes `state.sessions[state.activeSessionId]` or a scoped selector. Persist filters, the 85 importing files and the test preloads (`util/test/mockStore.ts:78`) all change.

**Chunks.** The stream thunk carries its id, and actions carry `sessionId`.

**Tool calls, approvals, checkpoints and saves.** These are addressed by id everywhere, by construction.

**Hidden status.** Hidden sessions are plain store data, so selectors read them directly.

**Memory.** The same as B.

**Risk.** It is a rewrite of the chat's core state. Every file in section 1.1 changes, so there are merge conflicts with every open pull request that touches the chat, and the rewrite cannot be split into steps that each ship. The plan's own risk line ("MS1 is a rewrite") is this option.

**Subagents and Loop workers.** They take the aborter of `sessions[id]`.

**Tests.** About 100 test files change their preloads and reads before any behaviour changes. A green suite then says little about the move.

### B. `state.session` stays the shown view; other sessions run as off-store `LocalSession` objects, swapped in and out

**What changes.** A hidden session is a `LocalSession` (`runSubagent.ts:275`) advanced by `sessionSlice.reducer` (`runSubagent.ts:470`).

**Chunks.** They go to the local object's reducer.

**The catch.** `driveSubagent` is not the chat pipeline. It builds requests with `constructMessages` directly (`runSubagent.ts`, about `:535`). It has no compaction, no checkpoints, no saves, no approval UI, no Loop, no queue and no steering. Taken literally, B means writing a second pipeline or rewiring the existing thunks to run against a fake store. That fake store is a `{ getState, dispatch }` pair that reads and writes the local object, which is the scope mechanism below.

**Hidden status.** It needs its own emitter (as `registry.ts:122-136` does for subagents), because React cannot select from objects outside the store, and devtools cannot see them.

**The swap.** It copies an object between two homes. A thunk in flight must notice that its runtime moved, which needs an indirection layer, and any window between "removed from local" and "installed in store" is a torn state.

**Memory.** The same as A.

**Tests.** They mostly stay, because `state.session` stays.

### Comparison

| Dimension                       | A: map plus active id                   | B: shown view plus off-store runtimes | Recommended: B, held in the store                                            |
| ------------------------------- | --------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------- |
| Reads to rewrite                | about 1,044 (product and tests)         | near 0; thunks get a fake `getState`  | near 0; thunks get a scoped `getState`                                       |
| Chunk addressing                | explicit id on every action             | local reducer                         | `meta.sessionId` stamped by the scope's dispatch, routed by one root wrapper |
| Pipeline reuse                  | full                                    | needs the fake-store wrapper anyway   | full: the same thunks run under a scope                                      |
| Hidden status in React          | `useAppSelector`                        | custom emitter                        | `useAppSelector` on `parkedSessions`                                         |
| Swap atomicity                  | no swap                                 | two homes; torn windows possible      | one reducer (`switchSession`); atomic                                        |
| Devtools and debug middleware   | yes                                     | hidden runtimes invisible             | yes                                                                          |
| Re-render cost of hidden chunks | every hidden chunk wakes every selector | none                                  | every hidden chunk wakes every selector; mitigated by batching (section 7)   |
| Shippable in small steps        | no                                      | partly                                | yes (section 6)                                                              |
| Existing tests                  | about 100 files change first            | mostly unchanged                      | unchanged until a pull request changes behaviour on purpose                  |

**Recommendation: B, held in the store.** It keeps B's central property: the conversation on screen is still `state.session`, and the reducer, thunks, selectors, components and tests that read it stay. It takes from A only what A does better, which is keeping hidden runtimes in the store so the swap is atomic and React can see them. The scope it needs is the fake-store wrapper that literal B needs anyway, made general. The cost is the re-render point in the table, and it is measurable and has a fix.

## 3. The session runtime interface

### 3.1 Per-session fields and window fields

The runtime is `SessionState` minus the window fields. The classification is a compile-time-exhaustive record, so a field added later fails the type check until someone classifies it:

```ts
// gui/src/redux/sessions/runtime.ts (new)
export type SessionState = ReturnType<typeof sessionSlice.reducer>; // exported type, sessionSlice.ts:381-558

export const SESSION_FIELD_SCOPE = {
  // window: stays in the `session` slot on a switch
  lastSessionId: "window",
  lastSessionIdByWorkspace: "window",
  sessionWorkspaceDirectory: "window",
  loadingSessionId: "window",
  sessionLoadNotice: "window",
  isSessionMetadataLoading: "window",
  allSessionMetadata: "window",
  // runtime: travels with the session
  history: "runtime",
  isStreaming: "runtime",
  title: "runtime",
  id: "runtime",
  streamAborter: "runtime",
  mainEditorContentTrigger: "runtime",
  symbols: "runtime",
  mode: "runtime",
  isInEdit: "runtime",
  codeBlockApplyStates: "runtime",
  newestToolbarPreviewForInput: "runtime",
  hasReasoningEnabled: "runtime",
  promptCache: "runtime",
  toolDialectNotices: "runtime",
  promptProgress: "runtime",
  recoveryHold: "runtime",
  retryNotice: "runtime",
  streamActivity: "runtime",
  answeredRoute: "runtime",
  isPruned: "runtime",
  contextPercentage: "runtime",
  contextRemovalUndo: "runtime",
  editUndo: "runtime",
  sentToolList: "runtime",
  thinkingCutAt: "runtime",
  applyToolChangesNext: "runtime",
  toolChangeChoiceMade: "runtime",
  usage: "runtime",
  inlineErrorMessage: "runtime",
  compactionLoading: "runtime",
  compactionPlan: "runtime",
  preparedCompaction: "runtime",
  compactionHold: "runtime",
  compactionHoldContinued: "runtime",
  prewarmOffNoted: "runtime",
  checkpoints: "runtime",
  taskPlan: "runtime",
  planFile: "runtime",
  environment: "runtime",
  environmentOff: "runtime",
  loop: "runtime",
  loopRequested: "runtime",
  forkedFrom: "runtime",
  modeAfterLoop: "runtime",
  queuedMessages: "runtime",
  isQueuePaused: "runtime",
  isQueueSendRequested: "runtime",
  run: "runtime",
  modelTitle: "runtime",
} as const satisfies Record<keyof SessionState, "window" | "runtime">;

export type WindowField = {
  [
    K in keyof typeof SESSION_FIELD_SCOPE
  ]: (typeof SESSION_FIELD_SCOPE)[K] extends "window" ? K : never;
}[keyof typeof SESSION_FIELD_SCOPE];
export type SessionRuntime = Omit<SessionState, WindowField>;
```

Notes on that list:

- The field names are those of `sessionSlice.ts:381-558`, and the list is complete to the extent that the reads in section 1.3 cover them. Any omission is a type error, which is the point of the record.
- `mainEditorContentTrigger` and `newestToolbarPreviewForInput` are input state. They travel with the session so that each one keeps its draft **(inferred to be what people expect; NI5's draft store already keys by session)**.
- `isInEdit` is per session, but the Edit mode state is the window's `editModeState` slice. A session in Edit is never parked (section 4).

There are two new runtime fields:

```ts
/** Run control: survives park and unpark; never persisted */
export interface RunControl {
  /** Pause asked for; honoured at the next boundary (section 4.2) */
  pauseRequested?: boolean;
  /** The boundary was reached: nothing runs until Resume */
  pausedAt?: number;
  /** Waiting for a request slot (section 4.4) */
  waitingForSlotSince?: number;
  /** Last time anything in this runtime changed, for eviction and the row */
  lastActivityAt?: number;
}
// SessionState gains: run?: RunControl; modelTitle?: string  (the session's own chat model, section 3.3)
```

### 3.2 Store shape and routing

```ts
// gui/src/redux/sessions/runtimesSlice.ts (new)
interface RuntimesState {
  /** Sessions alive in this window but not on screen. Not persisted. */
  parked: Record<string, SessionRuntime>;
  /** Persisted: what was open, so a reload can show it stopped (section 4.5) */
  index: RuntimeIndexEntry[];
}
interface RuntimeIndexEntry { sessionId: string; title: string; status: SessionStatus; workspaceKey: string; since: number }

// Window-level actions: never stamped, never routed
switchSession(p: { to: string; load?: Session })   // park the shown runtime, then show `to`: parked, or `load` from disk, or new
closeRuntime(p: { sessionId: string; reason: string })  // abort its aborter, drop it from parked
```

The root reducer wrapper (in `store.ts`, inside `persistReducer`):

```ts
function withRuntimes(combined: typeof rootReducer): typeof rootReducer {
  return (state, action) => {
    const id = (action as { meta?: { sessionId?: string } }).meta?.sessionId;
    if (
      state &&
      id &&
      action.type.startsWith("session/") &&
      id !== state.session.id
    ) {
      const parked = state.runtimes.parked[id];
      if (!parked) return state; // closed: drop, and warn in development
      const next = sessionSlice.reducer(
        parked as SessionState,
        action,
      ) as SessionRuntime;
      return next === parked
        ? state
        : {
            ...state,
            runtimes: {
              ...state.runtimes,
              parked: { ...state.runtimes.parked, [id]: next },
            },
          };
    }
    if (state && switchSession.match(action))
      return applySwitch(state, action.payload); // window fields stay, runtime fields swap
    return combined(state, action);
  };
}
```

- `session/*` actions have no reducer outside `sessionSlice`. The only builder cases are the no-op pass-throughs at `sessionSlice.ts:2247-2259`. Routing a stamped action to a single runtime therefore changes nothing for the other slices.
- Persist: add `blacklist: ["runtimes"]`, give `runtimes.index` its own persisted slice key or filter, raise the persist version to 4, and add a migration.

### 3.3 Scope, thunk API and selectors

```ts
// gui/src/redux/sessions/scope.ts (new)
export type ThunkExtrasType = { ideMessenger: IIdeMessenger; sessionId?: string }; // store.ts:180 gains sessionId

export interface SessionScope {
  readonly sessionId: string;
  getState(): RootState;            // root state with this runtime in the `session` slot; cached per root object
  dispatch: AppThunkDispatch;       // stamps session/* actions with meta.sessionId; runs thunk functions under this scope
  isLive(): boolean;                // shown or parked
}

export function scopeFor(store: { getState(): RootState; dispatch: AppDispatch }, sessionId: string, extra: ThunkExtrasType): SessionScope;

/** Run any thunk action under a session's scope, from anywhere (a row's button, a router, a driver). */
export function withSession<R>(sessionId: string, thunk: (d: AppThunkDispatch, g: () => RootState, e: ThunkExtrasType) => R): AppThunk<R>;

export const selectRuntime = (s: RootState, id: string): SessionRuntime | undefined => (s.session.id === id ? s.session : s.runtimes.parked[id]);
export const selectScopedRoot = (s: RootState, id: string): RootState | undefined; // the overlay, for pure "of state" helpers such as selectActivityInput
export const selectLiveRuntimeIds = (s: RootState): string[];
```

How the scope works:

- **Scoped `getState`.** It returns `root` itself when `root.session.id === sessionId`. Otherwise it returns `{ ...root, session: { ...windowFieldsOf(root.session), ...root.runtimes.parked[id] } }`, memoized on `root`. When the runtime is gone it returns a tombstone whose `streamAborter` is already aborted, so a thunk in flight sees the abort and returns through the checks that already exist (`streamNormalInput.ts:1034`, `:1065`).
- **Scoped `dispatch`.** A thunk function is called directly as `fn(scopedDispatch, scopedGetState, { ...extra, sessionId })`, which is exactly what redux-thunk does. A plain action whose type starts with `session/` goes to `store.dispatch({ ...a, meta: { ...a.meta, sessionId } })`. The `meta` is merged, not replaced, because `createAsyncThunk` lifecycle actions carry their own `meta`. Any other action passes through untouched.
- **Active-scope middleware.** It goes before the thunk middleware. A thunk function dispatched on the root store (from the UI, a listener or a hook) is run under `scopeFor(store, root.session.id)`. That pins every turn, Stop, approval click and save to the session that was on screen when it started, with no change to the 85 call sites. Plain actions from the UI stay unstamped and go to the session on screen.
- **`checkpointSession(getState, messenger)`** (`session.ts:648`) takes a `getState`, so it receives the scoped one unchanged.

**Model per session.** `selectSelectedChatModel` (`configSlice`) becomes "`state.session.modelTitle`, if set and still configured, else the role's selection". The picker sets `modelTitle` on the session on screen. Background runtimes keep theirs. Without this, `streamNormalInput.ts:172` would send a background turn to the model the person just picked elsewhere, and cross the prompt cache: the record stays the runtime's own, but the cached prefix belongs to another model.

### 3.4 How `llmStreamChat` is tied to a session

No change to core or to `IdeMessenger`.

1. The stream thunk reads `state.session.streamAborter` from its scoped state (`streamNormalInput.ts:411`), so it gets its own runtime's aborter.
2. It passes that aborter's signal to `llmStreamChat` (`:431`).
3. Stop on that session dispatches `abortStream` stamped with its id, which aborts that runtime's controller (`sessionSlice.ts:1251-1254`). The messenger then posts `abort` with the request's message id (`IdeMessenger.tsx:215`).
4. Chunks come back to the same generator, and the thunk dispatches `streamUpdate` through its scoped dispatch, so they are stamped with its id.

Subagents link to `getState().session.streamAborter` under the scope (`runSubagent.ts:986-990`), and Loop workers register with the session id (section 1.4). A session's Stop and close therefore reach exactly its own children.

## 4. Switch semantics: `sessions.onSwitch`

The setting is `sessions.onSwitch: keep | pause | stop | ask`, with `keep` as the default after MS1c (rollout order in section 8, question 3). It applies to every switch path: tabs (`TabBar.tsx:235-284`), History rows, New Session, `Ctrl+L`, `focusContinueSessionId`, and the IDE's `newSession`. It is shown in settings with its real default.

### 4.1 What each value does

| State of the session you leave | `keep`                                                | `pause`                                                               | `stop`                                                                                                                               | `ask`                                    |
| ------------------------------ | ----------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| Model reply streaming          | Keeps streaming, parked                               | Reply finishes; no further model request (4.2)                        | Aborted and marked stopped, saved for Resume (today: `confirmSessionSwitch` then `stopResponseThunk`, `interruptConfirm.ts:124-134`) | Asks: Keep running / Pause / Stop / Stay |
| Tool call running (`calling`)  | Runs; its result lands in the parked runtime          | Runs to the end; the result is recorded; the next request waits       | As today: the reply is stopped and the call is ended through `cancelStream`                                                          | as chosen                                |
| Approval pending (`generated`) | Waits; status `needs-you`; notice raised (section 5)  | Waits; approving runs the tool, then it pauses at the boundary        | Cancelled as today (`sendInput`, `Chat.tsx:270-277`, cancels pending calls when the next send happens)                               | as chosen                                |
| Queued messages                | Sent at the runtime's turn end by its headless driver | Kept; not sent until Resume                                           | Kept, paused (`cancelStream.ts:40-43`)                                                                                               | as chosen                                |
| Subagents                      | Keep running under the parked parent's aborter        | Keep running (they are a tool call in flight); the parent waits after | Cancelled with the parent (`runSubagent.ts:988`)                                                                                     | as chosen                                |
| Loop                           | Driver keeps stepping headless                        | The current item and any wave finish; the next step waits             | `interruptLoop` and the session's workers aborted (`cancelStream.ts:47-61`)                                                          | as chosen                                |

Rules for every value:

- **Edit mode.** A session in Edit mode (`isInEdit`) cannot be parked, because the Edit state is window-global (`editModeState`). Leaving it uses `stop`.
- **Already open.** A switch to a session that is already parked unparks it and never reloads it from disk. `loadSession` (`session.ts:295-341`) and the tab switch check `selectRuntime` first.
- **Opening in a new window.** "Open in new window" (`commands.ts:802-819`) closes the sidebar runtime: it stops it, or refuses while it runs, before the full-screen panel loads it. The cross-webview write lock of #1330 is the backstop.
- **Idle sessions** (`done`, `stopped`, `failed`, with nothing pending) are parked as well. Any number of them is allowed, but they are evicted (closed after their last save) beyond 5 parked idle runtimes, least recently used first. A switch back to an evicted session reloads it from disk, as today.

### 4.2 Pause and Resume

Pause means **no new model request starts in this session**. It does not cut work already paid for or already running.

The boundaries where it is honoured:

1. In `streamResponseAfterToolCall.ts`, just before the next request at `:175` (after steering at `:119-136` and compaction at `:145-174`).
2. In `streamNormalInput.ts`, before the auto-run branch at `:1061-1095`, but after `:1030-1060`. Approved calls that the reply asked for still run, because they are part of the step in flight. Only the follow-up request waits.
3. The queue driver and the Loop driver do not start a turn.
4. Before a request that was refused because the server was overloaded is sent again (`streamThunkWrapper.tsx`). The wait before the retry runs to its end, then the turn is held with `run.resumeAs: "retry"`. The turn is still under way inside the wrapper, so Resume only lifts the pause and the wrapper sends the request itself. During the wait the session reads as `working`, and once held as `paused`.

At the boundary the runtime sets `run.pausedAt`, dispatches `setInactive`, and saves a checkpoint. A paused runtime has `isStreaming: false`, so `chatIsBusy` (`prepareCompaction.ts`) and `selectRunningWork` (`interruptConfirm.ts:30-41`) report it idle.

Resume clears `pauseRequested` and `pausedAt`, then continues from what is there:

- If the last tool results are not yet answered, it runs the continuation block of `streamResponseAfterToolCall.ts:119-175`. That block is factored out as `continueAfterTools(scope)` so that Resume and the normal path are one function.
- If calls are still `generated`, it leaves them for approval.
- If the turn was complete, it does nothing, and the queue and Loop drivers take over.

Pause asked for while nothing runs takes effect at once (`pausedAt` set). It is the SES7 interrupt without delivering the queue.

### 4.3 `ask`

`confirmInterrupt` (`interruptConfirm.ts:73-85`) gains the choices Keep running, Pause, Stop and Stay. The keyboard rules stay as they are (`interruptConfirm.ts:8-17`): Enter confirms, Esc stays, and there is no "don't ask again". The setting itself is the remembered choice.

The question belongs to the chat it was asked in. `InterruptConfirmRequest` carries that chat's `sessionId`, and the question closes as "stay" when another chat takes the screen, so an answer never stops a chat that it did not name. The question of the Stop button carries it too.

### 4.4 Cap and queued

The cap is `MAX_RUNNING_SESSIONS = 3`, the constant until O35/O37 give capacity. It counts **model requests in flight across sessions**, not sessions that have a turn open. A slot is held around `llmStreamChat` (`streamNormalInput.ts:431`) and released when the generator ends. Tool execution holds no slot.

- **Waiting for a slot.** A request that has to wait sets `run.waitingForSlotSince`, and the status becomes `queued` ("waiting for a free slot, 2 ahead"). A Stop while waiting gives up the place, as `subagentSlots.acquire(signal)` does (`runSubagent.ts`, `acquireSubagentSlots`).
- **The session on screen** always gets a slot. The cap applies to background requests (cap minus one), so typing in front never waits behind work the person cannot see (question 1).
- **Local servers.** A server that reports its own slot count shares the existing `subagentServerSlots(apiBase, limit)` semaphore (`registry.ts:32-42`) with main-session requests. A one-slot llama.cpp then runs one conversation at a time, which is the plan's risk line about local servers.

### 4.5 Webview reload

Built, with the differences in section 0.2: the index is a mark in core's session list, and Resume leaves the chat on screen.

A reload ends every runtime, because the webview is the host (D1). What comes back:

- **Persisted:**
  - `runtimes.index` (section 3.2): id, title, status at last change, workspace key and since.
  - The session files themselves. They were already checkpointed: `checkpointSession` runs at each tool result and every few seconds while streaming, with the newest item marked `interrupted: "reloaded"` (`session.ts:637-676`).
  - The queue, which is saved when it changes (`ParallelListeners.tsx:103-122`; it moves into the headless driver for parked runtimes).
- **On load:**
  - The session on screen is restored as today (`restoreWorkspaceSession`, `session.ts:506-575`). The `newSession` reducer marks running tool calls `errored` "Interrupted" and generating ones `canceled` (`sessionSlice.ts`, the `newSession` body, `interruptSubagentRuns` and `markTurnCutOffOnLoad`).
  - Every other index entry whose status was `working`, `needs-you`, `queued` or `paused` is shown as `stopped` with the reason "window reloaded" and a Resume action. It is not loaded into memory. The core status is rewritten to `stopped` (section 5). Resume opens it and runs the existing `resumeTurn` (`redux/thunks/resumeTurn.ts:19-27`).
  - Queues come back paused (`sessionSlice.ts` `newSession`: `isQueuePaused = queuedMessages.length > 0`).
- **Never persisted:** `runtimes.parked`, aborters and `run`. Nothing restarts by itself after a reload.

## 5. Status model

```ts
export type SessionStatus =
  | "working"
  | "needs-you"
  | "queued"
  | "paused"
  | "failed"
  | "stopped"
  | "done"
  | "new";
```

`deriveStatus(rt: SessionRuntime, live: { subagentsLive: boolean; loopWorkersLive: boolean }): SessionStatus` is pure, lives in `gui/src/redux/sessions/status.ts`, and checks the first matching row in this order:

| Order | Status      | Condition (runtime fields)                                                                                                                                                                                                                                                                                                             |
| ----- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `needs-you` | Any current tool call is `generated` (`selectFirstPendingToolCall` logic, `selectToolCalls.ts:30-36`). Or an open question (`components/QuestionPanel/useOpenQuestions.ts` logic, run on the runtime). Or a presented plan awaiting Build (the `PlanCard` decision state). Or `loop.status === "waiting"`. Or `compactionHold` is set. |
| 2     | `queued`    | `run.waitingForSlotSince` is set                                                                                                                                                                                                                                                                                                       |
| 3     | `working`   | `isStreaming`. Or any current call is `generating` or `calling`. Or `loop.status` is `running` or `replanning` and `run.pausedAt` is not set. Or live subagent runs or Loop workers exist for this session. Or `pauseRequested` with the boundary not yet reached (shown as "pausing").                                                |
| 4     | `paused`    | `run.pausedAt` is set                                                                                                                                                                                                                                                                                                                  |
| 5     | `failed`    | The last item has `interrupted: "failed"` (`TurnInterruption`, `core/index.d.ts:1896`), or `inlineErrorMessage` is set                                                                                                                                                                                                                 |
| 6     | `stopped`   | The last item has `interrupted` of `"stopped"` or `"reloaded"`                                                                                                                                                                                                                                                                         |
| 7     | `done`      | `history.length > 0`                                                                                                                                                                                                                                                                                                                   |
| 8     | `new`       | otherwise                                                                                                                                                                                                                                                                                                                              |

`needs-you` comes before `working` because a session with one call running and one waiting still needs the person.

A Loop keeps its status while a pause holds it, but takes no step then. Such a session reads as `paused`, not `working`.

**Where it is stored.**

- **Live:** derived on read. `selectSessionStatus(state, id)` is memoized on the runtime object.
- **Durable:** core session metadata `status`, added by MS0b. The webview writes it on transitions only, through one subscriber that diffs `deriveStatus` per live runtime and posts the change, debounced at 1 s. The message name belongs to MS0b; a `history/setStatus` request is assumed here **(inferred; not yet in `core/protocol`)**. `runtimes.index` mirrors it for the reload case.
  - As built, the message is `history/setRunFields`. It writes the `sessions.json` entry, which every list reads, and a meta line in the session's log. With the log off (`ui.sessionLogStorage: false`) only the entry is written, because the `.json` would have to be read and rewritten whole at each change. The next save carries the status into the file, and a load takes the entry's status when it is newer. A status that comes before the session's first save is kept in core and written with that save.
- **Leftover status.** A window that closes in the middle of a turn leaves `working`, `needs-you`, `queued` or `paused` behind. When a window opens such a session and finds that it ended, the writer sends the derived status with `onlyLeftOver`, once when it is found and again when the session closes. Core writes it only over a status that says the session goes on, and not while another process has the session open.

**Where it is shown.**

- **Tabs.** A badge on each tab (`TabBar.tsx`, the tab render at about `:431`). Tabs come on automatically when a second runtime is live **(a proposal, question 6)**.
- **History rows.** A badge and the row actions Open, Pause, Resume, Stop (`HistoryTableRow.tsx`). Live runtimes are on top, and stored status is used for the rest.
- **Agents panel.** A "Sessions" group above the agent map (`components/BackgroundMode/AgentsList.tsx`, `selectAgents.ts:21-78`). It uses `describeActivity(selectActivityInput(selectScopedRoot(state, id)))` (`util/streamActivity.ts:370`, `:473`) for a one-line "writing 1.2k tokens" or "waiting 12 s for retry". Compaction progress uses `compactionStatusText` (`compactionStatus.ts:10`).

**Approvals in a hidden session.**

- `useApprovalAttention` (`useApprovalAttention.ts:26-69`) becomes `useApprovalAttentionAll`. It reads pending calls from every live runtime (`selectRuntime` per id), and keeps `notifiedCalls` and the turn key per session (today it clears on a switch, `:47-52`).
- `decideApprovalAttention` (`approvalAttention.ts:33-40`) is unchanged, called once per runtime.
- A hidden session's approval raises the notice even while the panel is visible, because the call is not on screen. That is a new input, `onScreen: boolean`, beside `visible`. The notice text adds the session title, truncated, with no arguments (the rule at `approvalAttention.ts:19-26`).
- The notice's action, and the row's "Review", switch to the session (`withSession` is not used for approvals in MS1). The person approves with the call in view. Inline Allow on a row is not offered (question 5).
- The approve buttons pass their runtime's id. `callToolById` refuses, with a visible error rather than the console warning at `callToolById.ts:53-55`, when the call is not in its scoped history.

## 6. Migration sequence

Each pull request leaves one session working. Until pull request 7, no code path parks a session. `switchSession` exists and is tested, but every user switch still goes through `newSession`, which is `stop`.

| #   | Pull request                                                                | Owns (no other open pull request edits these)                                                                                                                                                                                                                                                                                                                                                                         | Test that fails before and passes after                                                                                                                                                                           | Size                | Runs with                               |
| --- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | --------------------------------------- |
| 0   | Harness: scripted streams per request                                       | `gui/src/context/MockIdeMessenger.ts`, new `gui/src/util/test/sessions.ts`                                                                                                                                                                                                                                                                                                                                            | new `gui/src/context/MockIdeMessenger.test.ts`: two held streams release independently (today one shared `streamGate`, `MockIdeMessenger.ts:215-230`, releases all)                                               | S (about 120 lines) | 1, 2                                    |
| 1   | Runtime type, field classification, extension points                        | new `gui/src/redux/sessions/runtime.ts`; `sessionSlice.ts` (export `SessionState`, add optional `run` and `modelTitle`, add `addRuntimeCases(builder)` in `extraReducers`)                                                                                                                                                                                                                                            | new `gui/src/redux/sessions/runtime.test.ts`: `extractRuntime` / `installRuntime` round trip keeps window fields; the `satisfies` record fails the type check when a field is unclassified                        | S (about 150)       | 0, 2                                    |
| 2   | Module state per session                                                    | `redux/util/sessionDelta.ts`, `redux/thunks/sessionEnvironment.ts`, `util/subagents/loopWorkers.ts`, `util/subagents/runLoopItemSubagent.ts`, `redux/thunks/cancelStream.ts`                                                                                                                                                                                                                                          | `redux/util/sessionDelta.test.ts`: saving A, B, A sends a delta the third time (today a full save); new `util/subagents/loopWorkers.test.ts`: aborting session A's workers leaves B's                             | S (about 150)       | 0, 1                                    |
| 3   | Scope, parked runtimes, `switchSession`, routing                            | new `redux/sessions/scope.ts`, `redux/sessions/runtimesSlice.ts`, `redux/sessions/middleware.ts`; `redux/store.ts` (wrapper, blacklist, version 4)                                                                                                                                                                                                                                                                    | new `redux/sessions/scope.test.ts` (stamping, routing, tombstone); new `pages/gui/chat-tests/TwoSessions.test.tsx` (below), at store level; new `redux/store.persist.test.ts`: `runtimes.parked` is never written | M to L (about 600)  | after 0, 1, 2                           |
| 4   | Headless drivers; `sendInput` out of Chat; partial output routed            | new `redux/thunks/sendSessionInput.ts`, new `hooks/useRuntimeDrivers.tsx` (one driver per live runtime: queue send, Loop step, decision timers); `hooks/useLoopDriver.ts` (takes a scope); `pages/gui/Chat.tsx`; `components/mainInput/Lump/LumpToolbar/useToolTimers.ts`                                                                                                                                             | new `chat-tests/BackgroundQueue.test.tsx`: a message queued in a parked session is sent at its turn end; `chat-tests/LoopMode.test.tsx` gains "a parked Loop takes its next step"                                 | M (about 450)       | 5, 6, 7, 11 (after 3)                   |
| 5   | Host messages routed; queue save per runtime; web store close on close only | new `hooks/useRuntimeRouting.ts` (`updateApplyState` by tool call owner); `hooks/ParallelListeners.tsx`                                                                                                                                                                                                                                                                                                               | new `hooks/useRuntimeRouting.test.tsx`: an apply update for a parked session's call lands there and not in the shown one; `web/closeSession` is not posted for a parked id                                        | S to M (about 250)  | 4, 6, 7, 11                             |
| 6   | Model per session                                                           | `redux/slices/configSlice.ts` (`selectSelectedChatModel`), `components/modelSelection/ModelSelect.tsx`, new `redux/sessions/modelPin.ts` (cases through `addRuntimeCases`)                                                                                                                                                                                                                                            | new `redux/thunks/streamResponse_modelPin.test.ts`: picking model Y in B leaves A's next request on X                                                                                                             | S (about 150)       | 4, 5, 7, 11                             |
| 7   | `sessions.onSwitch`: keep, stop, ask; switch paths                          | new `redux/sessions/switch.ts` (`switchTo` thunk); `redux/thunks/interruptConfirm.ts`; `components/InterruptConfirm.tsx`; `components/TabBar/TabBar.tsx`; `components/History/HistoryTableRow.tsx`; `redux/thunks/session.ts` (`loadSession` checks runtimes); the setting in `core/config` YAML schema and `pages/config/sections/UserSettingsSection.tsx`; `extensions/vscode/src/commands.ts` (open in new window) | new `chat-tests/SwitchKeep.test.tsx`; `chat-tests/StopConfirm.test.tsx` updated on purpose for `ask` (its switch cases at about `:249-260` assume stop-or-stay)                                                   | M (about 500)       | 4, 5, 6, 11                             |
| 8   | Pause and Resume                                                            | new `redux/sessions/runControl.ts`; `redux/thunks/streamNormalInput.ts` (boundary before `:1061`); `redux/thunks/streamResponseAfterToolCall.ts` (factor `continueAfterTools`, boundary at `:175`)                                                                                                                                                                                                                    | new `chat-tests/PauseResume.test.tsx`: pause during a tool call; the call finishes; no second `llmStreamChat`; Resume sends exactly one                                                                           | M (about 350)       | after 3; with 4 to 7                    |
| 9   | Request cap and `queued`                                                    | new `redux/sessions/slots.ts`; `streamNormalInput.ts` (slot around `:431`)                                                                                                                                                                                                                                                                                                                                            | new `redux/sessions/slots.test.ts`; `TwoSessions.test.tsx` gains "a fourth background request waits and shows queued"                                                                                             | S to M (about 200)  | after 8 (shares `streamNormalInput.ts`) |
| 10  | Reload: index persisted, stopped and resumable                              | `redux/sessions/runtimesSlice.ts` (index reducers), `redux/store.ts` (persist key for index), new `redux/sessions/restore.ts`                                                                                                                                                                                                                                                                                         | `redux/store.persist.test.ts` gains "after rehydrate, a working entry shows stopped and parked is empty"; `chat-tests/ResumingSession.test.tsx` gains Resume of a non-shown entry                                 | M (about 300)       | after 3 and 5                           |
| 11  | Status derivation and core writes                                           | new `redux/sessions/status.ts`, new `redux/sessions/statusWriter.ts`                                                                                                                                                                                                                                                                                                                                                  | new `redux/sessions/status.test.ts`: one row per line of the section 5 table, including precedence                                                                                                                | S to M (about 250)  | 4 to 8 (after 3; core write needs MS0b) |
| 12  | Badges, the Sessions group, approvals surfaced; default flips to `keep`     | `TabBar.tsx`, `HistoryTableRow.tsx` (both after 7), `components/BackgroundMode/AgentsList.tsx`, `components/a11y/useApprovalAttention.ts`, `components/a11y/approvalAttention.ts`, the setting default                                                                                                                                                                                                                | `components/a11y/useApprovalAttention.test.tsx` gains "a hidden session's approval raises one notice naming its title"; `components/TabBar/TabBar.test.tsx` gains a badge per status                              | M (about 400)       | after 7 and 11                          |

**Lanes.**

- 0, 1 and 2 in parallel, then 3 alone.
- Then 4, 5, 6, 7, 8 and 11 in parallel. Their file sets do not overlap. Pull request 1's `addRuntimeCases` hook keeps 6 and 8 out of `sessionSlice.ts`.
- Then 9 after 8, 10 after 5, and 12 after 7 and 11.
- About 3,900 lines in all (rough), with the critical path being 0/1/2, 3, 8, 9 or 7, 12.

### 6.1 "Two sessions stream at once" (`pages/gui/chat-tests/TwoSessions.test.tsx`)

**How the harness mocks streams today.**

- `renderWithProviders(<Chat/>)` (`util/test/render.tsx:33-43`) builds a real store with `setupStore({ ideMessenger: MockIdeMessenger })`.
- `MockIdeMessenger.llmStreamChat` (`context/MockIdeMessenger.ts:259-281`) yields each entry of one shared `chatResponse`. It checks the request's `AbortSignal` before each chunk.
- After each chunk it waits on one shared `streamGate` (`holdStream`, `:224-230`). Releasing the gate releases every stream at once.

**What pull request 0 adds:** `scriptStream(match: (msg) => boolean, chunks: ChatMessage[]): { release(): void; aborted(): boolean }`.

- `llmStreamChat` takes the first unconsumed script whose matcher accepts the request. The match is on the last user message's text, falling back to `chatResponse`.
- Each script has its **own** gate. `aborted()` reports whether that stream's signal fired.
- `sendInputWithMockedResponse` (`util/test/utils.ts:77`) keeps working.

**The test.**

1. Render and select the mock model (`addAndSelectMockLlm`, `util/test/config.ts:51`).
2. Script `alpha` to answer "reply-alpha" in two chunks, held.
3. Send "alpha" in session A. Wait until A `isStreaming`.
4. `await dispatch(switchTo({ to: "new", onSwitch: "keep" }))`. Pull request 3 tests the store path by dispatching `switchSession`; pull request 7 replaces that with the UI path.
5. Script `beta` as "reply-beta", held. Send "beta" in B.
6. Release B, then A.
7. Wait until neither runtime streams.

**Assertions.**

- `selectRuntime(state, A).history` ends with an assistant "reply-alpha", and B's with "reply-beta". Neither contains the other's text.
- `alpha.aborted()` is false.
- Every `history/save` and `history/saveDelta` request recorded by a spy on `ideMessenger.request` has a `sessionId` whose payload contains only that session's text.
- `state.session.id === B`.

**Before pull request 3** there is no `switchSession`. The equivalent test with `newSession` fails on `alpha.aborted() === true` and on A's history ending "stopped", as `StopConfirm.test.tsx` asserts today.

## 7. What could go wrong

Ranked by likelihood times damage.

| #   | Failure                                                                                                                     | Guard                                                                                                                                                                                                                                                                                                                               | Test that catches it                                                                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Chunks or a tool result written into the shown session instead of the running one                                           | The scope is taken at thunk start, `session/*` actions are stamped, and the root wrapper routes them. In development, a stamped action for an id that is neither shown nor parked is dropped with `console.error`.                                                                                                                  | `TwoSessions.test.tsx`; `scope.test.ts` "a thunk started in A keeps writing to A after switchSession"                                                       |
| 2   | A save under the wrong id, or one session's history saved as another's                                                      | `sessionToSave` reads only the scoped `session` (`session.ts:597-635`); `sessionDelta` keyed per session (pull request 2). Known gap: `sessionToSave` takes `window.workspacePaths?.[0]` (`session.ts:606`), not the runtime's workspace, which matters only once runtimes from other workspaces exist **(inferred: none in MS1)**. | The save spy in `TwoSessions.test.tsx`; `sessionDelta.test.ts`                                                                                              |
| 3   | An approval resolved in the wrong session, or a host update (apply state, partial output) applied to the wrong history      | Approve buttons carry their runtime id; `callToolById` refuses when the call is not in its scoped history; `updateApplyState` and `toolCallPartialOutput` are routed by tool call owner (pull requests 4 and 5)                                                                                                                     | `useRuntimeRouting.test.tsx`; a case in `SwitchKeep.test.tsx` that clicks Allow after a switch                                                              |
| 4   | One session live twice: parked plus loaded from disk, or sidebar plus full-screen panel                                     | `loadSession` and tab switches check `selectRuntime` first; "open in new window" closes the sidebar runtime; the #1330 write lock across webviews                                                                                                                                                                                   | `SwitchKeep.test.tsx` "History open of a parked session unparks it, no `history/load`"                                                                      |
| 5   | Leaked aborters and orphan work: a closed runtime's stream, subagents or Loop workers keep running                          | `closeRuntime` aborts the runtime's `streamAborter`; subagents are already linked to it (`runSubagent.ts:986-990`); Loop workers abort by session (pull request 2); a tombstone `getState` makes in-flight thunks exit                                                                                                              | `scope.test.ts` "closing a parked runtime aborts its scripted stream" (`aborted()` true)                                                                    |
| 6   | Hidden work hangs because its driver lived in the UI (queue, Loop, decision timers, queue save)                             | Headless drivers per live runtime (pull request 4)                                                                                                                                                                                                                                                                                  | `BackgroundQueue.test.tsx`; the parked-Loop case in `LoopMode.test.tsx`                                                                                     |
| 7   | Model, tools or prompt cache crossed between sessions                                                                       | `promptCache` and `requestPartsKey(sessionId, model)` are already per session; the model is pinned per runtime (pull request 6). Tool policies stay window-global on purpose (question 4).                                                                                                                                          | `streamResponse_modelPin.test.ts`                                                                                                                           |
| 8   | Stop, Esc or the IDE's `setInactive` stops a hidden session, or every session                                               | Those entry points run under the shown session's scope (middleware); `abortLoopWorkers` is keyed                                                                                                                                                                                                                                    | `StopConfirm.test.tsx` gains "Stop in B leaves A streaming"                                                                                                 |
| 9   | redux-persist writes or restores a half state: parked runtimes with dead AbortControllers, or a working status after reload | `blacklist: ["runtimes"]` with only `runtimes.index` persisted; version 4 migration; restore marks index entries `stopped`                                                                                                                                                                                                          | `store.persist.test.ts`                                                                                                                                     |
| 10  | Memory growth: each runtime holds its history and `checkpoints` (pre-edit file snapshots, `sessionSlice.ts` `checkpoints`)  | Idle runtimes are evicted beyond 5 (least recently used, saved first); the request cap limits live ones; only the newest prompt log is kept (`sessionSlice.ts:650-662`)                                                                                                                                                             | A unit test of eviction order in `runtimesSlice`; a memory check with 3 runtimes of 200 turns in the Windows Sandbox harness **(inferred, to be measured)** |
| 11  | Re-render storms: every hidden chunk wakes every `useAppSelector`                                                           | Selectors on `state.session` return the same references, so React skips renders. If profiling shows cost, hidden runtimes' `streamUpdate` is coalesced per animation frame in the scope's dispatch **(inferred, to be measured)**.                                                                                                  | A profiler run in the sandbox with 3 streams                                                                                                                |
| 12  | Two sessions editing one checkout at once (no worktrees until MS3)                                                          | `fileLock` serializes per file (`fileLock.ts:10`); diffs are keyed by tool call id; MS1 adds a window writer token (question 7)                                                                                                                                                                                                     | `SwitchKeep.test.tsx` "a second session's edit waits while another's diff is open"                                                                          |
| 13  | Status stuck at `working` after a crash or an evicted runtime                                                               | Status derived live; core status written on transitions; the reload reconcile (section 4.5); MS0a lease                                                                                                                                                                                                                             | `status.test.ts`; `store.persist.test.ts`                                                                                                                   |

## 8. Open questions for the owner

| #   | Question                                                                                           | Recommendation                                                                                                                                                                             |
| --- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Does the session on screen count against the running cap?                                          | No. The cap is on background model requests (3 minus 1), so the person's own send never waits behind hidden work. Local one-slot servers are the exception and share the server semaphore. |
| 2   | Is the chat model per session or per window?                                                       | Per session. It is set when the session first sends; the picker changes only the session on screen. Mode is already per session (`sessionSlice` `mode`).                                   |
| 3   | `sessions.onSwitch` default during rollout                                                         | Ship pull requests 7 to 11 with the default `stop`, which is today's behaviour, and flip to `keep` (D6) in pull request 12, when badges and approval notices make background work visible. |
| 4   | Do tool-policy changes apply to sessions already running in the background?                        | Yes, at their next call. Policies are the person's, window-wide. Show the level on each row so a looser level is never silent.                                                             |
| 5   | May the person approve from a row without opening the session?                                     | Not in MS1. The notice and the row open the session, and the person approves with the call in view. Revisit with the Needs you list (MS5, O18).                                            |
| 6   | Session tabs are off by default (`ui.showSessionTabs`). Where do people see a second live session? | Show tabs automatically while two or more runtimes are live, and always show the Sessions group in the agents panel and the badges in History.                                             |
| 7   | Before MS3's worktrees, may two sessions edit the same checkout?                                   | One writer at a time, per D9. A window-level writer token: a second session's edit tool waits with status "waiting for the checkout"; reads run in parallel.                               |
| 8   | Pause on a streaming reply: let it finish, or cut it?                                              | Let it finish. Its tokens are paid for, and cutting it would leave half a tool call. Stop is the verb that cuts.                                                                           |
| 9   | How many idle parked runtimes are kept in memory?                                                  | 5, least recently used evicted after a save. A switch back reloads from disk as today.                                                                                                     |
| 10  | What does the IDE's "stop" (`setInactive`) and Esc stop?                                           | The session on screen only. A "Stop all" lives in the agents panel's Sessions group.                                                                                                       |
