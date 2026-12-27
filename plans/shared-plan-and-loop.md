# A shared plan, and Loop rebuilt on it

Last updated: 2026-12-20. Status: research and plan; nothing built. Companion to [`multi-session.md`](./multi-session.md): that note makes a subagent a child session with its own worktree; this one makes the plan an object those sessions can read, claim steps from and report on, and then rebuilds Loop as "run this plan" on both. It does not edit `ROADMAP.md`; proposed rows are at the end.

Earlier notes: [`task-planning.md`](./task-planning.md), [`loop-mode.md`](./loop-mode.md), [`loop-reliability.md`](./loop-reliability.md), [`loop-budgets.md`](./loop-budgets.md), [`research/area-loop-planning-waves-reliability.md`](./research/area-loop-planning-waves-reliability.md), [`stuck-calibration.md`](./stuck-calibration.md).

## The ask

1. Plan mode should be improved so that agents can interact with the plan: read its structure, revise it, annotate it, claim a step and report on it.
2. That makes it possible to redesign Loop, which is ill-conceived and needs a lot of work.

## What is true today

Measured in the code on 2026-12-20 (`main` at 2.72.0).

### A plan is three things, loosely linked

- A markdown file `.continuous/plans/<slug>.md`, a pointer to it on the session (`Session.planFile`), and the session's task list (`Session.taskPlan`).
- They meet by one-way copies at three moments: when the plan is presented, at Build, and at Loop start. There is no file watcher. In the IDE nothing writes status back to the file; in the CLI only `plan build` does, and only the checkbox character. Edits in the IDE's task panel never reach the file.

### What an agent cannot do with a plan

- **See its structure.** After presenting, the model gets a tail block of `[x] id. text` only. Dependencies (`after:`), checks, files and decisions are invisible unless it re-reads the file. In Plan mode the block is not sent at all, so during Keep planning the model cannot see what the person changed in the panel.
- **Revise or annotate it.** The `task_list` tool's schema has text, status and a note that means "why blocked or cancelled". It cannot set a dependency, a check or files, and has no field for a result. The only way to change the plan is to present the whole thing again, which resets the list. The build message says "do not edit the plan file unless I ask".
- **Work on it with anyone else.** Exactly one item may be in progress (`core/util/taskPlan.ts:276-281`). There is no owner on an item, no version on the list, and a stale write wins. Ids are small numbers per list. Subagents are denied the task list and plan tools outright, because a child's write lands in the parent's session and would replace or demote the parent's items.
- **Enter Plan mode, or be reminded in it.** Only the person enters Plan mode. A Plan turn that ends without presenting gets no nudge; the nudge exists only for Loop re-plans.

### Two probable bugs found on the way (inferred from the merge code, not yet reproduced)

- In agent mode, when the model resends every open item, the items are rebuilt from its input, which has no `check`, `after`, `files`, `model` or `budget`. Those are lost from the session's list. Under `plan build` the completion gate reads `check` from that list, so checks would stop being enforced.
- In the IDE panel, a reorder or delete passes stored dependency ids back through a function that reads them as 1-based positions, so dependencies shift or fail validation.

### Loop as built

- **A second agent runtime.** About 34,000 lines in 128 files with tests. `core/util/loopMode.ts` alone is 4,208 lines. Loop has its own item state mirrored into the task list, its own worker runner, its own worktree prefix, its own question inbox and grants over the permission system, its own repeat guard and turn limit apart from the shared stuck signals, about nine budget files, and a CLI driver that duplicates the IDE's. 37 GUI files outside Loop special-case it.
- **The harness drives.** `advanceLoop` decides what runs next. The model's only lever is `finish_item`, described as "the only way to end a turn", and models use it unreliably: one recorded local-model session made 12 `finish_item` calls in 1,113 steps and used 84.3M prompt tokens, about 39M of them in a 520-step spiral that Loop's own guards did not stop (`stuck-calibration.md`).
- **Parallel work is destructive.** A worker's patch is applied straight into the person's checkout with no review, and inline item edits are auto-accepted. A refused patch, a stop, a timeout or a stream stall discards the worktree and reruns the item inline, paying twice. There is no three-way merge. The check runs after the patch is in the checkout. Nobody can talk to a worker, and workers refuse every approval. No run has measured a wall-time gain (N1).
- **Workers have no lifetime.** They are an in-memory map. A reload or a session switch kills them and leaves their worktrees.
- **Checks can be gamed.** They are shell commands the model writes and can rewrite at re-plan. In three of six recorded fix-forward runs the model reported an item stuck and then replaced its check. There is no baseline run and no tamper detection.
- **IDE and CLI diverged.** The progress file and the clean-state note exist only in the CLI.

## Design

### 1. The plan is one object with one home

The plan file stays the home: `.continuous/plans/<slug>.md`, readable and editable by the person, in the workspace (decided 2026-11-15). What changes is who owns it at run time. A plan service in core holds each open plan, is the only writer of the file, and watches it for the person's edits. Sessions hold a pointer and a revision, not a copy. The task list a session shows is a view of the plan.

- **Revision.** The plan has a `rev`. Every write names the rev it read and is one operation on one step or one field, not a whole-list replace. A stale write is refused with the current step in the answer, so the writer can decide again. The person's edit to the file is a write like any other and wins at once, as decided in `task-planning.md`.
- **Ids.** A step's id is unique in the plan and never reused: a short slug minted by the service. Existing `<!-- id: N -->` plans load as they are.
- **A step carries** text, status, `after`, `check`, `files`, `model`, `budget` (all exist), and new: `owner` (a session id), `result` (summary, files changed, branch, usage), `notes` (dated, each with its author), and `attempts`.
- **Status** per step: pending, claimed, in progress, checking, done, failed, blocked, cancelled. "Exactly one in progress" becomes "at most one per owner".
- **A work log** at the end of the file, written by the service: who claimed, finished or failed what, and each check's verdict. This is the CLI's progress file (Y1) made part of the plan and available in every host.

### 2. What an agent can do with a plan

Operations replace the whole-list `task_list` tool. The old tool stays as an alias for one release and maps onto them.

| Tool           | Who                                                           | What                                                                                                                                                                                      |
| -------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plan_read`    | any session with the plan                                     | The plan with structure: steps, dependencies, checks, owners, results, open decisions. The tail block grows to show these too                                                             |
| `plan_next`    | the coordinator                                               | Steps that can start now, and which of them can run side by side (dependencies done, `files:` not overlapping). The pure functions come from Loop's `nextRunnableItem` and `parallelWave` |
| `plan_claim`   | a session, for itself; the coordinator, for a child it starts | Sets the owner. Refused when the step is owned, blocked or not ready                                                                                                                      |
| `plan_update`  | the owner of a step                                           | Status, a note, a result. Marking a step done runs its check first (below)                                                                                                                |
| `plan_edit`    | the coordinator                                               | Add, split, reorder or cancel steps, set dependencies and files. Changing or removing a check, or cancelling a step someone owns, asks the person                                         |
| `present_plan` | a session in Plan mode                                        | As today: propose a new plan for the person's Build or Keep planning                                                                                                                      |
| `enter_plan`   | a session in Agent mode                                       | Asks the person to switch to Plan mode when the work turns out to need one. Never switches by itself                                                                                      |

A child session gets `plan_read` and `plan_update` for the step it owns, nothing else. It never sees `plan_edit`. Each tool is a policy-area entry, so permission levels treat it as data.

Plan mode itself gets three fixes: the plan block is sent in Plan turns, so the model sees the person's edits; a Plan turn that ends without presenting or asking gets the nudge Loop re-plans already have; and Keep planning with typed feedback behaves the same in the IDE and the CLI.

### 3. Checks belong to the plan

- A step's `check:` is run by the harness when its owner marks it done, through the audited check runner Loop has (`core/util/loopCheckRun.ts`), in the checkout where the work was done: the child's worktree for a child, before any merge.
- A check can be added by a model. It can be changed or removed only with the person's yes. The weak-check lint and the re-plan guard (`replanConcern`) move here.
- A baseline run of each check when the plan starts (Y4), so a check that already fails is flagged instead of sinking every step.
- A step whose work edited a file its check reads is flagged for the person (Y8).
- The same gate applies in the IDE, the CLI and `plan build`. Today it exists only in Loop and in `plan build`.

### 4. Loop becomes "run this plan"

Loop stops being a runtime. Running a plan is a session doing ordinary work with the plan tools and child sessions.

| Loop today                                              | After                                                                                                                                                                             |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Item state mirrored into the task list                  | The plan's steps, one source                                                                                                                                                      |
| The harness picks the next item (`advanceLoop`)         | The coordinator session reads `plan_next` and decides. The harness only keeps it going: when its turn ends with runnable steps and budget left, it is sent the current plan state |
| `finish_item`, `hold_question`, `remind_me`             | `plan_update` with a result; the ordinary question tool; plan notes                                                                                                               |
| An inline item with a sliced history                    | The coordinator does the step itself, or starts a child in the same checkout for a fresh context                                                                                  |
| A wave of workers                                       | Child sessions, one per step, each in a worktree, in the background; the coordinator waits for them (`multi-session.md` MS3, MS4)                                                 |
| Patch applied into the checkout, discarded on refusal   | The child's check runs in its worktree; the coordinator merges the branch; the person reviews the merge as one diff; a conflict keeps the branch                                  |
| Workers refuse approvals; questions collect in an inbox | The child asks. It shows "needs you" and the person opens it. The Needs you tray lists every session's questions                                                                  |
| Workers die on reload or switch                         | Children are sessions: they persist, come back stopped and resume                                                                                                                 |
| Re-plan as a state, every three items                   | The coordinator edits the plan when it needs to; edits that weaken it ask                                                                                                         |
| Loop budgets and autonomy levels                        | One budget for the session tree; a step's budget is its child's cap; the existing policy areas, with no Loop-only levels                                                          |
| Loop's own repeat guard                                 | The shared stuck signals, in any session                                                                                                                                          |
| `cn serve` loop verbs                                   | The session and plan routes                                                                                                                                                       |

What the person sees: **Run plan** on a plan (in place of "Build in a loop"), with one choice up front, attended or unattended. Unattended means the coordinator does not stop to ask: a question is recorded on its step, the step is marked blocked, and work continues on the steps that do not depend on it. The plan view shows each step's owner and state, and each child is a row in the session list. Stop on the plan stops the coordinator after the tool call in flight and pauses its children; nothing is discarded.

Kept from Loop: the worktree helper, the audited check runner, the check lint and re-plan guard, the budget functions (usage, cap, item budget, split, wait-time exclusion), the overlap check on `files:`, the structured outcome (done, waiting, stuck, later, with blocker and needs) as the shape of a step's result, the cache lesson (plan block after the step prompt), the Needs you tray and the plan tree.

Removed once the replacement is in: most of `loopMode.ts`, the three loop tools, the IDE and CLI drivers, the worker runners, the `loopItem` subagent role, the Loop fields on the session, the Loop special cases in the stream and tool pipeline, the CLI `loop/` directory and `serve.loop.ts`, and their tests. Roughly 25,000 of the 34,000 lines.

### 5. What stays the person's

- Build and Run plan are the person's. A model proposes; it never starts a run or leaves Plan mode by itself.
- A check changes only with the person's yes.
- Merging a child's work shows the person a diff. Nothing reaches the checkout unreviewed, which is stricter than Loop today.
- Approvals are never answered by a model.

## Phases

| Phase | Scope                                                                                                                                                                                                                   | Depends on                 | Size   |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------ |
| SP0   | The two bugs (lost step attributes on a full update; dependency ids read as positions), each with a test that fails first. The plan block shown in Plan turns. The Plan-turn nudge. The task-list description corrected | none                       | S      |
| SP1   | Plan service in core: one writer, file watch, `rev` and per-step operations, stable ids, status written back to the file in both hosts, the work log. The task list becomes a view. No new model tools yet              | SP0                        | L      |
| SP2   | `plan_read`, `plan_update`, `plan_edit`, `plan_next`, `enter_plan`; structure in the tail block; `task_list` as an alias. Checks as a plan gate in every host, with baseline and tamper flag                            | SP1                        | M to L |
| SP3   | Owners and results on steps; `plan_claim`; a child session gets its step and may read the plan and report on it                                                                                                         | SP2, MS2                   | M      |
| SP4   | Run plan: the coordinator with children in worktrees, check before merge, merge review, attended and unattended, tree budget, shared stuck signals. Behind a setting beside the old Loop                                | SP3, MS3, MS4, MS5b        | L      |
| SP5   | Loop removed: Run plan is the only path, old sessions with a loop load as a plan with its statuses, docs rewritten, Tracks N, T and Y rows closed or moved                                                              | SP4, a measured comparison | M      |

SP0 to SP2 do not depend on multi-session and can start now. SP3 onward needs child sessions.

SP5 needs evidence first: the same plans run through old Loop and through Run plan on at least one cloud and one local model, comparing steps completed, checks passed, tokens and wall time. Loop has never had that measurement (N1); the replacement should not ship without it.

## Risks

- **The model as coordinator can stall or wander** where the harness could not. The keep-going rule, the stuck signals and the tree budget are the guard; the recorded 520-step spiral is the test case.
- **Small models and many tools.** Five plan tools replace one. Models that wrote `present_plan` as text will not do better with more. The alias and a short-form profile must stay, and the bench scenarios (`plan-deps`, `loop-basic`, `loop-fix-forward`) must run on a small model before SP2 is the default.
- **The file as the home** means a watcher and a writer on the same file. The lock and atomic write of #1330 are the base; an editor's save racing the service is the case to test.
- **Tokens.** A coordinator turn between steps costs more than a harness decision. The plan block must stay cache-stable.
- **Migration.** Sessions saved mid-loop must load. SP5 keeps a reader for the old state.
- **Scope.** This is a rewrite of a feature people may be using. Old Loop stays until SP5's comparison says otherwise.

## Decisions

| ID  | Question                                                                       | Recommendation                                                                                                    |
| --- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| P1  | Is the plan file the home of the plan, with a core service as its only writer? | Yes. The alternative, a plan in session state with the file as an export, is what drifts today                    |
| P2  | Who drives a run: the coordinator model, or the harness as in Loop?            | The model, with a harness keep-going rule and budgets. This is the heart of the redesign                          |
| P3  | Is Loop replaced or repaired?                                                  | Replaced, after SP4 runs beside it and SP5's comparison. Stop adding to Tracks N, T and Y meanwhile, except fixes |
| P4  | May a model change a check?                                                    | It may add one. Changing or removing one asks the person, at every permission level                               |
| P5  | May a model enter Plan mode?                                                   | It may ask (`enter_plan`). The switch is the person's                                                             |
| P6  | Unattended runs: what happens to a question?                                   | The step is blocked with the question recorded, and independent steps go on. No model answers for the person      |
| P7  | Does the name "Loop" survive?                                                  | The infinity mark stays as the sign of a running plan; the mode entry becomes Run plan                            |
| P8  | Does `task_list` stay?                                                         | As an alias for one release, then only the plan tools                                                             |

## Proposed rows

For a new Track SP in `ROADMAP.md`, after Track MS.

| ID   | Scope                                                                                    | Depends on      |
| ---- | ---------------------------------------------------------------------------------------- | --------------- |
| SP0a | Keep step attributes on a full task-list update                                          | none            |
| SP0b | Panel reorder and delete keep dependencies                                               | none            |
| SP0c | Plan block in Plan turns; the Plan-turn nudge; description fix                           | none            |
| SP1a | Plan service: single writer, watcher, `rev`, per-step operations, stable ids             | SP0, #1330      |
| SP1b | Status and work log written to the file in IDE and CLI; the task list as a view          | SP1a            |
| SP2a | `plan_read`, `plan_update`, `plan_edit`, `plan_next` as policy areas; richer tail block  | SP1a            |
| SP2b | Check gate in every host; check changes ask; baseline; tamper flag                       | SP1a            |
| SP2c | `enter_plan`; one Keep planning contract in IDE and CLI                                  | SP0c            |
| SP3a | `owner`, `result`, `notes`, `attempts` on steps; `plan_claim`; one in progress per owner | SP2a            |
| SP3b | A child session reads the plan and reports on its step                                   | SP3a, MS2a      |
| SP4a | Run plan: coordinator, children in worktrees, check before merge, merge review           | SP3b, MS3, MS4a |
| SP4b | Attended and unattended; keep-going rule; tree budget; shared stuck signals              | SP4a, MS5b      |
| SP5a | Measured comparison of Loop and Run plan                                                 | SP4b            |
| SP5b | Remove Loop; migrate saved loops; docs                                                   | SP5a            |
