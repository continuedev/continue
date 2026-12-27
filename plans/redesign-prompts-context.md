# Prompts, instructions and context: what is built, what others do, and a redesign

Last updated: 2026-12-25. Status: research and proposal; nothing in this note is built. Code was read on `rc/2.76.0-candidate` at `bcbbd56349`. It does not edit `ROADMAP.md`.

This note covers one area: every piece of text the product sends to a model that the person did not type, the files that carry instructions, plan mode, the context window, memory across sessions, and MCP as context. It builds on [`texts-triggers-skills-rules.md`](./texts-triggers-skills-rules.md) (Track TX: the registry of texts, lock levels, the single loader), [`prompt-segments.md`](./prompt-segments.md) (segment ids, regions, the cache-order test), [`context-policy.md`](./context-policy.md), [`tool-overhead.md`](./tool-overhead.md) and [`prompt-caching.md`](./prompt-caching.md). Where it agrees with them it says so in a line and does not repeat them. Where it differs, section 5.10 lists the differences.

## 1. Summary

- **The texts are half data already and wholly uneditable.** The turn texts, tails, nudges, refusals, stuck notes and the compaction prompt live in `core` and are shared by the editor and the terminal agent. A person can replace a system prompt (editor only), pick a profile, set the tail and override a tool description. Nothing else can be changed, and no screen shows a default text.
- **The proposal is one catalogue.** Each text becomes an entry: id, the event that sends it, the default, its variables, where it sits in the request, who may override it, and whether it is safety-critical. The editor, the terminal agent, the Settings page, the `cn` listing and the "why was this sent" record all read the same entries.
- **Four layers, one direction of trust.** Built-in, then organisation, then user, then workspace. A later layer wins for wording, but a workspace may only add text, only to entries that allow it, and only in a trusted workspace. An organisation may pin an entry so that no later layer changes it.
- **Placement is a rule the catalogue enforces.** An entry in the cached prefix must not vary inside a session. Everything that reacts to an event goes at the end: on the newest tool result, as a synthetic user message, or as a mid-conversation system message where the provider has one.
- **Three context changes ride on it.** A compaction manifest that says what was dropped and what can be recalled; one tool list for plan and act so the mode switch stops rewriting the cache; deferred tool loading that uses the provider's own mechanism where there is one.

## 2. What is built

### 2.1 Inventory of model-facing texts

Paths are relative to the repository root, at `rc/2.76.0-candidate`. "Shared" means one definition in `core` used by both surfaces. This table is the part of the estimated 120 to 160 texts (Track TX's count) that was read line by line for this note; it is not complete, and slice 1 below is what makes it complete.

| Text                                                                | Defined at                                                                                                                                                                        | Trigger                                                                                                                  | Editable today                                                                                                                        | Editor and terminal agent                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Act turn text, three profiles (full, short, tailored)               | `core/llm/prompts/turns.ts:50`, `:223`, `:201`                                                                                                                                    | A request is built in Agent mode or a Loop item; profile picked by model id (`promptProfile`, `:127`)                    | Replace whole per model (`baseAgentSystemMessage`, editor only); pick a profile or a prompt block per use (`modeModels.<use>.prompt`) | Shared                                                                                                                                                                                                                                                                   |
| Plan turn text, three profiles                                      | `core/llm/prompts/turns.ts:239`, `:273`, `:209`                                                                                                                                   | A request is built in Plan mode or a Loop re-plan                                                                        | Same, with `basePlanSystemMessage`                                                                                                    | Shared                                                                                                                                                                                                                                                                   |
| Chat system message                                                 | `core/llm/defaultSystemMessages.ts:58`                                                                                                                                            | A request is built in Chat mode                                                                                          | `baseChatSystemMessage` or a prompt block                                                                                             | Editor only (the terminal agent has no chat mode)                                                                                                                                                                                                                        |
| Editor wrapper: code-block rules, lazy-edit rule, two closing lines | `core/llm/defaultSystemMessages.ts:11`, `:16`, `:56`, `:85`, `:107`                                                                                                               | Every editor request                                                                                                     | No                                                                                                                                    | Editor only                                                                                                                                                                                                                                                              |
| No-tools warning                                                    | `gui/src/redux/util/getBaseSystemMessage.ts:9`                                                                                                                                    | Agent or Plan request with an empty tool list                                                                            | No                                                                                                                                    | Editor only                                                                                                                                                                                                                                                              |
| Terminal agent preamble                                             | `extensions/cli/src/systemMessage.ts:83` (legacy form `:90`)                                                                                                                      | Every terminal agent request                                                                                             | No                                                                                                                                    | Terminal agent only                                                                                                                                                                                                                                                      |
| Headless and JSON output instructions                               | `extensions/cli/src/systemMessage.ts:333`, `:338`                                                                                                                                 | `-p` and `--format json`                                                                                                 | No                                                                                                                                    | Terminal agent only                                                                                                                                                                                                                                                      |
| Commit attribution                                                  | `extensions/cli/src/attribution.ts:23`                                                                                                                                            | Act request with attribution turned on                                                                                   | Yes (settings)                                                                                                                        | Terminal agent only                                                                                                                                                                                                                                                      |
| Turn tail                                                           | `core/llm/prompts/turns.ts:292`, `:294`; applied by `withTurnTail`, `core/llm/prompts/usePrompts.ts:261`                                                                          | Every user message of a request, when the use or the model's profile asks for it (`tailText`, `usePrompts.ts:230`)       | `modeModels.<use>.tail`: on, off or a text                                                                                            | Shared                                                                                                                                                                                                                                                                   |
| Nudge: announced a step and stopped                                 | `core/util/turnEnd.ts:75`                                                                                                                                                         | A turn ends with no tool call and the last paragraph announces a step (`announcesNextStep`, `:62`); 1 in a row, 4 a turn | No                                                                                                                                    | Shared text; wiring duplicated (`extensions/cli/src/stream/streamChatResponse.ts:362`, editor thunks)                                                                                                                                                                    |
| Nudge: tool call written as text                                    | `core/util/turnEnd.ts:94`                                                                                                                                                         | A reply is a tool call written as text; 1 a turn, 5 a session                                                            | One switch turns it off                                                                                                               | Shared text; wiring duplicated (`gui/src/redux/thunks/nudgeLeakedToolCall.ts:88`, `streamChatResponse.ts:362`). The editor counts nudges by finding this exact text in the history (`nudgeLeakedToolCall.ts:20`, `turnContext.ts:56`)                                    |
| Nudges: Loop item without a report, re-plan without a plan          | `core/util/turnEnd.ts:98`, `:103`                                                                                                                                                 | A Loop run ends without its closing call                                                                                 | No                                                                                                                                    | Shared text; called from `gui/src/redux/thunks/loop.ts:881`, `:934` and `extensions/cli/src/loop/loopDriver.ts:157`, `:190`                                                                                                                                              |
| Refusal and hold texts (12 keyed sentences)                         | `core/tools/refusalText.ts:29`                                                                                                                                                    | A tool call is refused or held; the key is the source of the decision                                                    | No                                                                                                                                    | Shared texts; the decision sites are separate per surface                                                                                                                                                                                                                |
| Stuck notes (8 signals, 2 voices)                                   | `core/util/stuckNotes.ts:23`, `:81`; marker `:15`                                                                                                                                 | A stuck signal crosses its threshold; appended to the newest tool result                                                 | No                                                                                                                                    | Shared                                                                                                                                                                                                                                                                   |
| Compaction prompts (single, part, merge)                            | `core/util/compactionSummarizer.ts:36` to `:45`, `:188`, `:203`, `:214`                                                                                                           | Compact now, a message's Compact button, automatic compaction                                                            | No. Hooks can add instructions in the terminal agent (`runPreCompactHooks`, `extensions/cli/src/compaction.ts:32`)                    | Shared                                                                                                                                                                                                                                                                   |
| Summary message prefix and first-request quote                      | `core/util/summaryMessage.ts:11`, `core/util/compactionPlan.ts:57`                                                                                                                | The summary is placed in the history                                                                                     | No. Both are markers that code reads back                                                                                             | Shared                                                                                                                                                                                                                                                                   |
| Compaction record                                                   | `core/util/compactionSummarizer.ts:47`, `:236`                                                                                                                                    | Appended to every summary                                                                                                | No                                                                                                                                    | Shared                                                                                                                                                                                                                                                                   |
| Masked tool result stub                                             | `core/util/contextAgeing.ts:68`                                                                                                                                                   | An old tool result is masked                                                                                             | No                                                                                                                                    | Shared. The file's own header says no request path calls it yet                                                                                                                                                                                                          |
| Resume after a stop                                                 | `gui/src/util/resumeTurn.ts:5`, `:8` and `extensions/cli/src/ui/hooks/useChat.stopped.ts:11`                                                                                      | The person resumes a stopped reply                                                                                       | No                                                                                                                                    | **Duplicated**: the same sentence written twice; the cancelled-tool note exists only in the editor                                                                                                                                                                       |
| Subagent wrap-up                                                    | `gui/src/util/subagents/runSubagent.ts:136`                                                                                                                                       | A subagent reaches its call limit                                                                                        | No                                                                                                                                    | Editor only at this location                                                                                                                                                                                                                                             |
| Message from another agent                                          | `core/subagents/messages.ts:26`                                                                                                                                                   | A message arrives from an agent; 3 a run, 4,000 characters                                                               | No. Safety text                                                                                                                       | Shared                                                                                                                                                                                                                                                                   |
| Injection notice                                                    | marker at `core/tools/permissions/injection.ts:21`                                                                                                                                | A tool result matches an injection pattern                                                                               | Spotlight on or off                                                                                                                   | Shared                                                                                                                                                                                                                                                                   |
| "Data, not instructions" notices                                    | `core/util/environmentPrompt.ts:166`, `:168`; `core/util/envDisclosure.ts:270`; `core/util/workspaceContext.ts:30`                                                                | The environment block is built, once a session                                                                           | Detail level only                                                                                                                     | Shared                                                                                                                                                                                                                                                                   |
| Secret file notice, signing failure note, tool error stubs          | `core/context/providers/CurrentFileContextProvider.ts:10`; `core/tools/implementations/signingFailureNote.ts:10`; `core/tools/constants.ts:1` to `:4`                             | A tool result of that kind                                                                                               | No                                                                                                                                    | Shared                                                                                                                                                                                                                                                                   |
| Reviewer system prompt                                              | `core/tools/permissions/auto/prompt.ts:123`, `promptV3.ts:39`                                                                                                                     | A tool call goes to the reviewer model                                                                                   | Personal guidance is added; the prompt is fixed                                                                                       | Shared                                                                                                                                                                                                                                                                   |
| Tool descriptions                                                   | `core/tools/definitions/*.ts` (editor); `extensions/cli/src/tools/*.ts` (terminal agent)                                                                                          | Every request that sends tools                                                                                           | `toolOverrides` per model (terminal agent: description and off only)                                                                  | **Duplicated**: two sets of definitions with different names (`read_file` and `Read`)                                                                                                                                                                                    |
| MCP tool descriptions                                               | cleaned and capped by `core/tools/mcpDescriptionLimits.ts:13` (1,024 characters a tool, 512 a parameter)                                                                          | A connected server lists tools                                                                                           | Per-tool off                                                                                                                          | Shared                                                                                                                                                                                                                                                                   |
| Instruction files                                                   | editor list `core/config/markdown/loadMarkdownRules.ts:16`; terminal agent list `extensions/cli/src/instructionFiles.ts:17`; guard `core/config/markdown/instructionFiles.ts:218` | Session start; first file found wins                                                                                     | The files themselves; `rulesByMode` switches                                                                                          | Guard shared. **The lists differ on this branch**: three names in the editor, four in the terminal agent (`CODEX.md`). Branch `origin/fix/gemini-stops-multiedit-instruction-files` moves one `SUPPORTED_AGENT_FILES` into `core/config/markdown/instructionFiles.ts:30` |
| Background command end notice                                       | Not on this branch. On `origin/feat/background-command-notice`: `core/util/backgroundNotice.ts:150`                                                                               | A command started in the background ends                                                                                 | No                                                                                                                                    | Shared there                                                                                                                                                                                                                                                             |

What this shows:

- **Sharing is good for wording and poor for wiring.** Most texts have one definition in `core`. The code that decides to send them is written once per surface for nudges and refusals, which is where the two drift.
- **Three plain duplicates remain:** the resume prompt, the list of instruction file names, and the two sets of tool definitions.
- **K19 is still open.** `baseAgentSystemMessage` and `basePlanSystemMessage` do not appear anywhere under `extensions/cli/src`, so the terminal agent ignores a per-model system message that the editor honours.
- **The only screen that shows a default is the rules list**, which shows the default system message as a row (`gui/src/pages/config/sections/RulesSection.tsx:383` to `:397`). No other default text is visible in Settings.
- **Nothing remembers across sessions.** A search of `core`, `gui/src` and `extensions/cli/src` for a memory file or memory tool finds none. `recall` (`core/tools/definitions/recall.ts:15`) and `search_history` read the current conversation only. [`memory-and-history.md`](./memory-and-history.md) is about process memory, not this.

### 2.2 The fixed prefix, in tokens

The fixed prefix is what every request of a session carries before the conversation: the tool definitions, then the system message. Figures come from goldens in the repository, not from a new run, and the two sources count differently, so read them as sizes to within about 10 percent.

| Surface and mode                               | Tools sent           | Tool definitions                  | System text                                                   | Fixed prefix, about |
| ---------------------------------------------- | -------------------- | --------------------------------- | ------------------------------------------------------------- | ------------------- |
| Editor, Chat                                   | 0                    | 0                                 | about 450 (estimated from the text's length; not in a golden) | 450                 |
| Editor, Plan                                   | 12                   | 2,835                             | 806                                                           | 3,640               |
| Editor, Agent                                  | 15                   | 3,069                             | 687                                                           | 3,760               |
| Editor, Agent with a task list                 | 16                   | 3,524                             | 687                                                           | 4,210               |
| Editor, Loop item                              | 18                   | 4,385                             | 687                                                           | 5,070               |
| Editor, Agent, Qwen3-Coder with prompted tools | 0 in the tools field | 902 as text in the system message | 545                                                           | 1,450               |
| Terminal agent, Agent                          | 10                   | 2,047                             | 113 preamble + 586                                            | 2,750               |
| Terminal agent, Plan                           | 11                   | 3,229                             | 113 preamble + 704                                            | 4,050               |

- Editor tool figures: `core/tools/toolOverheadGolden.json` (the repository tokenizer). Three tools are over a quarter of the Agent list: `multi_edit` 570, `run_terminal_command` 465, `code_navigation` 388. In Plan, `present_plan` alone is 1,182 of 2,835.
- System text figures: `plans/prompt-segments.md` and `core/llm/promptSegmentBudgets.json` (characters divided by four).
- Terminal agent tool figures: `plans/tool-overhead.md`, measured 2026-11-10 and not re-measured here. The segment budget file allows 2,123 (Agent) and 2,879 (Plan) for its fixture lists.
- Added per session, on top: rules and the instruction file (capped at 32 KiB a file, about 8,000 tokens, `core/config/markdown/instructionFiles.ts:27`), the environment block in the first user message (about 46 to 119), and MCP tools at 100 to 125 tokens each in the fixtures (real servers are heavier). With 60 MCP tools the list was 8,800 tokens, three times the built-ins.
- Plan is not cheaper than Agent. It swaps the edit tools for `present_plan`, so switching mode changes both the tool list and the system message and rewrites the whole cache (`prompt-segments.md`, "Plan-to-act switch").

### 2.3 Context management as built

- **Thresholds are one table.** `core/llm/contextThresholds.ts:37`: hosted models prepare a summary at 75 percent of the window, force at 90 percent and drop to 65 percent; local servers 70, 85 and 60. The tail kept word for word is 10 percent (hosted) or 15 percent (local), at most 65,536 tokens.
- **Dropping is in blocks, not a trickle.** Past the force line a whole block of the oldest messages goes at once so the prompt grows append-only between drops (`contextThresholds.ts:141`). The head that survives a drop is the summary, or the first request when it is small (`core/llm/dropCarry.ts:28`).
- **The summariser is shared and careful.** One function for both surfaces (`core/util/compactionSummarizer.ts:278`): the span is de-duplicated, rendered as a numbered transcript, summarised in six fixed sections, split into parts when it does not fit, and the previous summary is carried forward item by item. The first request is quoted word for word in every summary under 2,000 tokens (`compactionPlan.ts:54`).
- **The record says what de-duplication did, not what was lost.** `formatRecord` (`compactionSummarizer.ts:236`) lists message count, parts, superseded reads and writes, identical outputs and character counts. It does not say which message range was summarised, which tool results can still be recalled, or what a block drop removed without a summary.
- **Masking of old tool results exists as pure functions with no caller** (`core/util/contextAgeing.ts:15` says so).
- **Tool search exists, off by default** (`core/tools/toolSearch.ts`; `experimental.toolSearch`, `CONTINUE_TOOL_SEARCH=auto`). It engages above 4,000 tokens of MCP tools, half that for small-model families. A found tool is appended to the tool list, which costs one rewrite of the cache each time (`toolSearch.ts:11` to `:17`).
- **Hooks that add context exist in the terminal agent only** (`extensions/cli/src/hooks/types.ts:516`: 10,000 characters). The editor has none.
- **The prefix is tested.** The request goldens, the segment manifests and `cacheOrderViolations` (`core/llm/promptSegments.ts`) fail a change that puts something volatile in front of a cache breakpoint. `prompt-segments.md` lists the remaining known offenders: the mode switch, a scoped rule appearing in the system message, the task list tools appearing, and the editor's summary in the system region.

## 3. What other tools do

Facts in this section were read from the pages named on 2026-12-25 unless marked unverified. The first six entries were gathered by fetching each page; the Anthropic and MCP entries were read through the documentation tools.

### 3.1 Claude Code

- **Instruction files load from broad to specific and are concatenated**, not overridden: a managed policy file (on Windows `C:\Program Files\ClaudeCode\CLAUDE.md`), `~/.claude/CLAUDE.md`, the project's `CLAUDE.md` or `.claude/CLAUDE.md`, then `CLAUDE.local.md`. A subdirectory's file loads only once a file in that subdirectory is read or edited. `@path` imports go four levels deep. `.claude/rules/*.md` with a `paths:` list load only when a matching file is worked on. A file over 4 MiB is skipped; under 200 lines is recommended. `AGENTS.md` is read by default only when no `CLAUDE.md` exists. <https://code.claude.com/docs/en/memory.md>
- **Output styles** are files whose text is sent with every request; a custom style removes the built-in coding instructions unless its frontmatter keeps them. <https://code.claude.com/docs/en/output-styles.md>
- **The system prompt can be replaced or appended to from the command line**, and is built once on the first request: changed text on resume applies only after compaction or in a new conversation. A marker line splits static text from dynamic text for a cache breakpoint. <https://code.claude.com/docs/en/cli-reference.md>
- **Skills cost a name and a description until invoked.** The listing has a budget of 1 percent of the context window; on overflow the least-used descriptions are dropped first and names are kept. After compaction the latest invocation of each skill is re-attached, 5,000 tokens each and 25,000 together. <https://code.claude.com/docs/en/skills.md>
- **Hooks add context at named events** (session start, prompt submit, before and after a tool call, and others). The text is wrapped as a system reminder at the point the hook fired, capped at 10,000 characters, with the overflow saved to a file. The page advises writing it as statements of fact, because imperative text can look like an injection. <https://code.claude.com/docs/en/hooks.md>
- **Compaction has a contract for what survives.** Reloaded from disk afterwards: the project-root instruction file, unscoped rules, auto memory and the plan. Path-scoped rules and nested files are summarised away and reload on demand. `/compact <instructions>` steers the summary. No percentage threshold appears on the pages read (unverified beyond that). <https://code.claude.com/docs/en/context-window.md>
- **MCP tools are deferred by default**: only names and server instructions load at session start. `ENABLE_TOOL_SEARCH=auto` loads tools up front while they total under 10 percent of the window. Descriptions are cut at 4,096 characters up front and 16,384 when loaded through search. <https://code.claude.com/docs/en/mcp.md>
- **Auto memory** is a folder per repository under `~/.claude/projects/`, shared across worktrees. `MEMORY.md` is an index; its first 200 lines or 25 KB load at session start and topic files are read on demand. <https://code.claude.com/docs/en/memory.md>
- **Settings precedence**, highest first: managed, command line, project local, project shared, user. Lists merge across levels. <https://code.claude.com/docs/en/settings.md>

### 3.2 Codex, Cursor, Zed, Cline

- **Codex** reads one file per directory from the project root down to the working directory (`AGENTS.override.md`, then `AGENTS.md`, then configured fallback names), concatenates them, and stops at a combined 32 KiB (`project_doc_max_bytes`). <https://developers.openai.com/codex/guides/agents-md>. The cross-tool convention: the nearest file wins and what the person types overrides everything. <https://agents.md>
- **Cursor** expresses four activation modes with three frontmatter keys (`alwaysApply`, `globs`, `description`): always, by file, by the agent's choice from the description, and by hand. Precedence is team, then project, then user, with earlier sources winning. The page now redirects to a differently branded site. Whether `.cursorrules` is still read is unverified. <https://cursor.com/docs/rules.md>
- **Zed** uses the first file found in a fixed list of other tools' names (`.rules`, `.cursorrules`, `.windsurfrules`, `.clinerules`, `.github/copilot-instructions.md`, `AGENT.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`), so an existing repository works with no setup. Its on-demand rules became skills. <https://zed.dev/docs/ai/instructions.md>
- **Cline** gives every rule an on/off switch in a panel, scopes rules by `paths:`, and shows a notice naming the conditional rules that applied. Its memory bank is a convention of files, not a feature. Automatic compaction replaces history with a summary and a checkpoint restores it. Plan mode can read and search and cannot edit or run. <https://docs.cline.bot/customization/cline-rules.md>, <https://docs.cline.bot/features/auto-compact.md>, <https://docs.cline.bot/core-workflows/plan-and-act.md>

### 3.3 Prompt caching

- **Anthropic.** The cache follows the order tools, system, messages; "a change at one level invalidates that level and everything after it". Changing a tool definition invalidates everything; changing `tool_choice` invalidates the messages cache. A request takes at most four breakpoints. A deferred tool found through tool search arrives as a `tool_reference` block in the conversation, so the prefix is untouched. <https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-use-with-prompt-caching>
- **Anthropic, mid-conversation changes.** A message with the role `system` can be appended to `messages`, so a new instruction takes system weight without touching the cached prefix; it can be scoped to one turn with `clear_at`. Tools can be added the same way, in beta. On Amazon Bedrock this works through InvokeModel only, not Converse. <https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages>
- **OpenAI.** Reuse needs the whole rendered prefix to match. Changing tool names, descriptions, schemas or order breaks it, as does compaction, truncation or an early timestamp. The advice is to keep the tool list fixed and restrict with `tool_choice` or `allowed_tools`, and to defer tools so discovered ones are appended at the end. The minimum is 1,024 tokens on current models. The older "128-token increments" wording is not on the current page (unverified). <https://platform.openai.com/docs/guides/prompt-caching>

### 3.4 MCP

- **Prompts are for the person to pick.** The specification calls them user-controlled, "exposed from servers to clients with the intention of the user being able to explicitly select them", typically as slash commands (MCP 2026-07-28, `server/prompts`, "User Interaction Model").
- **Resources are for the application to place.** They are application-driven: the host decides how to bring them in, by a picker, a search, or its own heuristics (MCP 2026-07-28, `server/resources`, "User Interaction Model").
- **Tools are for the model to call** (`server/tools`, same heading). So only tools belong in the fixed prefix; prompts and resources enter the conversation when someone asks for them.

### 3.5 What to take from this

| Idea                                                             | Seen in                    | Use here                                                      |
| ---------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------- |
| Split instructions by when they load: always, by path, on demand | Claude Code, Cursor, Cline | The catalogue's event field; rules already have the first two |
| Say exactly what survives compaction                             | Claude Code                | The compaction manifest and a `survives` field per entry      |
| Build the system prompt once a session                           | Claude Code                | Overrides take effect at session start (Track TX decision T3) |
| A byte cap across all instruction files                          | Codex                      | A session budget, with the UI showing what was left out       |
| A fixed first-match list of other tools' file names              | Zed                        | The shared `SUPPORTED_AGENT_FILES`                            |
| A switch per rule and a notice of which fired                    | Cline                      | The "told the agent" record                                   |
| Keep the tool list fixed and restrict by other means             | OpenAI, Anthropic          | One tool list for plan and act                                |
| Discovered tools appended after the prefix                       | Anthropic, OpenAI          | Deferred loading by provider capability                       |
| Added context written as fact, not command                       | Claude Code hooks          | A lint on a person's added texts                              |

## 4. Problems to solve

1. **A person cannot see what the agent is told.** No default is shown outside the rules list, and no record says why a text was sent.
2. **Customising is all or nothing.** Replacing a system prompt drops the measured profile for the model in use. Everything between "replace it all" and "one tail line" is missing.
3. **The same event is wired twice.** Nudges and refusals are decided separately in the editor and the terminal agent; the terminal agent ignores a per-model system message.
4. **Marker strings make wording fragile.** The editor counts nudges by searching for the nudge's text, so an innocent wording change breaks a limit.
5. **A mode switch rewrites the cache.** Plan and Agent differ in tools and in system text.
6. **Compaction does not say what went.** The record describes de-duplication. A block drop says nothing.
7. **Many MCP tools cost every turn**, and the one mechanism to defer them rewrites the cache on each activation.
8. **Nothing carries from one session to the next** except the instruction files a person writes by hand.

## 5. The redesign

### 5.1 The catalogue

One module in `core`, importable by the webview (plain data and pure functions, like `promptSegments.ts`). Every model-facing text is an entry:

```ts
interface PromptEntry {
  id: string; // "nudge.leaked-call", "turn.act@short", "refusal.declined"
  family: Family; // groups rows in the UI
  event: EventId; // what causes it to be sent (5.2)
  when?: Condition; // the fields the code branches on, with their numbers
  title: string; // "When a tool call is written as text"
  defaultText: (vars: Vars) => string; // the text that ships
  variables: Record<
    string,
    { type: "tool" | "count" | "text"; required: boolean; sample: string }
  >;
  placement:
    | "tools"
    | "system"
    | "first-user"
    | "tool-result"
    | "user-message"
    | "own-request";
  stability: "static" | "session" | "turn" | "request";
  override: "replace" | "append" | "none"; // the most any layer may do
  workspaceMayAppend: boolean;
  safety?: { reason: string }; // set means: never removed, never replaced
  marker?: { key: string }; // code finds the text by metadata, not by its words
  survivesCompaction: "resent" | "summarised" | "dropped";
  measured?: { note: string }; // wording chosen against an eval run
  surfaces: ("editor" | "terminal")[];
}
```

- **Ids** follow the segment names that exist (`turn.act@full`, `tools.builtin@agent`) so the segment dump, the goldens and the catalogue name the same thing.
- **`override` and `safety` replace the four lock levels of Track TX with two questions**: how much may be changed, and may it ever be absent. `locked` there is `override: "none"` here; `append` is the same; `marker` becomes a separate field because being findable and being editable are independent.
- **Markers stop being text.** Each synthetic message gets its entry id in message metadata when it is created (the read-dedup note already does this with `READ_NOTE_METADATA_KEY`). Counting nudges reads the metadata, so the wording can change without breaking the limit. A text fallback stays for sessions saved before the change.
- **`defaultText` stays a function in code.** The catalogue does not move wording into YAML; it gives the wording a name. This keeps typed variables and keeps the measured texts where their tests are.
- **A coverage test keeps it honest**: every string that reaches a request in the scenario suites must resolve to an entry, and every entry must be reachable from a code site. Track TX1 proposed the same test.

Safety-critical entries, which no layer may remove or replace (they may be appended to only by the user layer):

| Entry                                                                       | Why                                               |
| --------------------------------------------------------------------------- | ------------------------------------------------- |
| The injection notice and the "data, not instructions" notices               | They are the boundary between content and command |
| "Approves nothing" on a message from another agent                          | It stops one agent approving for the person       |
| The half of each refusal that says not to reach the same result another way | Removing it turns a refusal into a hint           |
| The Plan turn's read-only line, and the mode notice of 5.6                  | It is how the mode is stated to the model         |
| The reviewer's trust rules                                                  | They decide what runs unasked                     |
| The secret-file notice and the signing-failure note                         | They prevent a retry that does harm               |

House rule carried into the catalogue: an entry sent after a failure must say what to change. A lint in the coverage test rejects a default, and warns on an override, that only tells the model to make the same call again.

### 5.2 Events

One vocabulary for product texts, for a person's own additions, and for hooks. It is the event table of Track TX with ids:

| Event id                | Fires when                                                    | Texts ride on                                     |
| ----------------------- | ------------------------------------------------------------- | ------------------------------------------------- |
| `request.build`         | A request is assembled                                        | Tools and system message                          |
| `session.start`         | A session, Loop item, subagent or re-plan starts              | First user message, once                          |
| `context.match`         | A file in context matches a rule's globs or regex             | Beside the matching message                       |
| `environment.change`    | The day, folder or shell differs from what was told           | Appended notice                                   |
| `tool.result`           | A tool result arrives (cut, repeated read, injection pattern) | That result                                       |
| `signal.threshold`      | A stuck or budget signal crosses its line                     | The newest result                                 |
| `tool.refused`          | A call is refused or held; the source is a condition field    | The result of that call                           |
| `tool.invalid`          | Unknown tool, bad arguments, cut-off call, repeat guard       | The result; the call does not run                 |
| `turn.end-without-call` | A turn ends with no tool call                                 | Synthetic user message                            |
| `limit.reached`         | A turn, call or question limit is hit                         | User message or result                            |
| `plan.event`            | Plan presented, built, held                                   | Result or user message                            |
| `mode.change`           | The person switches mode mid-session (new, see 5.6)           | Synthetic user or mid-conversation system message |
| `compaction`            | Manual or automatic                                           | Its own request, then a user message              |
| `message.inbound`       | A message arrives while a session runs                        | User message                                      |
| `background.end`        | A background command or agent ends                            | User message                                      |
| `side-task`             | Title, commit message, apply, edit, autocomplete              | Its own request                                   |

### 5.3 One implementation

- **`core/prompts/`** holds the catalogue, the resolver (`resolveText(id, vars, layers)`), and a dispatcher per event that returns "send entry X with these variables here" or nothing. The editor and the terminal agent call the dispatcher; neither holds its own copy of a threshold or a sentence.
- **Tool names are variables.** The two tool sets keep their names (`read_file`, `Read`) for now; an entry takes them through `TurnToolNames` as the turn texts do today (`turns.ts:26`). Unifying the tool definitions themselves is a later, separate slice, because it changes what models are called with.
- **Each sent text is recorded**: entry id, layer that supplied the wording, a hash of the text and the event that fired. It goes in the segment dump and the debug prompt log always, and in the audit record when the text was overridden.
- **The terminal agent gets a listing**: `cn prompts list`, `cn prompts show <id>`, `cn prompts diff`, reading the same resolver.

### 5.4 Layers

```
built-in  <  organisation  <  user  <  workspace
(code)       (managed file)   (config)  (repository, trusted only)
```

| Layer        | Where it lives                                                                                                               | May replace                        | May append                                                   | May turn off             | May pin                                  |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------ | ------------------------ | ---------------------------------------- |
| Built-in     | `core/prompts`                                                                                                               | n/a                                | n/a                                                          | n/a                      | n/a                                      |
| Organisation | A managed file an administrator installs (proposed: `%ProgramData%\Continuous\managed.yaml`, `/etc/continuous/managed.yaml`) | Entries with `override: "replace"` | Yes                                                          | Entries without `safety` | Yes: a pinned entry ignores later layers |
| User         | `prompts.overrides` in the user's config                                                                                     | Entries with `override: "replace"` | Yes                                                          | Entries without `safety` | No                                       |
| Workspace    | `.continuous/prompts.yaml` in the repository                                                                                 | Never                              | Only where `workspaceMayAppend`, only in a trusted workspace | Never                    | No                                       |

- **Later wins for wording; appends stack in layer order.** Within a layer, a selector narrows an override: all models, a prompt profile, one model, one use. The narrowest selector wins.
- **The workspace is last in order and least in power.** A repository can add "our tests run with `pnpm test`" after the act turn. It cannot replace the act turn, soften a refusal or silence a nudge. This is Track TX decision T2, kept.
- **Read once a session.** Layers are resolved at session start and on reload; a change mid-session applies to the next session and the UI says so.
- **Existing keys are overrides under another name.** `baseAgentSystemMessage` is a user-layer replace of `turn.act` for one model; `modeModels.<use>.prompt` a replace per use; `modeModels.<use>.tail` sets `tail.<use>`; `toolOverrides` replaces `tool.<name>.description`. They keep working, and the page shows them as the override they are.
- **A replace of a measured entry warns** that the default for this model was measured and the replacement was not.

### 5.5 Placement and the cache

Rules the resolver enforces, each already true of the built-in texts and now applied to overrides too:

1. An entry placed in `tools` or `system` must have `stability` of `static` or `session`. An override whose text contains a per-request variable is refused, with the list of variables allowed there.
2. Event-driven entries go only at the end: the newest tool result, a synthetic user message, or the tail.
3. A text added to a message never changes after it is sent. The tail goes on every user message for this reason (`usePrompts.ts:126`).
4. Appends from layers are joined in a fixed order (organisation, user, workspace), each under a fixed opening line, so the same configuration gives the same bytes.
5. A session-stable list (skills, deferred tool names, memory index) is sorted and budgeted, and lives in the first user message, never inside a tool description.
6. Where the provider accepts a mid-conversation system message, `mode.change` and safety reminders use it; elsewhere they are synthetic user messages opened with a fixed line that says the product, not the person, wrote them. Bedrock Converse is in the second group.

The existing `cacheOrderViolations` test then covers overrides: the scenario suites run once more with an override on every replaceable entry.

### 5.6 Plan mode without a prefix change

Today a mode switch changes the tool list and the system message. Proposal:

- **One tool list for plan and act** in a session: the union, in stable order. Plan mode is enforced where it is already enforced for other limits, by the permission decision: an edit or command call in plan mode comes back as `refusal.mode` ("Plan mode only reads. Put this step in the plan and present it").
- **One system text** that carries the rules common to both turns, plus the current turn's rules as a `session.start` text in the first user message. A switch sends one `mode.change` text instead of rebuilding the prefix.
- **Cost:** about 1,200 tokens more in an Agent session for `present_plan`, read from the cache at a tenth of the price, against a full rewrite on every switch. For a 100,000-token conversation one avoided rewrite pays for the extra tokens many times over.
- **Risk:** a small model sees tools it may not call and calls them. The Qwen profiles were measured with the current lists. So this ships behind a setting, per prompt profile, and the turn-prompt eval decides the default for each profile.

### 5.7 Compaction that says what was dropped

The summariser stays. What changes is the record, which becomes a manifest with one shape for the model, the person and the log:

```
## Compaction record
- Summarised: messages m12 to m87 (76 messages, 41,200 tokens) into 2,900 tokens, in 1 request
- Kept word for word: the first request (quoted above); messages m88 to m104
- Sent again after this summary: task list, environment block, 3 rules, instruction file AGENTS.md
- Not sent again: rule "api-style" (scoped to src/api/**; returns when a matching file is read)
- Tool results now only in the summary: 23. Recall one with recall(id), ids r14 to r61
- Files read whose content is no longer in context: src/a.ts, src/b.ts, and 6 more
- Instructions used for this summary: user ("keep every error message")
```

- **Every drop writes one**, a block drop included. Today a block drop is silent; it gets a `compaction` entry of kind `dropped` that names the range and the recall ids, placed in the head that survives the drop.
- **`survivesCompaction` on each entry drives the "sent again" and "not sent again" lines**, so the manifest is computed, not written by the model.
- **The person sees the same manifest** as a row in the conversation with the token and cost figures from `context-policy.md` section 3.3, and Undo.
- **Summary instructions are catalogue entries**: `compaction.instructions` takes appends from the organisation, user and workspace layers, and the Compact now box adds a one-off. The six section names and the coverage rule are `override: "append"`, because the next compaction's carry-forward depends on them.
- **A skill or plan in use is re-attached within a budget** after compaction, as Claude Code does, and the manifest lists it.

### 5.8 Deferred tool loading

Keep the budget rule and the search index that exist. Change how a found tool becomes callable, by what the provider can do:

| Provider path                                                                   | How a found tool arrives                                                           | Cache effect          |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------- |
| Anthropic direct, with tool search                                              | `defer_loading` on MCP tools; the provider returns `tool_reference` blocks         | None                  |
| Anthropic direct or Bedrock InvokeModel, with tool addition in a message (beta) | A tool definition in a mid-conversation system message                             | None                  |
| OpenAI Responses with tool search                                               | `defer_loading`; discovered tools appended at the end                              | None                  |
| Everything else (Bedrock Converse, local servers, other hosts)                  | Appended to the tool list, batched: all tools found in one turn are added together | One rewrite per batch |

- **The model always sees a sorted, budgeted list of deferred tool names by server** in the first user message, so it knows what it can search for.
- **Built-in tools are deferred too where they are large and rare**: `present_plan` outside plan work, the three Loop tools outside a Loop item, `code_navigation` on small-window models. This is the same mechanism, not a second one.
- **MCP prompts are slash commands and MCP resources are `@` context**, added by the person or by a rule, as the specification describes. Neither is placed in the prefix. Server instructions are cleaned and capped like tool descriptions and listed with the deferred names.
- **Stays off by default** until the two measurements `tool-overhead.md` asked for exist: tool-choice accuracy with search on, and a cache replay of the activation cost.

### 5.9 Instruction files and memory

- **One list of file names** (the shared `SUPPORTED_AGENT_FILES`), one loader, one guard, for both surfaces. This is Track TX4 and it is not repeated here.
- **Nested files**: from the workspace root down to the folder being worked in, concatenated root first, loaded when a file in that folder is first read. A session budget across all instruction files (proposed 32 KiB, Codex's default), and the Settings page lists what was left out and why. Never silently.
- **Memory across sessions**, proposed as the smallest thing that works:
  - A folder per repository under the user's Continuous home, shared across worktrees, holding an index file and topic files. Not in the repository, so a clone cannot plant it.
  - The first 200 lines of the index load in the first user message as a `session.start` entry. Topic files are read on demand with the ordinary read tool.
  - The agent writes to it through the ordinary write tool, under the permission policy, default ask. Each file passes the instruction-file guard (hidden characters, secret scan, size cap).
  - The index entry is framed as notes the agent wrote earlier, which may be out of date, not as instructions.
  - Settings shows the folder, each file's size and last change, and a switch. Off means not loaded and not offered.

### 5.10 Where this differs from Track TX

| Track TX                                | This note                                                                                   | Why                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Four lock levels                        | `override` (replace, append, none) plus `safety` and `marker` as separate fields            | "Findable by code" and "editable by a person" are different questions |
| Layers: personal, workspace, model, use | Layers: built-in, organisation, user, workspace; model and use are selectors inside a layer | An organisation layer was asked for; selectors are not trust levels   |
| Markers fixed in the editor             | Markers moved to message metadata                                                           | Removes the fragility instead of fencing it                           |
| Mode switch left as a known cache break | One tool list and a `mode.change` text                                                      | It is the largest avoidable rewrite                                   |
| Compaction texts as locked protocol     | A manifest, with `survivesCompaction` per entry                                             | The ask was to say what was dropped                                   |
| No memory                               | A small memory folder                                                                       | Asked for; kept minimal                                               |

Everything else in Track TX stands: the registry is in core, both surfaces use it, a workspace may only add, overrides are read at session start, and the `instructions` trust scope lands before any workspace layer.

## 6. The editing screen

Settings, "What the agent is told". Rows are generated from the catalogue, grouped by event in plain words. No row is hand-written, so a new entry appears without UI work.

```
What the agent is told                                   [ Search texts...        ]
Show: (•) All  ( ) Changed by me  ( ) Changed by my organisation  ( ) Sent this session

v When a turn ends without a tool call                                      3 texts
  +----------------------------------------------------------------------------+
  | Tool call written as text                                nudge.leaked-call |
  | Sent when: a reply contains a tool call as plain text.                     |
  |            At most [ 1 ] a turn (default 1), [ 5 ] a session (default 5)   |
  | Goes: as a message after the reply. Does not affect the prompt cache.      |
  |                                                                            |
  | Default text                                                               |
  | +------------------------------------------------------------------------+ |
  | | Your last reply wrote a tool call as plain text, so nothing was run.   | |
  | | Call the tool again using the tool-call format of this API, not text.  | |
  | | If you did not mean to call a tool, say what you did instead.          | |
  | +------------------------------------------------------------------------+ |
  |                                                                            |
  | Your text   ( ) Use the default   (•) Replace   ( ) Add after the default  |
  | +------------------------------------------------------------------------+ |
  | | Nothing ran. Make the call through the API's tool-call field.          | |
  | +------------------------------------------------------------------------+ |
  | Applies to: [ All models         v ]   Variables you can use: none         |
  | Sent 2 times this session.              [ Show changes ]  [ Reset to default ]
  +----------------------------------------------------------------------------+
  > Announced a step and stopped                               nudge.act-turn
  > Loop item ended without a report                           nudge.finish-item

v When a tool call is refused                                              12 texts
  +----------------------------------------------------------------------------+
  | The person said no                                        refusal.declined |
  | Default text                                                               |
  | | The person declined {toolName}, so it was not run. Do not retry this   | |
  | | call or reach the same result another way. Do what else the request    | |
  | | needs, then say what you could not do and why.                         | |
  | This text cannot be replaced or turned off: it stops a refused call being  |
  | reached another way. You can add a sentence after it.                      |
  | Text added after it: unspecified                              [ Add text ] |
  +----------------------------------------------------------------------------+

> When a request is built                                                   9 texts
> When the conversation is compacted                                        5 texts
> When a tool result arrives                                               20 texts
```

- **The default is always shown**, rendered as it would be sent with this workspace's tool names filled in. A field with no value says "unspecified", never an empty box.
- **Numbers that are already tables are fields on the same row**, with the default beside each and bounds enforced.
- **A row whose wording comes from another layer says which**: "Set by your organisation" (read-only when pinned), "This workspace adds: ..." with a link to the file.
- **A refused edit says what to change**: "`{count}` is not available in this text. Available: `{toolName}`."
- **Forms, not YAML.** The page writes `prompts.overrides`; nobody needs to open the file. The file stays readable for people who prefer it.
- **The terminal agent shows the same rows** in `cn prompts list` and opens the editor on one with `cn prompts edit <id>`.

## 7. Migration, in slices

Each slice is one pull request. "No bytes change" means the request goldens (`gui/src/redux/util/requestGolden.json`, `extensions/cli/src/stream/requestGolden.json`) pass unmodified.

| #   | Slice                                                                                                                                                                                                                                 | Files                                                                                                                                                                                                                                                           | Risk                                                                                                                                                           | Verified by                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The catalogue type and entries for the texts already keyed in core: turn texts and tails, the five nudges, the refusals, the stuck notes, the compaction prompts, the safety notices. Read-only. The coverage test for these families | New `core/prompts/catalogue.ts`, `core/prompts/entries/*.ts`, `core/prompts/catalogue.vitest.ts`; imports from `core/llm/prompts/turns.ts`, `core/util/turnEnd.ts`, `core/tools/refusalText.ts`, `core/util/stuckNotes.ts`, `core/util/compactionSummarizer.ts` | Low. No bytes change                                                                                                                                           | Goldens unmodified; the coverage test fails when an entry is removed                                                                     |
| 2   | Remove the three duplicates and close K19: one resume prompt in core; the shared instruction file list (take the fix branch); the terminal agent honours `baseAgentSystemMessage` and `basePlanSystemMessage`                         | `gui/src/util/resumeTurn.ts`, `extensions/cli/src/ui/hooks/useChat.stopped.ts`, `extensions/cli/src/instructionFiles.ts`, `extensions/cli/src/systemMessage.ts`, `extensions/cli/src/stream/streamChatResponse.ts`                                              | Low to medium. The terminal agent's prompt changes for a model that sets a base message, and it starts reading no new file names if the list is already merged | A test per duplicate that failed before; the terminal agent golden changes only in the scenario that sets a base message                 |
| 3   | Entry id in message metadata for every synthetic message; nudge counting reads the metadata, with the text search kept as a fallback for old sessions. The "why sent" line in the segment dump and debug log                          | `gui/src/redux/thunks/nudgeLeakedToolCall.ts`, `gui/src/redux/thunks/turnContext.ts`, `extensions/cli/src/stream/leakedCallNudge.ts`, `core/llm/promptSegments.ts`, `core/util/debugPromptLog.ts`                                                               | Medium. Session files gain a field; a resumed old session must still count correctly                                                                           | A test that changes the nudge wording and still hits the limit (fails today); an old-session fixture                                     |
| 4   | Read-only Settings page generated from the catalogue, and `cn prompts list` and `show`                                                                                                                                                | New `gui/src/pages/config/sections/AgentTextsSection.tsx`; new `extensions/cli/src/commands/prompts.ts`; a core message to fetch entries                                                                                                                        | Low. No request changes                                                                                                                                        | Component tests: every entry renders its default; a safety entry shows its reason                                                        |
| 5   | The user layer: resolver, validation (variables, placement, the repeat-the-call lint), the form with Replace, Add and Reset, existing keys shown as overrides                                                                         | `core/prompts/resolve.ts`, `packages/config-yaml/src/schemas/`, `core/config/load.ts`, the page from slice 4                                                                                                                                                    | Medium to high. First slice where a person can change request bytes                                                                                            | Scenario suites re-run with an override on every replaceable entry under `cacheOrderViolations`; a refused override names what to change |
| 6   | The remaining entries: tool descriptions, tool errors and notices, plan, subagent and side-task texts; the coverage test over every scenario                                                                                          | `core/tools/definitions/*.ts`, `extensions/cli/src/tools/*.ts`, `core/util/loopMode.ts`, `core/util/planFile.ts`                                                                                                                                                | Low per text, large in count. No bytes change                                                                                                                  | Coverage test: every string in every scenario request resolves to an entry                                                               |
| 7   | The compaction manifest, a record on block drops, `survivesCompaction` on entries, `compaction.instructions`                                                                                                                          | `core/util/compactionSummarizer.ts`, `core/llm/dropCarry.ts`, `core/llm/countTokens.ts`, `extensions/cli/src/compaction.ts`, `gui/src/util/compactConversation.ts`                                                                                              | Medium. The summary message grows by the manifest; the next summary must still strip it (`withoutRecord`)                                                      | Tests that a drop writes a record naming the range and recall ids; a replay showing the summary request still reads the cache            |
| 8   | Nudge and refusal decisions through one dispatcher in core for both surfaces                                                                                                                                                          | `core/prompts/dispatch.ts`, `gui/src/redux/thunks/streamNormalInput.ts`, `extensions/cli/src/stream/streamChatResponse.ts`, both permission paths                                                                                                               | High. Behaviour paths, two surfaces                                                                                                                            | The existing nudge and refusal suites on both surfaces unchanged; a parity test feeding one event list to both                           |
| 9   | Organisation and workspace layers, behind the `instructions` trust scope (Track TX4a first)                                                                                                                                           | `core/prompts/resolve.ts`, `core/config/markdown/instructionFiles.ts`, the Settings page                                                                                                                                                                        | High. A workspace file reaches the prompt                                                                                                                      | Tests: untrusted workspace adds nothing; a workspace replace is refused; a pinned entry ignores the user layer                           |
| 10  | One tool list for plan and act with `mode.change` and `refusal.mode`, behind a setting per prompt profile                                                                                                                             | `gui/src/redux/selectors/selectActiveTools.ts`, `extensions/cli/src/tools/index.ts`, `core/llm/prompts/turns.ts`, the permission decision                                                                                                                       | High. Changes what models see; measured wordings                                                                                                               | The "Plan-to-act switch" baseline test flips to no prefix change; the turn-prompt eval per profile before any default changes            |
| 11  | Deferred loading by provider capability; the skills and deferred-name listing moved to the first user message                                                                                                                         | `core/tools/toolSearch.ts`, `core/llm/llms/Anthropic.ts`, `core/llm/llms/Bedrock.ts`, `core/tools/definitions/readSkill.ts`, `extensions/cli/src/tools/skills.ts`                                                                                               | Medium to high. Provider-specific request shapes                                                                                                               | Off is byte-identical; a replay of activation cost per provider path                                                                     |
| 12  | Nested instruction files with a session budget                                                                                                                                                                                        | `core/config/markdown/loadMarkdownRules.ts`, `extensions/cli/src/systemMessage.ts`                                                                                                                                                                              | Medium. More text reaches the prompt in repositories that have nested files                                                                                    | Loader tests for order and budget; the page lists what was left out                                                                      |
| 13  | Memory folder: load the index, the Settings rows, the switch                                                                                                                                                                          | New `core/memory/`, the environment block builders, Settings                                                                                                                                                                                                    | Medium. A new source of model-written text in the prompt                                                                                                       | Guard tests on memory files; off is byte-identical                                                                                       |
| 14  | The catalogue's events as hooks in both surfaces, and a person's "when X, also tell the agent Y"                                                                                                                                      | `extensions/cli/src/hooks/`, new editor hook runner                                                                                                                                                                                                             | Medium to high                                                                                                                                                 | Track TX6's tests                                                                                                                        |

Slices 1 to 4 change no behaviour a person did not ask for and can start now. Slice 5 is the first that needs a decision below.

## 8. Decisions for the owner

| #   | Question                                                                                                                      | Recommendation                                                                                                            |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| P1  | Is the layer order built-in, organisation, user, workspace, with the workspace limited to adding text in a trusted workspace? | Yes. It gives a repository a voice without giving it the power to soften a refusal                                        |
| P2  | Is there an organisation layer at all, and where does it live?                                                                | Yes, as a managed file at a system path an administrator installs. No server, no account. Build it in slice 9, not before |
| P3  | Which entries are safety-critical?                                                                                            | The six groups in 5.1. Start strict; loosening one later is easy, tightening is a breaking change                         |
| P4  | May a person turn a nudge or note off entirely?                                                                               | Yes for entries without `safety`, in the user and organisation layers only. The page says what the nudge was preventing   |
| P5  | Do markers move to message metadata (slice 3)?                                                                                | Yes. It is what makes wording safe to edit                                                                                |
| P6  | One tool list for plan and act?                                                                                               | Build it behind a setting and let the turn-prompt eval choose per profile. Do not change a default on reasoning alone     |
| P7  | Does a block drop write a record into the conversation?                                                                       | Yes. It costs about 100 tokens once per drop and ends silent loss                                                         |
| P8  | May a workspace add compaction instructions?                                                                                  | Yes, as an append in a trusted workspace. It cannot change the sections                                                   |
| P9  | Deferred loading on by default?                                                                                               | No, until the accuracy run and the cache replay exist. Prefer the provider's own mechanism where there is one             |
| P10 | Build memory across sessions?                                                                                                 | Yes, the small version in 5.9, off until the person turns it on for a repository, writes ask by default                   |
| P11 | Nested instruction files: concatenate root-down, or nearest only?                                                             | Concatenate root-down within a 32 KiB session budget, and show what was left out                                          |
| P12 | When several instruction file names exist in one folder, first match or all?                                                  | First match, as today and as Zed does. Reading all doubles the text in repositories that keep the files in step           |
| P13 | Unify the two sets of tool definitions and names?                                                                             | Not in this track. Record it as its own decision: it changes what every model is called with                              |
| P14 | Does `cn` get the same editing, or listing only?                                                                              | Listing and `edit <id>` that opens the person's editor on the override. No second form to maintain                        |

## 9. Not verified

- The inventory in 2.1 is the texts read for this note, not all of them. Line numbers are from `bcbbd56349`.
- Terminal agent tool token figures are from 2026-11-10 and were not re-measured; the tool count per mode on this branch was not re-counted.
- The Chat system message size is an estimate from its length.
- No test was run and no model was called for this note.
- The contents of the shared `SUPPORTED_AGENT_FILES` on the fix branch were not read, only its location.
- For Claude Code, no compaction percentage was found on the pages read. For Cursor, whether `.cursorrules` is still read. For OpenAI, the older increment wording.
- The cost comparison in 5.6 is arithmetic from the list prices in `context-policy.md`, not a replay.
- Whether mid-conversation system messages and tool additions work through the gateways this fork is used with was not tested; the Anthropic page says Bedrock supports them through InvokeModel only.
