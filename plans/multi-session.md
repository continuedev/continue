# Multi-session mode: subagents that write, and sessions you can switch between

Last updated: 2026-12-20. Status: research and plan; nothing built. This note re-sequences rows that already exist in [`ROADMAP.md`](./ROADMAP.md) (Tracks O, SES and NI9) around one goal, and adds the rows that are missing. It does not edit the ROADMAP; the proposed rows are in [Proposed rows](#proposed-rows) and the owner's calls are in [Decisions](#decisions).

Earlier notes this builds on: [`parallel-agents.md`](./parallel-agents.md) (A1 to A8), [`research/session-messaging-and-management.md`](./research/session-messaging-and-management.md) (SD-1 to SD-10), [`research/subagent-sessions-phase2.md`](./research/subagent-sessions-phase2.md) (P2a to P2i, PD-1 to PD-8), [`research/next-improvements-2026-11.md`](./research/next-improvements-2026-11.md) §3.2 (NI9).

## The ask

1. Subagents are too restricted. They are kept away from edits so they cannot step on each other. Let them write, with coordination: divided work, or a worktree and branch each, and the parent session merges.
2. A subagent is started and then assumed to finish. The person cannot open it, answer its questions or keep working with it afterwards.
3. Move to a multi-session mode: subagents are independent sessions in the workspace, and the person switches between them.
4. Session tools for the model: rename, start, archive, delete and the like, building on pin and rename.
5. Controls for what happens on a switch: keep the other session running in the background, or pause it.

## What is true today

Measured in the code on 2026-12-20 (`main` at 2.72.0).

### Why subagents do not edit

- In the IDE the block is structural, not a policy. `resolveSubagentTools` (`core/subagents/tools.ts:141-188`) removes `edit_existing_file`, `single_find_and_replace` and `multi_edit` with the reason `needs-diff-review`: those edits are shown as a diff in the parent's chat, keyed to the parent's tool call, and a child has no such call. Core also refuses the exact edits unless the call carries its own `workspaceDirs` (`core/tools/implementations/exactEdits.ts:15-30`).
- The tool description tells the model the same thing: "independent pieces of read-only work ... Do not use one ... for edits" (`core/tools/definitions/subagent.ts:29-34`). The only built-in agent, Explore, is read-only by its allow-list.
- It is not airtight. A custom agent with no `tools:` line keeps `create_new_file` and `run_terminal_command`, under the parent's policies.
- The CLI has no read-only rule. A CLI subagent gets the parent's policies, and "ask" becomes "refuse" when no prompt can be shown. CLI subagents run strictly one at a time, because the run swaps process-wide services (`extensions/cli/src/subagent/executor.ts:171-182`).
- A writing subagent already exists under another name. Loop mode's parallel workers run `driveSubagent` with exact edits in their own worktree, and the parent applies each worker's patch one at a time (`core/util/worktree.ts`, `gui/src/redux/thunks/loop.ts:731-781, 1036-1139`). The apply is `git apply`, not a merge: it refuses when the person touched a file since the wave started.

### Why a subagent cannot be worked with afterwards

- A child has no session of its own. Its state is a `SubagentRunState` on the parent's tool call (names and summaries, never tool output). The full conversation lives in the webview's memory while it runs and is then gone. The agents panel says so: "A subagent cannot be resumed: its conversation is kept only while it runs".
- The person can message a live run from the agents panel (#849) and approve its tool calls on its card. The card itself has no input. The child's prompt says "You cannot ask the person questions".
- The parent's turn blocks until every child finishes. There is no background run.

### Why one window runs one session

- Core is already fine: storage and saves are keyed by session id and stream aborts by message id.
- The webview is the limit. `sessionSlice` is one flat object with one `streamAborter`. Every switch (new, load, fork, tab) goes through the `newSession` reducer, which aborts the stream, the subagents and the Loop workers (`sessionSlice.ts:1381-1386`). `confirmSessionSwitch` offers "stop it" or "don't switch".
- The stream pipeline reads `getState().session` live, so a stream left running across a switch would write into the wrong session and save it under the wrong id.
- A pattern to reuse exists: `driveSubagent` runs a whole conversation outside the store by applying `sessionSlice.reducer` to a local object (`runSubagent.ts:274, 467-469`).
- The CLI holds one session per process in `cn`, `cn serve` and ACP.

### Session operations

- Built for the person: load, save, rename, pin, fork, trash and restore, archive. Archive in the GUI is still a webview flag, not core's `history/archive` (SES3, partly built).
- Built for the model: `list_sessions` and `send_message`, only between subagents started in the same reply (SES1).
- Missing: start in background, stop or pause a session, a status per session, and any model tool that starts, stops, renames or archives a session.
- The open-session lease has no heartbeat and treats only the newest session of a process as open. A background session would look closed to cleanup. PR #1330 (multi-window stages 0 to 2) adds the write lock; its stage 3 is the lease.

## Design

### 1. One concept: a session, which may have a parent

A subagent becomes a session with a `parent` (session id and tool call id), an `agent` (the definition name) and a `workspace` (below). It is stored with the same writer as any session, so it gets the log, the blobs, the lock of #1330, rename, pin, archive and trash without new code paths. The History list hides child sessions under their parent row by default.

This replaces the sidecar transcript of phase 2 (P2a) with a real session file. The privacy point of PD-2 stands: a child's tool output reaches disk for the first time. See decision D2.

What the parent's history keeps is unchanged: the child's report, framed as untrusted, never its tool output. Deleting a child never rewrites the parent.

### 2. Per-session runtime in the window

Each live session gets its own runtime: stream aborter, streaming flag, queue, cache record, usage, loop and compaction state. The active session is the one the chat shows; the others keep running as `LocalSession` objects driven by the same reducers, the pattern `driveSubagent` already uses. Stream, tool-call, checkpoint and save code takes an explicit session id.

A session has a status: working, needs you (approval, question, held plan), done, failed, stopped, paused. Tabs, History rows and the agents panel show it. A waiting approval in a hidden session shows on its row and in the Needs you list (O18), and uses the approval notice of 2.72.0.

The webview is the host for this phase (NI9 phase 1, decided 2026-11-15). A reload still interrupts running sessions; they reload stopped, with their history, and can be resumed. Moving the host out of the webview (`cn serve` per agent, O2) is a later phase and decision D1.

### 3. What happens on a switch

A setting, `sessions.onSwitch`, shown with its real default:

| Value            | Meaning                                                              |
| ---------------- | -------------------------------------------------------------------- |
| `keep` (default) | The session you leave keeps running in the background                |
| `pause`          | It finishes the tool call in flight, then waits; Resume continues it |
| `stop`           | Today's behaviour                                                    |
| `ask`            | Ask each time, with the three choices above                          |

Pause is the interrupt verb of SES7 without delivering the queue. A cap on sessions running at once follows the provider's capacity (O35, O37), with the constant 3 until that is built; a session over the cap is queued and says so.

### 4. Workspaces: how children write without stepping on each other

Each session has a workspace of one of three kinds, recorded in its metadata and shown on its row:

| Kind       | Who gets it                                        | Writes                                                                                                              |
| ---------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `shared`   | The person's own sessions; read-only children      | As today, with diff review. One writing session per checkout at a time; a second one waits or is offered a worktree |
| `worktree` | A child that writes; a person's session on request | Its own branch `continued/<slug>` and checkout. Edits apply directly; each turn ends in a commit on the branch      |
| `none`     | Not a git repository                               | Children stay read-only unless the parent runs them one at a time under the single-writer rule                      |

The coordinator is the parent session:

- It divides the work in the prompts it writes. The subagent tool's description says when to use a writing child and that two children should not be given the same files.
- When a child ends, its report carries the branch, the files changed and the diff size. The parent calls `merge_session` to bring the branch into its own checkout. A clean merge is shown to the person as one diff to review. That is stricter than Loop today, where a worker's patch is applied to the checkout with no review. A conflict stops and lists the files; the parent may resolve it in its own checkout, under its own edit policy, or hand it to the person.
- Nothing merges without that step. Discarding a child removes its worktree and branch after a warning that names unmerged commits.

This is O3 (worktree service) grown from `core/util/worktree.ts`, with merge-by-branch in place of patch-apply (decision D3), plus O4 and A4 (the `isolation: worktree` and `background` fields that agent files already carry and the loader drops).

Built-in agents become two: Explore (read-only, shared) and a writing agent (worktree). A definition can still only narrow its parent's tools.

### 5. Working with a child after it starts

- **Open it.** A child opens as a full session in the chat, with a breadcrumb back to its parent (PD-4). The input works: a message goes to its queue as a steer while it runs, or resumes it when it has ended (SES4, P2e).
- **It can ask.** The child gets an `ask` tool. The question sets the session to "needs you" and waits. The person answers in the child; a model parent may answer only when the person has allowed that for the session (O7 `ask_parent`). An answer from a model is never an approval.
- **Background.** With `background: true`, or when the parent asks for it, the subagent tool returns a handle at once and the parent's turn continues. The report arrives as a report item at the parent's next boundary (SES5, PD-8). The parent can `send_message` to it, `wait_for` it, or `stop_session` it.
- **Approvals** stay with the person and show in the child and in the Needs you list.

### 6. Session tools for the model

| Tool              | Scope                                                                                | Default policy                                             |
| ----------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `list_sessions`   | Own children, then the window's sessions by title and state only (SES10)             | Allowed                                                    |
| `start_session`   | A child, with agent, prompt, workspace kind, background, budget; depth 1 (SES14, O6) | Allowed for read-only; asks for a writing child at Careful |
| `send_message`    | Own children and siblings; other sessions through the inbound gate (SES8)            | As SES1                                                    |
| `wait_for`        | Own children                                                                         | Allowed                                                    |
| `stop_session`    | Own children only; a stop by the person is never undone by a model (SES6)            | Allowed                                                    |
| `merge_session`   | Own children's branches into the parent's checkout                                   | Asks; the diff is the review                               |
| `rename_session`  | Itself and own children                                                              | Allowed                                                    |
| `archive_session` | Own children that have ended                                                         | Allowed                                                    |
| `pin_session`     | Not offered: pinning is the person's own ordering                                    | n/a                                                        |
| `delete_session`  | Own children, to the trash (restorable 7 days), refused when unmerged commits exist  | Asks (decision D5)                                         |

Each tool gets a policy-area entry, so the permission levels and presets treat it as data, with no special case per level. The person gets the same actions on rows: Rename, Pin, Archive, Stop, Pause, Resume, Open, Merge, Discard.

### 7. Safeguards kept

- A child is never more permissive than its parent, and "ask" never becomes "allow".
- A child's tool output never reaches the parent's context; its report is framed as untrusted.
- Messages between sessions are marked as from an agent, rate-limited, and never count as approval.
- A budget per child and per tree (Track T, O13); a child that makes no progress is marked blocked.
- The agent map stays an allow-list of names and states.
- Worktree setup commands stay behind project trust.

## Phases

Sizes are rough. Each phase is releasable on its own and each names the existing rows it carries.

| Phase | Scope                                                                                                                                                                                                                                      | Carries                          | Depends on             | Size   |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- | ---------------------- | ------ |
| MS0   | Groundwork. The lease becomes an explicit open set per process with a refresh while a session runs (multi-window stage 3). Archive moves to core. A `status`, `parent`, `agent` and `workspace` on session metadata, written by nobody yet | SES3, #1330 stage 3              | #1330                  | M      |
| MS1   | Per-session runtime in the webview. Two sessions stream at once in a gui test. `sessions.onSwitch` with keep, pause, stop, ask. Status badges on tabs and History rows. Approvals of a hidden session reachable from its row               | NI9 phase 1, SES7 (pause)        | MS0                    | L      |
| MS2   | A subagent is a child session: its conversation is saved as a session with a parent, nested in History, opened in the chat with a working input, resumed after it ends. Blocking behaviour for the parent is unchanged                     | P2a, P2e, SES4, O15, PD-2, PD-4  | MS1                    | L      |
| MS3   | Writing children. Worktree service in core with merge by branch, one writer per checkout, cleanup. `isolation` and `background` parsed on agent files. A built-in writing agent. `merge_session` and Discard. New tool description         | O3, O4, A3, A4 (isolation)       | MS2                    | L      |
| MS4   | Background children and the session tools: handle at once, report item at the next boundary, `start_session`, `wait_for`, `stop_session`, `list_sessions` beyond the batch, rename, archive, delete to trash, the child's `ask` tool       | SES5, SES6, SES10, SES14, O6, O7 | MS3 (for writers), MS2 | M to L |
| MS5   | Needs you list across sessions, budgets per tree, capacity-based cap, Start in background and New session in a worktree for the person                                                                                                     | O18, O13, O35, O37, NI9 phase 2  | MS1, MS3               | M      |
| MS6   | CLI and server parity: a session map in `cn serve` and ACP, `/sessions` routes, CLI subagents on core's definitions with per-session services so they can run in parallel and in worktrees                                                 | SES9, O30, O2                    | MS2, MS3               | L      |
| Later | Build in parallel from plan files, best of N, checkpoints bound to a run, cross-window message bus, keep warm                                                                                                                              | A5, A6, A8, SES8, SES12          | MS4, MS5               |        |

The shortest path to "subagents can write" alone is MS3's worktree half on today's blocking subagents, reusing the Loop worker path. It skips MS1 and MS2 and gives writing children that still cannot be opened or resumed. That is option B in decision D4.

## Risks

- **MS1 is a rewrite of the chat's core state.** Every stream, tool and save path reads the one active session. It needs the multi-window tests of #1330 as a model: tests that run two sessions at once and fail on today's code first.
- **Reload ends background work** while the webview is the host. Sessions come back stopped and resumable, but a long unattended run is only as durable as the window.
- **Disk and privacy.** Child sessions put tool output on disk, and worktrees cost space (this machine already holds about 50 GB of agent worktrees). Cleanup and a cap are part of MS3, not a follow-up.
- **Merge conflicts fall to the coordinator.** A model resolving conflicts in the person's checkout is an edit like any other and goes through the same review, but it is where wrong merges will come from.
- **Tokens.** Parallel writing agents cost several times one agent. Budgets (MS5) arrive after writers (MS3); MS3 needs at least a per-child turn and token cap, which exists (`maxTurns`).
- **Local servers with one slot** thrash with more than one live conversation. The cap must hold before MS1 ships for those providers.
- **Overlap in flight:** #1302 and #1330 both touch `core/util/history.ts`; #1322 touches the History badge; MS0 touches all three areas.

## Decisions

| ID  | Question                                                                         | Recommendation                                                                                                                      |
| --- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Where do background sessions run?                                                | In the webview for MS1 to MS5 (already decided for NI9 phase 1). Revisit a `cn serve` host with MS6, when the CLI has a session map |
| D2  | Is a child a real session file, and is that on by default?                       | Yes, a real session with a parent, on by default, hidden under its parent in History. This supersedes the opt-in sidecar of PD-2    |
| D3  | How does a child's work reach the parent's checkout?                             | Merge the child's branch, shown as one diff to review; conflicts stop and list files. Not patch-apply, not squash                   |
| D4  | Order: full plan (MS0 to MS4 in order), or writers first on today's subagents?   | A: in order. B gets writing children one release sooner but builds the merge UI twice                                               |
| D5  | May the model delete a session?                                                  | Only its own ended children, to the trash, and it asks. Never another session                                                       |
| D6  | Default for `sessions.onSwitch`                                                  | `keep`                                                                                                                              |
| D7  | May a model parent answer a child's question?                                    | Off by default; a per-session switch. The person always can                                                                         |
| D8  | When the folder is not a git repository                                          | Children stay read-only, and the tool says why. Sequential writers under the single-writer rule come later if asked for             |
| D9  | Does a person's own second session in the same checkout wait, or get a worktree? | Offer the choice once per start, default wait. Never two writers in one checkout                                                    |

## Proposed rows

For a new Track MS in `ROADMAP.md`, after Track SES. Existing rows keep their ids and gain a pointer to the MS phase that carries them.

| ID   | Scope                                                                                                | Depends on |
| ---- | ---------------------------------------------------------------------------------------------------- | ---------- |
| MS0a | Lease as an explicit open set with refresh; cleanup and trash read it                                | #1330      |
| MS0b | `status`, `parent`, `agent`, `workspace` on session metadata; archive in core (SES3 remainder)       | none       |
| MS1a | Session-scoped stream, tool, checkpoint and save pipeline; runtime per session                       | MS0        |
| MS1b | `sessions.onSwitch`; pause and resume; no abort on switch                                            | MS1a       |
| MS1c | Status badges on tabs, History and the agents panel; approvals reachable from a row                  | MS1a       |
| MS2a | Child sessions saved with a parent; nested in History; interrupted children reload stopped           | MS1a       |
| MS2b | Open a child in the chat with a working input; resume an ended child                                 | MS2a       |
| MS3a | Worktree service: create, commit per turn, merge, discard, cleanup, one writer per checkout          | MS0b       |
| MS3b | `isolation` and `background` on agent files; built-in writing agent; tool description                | MS3a, MS2a |
| MS3c | `merge_session` and the merge review; Discard with an unmerged-commits warning                       | MS3a       |
| MS4a | Background children: handle, report item, `wait_for`, `stop_session`                                 | MS2b       |
| MS4b | `start_session`, `list_sessions` beyond the batch, rename, archive, delete to trash, as policy areas | MS4a       |
| MS4c | The child's `ask` tool and the per-session "parent may answer" switch                                | MS2b       |
| MS5a | Needs you list across sessions; Start in background; New session in a worktree                       | MS1c, MS3a |
| MS5b | Budgets per tree and a capacity-based cap                                                            | MS1a       |
| MS6a | `cn serve` and ACP session map; `/sessions` routes                                                   | MS2a       |
| MS6b | CLI subagents on core definitions, per-session services, parallel and worktree runs                  | MS3a, MS6a |
