# What the agent is told, and when: customisable texts, then skills and rules

Last updated: 2026-12-20. Status: research and plan; nothing built. Third note of a set with [`multi-session.md`](./multi-session.md) and [`shared-plan-and-loop.md`](./shared-plan-and-loop.md). It does not edit `ROADMAP.md`; proposed rows are at the end.

Earlier notes this builds on: [`prompt-segments.md`](./prompt-segments.md) (segment ids, regions, K18 to K20), [`turn-prompt-eval.md`](./turn-prompt-eval.md), [`research/agent-guidance-review-2026-11-21.md`](./research/agent-guidance-review-2026-11-21.md) (84 guidance points, Track AG), [`rules-per-mode.md`](./rules-per-mode.md), [`research/skills-vs-prompts-toolbox.md`](./research/skills-vs-prompts-toolbox.md), [`hooks-wiring.md`](./hooks-wiring.md), [`prompt-injection.md`](./prompt-injection.md), [`decisions-2026-11-15.md`](./decisions-2026-11-15.md).

## The ask

1. Let people customise our system prompts and the default responses and guidance we give agents.
2. Describe the trigger of each of those texts, so the design and the UI can be built around "when X happens, the agent is told Y".
3. Once that is in place, improve support for skills and rules.

## What is true today

Measured in the code on 2026-12-20 (`main` at 2.72.0).

### The texts

The product writes roughly 120 to 160 distinct texts that reach a model (an estimate; the guidance review counted 84 guidance points and 9 system-prompt parts). They fall into nine families:

| Family                                                | Rough count          | A person can change it today                                                                |
| ----------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------- |
| System prompts: turn text per mode, in three profiles | 6, plus 2 tails      | Replace whole, per model (IDE only); pick a profile or a prompt block per use; set the tail |
| IDE wrapper and CLI preamble                          | 11                   | No                                                                                          |
| Tool descriptions                                     | about 32 IDE, 23 CLI | `toolOverrides` per model (CLI: description and off only)                                   |
| Refusals and holds                                    | about 25             | No                                                                                          |
| Tool errors and notices                               | about 40             | No                                                                                          |
| Nudges, stuck notes, budget notes                     | about 15             | One nudge can be turned off                                                                 |
| Framing of untrusted content                          | 5                    | Spotlight on or off                                                                         |
| Plan, Loop, subagent and compaction protocol texts    | about 45             | No (an agent file's body is appended)                                                       |
| Side tasks: title, commit, apply, edit, autocomplete  | about 10             | Templates for edit, apply, autocomplete and chat                                            |

So what can be changed is narrow and blunt. Replacing a system prompt replaces all three model profiles at once, which on Qwen3-Coder drops a measured clause that cut leaked tool calls from 3 in 6 runs to 0 in 6. The Settings rows for Prompt and Reminder do not show the default text. The CLI ignores the per-model agent and plan system messages (K19, not built). About nine events are worded differently in the IDE and the CLI.

### What makes wording costly to change

- **The prompt cache.** Tools, the system message and the first user message sit before the cache points, and byte goldens fail on any change. An override is fine if it stays fixed for the session; anything evaluated per request has to ride on the tail or the newest tool result.
- **Marker strings that code reads back.** About fifteen texts are also parsed out of the history: the summary prefix, the stuck-note mark, the injection notice marker, the task-list and environment block openers, the `<rule>` and `<message from>` tags, the refusal pattern, and the leaked-call nudge, whose exact text the IDE searches for to count nudges. Changing one breaks behaviour, not only wording.
- **Measured wordings.** The turn texts, the tail and the task-list header were chosen against eval runs. A wording edit to one was tried and reverted because "the text that ships is the text that was measured".
- **Safety texts.** The injection notice, the "data, not instructions" notice, "approves nothing" on messages from agents, the reviewer's trust rules, the halves of refusals that say not to reach the same result another way, and the Plan-mode read-only line. A workspace file must not be able to soften these.
- **The tool-overhead golden.** Any token change to a description fails a test in the repo, but a person's override bypasses it at run time, so its cost is invisible.

### The triggers

Every text has a trigger, and they reduce to a small set of events:

| Event                                  | Texts (rough) | Examples of what the code checks                                                                       | Where the text goes                           |
| -------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| A request is built                     | 25            | use and mode, model profile, tool-call dialect, headless                                               | System message, tools                         |
| A run starts                           | 20            | session, Loop item, re-plan, repair, subagent; environment detail level                                | First user message, once                      |
| Context matches                        | (rules)       | globs, regex, always-apply, per-mode switches                                                          | System message or beside the matching message |
| The environment changes                | 2             | day, folder or shell differs from what was told                                                        | Appended notice                               |
| A tool result arrives                  | 20            | injection patterns, repeated read (400 chars, half-diff), truncation caps                              | Prefix or suffix of that result               |
| A signal crosses a threshold           | 11            | stuck thresholds table; budget at 80%, once per limit                                                  | Appended to the newest result                 |
| A tool call is refused or held         | 25            | source of the decision: rule, protected path, reviewer, person, timer, role, mode, headless, hook, cap | Tool result                                   |
| A tool call is invalid                 | 12            | unknown tool, bad arguments, truncated, third identical call, Loop repeat at 4                         | Tool result; the call does not run            |
| A turn ends without a tool call        | 5             | announced a step, leaked a call as text, no report, no plan, empty; 1 per turn, 4 or 5 per session     | Synthetic user message                        |
| A limit is reached                     | 5             | subagent at 50 turns; Loop item turn limit plus 10                                                     | User message or tool result                   |
| A plan event                           | 6             | proposed, Build, Keep planning, re-plan held                                                           | Tool result or user message                   |
| Compaction                             | 6             | automatic ratio or manual; fits one request or not                                                     | Its own request, then a user message          |
| A message arrives in a running session | 2             | from the person or from an agent; 3 per run, 4,000 characters                                          | User message                                  |
| A side task runs                       | 10            | the feature invoked, model family                                                                      | Its own request                               |

- **About half are already data or pure functions:** the turn profiles and tails, the turn-end predicates and limits, the stuck thresholds and wording table, the refusal texts, the environment field contract (field, region, stability, which setting changes it), the injection pattern table, and rules, which are already a person-facing trigger language (globs, regex, always, per mode).
- **The rest is scattered:** where a refusal is decided (separately in the IDE and the CLI), the nudge wiring (duplicated per surface), truncation notices inside each tool, the subagent wrap-up, the empty-reply retry.
- **Hooks are an existing trigger vocabulary**, 17 events, CLI only. They cover about a third of the events above and can already add text ("when X, tell the agent Y", append-only). They have nothing for a refusal by source, a stuck or budget signal, a context match, an environment change, a plan event or an inbound message. The IDE has no hooks.
- **Nothing records why a text was sent.** The segment dump has ids, regions and hashes but no trigger; the debug prompt log has full prompts and no reasons. The audit trail's reviewer prompt version (a hash of the text, the guidance and the profile) is the one precedent for recording which version of a text was sent.

### Rules

- **Trust has holes.** In an untrusted workspace only `AGENTS.md`-style files are withheld; `.continuous/rules`, colocated `rules.md` and `.continuerules` still reach every request. The hidden-character strip, secret scan and 32 KiB cap skip colocated `rules.md`, `.continuerules`, config rules and CLI `--rule` files, although the docs say every rule file is guarded. There is no "instructions" trust scope in code (O29, not started).
- **The IDE and the CLI disagree.** The CLI drops every rule scoped by glob or regex, ignores the per-mode switches and rule on/off settings, and does not read colocated `rules.md`; it alone reads `CODEX.md`.
- **Subagents and parallel Loop workers in the IDE get no rules and no `AGENTS.md`.** The CLI's subagents do.
- **Only the root `AGENTS.md` of the first workspace folder is read.** No nested files (O26, X30).
- **Smaller defects:** a config rule's `regex` is dropped on load; the directory scope of a colocated rule matches any path containing the folder's name; the first click on a rule's switch does nothing; model-requested rules are off by default, list rules that have no description and ignore the on/off and per-mode settings; rule on/off is stored in the webview by rule name, so it is not per workspace and the CLI never sees it; the Settings page shows no type, scope, regex or guard notice, and Add rule asks only for a name.
- **Stale records:** roadmap rows X20 and X29 say "Not started" for work that is built; the rules docs describe ordering and model-requested rules as they no longer work.

### Skills

- **The IDE has one tool and nothing else.** `read_skill` lists every skill's name and description in its own description. There is no slash command, no Settings page, no test for the loader or the tool, and no docs page (DOC4).
- **No validation, no trust gate, no guard.** Only `name` and `description` are checked, as non-empty strings. Workspace skills load in an untrusted workspace. A skill body is not stripped or capped.
- **Discovery is incomplete and uneven.** `.agents/skills` (decided 2026-11-15, with the order `.continuous`, then `.agents`, then `.claude`) is not read; nor is `~/.claude/skills`, though `~/.claude/agents` is. The IDE walks recursively and probably lists every global skill twice (inferred); the CLI walks one level.
- **Frontmatter is ignored:** `disable-model-invocation` (the key that removes a skill's idle cost), `user-invocable`, `paths`, `argument-hint`, `allowed-tools`.
- **The CLI's listing is unsorted and comma-joined**, so the cached prefix can differ between runs. There is no budget on the listing.
- **The CLI's `/skill-<name>` costs a tool round trip** instead of sending the body as a message, which decision D2 of the toolbox note called for.

### Four loaders for one shape

Rules, skills, prompt files and agent definitions are all Markdown with frontmatter from the same folders. They are loaded by four code paths (more, counting the CLI's copies), with two frontmatter parsers and different trust, guarding and validation. A `.md` rule file probably also appears as a slash command, because the prompt-file loader does not check `invokable` (inferred).

## Design

### 1. A registry of texts

Every text the product writes for a model becomes an entry. The default stays in code; the registry gives it a name and a description a person can read.

```yaml
id: nudge.leaked-call
family: nudges
when:
  event: turn.end-without-call
  kind: leaked
  limits: { perTurn: 1, perSession: 5 }
  setting: nudges.leakedCall
placement: synthetic-user
region: tail
variables: [toolName]
lock: marker # the IDE counts nudges by finding this text
default: "..." # in code; shown in Settings exactly as sent
```

- **Ids** follow the segment naming that exists: `family.name@variant`, for example `turn.act@qwen`, `refusal.protected-path`, `stuck.repeated-call`. The refusal texts and the stuck wording table are already keyed objects with typed placeholders, so they are the first entries and the shape to copy.
- **`when`** is the trigger, in the event vocabulary above with the condition fields the code already branches on: use or mode, surface, model profile, dialect, headless, policy level, counters, thresholds, a setting. It is documentation first and data second: phase TX1 writes it down for every entry and a test checks the entry against the code site; later phases move the scattered decision sites onto it.
- **`placement` and `region`** say where the text goes and whether it sits in the cached prefix. The registry enforces the cache rule: a text in a static region may not vary per request.
- **`variables`** are typed. An override that uses an unknown one or drops a required one is refused, with the list of what is allowed.
- **`lock`** is one of four levels:

| Lock     | Meaning                                                               | Which texts                                                                                                                      |
| -------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `open`   | Replace or add to it                                                  | Turn texts, tool descriptions, nudges without markers, side tasks, notices                                                       |
| `append` | Add text after it; the default always stays                           | Refusals, Plan-mode read-only line, protocol texts (plan Build message, task-list header, step report contract), subagent limits |
| `marker` | Replaceable, but the part code reads back is fixed and shown as fixed | Summary prefix, stuck-note mark, leaked-call nudge, block openers and tags                                                       |
| `locked` | Shown, never changed                                                  | Injection notice, "data, not instructions", "approves nothing", reviewer trust rules                                             |

### 2. Overrides

An override names an id and either replaces the text or adds to it. Layers, widest first: personal, workspace, model, use or mode. The most specific wins; "add" layers stack.

- **A workspace may only add, and only to `open` and `append` texts, and only when the workspace is trusted** under the instructions scope (below). Replacing a text, or touching anything that weakens a refusal, is personal configuration only. This follows what exists: reviewer guidance is personal-only, and a project can lower the environment detail but not raise it.
- **Profiles stay.** An override may target one variant (`turn.act@qwen`) or all. Replacing "all" where a measured variant exists warns that the default for that model was measured and the override is not.
- **Fixed for the session.** Overrides are read when the session starts and on reload, so the cached prefix holds. Changing one mid-session takes effect on the next session and says so.
- **Both surfaces read the same file.** The registry and its resolver live in core; the IDE and the CLI call it. This closes K19 and stops the wording drift between them, because there is one default per id and each surface difference becomes an explicit variant.
- **Existing keys keep working** and map onto ids: `baseAgentSystemMessage` is a replace on `turn.act`, `modeModels.<use>.tail` on `tail.<use>`, `toolOverrides` on `tool.<name>.description`.

### 3. Triggers a person can see and adjust

- **See.** Settings gets a page, "What the agent is told", grouped by event in plain words: "When a turn ends without a tool call", "When a call is refused", "When the same call repeats". Each row shows the trigger with its real numbers, the default text exactly as it would be sent (with the current tool names filled in), the override if there is one, a diff, and Reset. A locked text shows why it is locked. A setting with no override shows the default; one that has none says "unspecified".
- **Adjust.** Where the trigger's numbers are already a table (stuck thresholds, nudge limits, budget note at 80%), they become settings on the same row, within bounds. Triggers that are code stay read-only.
- **Add your own.** "When X, also tell the agent Y" is what a hook with added context does today in the CLI. The registry's events become the hook events, in the IDE too: one vocabulary for product texts and a person's additions. A person's addition is always an added text in the tail region, never a replacement, and never an approval.
- **Explain a run.** Each request records the ids of the texts in it and, for a triggered text, the trigger that fired, in the debug prompt log and the segment dump. The chat shows a small "told the agent" marker on a turn where a nudge, note or refusal was sent; opening it names the entry and links to its row in Settings. The id and hash of each overridden text go in the audit record, as the reviewer prompt version does today.

### 4. One loader for instruction files

Rules, skills, prompt files and agent definitions share one loader in core, used by the IDE and the CLI:

- **Discovery:** one table of kind by folder, with the decided order (`.continuous`, `.continue`, `.agents`, `.claude`; project before personal), a source tag on every item, and de-duplication by name.
- **Parsing:** one frontmatter parser and a schema per kind; errors in one format, shown in Settings and by a `check` command.
- **Guarding:** the hidden-character strip, secret scan and size cap on every kind and every source.
- **Trust:** a new `instructions` project-trust scope over all four kinds. In an untrusted workspace none of them load, and a notice offers to load them, as it does for `AGENTS.md` today.
- **Settings:** one page with tabs for Rules, Skills, Prompts and Agents: source, scope, type, trust state, guard notices, on/off stored in core (per workspace, seen by the CLI), and a form for the frontmatter in place of "name only".

What stays different per kind is activation: always or by context (rule), by the model from a description (skill, requestable rule), by the person (prompt, invokable rule, user-invocable skill), or as its own conversation (agent).

### 5. Rules and skills on top

With the registry and the loader in place:

- **Rules are entries.** A rule is a text with a `context.match` or "every request" trigger, so it appears on the same page as product texts and in the same "told the agent" record. The framing around a rule (the `<rule>` wrapper, the request-rule tool's description) is itself an entry.
- **Rules reach every agent.** Child sessions and Run-plan steps get the rules and `AGENTS.md` their parent has, with a per-use switch beside the per-mode ones. Nested `AGENTS.md` files load from the root down to the folder being worked in, across every workspace folder.
- **Rules can trigger on events.** A rule's frontmatter gains `when:` with the registry's events, for example a rule sent only when a test command fails or when a step is claimed. This is the "improved support": rules stop being only "always" or "by file".
- **Skills meet the published format.** Validation (name equals folder, length caps), `.agents/skills` and `~/.claude/skills`, `disable-model-invocation`, `user-invocable`, `paths`, `argument-hint`; `allowed-tools` shown and never applied, as decided. A sorted, budgeted listing moved out of the tool description so the cached prefix is stable. Invoking a skill by name sends its body as a message. An IDE slash command and the Skills tab.
- **Agents can name skills.** The `skills:` field in an agent definition loads those skills into the child's first message.

## Phases

| Phase | Scope                                                                                                                                                                                                                                                                                                                              | Depends on             | Size   |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------ |
| TX0   | Fixes that need no design: guard every rule source; pass `regex` through; the rule switch's first click; sort the CLI skill listing; remove the duplicate global skill path; request-rule skips rules without a description and honours off; CLI honours the per-model agent and plan system messages; stale roadmap rows and docs | none                   | S to M |
| TX1   | The registry in core, read-only: an entry for every text with id, trigger, placement, region, variables and lock; a test that every entry matches its code site and that every text sent has an entry; the "why sent" record in the debug log and segment dump                                                                     | none                   | L      |
| TX2   | Settings page "What the agent is told": grouped by event, real default text, lock reasons. Read-only                                                                                                                                                                                                                               | TX1                    | M      |
| TX3   | Overrides: personal layer, replace and add, per model and per use, variables and marker validation, the cache rule, reset, diff; existing keys mapped; the same resolver in the CLI                                                                                                                                                | TX1, TX2               | L      |
| TX4   | The instructions trust scope and the single loader for rules, skills, prompts and agents; workspace layer for added texts; the tabbed Settings page with forms                                                                                                                                                                     | TX1                    | L      |
| TX5   | Trigger numbers as settings where they are tables; the refusal and nudge decision sites moved onto the registry so the IDE and the CLI share them                                                                                                                                                                                  | TX3                    | M to L |
| TX6   | Events as hooks in the IDE and the CLI; a person's "when X, also tell the agent Y"; the "told the agent" marker in the chat                                                                                                                                                                                                        | TX5                    | M to L |
| TX7   | Rules: to child sessions and plan steps, nested `AGENTS.md`, `when:` on rules, CLI parity for scoped rules, working model-requested rules                                                                                                                                                                                          | TX4, TX6 (for `when:`) | M to L |
| TX8   | Skills: validation and `check`, discovery, frontmatter keys, stable budgeted listing, invoke by name, IDE slash command, agent `skills:`, docs page                                                                                                                                                                                | TX4                    | M to L |

TX0 and TX1 can start now. TX1 is the piece everything else stands on, and it changes no behaviour.

## Risks

- **Overrides that make the agent worse.** A person can remove guidance that was measured. The page says which defaults were measured; the guidance replay harness (AG1) can score an override before it is saved, once its live run exists.
- **A workspace that talks the agent out of its limits.** The lock levels and the personal-only rule for replacement are the guard. The instructions trust scope has to land with or before the workspace layer, never after.
- **Cache cost.** Overrides and listings in the prefix are fixed per session; everything else rides on the tail. The registry refuses a static-region text that varies.
- **Markers.** An override that breaks a parsed marker breaks counting and detection silently. Marker parts are fixed in the editor and checked on load.
- **TX1 is an inventory of about 150 texts across two surfaces.** It is large and dull, and wrong entries are worse than none; the test that ties each entry to its code site is what keeps it honest.
- **Scope with the other two notes.** The Loop texts (about 25 paragraphs) are due to be deleted by `shared-plan-and-loop.md`. They get entries marked as leaving, not override support.

## Decisions

| ID  | Question                                                                                                  | Recommendation                                                                                                                              |
| --- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Four lock levels (open, append, marker, locked), with the lists above?                                    | Yes. Start strict; moving a text to a looser level later is easy, the reverse is not                                                        |
| T2  | May a workspace replace a text?                                                                           | No. A trusted workspace may add to open and append texts. Replacement is personal configuration                                             |
| T3  | When do overrides take effect?                                                                            | At session start and on reload, so the cache holds                                                                                          |
| T4  | Are trigger numbers editable?                                                                             | Where they are already tables, within bounds, on the same row as the text. The rest are shown, not edited                                   |
| T5  | One event vocabulary for product texts, hooks and rule `when:`?                                           | Yes, and hooks come to the IDE with it                                                                                                      |
| T6  | Record what was told in the chat itself, or only in logs?                                                 | A small marker on the turn, off by default, on in a "show guidance" view; always in the debug log and the audit record for overridden texts |
| T7  | An `instructions` trust scope that withholds rules, skills, prompts and agents in an untrusted workspace? | Yes. This changes behaviour for people who open untrusted folders today: their rules stop loading until they say Load                       |
| T8  | Do child sessions inherit the parent's rules by default?                                                  | Yes, with a per-use switch. Today the IDE and the CLI disagree                                                                              |
| T9  | Order after TX1: overrides (TX3) or the loader and trust scope (TX4) first?                               | TX4 first if the trust holes matter more than customisation; otherwise TX3. They can run in parallel                                        |

## Proposed rows

For a new Track TX in `ROADMAP.md`, after Track SP. Existing rows these carry: K19, K1b, C66, TR17, O25, O26, O29, X30, GAP26, L14, DOC4, AG1.

| ID   | Scope                                                                                                   | Depends on |
| ---- | ------------------------------------------------------------------------------------------------------- | ---------- |
| TX0a | Guard every rule source; `regex` passthrough; rule switch first click; request-rule fixes               | none       |
| TX0b | Skill listing sorted; duplicate global path removed; core tests for the skill loader and tool           | none       |
| TX0c | CLI honours per-model agent and plan system messages; one list of instruction file names                | none       |
| TX0d | Roadmap rows X20 and X29 and the rules docs brought in line with the code                               | none       |
| TX1a | Registry and entries for refusals, nudges, stuck and budget notes, turn texts and tails                 | none       |
| TX1b | Entries for tool descriptions, tool errors and notices, framing, plan, subagent, compaction, side tasks | TX1a       |
| TX1c | The coverage test; the "why sent" record                                                                | TX1a       |
| TX2  | Settings page, read-only                                                                                | TX1b       |
| TX3a | Personal overrides with validation, cache rule, reset and diff                                          | TX2        |
| TX3b | Existing keys mapped; CLI resolver                                                                      | TX3a       |
| TX4a | `instructions` trust scope; single loader with guard for all four kinds                                 | TX1a       |
| TX4b | Tabbed Settings page with forms; on/off in core per workspace; workspace added texts                    | TX4a, TX3a |
| TX5  | Trigger numbers as settings; shared decision sites for refusals and nudges                              | TX3a       |
| TX6  | Hooks on the registry's events in IDE and CLI; added texts; the chat marker                             | TX5        |
| TX7a | Rules to child sessions and plan steps; nested `AGENTS.md`; CLI parity for scoped rules                 | TX4a       |
| TX7b | `when:` on rules; model-requested rules that work                                                       | TX6        |
| TX8a | Skill validation, discovery, frontmatter keys, stable budgeted listing                                  | TX4a       |
| TX8b | Invoke by name as a message; IDE slash command; agent `skills:`; docs                                   | TX8a       |
