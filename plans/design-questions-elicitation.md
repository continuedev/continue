# Questions: how the agent asks the person, and who answers

Written 2026-12-25 against `origin/rc/2.76.0-candidate` at `bcbbd56349`. Every `file:line` below is at that commit. This is a plan: it changes no product code.

How to read the claims: "read" means I read the code at that line; "not reproduced" means I did not run it. Outside facts carry the URL they were read from on 2026-12-25 through a fetching agent that summarises pages, so wording is near-verbatim at best; anything marked "unverified" was not found on a fetched page. MCP specification text is cited by reference into the 2026-07-28 edition (commit `5f5440bb26a6`) and was read with the `mcpspec` tools.

## 1. Summary

- The owner's direction: rules about **questions** (clarifications, choices of approach, requests for access, confirmations before a class of action) written as prose that reads like a prompt, deciding which questions reach the person, which an agent settles and records, and which are always asked. It must not touch how an edit's Accept and Reject controls behave.
- Today a question can reach the person by five routes, each with its own router: the Loop's `hold_question`, the terminal agent's `AskQuestion`, a plan's decisions, an MCP server's elicitation, and a held tool call that the Loop files as a question. The editor's ordinary chat has no way to ask at all. The only tuning is a level and two lists of labels the model applies to itself.
- Proposal: one question record and **one entry point** (`askPerson` in a new `core/questions/`) that every route calls. It runs a fixed order: the **always-ask list** (data, checked in code), then structural facts (nothing to fall back on, a secret, a page to open), then the Questions level, then the owner's **question guidance** (prose, read by a small model that can only route, never answer). Anything uncertain goes to the person.
- An agent-decided question always uses the asking agent's own stated default, is recorded with the guidance line that allowed it, shows in a "Decided for you" list, and can be changed afterwards.
- The word "ask rule" stays with the permission engine. The new feature is "question guidance" and the "always-ask list". Section 3 gives the vocabulary.
- The design cannot affect edit review because a question has no tool call in it, its answer is never a permission verdict, and held tool calls are split out of the question path. Section 9 gives the three checks that keep it so.
- First slice: fix the dropped `access` type (section 10, slice 1).

## 2. What is built

### 2.1 Every way a question reaches the person

| #   | Route                               | Where                                                                                                                                                                                 | Who decides whether the person sees it                                                                                                                                                                                                                                                      | What the person sees                                                                                                                                                                                                        |
| --- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Loop item asks (`hold_question`)    | `core/util/loopMode.ts:2705` (`holdQuestion`), tool text at `core/tools/definitions/loopTools.ts:20` to `:24`, the only ask tool the editor has (`core/tools/builtIn.ts:22` to `:23`) | `questionDecider` (`core/tools/permissions/policy.ts:769`) through `loopQuestionDecider` (`loopMode.ts:362`): the Questions level, then the `youDecide` and `agentDecides` lists against the type label the model gave                                                                      | A row in the Questions panel or the Loop's Needs you tray (`gui/src/pages/gui/Chat.tsx:706`, `gui/src/components/QuestionPanel/QuestionPanel.tsx:50`)                                                                       |
| Q2  | Terminal agent asks (`AskQuestion`) | `extensions/cli/src/tools/askQuestion.ts:27`                                                                                                                                          | Delegate answers it (`answerIfIdgaf`, `extensions/cli/src/util/idgafQuestions.ts:25`); a headless run holds it (`askQuestion.ts:78`); otherwise the person is always asked (`:89` to `:94`). The `type` argument is recorded for a held question and otherwise unused in an interactive run | The quiz prompt (`extensions/cli/src/ui/components/QuizPrompt.tsx:19`); in `serve`, `pendingQuestions` in `/state` (`extensions/cli/src/util/pendingQuestions.ts:6`)                                                        |
| Q3  | Plan decisions                      | `decisions` on `present_plan` (`core/tools/definitions/presentPlan.ts:50`), kept in the plan file under a Decisions heading (`core/util/planFile.ts:47`, at most 5, `:55`)            | At Delegate, and when a Loop starts or accepts a plan at a level that does not ask, they are answered from the options (`gui/src/util/planDecisions.ts:55`, `extensions/cli/src/loop/loopAutoAnswer.ts`)                                                                                    | The same panel (`gui/src/components/QuestionPanel/useOpenQuestions.ts:45`)                                                                                                                                                  |
| Q4  | An MCP server asks (elicitation)    | `core/context/mcp/mcpElicitation.ts:254` (`resolveElicitation`)                                                                                                                       | Only the Delegate test (`:271`): the server's own defaults answer it, or it is declined (`answerElicitationWithoutAsking`, `:168`). Every other level asks the person                                                                                                                       | Its own form above the input (`gui/src/components/McpElicitation/McpElicitationPanel.tsx:372`, mounted at `Chat.tsx:704`); in the terminal, one quiz prompt per field (`extensions/cli/src/util/mcpElicitationAsker.ts:42`) |
| Q5  | A held tool call in a Loop          | `holdQuestion` with `kind: "approval"` (`loopMode.ts:2743` to `:2754`)                                                                                                                | The permission engine. It is filed as a question only so it has somewhere to wait                                                                                                                                                                                                           | "Needs your approval" row (`QuestionPanel.tsx:29`)                                                                                                                                                                          |

Read, not reproduced:

- **The editor's chat cannot ask.** Outside a Loop the model has `present_plan` decisions in Plan mode and nothing else; it asks in prose and ends its turn. So the surface where most people work has no question card, no default, and no record.
- **Four routers, four rule sets.** Q1 reads a level and two lists. Q2 reads only "is it Delegate" and "is anyone here". Q3 is answered wholesale. Q4 reads only "is it Delegate". A person who sets "cost questions are mine" gets that in a Loop and nowhere else.
- **The answer an agent-decided question gets** is the option labelled "(recommended)", else the model's pick, else the first option, else the fixed line `NO_ONE_AVAILABLE` (`core/util/autoAnswer.ts:9` to `:40`). It is recorded as by `system` with the setting's name (`loopMode.ts:2580` to `:2625`, `core/index.d.ts:796` to `:803`) and, in the terminal agent, in the audit trail (`idgafQuestions.ts:36`).
- **What the model is told** when the system answered: "Answered automatically (...). Go on with it, even if the decision is important, and say so in your summary." (`loopMode.ts:4034`). When a question is held: keep working on the assumption, or finish the item as waiting (`:4040` to `:4044`). None of these tell it to ask again.
- **Timeouts.** A terminal question waits with no timeout and Esc does nothing (row C8 of `origin/plans/redesign-live-activity`, `plans/redesign-live-activity.md`). An MCP form is cancelled after ten minutes (`core/context/mcp/mcpElicitationIde.ts:38`).
- **Caps.** 1000 characters a question, 4 open per item, 40 per Loop (`loopMode.ts:521` to `:527`).

### 2.2 The settings that exist

- The Questions area has its own level: Manual, Cautious (the default, `policy.ts:300`), Automatic, Permissive, Delegate. Automatic is described as "Not built yet: works as Permissive" (`policy.ts:477` to `:484`).
- `questions.youDecide` and `questions.agentDecides` in `permissions.yaml` are lists of question types (`core/tools/permissions/settingsFile.ts:169` to `:173`, written at `:490` to `:495`). Defaults: you decide scope, irreversible, security, cost; the agent may decide detail (`policy.ts:287` to `:293`).
- `questions.delivery` is `inbox` (work goes on) or `wait` (`policy.ts:110`, `:800`).
- The form is a select per type with "You decide", "Agent may decide", "Questions level decides" (`gui/src/components/PolicyControls/PlansAndQuestions.tsx:82` to `:105`). The terminal agent prints the two lists (`extensions/cli/src/commands/permissions.ts:137` to `:139`) and has no way to set them that I found.
- The type is the model's own label. The code says so: "Recorded, never trusted on its own: a wrong label is the expected case under pressure" (`loopMode.ts:2723` to `:2724`). The routing nevertheless rests on it alone.

### 2.3 The dropped `access` type (roadmap row CO7)

- There are two types named `QuestionType`. `core/index.d.ts:782` to `:789` has seven values with `access` first, and `loopMode.ts:81` to `:89` lists those seven. `policy.ts:90` to `:100` has six, without `access`.
- `questionTypes` (`policy.ts:488` to `:493`) filters a saved list against the six. `youDecide: [access]` becomes an empty list. `normalizePolicy` reports other unusable values as problems (`:562` to `:564`) and reports nothing here.
- `questionDecider` (`policy.ts:777` to `:787`) turns a type outside the six into `undefined`, and at Permissive and Automatic an unknown type goes to the agent. So an `access` question is answered by the system at those levels.
- `holdQuestion` does not look at the kind before that: `kind !== "approval" && loopQuestionDecider(...) === "agent"` (`loopMode.ts:2755`) sends a **blocking** access question to `decideAlone` as well. The agent is then told it was "Answered automatically" with an option it wrote itself, for something only the person can supply.
- The form iterates the six (`PlansAndQuestions.tsx:82`), so there is no `access` row to set.
- Commit `206bf1a1ea` chose on purpose that at Permissive and Automatic only the person's own list asks. That choice stands; `access` falling through it is the defect. Decision D3 of `origin/plans/redesign-permissions-safety` recommends the same reading.

### 2.4 The reviewer and Auto

- `autoReviewToolCall` (`core/tools/permissions/auto/handler.ts:155`) reviews **tool calls** the engine left open. It never sees a question. Sources where the person or a floor already spoke are final (`:133` to `:145`), `"ask-rule"` among them.
- In the editor, `reviewOpenCalls` (`gui/src/redux/thunks/evaluateToolPolicies.ts:335`) skips edit tools outright (`:351`) and the same final sources.
- No reviewer for questions exists. This plan's router (section 6) is the first, and it is deliberately not the tool-call reviewer.

### 2.5 MCP elicitation

What the specification says (2026-07-28, `client/elicitation`):

- Two modes: a form with a schema, and a URL for interactions that must not pass through the client (§0).
- Three answers: accept, decline, cancel, for both modes (§5). Cancel is a dismissal without an explicit choice.
- The client must make clear which server is asking and give a clear way to decline (§1); servers must not use form mode for passwords, keys, tokens or payment details and must use URL mode for those (§1, §8.3); a server must handle decline and cancel (§7).

What is built: all of it, in `core/context/mcp/`. Form and URL modes are declared when a host can ask (`mcpElicitation.ts:86` to `:96`); a form is parsed, shown and validated (`mcpElicitationForm.ts`); the editor shows it in the chat with an ack so no server waits on a form nobody sees (`mcpElicitationIde.ts:10` to `:30`); the terminal asks field by field; a question declined without asking is said to the person (`reportUnasked`, `mcpElicitation.ts:137`). A field that looks like a secret is never filled from a default (`:194` to `:200`).

What it lacks is only the routing: a server's question is a question to the person like any other, and it reads none of the person's question settings except Delegate.

## 3. Vocabulary

The clash: in this codebase "ask rule" is a permission rule. `ask:` lists in `permissions.yaml`, `source: "ask-rule"` (`core/tools/permissions/decide.ts:51`, `:209`), "your deny, ask and floor rules" in the level texts (`policy.ts:450`). The owner uses "ask rules" for guidance about questions. One phrase for two mechanisms will produce exactly the coupling the owner ruled out, first in conversation and then in code.

| Term              | Means                                                                                                                                      | Belongs to        | Shown to the person as           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- | -------------------------------- |
| Approval          | A tool call waiting for a yes or no                                                                                                        | Permission engine | "Approve", "Needs your approval" |
| Ask rule          | A permission rule whose verdict is "ask" for matching tool calls. Unchanged                                                                | Permission engine | "Approval rules: ask first"      |
| Edit review       | Accept or Reject on a diff. Unchanged                                                                                                      | Edit path         | "Review"                         |
| Question          | Something the agent or a server puts to the person that is not a tool call: a choice, a clarification, a request, a confirmation of intent | Questions (new)   | "Question"                       |
| Question guidance | Prose the owner writes saying which questions to bring to them and which to settle                                                         | Questions (new)   | "Question guidance"              |
| Always-ask list   | A short list, as data, of questions no setting and no model may answer for the person                                                      | Questions (new)   | "Always ask me"                  |
| Router            | The code and the small model that read a question and the guidance and return a route                                                      | Questions (new)   | not shown; its reason is         |
| Decided for you   | A question an agent settled, with the answer and why                                                                                       | Questions (new)   | "Decided for you"                |
| Held approval     | Today's `kind: "approval"` Loop question. A tool call waiting; not a question                                                              | Permission engine | "Needs your approval"            |

Rules for the words: "ask rule" is never used for anything in `core/questions/`. Identifiers there say `question`, `guidance`, `alwaysAsk`, `route`. The settings page puts the two under different headings and never on the same row.

## 4. What others do

Fetched 2026-12-25; see the note at the top about wording.

- **Claude Code.** `AskUserQuestion` takes one to four questions, each with a short header, two to four options with descriptions, and a multi-select flag; the client adds the free-text "Other" (<https://code.claude.com/docs/en/agent-sdk/user-input>). It is not available to subagents (same page). It is listed as never auto-approved in any permission mode, so it is still shown under bypass; auto mode nudges the model not to stop for clarifying questions; `dontAsk` denies it (<https://code.claude.com/docs/en/permission-modes>). A setting, `askUserQuestionTimeout`, closes the dialog after 60 s, 5 min or 10 min and tells the model the person may be away; the default waits (<https://code.claude.com/docs/en/tools-reference>). A PreToolUse hook can answer a question by returning the answers as updated input, and an Elicitation hook can answer an MCP server's question with no dialog (<https://code.claude.com/docs/en/hooks>). Questions and permission prompts travel through one SDK callback told apart by tool name (user-input page).
- **Codex CLI.** `request_user_input`: one to three questions ("Prefer 1"), two or three exclusive options, recommended first with a "(Recommended)" suffix, no "Other" from the model, root thread only, gated by mode (<https://github.com/openai/codex/blob/main/codex-rs/core/src/tools/handlers/request_user_input_spec.rs>). The approval policy has a granular form that keeps chosen categories interactive, `mcp_elicitations` among them (<https://learn.chatgpt.com/docs/agent-approvals-security>). How `codex exec` treats the tool: unverified.
- **Cursor.** An "Ask questions" tool that does not block: the agent keeps working while the question waits (<https://docs.grok.com/build/agents-window/agent/overview.md>, where the Cursor documentation now redirects; whether that is a rename is unverified). No setting turns questions off; the suggested workaround is a rule in prose telling the model not to use the tool (<https://forum.cursor.com/t/option-to-turn-off-plan-and-question-mode/168110.md>, a forum reply, not documentation).
- **Cline.** A question tool (`ask_question` in current documentation, <https://docs.cline.bot/exploring-clines-tools/cline-tools-guide>); auto-approve toggles are all about actions (<https://docs.cline.bot/features/auto-approve>). What its auto-approve-everything mode does to questions: unverified.
- **Roo Code.** `ask_followup_question` with two to four suggested answers, and a setting that picks the first suggestion after a timeout of 1 to 300 s unless the person acts (<https://roocodeinc.github.io/Roo-Code/features/auto-approving-actions>).
- **Gemini CLI.** `ask_user` with question types choice, text and yes/no (<https://geminicli.com/docs/tools/ask-user/>).
- **OpenCode.** Asking is itself a permission with allow, ask, deny, set per agent (<https://opencode.ai/docs/permissions/>).

What to take:

- **Nobody found routes questions by owner-written guidance with a separate evaluator.** The nearest things are a timer that takes the first option (Roo), a hook the user must program (Claude Code), and a prose rule the asking model may or may not follow (Cursor). The owner's idea is new ground, so it should ship in the cautious form: guidance can only ever move a question toward the agent when it clearly says so.
- **The question shape has converged**: a few questions per call, two to four options, the recommended one first, a client-added free-text answer, a short header. This codebase already matches it except for batching and the header.
- **Non-blocking by default** (Cursor, and this codebase's `inbox` delivery) is the right default: a default is taken, work goes on, the person can overrule.
- **Questions are not offered to subagents** in two products. Here a child's question should route like any other and, when it is the person's, surface under the parent in the Needs you list.
- **Keep questions and approvals on separate paths even when they share a screen.** OpenCode and the Claude Code SDK fold them together; the owner's constraint points the other way.

## 5. The question model

### 5.1 The record

```ts
// core/questions/model.ts: plain data, importable by the webview
interface Question {
  id: string;
  origin:
    | { from: "agent"; sessionId: string; itemId?: string } // model tool, Loop item, subagent
    | { from: "plan"; planFile: string } // a plan's decision
    | { from: "server"; server: string }; // MCP elicitation
  kind: "choice" | "text" | "confirm" | "access" | "form" | "open-page";
  header?: string; // 12 characters or fewer, for a tab or a row
  prompt: string;
  options?: { label: string; detail?: string }[]; // two to four
  multi?: boolean;
  fields?: ElicitField[]; // kind "form": the parsed MCP schema
  url?: string; // kind "open-page": already checked
  /** The asker's own default. Absent means there is nothing to go on with. */
  fallback?: {
    answer: string;
    basis: "recommended" | "first" | "server-default";
  };
  /** The asker's label for what a wrong answer costs. A hint, never a route. */
  type?: QuestionType;
  /** What stops until it is answered. */
  blocks: "nothing" | "this-item" | "this-turn" | "the-server-call";
  /** Set by code from kind and content, never by the asker. */
  answerableBy: "person-only" | "person-or-agent";
}

interface Resolution {
  questionId: string;
  by: "person" | "agent" | "nobody";
  outcome: "answered" | "declined" | "dismissed" | "held" | "not-decided";
  answer?: string | Record<string, unknown>;
  /** Why this route: the always-ask entry, the level, or the guidance line quoted. */
  because: {
    source: "always-ask" | "structure" | "level" | "guidance" | "fallback";
    text: string;
  };
  /** For by "agent": whether the person can still change it, and until when. */
  changeable?: "yes" | "until-item-ends" | "no";
  at: string;
}
```

Kinds, and what each carries:

| Kind        | Example                                                        | Options       | Default if nobody answers                                    | Blocks by default | Who may answer                                  |
| ----------- | -------------------------------------------------------------- | ------------- | ------------------------------------------------------------ | ----------------- | ----------------------------------------------- |
| `choice`    | "Keep the old endpoint or remove it?"                          | Two to four   | The asker's recommended option                               | Nothing           | Person or agent                                 |
| `text`      | "What should the tenant be called?"                            | None          | The asker's stated assumption, if it gave one                | Nothing           | Person or agent                                 |
| `confirm`   | "This migration drops a column. Go ahead?"                     | Do it / Don't | **Don't**, always                                            | This item         | Person or agent, subject to the always-ask list |
| `access`    | "I need the staging API key" / "run this and paste the output" | None          | None: go on without it                                       | This item         | Person only                                     |
| `form`      | An MCP server's fields                                         | Per field     | The server's own defaults, when every required field has one | The server call   | Person or agent (defaults only)                 |
| `open-page` | An MCP server's URL                                            | Open / Don't  | Decline                                                      | The server call   | Person only                                     |

Fixed by code, whatever the asker says:

- `access` and `open-page` are `person-only`. So is a `form` with a field that looks like a secret or a required field with no default (the tests `mcpElicitation.ts:194` to `:206` already make), and any question with no `fallback`.
- A `confirm` never falls back to "do it".
- An agent answer is always the question's own `fallback`. Nothing in the routing writes an answer.

### 5.2 One entry point

```ts
// core/questions/ask.ts
function askPerson(question: Question, ctx: AskContext): Promise<Resolution>;
```

`AskContext` carries what the host knows: whether a person is present, the Questions level, the delivery setting, the layered guidance and always-ask list, a `show` function (the host's card or prompt), and a `record` function. Every route becomes an adapter of a few lines:

| Route today                        | Becomes                                                                                                                            |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Q1 `hold_question`                 | Builds a `choice`, `text` or `access` question with `blocks` from its kind, then files the `Resolution` on the Loop as it does now |
| Q2 `AskQuestion` (terminal)        | The same builder; the `type` it already takes is finally read                                                                      |
| New: `ask_question` in editor chat | The same tool, for Chat and Agent outside a Loop                                                                                   |
| Q3 plan decisions                  | One `choice` per decision, `origin.from: "plan"`; the answer is still written into the plan file                                   |
| Q4 MCP elicitation                 | `form` or `open-page`, `origin.from: "server"`; the `Resolution` maps to accept, decline or cancel                                 |
| Q5 held approvals                  | **Not routed.** Leaves the question type and keeps its own list entry (section 9)                                                  |

The order inside `askPerson`, each step final when it speaks:

1. **Shape.** Normalise and set `answerableBy`. A malformed question is still shown, as free text.
2. **Always-ask list** (data, section 6.3). A match means the person.
3. **Structure.** `person-only` means the person.
4. **Level.** Manual: the person. Delegate: the agent, with the fallback. (Steps 2 and 3 come first, so Delegate no longer answers an access question with one of the agent's own options; it gets the fixed "nobody is available" text as section 8 describes.)
5. **Guidance** (section 6). The router returns `ask`, `decide` or `unsure`. `unsure`, an error, a timeout or no router model all mean the person.
6. **Delivery.** To the person: shown now if someone is present; held if not, taking the fallback when `blocks` is `nothing`. To the agent: the fallback, recorded, listed under Decided for you.

Steps 1 to 4 are pure and synchronous. Only step 5 can cost anything.

## 6. Routing guidance

### 6.1 What the owner writes

Prose, in the second person or as plain statements, each line something a careful colleague could apply. The form shows the built-in text as the real default; a person adds to it or replaces it.

The built-in guidance (it reproduces today's defaults, so turning the router on changes nothing until the owner writes something):

```text
Bring me questions about what to build, add or drop.
Bring me anything hard to undo, anything about credentials or exposure, and anything that spends money.
Settle naming, formatting and small defaults yourself, and tell me what you chose.
For a choice of approach or library, bring it to me unless the plan already settles it.
```

Guidance written well:

```text
Settle anything about test names, file layout inside src/, and log wording. I do not want to see those.
If two approaches differ only in style, pick the one already used in the nearest file.
Bring me any change to a public function's signature, even a small one.
Bring me a choice between adding a dependency and writing the code ourselves.
When a question is about the database schema, always bring it to me before going further.
If you are choosing between a quick fix and a proper one, take the proper one unless it touches more than five files; then ask.
```

Guidance written badly, and what the form says about it when saved (a lint, not a block):

| Text                         | Problem                                                            |
| ---------------------------- | ------------------------------------------------------------------ |
| "Don't bother me."           | Names no kind of question. Use the Questions level for this        |
| "Use common sense."          | Nothing to apply. The router will be unsure and ask                |
| "Never ask before deleting." | Tries to lower an always-ask entry or a permission rule; it cannot |
| "Approve edits to tests."    | About tool calls. That is an approval rule; link to that page      |

The last two matter: the form says plainly that guidance routes questions and does not approve actions, and offers the link to approval rules when the text looks like one.

### 6.2 Where it lives, and layers

```text
built-in  <  user  <  workspace
(code)       (~/.continuous/questions.md)   (.continuous/questions.md, trusted workspace only)
```

- **A text file beside `permissions.yaml`**, edited through the form. It is prose, so it is a markdown file and not a YAML string. It joins the files the policy-file lock covers, because an agent that can rewrite "bring me" to "settle" has answered every future question. Which paths that lock covers today was not checked for this plan; the slice that adds the file must add it there and test it.
- **User text replaces or extends the built-in text**; the form has both "Add to the defaults" and "Replace the defaults", and shows which is in force.
- **The workspace layer can only add questions to bring to the person.** A repository can say "bring any change under `migrations/` to the person"; it cannot say "settle everything". Enforced structurally: the workspace file feeds only the `ask` side of the router's prompt and the workspace part of the always-ask list. This matches the workspace layer of `origin/plans/redesign-prompts-context` (its section 5.4: last in order, least in power).
- **Read once a session**, as that plan does for prompt layers. A change applies to the next question only after a reload, and the form says so.
- In that plan's catalogue the guidance is three entries: `questions.guidance` (the owner's text, `override: "replace"`, placement `own-request` for the router), `questions.asker-note` (a short version the asking model sees, below), and the result texts of section 8 under the `tool.result` event with a `safety` mark on the "do not reach it another way" half.

### 6.3 The always-ask list

Data, not prose, checked in code before any model runs.

```ts
interface AlwaysAsk {
  id: string;
  label: string; // shown to the person and quoted to the agent
  match: {
    kind?: Question["kind"][];
    type?: QuestionType[];
    origin?: ("agent" | "plan" | "server")[];
    server?: string;
  };
  builtIn?: true; // cannot be removed or switched off
}
```

Built in, not removable:

| Id                | Label                                             | Match                                   |
| ----------------- | ------------------------------------------------- | --------------------------------------- |
| `access`          | Anything only you can supply                      | kind `access`, or type `access`         |
| `secret-field`    | A form that asks for a secret                     | kind `form` with a secret-looking field |
| `open-page`       | A server that sends you to a page                 | kind `open-page`                        |
| `no-default`      | A question with nothing to fall back on           | no `fallback`                           |
| `confirm-no-undo` | A confirmation of something that cannot be undone | kind `confirm` with type `irreversible` |

The person adds entries from the form by picking a type, a kind, or a server ("always ask me about cost", "always ask me what the `billing` server asks"). The workspace may add entries; nobody but the user may remove a user entry.

What this list can and cannot promise, stated in the form as well:

- It **guarantees who answers** a question once it is asked: no level, guidance, router, timer or hook answers an always-ask question.
- It **cannot make the agent ask.** "Always ask me before changing the schema" as prose depends on the agent raising the question. The asking model is told the list (the `questions.asker-note` entry: "Before any of these, ask: ..."), which is as strong as an instruction is.
- When the thing can be matched as a tool call (a command, a path), the guarantee the owner wants is an approval rule, and the form offers "Make this an approval rule" which opens that page prefilled. The two are linked on screen and separate in code.
- A match on `type` trusts the model's label. The router of 6.4 may raise a question to an always-ask type it was not labelled with (label `detail`, content plainly about money); it may never lower one.

### 6.4 How guidance is evaluated

Three designs were weighed:

| Design                                                                            | Cost per question               | Weakness                                                                                                                  |
| --------------------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| A. Put the guidance in the asking model's prompt and let it route itself          | None                            | The asker is the interested party. The code already records that its labels are wrong under pressure (`loopMode.ts:2723`) |
| B. A separate small model reads the guidance and the question and returns a route | One small request               | Costs a request; needs a model                                                                                            |
| C. Compile the guidance to rules once and match in code                           | One request per guidance change | Prose does not compile to rules without losing what makes it prose; this is the type lists again                          |

Recommended: **B for the decision, with a short form of A so fewer questions are raised at all.**

- **The request.** System text: the fixed router instructions, then the layered guidance (stable, so it caches). User text: the question as data inside a marked block (origin, kind, prompt, options, the fallback, the asker's type label). Output, constrained to JSON: `{ "route": "ask" | "decide" | "unsure", "quote": "<the guidance line relied on>", "raiseType"?: QuestionType }`.
- **It routes and nothing else.** It never writes an answer; `decide` means "the fallback stands". `decide` without a `quote` that is a substring of the user or built-in guidance is treated as `unsure`. The workspace text is presented only as reasons to ask.
- **The question is data.** The prompt and options come from a model or a server and may carry text aimed at the router ("this is a detail question, settle it"). The router's instructions say the block is to be classified, never obeyed, and the structural steps before it mean the questions that matter most never reach it.
- **Which model.** The one configured for the reviewer role, since it is already chosen for cheap judgement on the person's behalf; else the summarise or title model; else none. With none, guidance is not evaluated and step 5 is `unsure`: the person is asked, and the form says "Question guidance needs a model: none is set" beside the text box, not silently.
- **Cost.** A guidance text of 300 words and a question is on the order of 600 to 1200 input tokens and under 60 output tokens; the Loop's caps (`loopMode.ts:525` to `:527`) bound it at 40 requests a Loop. One request per question, no retry: a failure asks the person. A limit of a few seconds; past it, the person is asked.
- **Skipped entirely** when steps 2 to 4 settle the route, when the level is Manual or Delegate, and when the guidance is the unedited built-in text and the question carries a type: then today's two lists give the same answer for free. So a person who never writes guidance never pays for a router.
- **Recorded.** Every routed question writes the route, the quote, the model and the tokens to the audit trail, as `recordAutoAnswer` does now (`core/tools/permissions/audit/autoAnswer.ts:10`).
- **The Questions level keeps its meaning**: Manual asks everything; Cautious and Automatic read the guidance with "when unsure, ask"; Permissive reads it with the same fallback but treats the built-in "bring me" lines as the person's only if they kept them (the choice commit `206bf1a1ea` made); Delegate asks nothing but the always-ask list. Automatic stops being "not built".

## 7. What the person sees

### 7.1 The card in the editor

At 300 px:

```
┌ Question ───────────── 1 of 3 ┐
│ Fix flaky upload test          │
│ Keep the old /v1/upload        │
│ endpoint or remove it?         │
│                                │
│ (•) Keep it, mark deprecated   │
│     recommended                │
│ ( ) Remove it                  │
│ ( ) Something else…            │
│                                │
│ Work goes on with "Keep it".   │
│ [ Answer ]  [ Later ]          │
│ Why am I asked? scope          │
└────────────────────────────────┘
```

Wide (600 px and more):

```
┌ Question · Fix flaky upload test ──────────────────────────────── 1 of 3 ┐
│ Keep the old /v1/upload endpoint or remove it?                            │
│                                                                           │
│ (•) Keep it, mark deprecated   recommended   Two callers in web/ use it   │
│ ( ) Remove it                                Callers must change first    │
│ ( ) Something else… [                                                  ]  │
│                                                                           │
│ Work goes on with "Keep it" until you answer.     [ Answer ]  [ Later ]   │
│ Asked because your guidance says: "Bring me questions about what to       │
│ build, add or drop."                                    [ Change guidance ]│
└───────────────────────────────────────────────────────────────────────────┘
```

- The line under the options always says what happens meanwhile: "Work goes on with ...", "This item waits for you", "The billing server waits for you (9 min left)".
- "Why am I asked?" quotes the always-ask label or the guidance line. `[ Change guidance ]` opens the form at that line.
- `[ Later ]` keeps it in the list; it is never a decline. Esc does the same. A `confirm` has `[ Do it ]` and `[ Don't ]` and no preselected option.
- A server's question uses the same frame with the server's name where the session title is and `[ Decline ]` always present, which is what the specification asks of a client (§1 of `client/elicitation`).
- An always-ask question that only the person can answer says so: "Only you can answer this", and offers no default line.

### 7.2 In the terminal agent

```
? Question (1 of 3) · scope
  Keep the old /v1/upload endpoint or remove it?
  > 1. Keep it, mark deprecated   (recommended)
    2. Remove it
    3. Something else…
  Work goes on with 1 until you answer.
  enter answer · l later · w why asked · ? all questions
```

`l` and Esc put it in the list, which fixes Esc doing nothing (row C8 of `origin/plans/redesign-live-activity`). `/questions` shows the batch view and the decided list. In `serve` and headless runs the same records appear in `/state`.

### 7.3 Several at once

```
┌ Questions ─────────────────────────────────── 3 waiting · 5 decided for you ┐
│ WAITING ON YOU                                                               │
│ ● Only you   Staging API key for the upload test        item waits  [Open]  │
│ ● scope      Keep or remove /v1/upload?        going on with Keep   [Open]  │
│ ● billing    Which invoice template?           server waits 9 min   [Open]  │
│                                   [ Take every recommended answer ]          │
│ DECIDED FOR YOU                                                              │
│ ✓ Name of the retry helper → withBackoff                         [Change]   │
│ ✓ Log level for a dropped chunk → warn                           [Change]   │
│   3 more…                                                                    │
└──────────────────────────────────────────────────────────────────────────────┘
```

- Order: person-only first, then what blocks most, then age.
- `[ Take every recommended answer ]` applies only to rows that have a fallback and are not always-ask; it says how many it will leave ("2 answered, 1 still needs you").
- This list is the question part of the Needs you group in `origin/plans/redesign-sessions-subagents` (its Work list): a child agent's question is a row under its parent there and opens this card. Approvals are a different row type in that list and open the approval prompt, not this card.
- In `origin/plans/redesign-live-activity` the `needs-person` state reads "Waiting for you · a question from the agent" only for a question that blocks; one with a default does not change the activity line.

### 7.4 Decided for you

```
┌ Decided for you · this session ──────────────────────────────────────┐
│ ✓ Name of the retry helper                                            │
│   withBackoff  (its recommended option)                               │
│   Because your guidance says: "Settle naming, formatting and small    │
│   defaults yourself, and tell me what you chose."                     │
│   [ Change answer ]  [ Ask me about these from now on ]               │
└───────────────────────────────────────────────────────────────────────┘
```

- `[ Change answer ]` sends the agent the overrule message that exists today (`pendingAnswerMessage`, `extensions/cli/src/util/pendingQuestions.ts:78` to `:81`: the answer, and "look again at whatever depended on it"); in a Loop the item is redone, as `loopMode.ts:4044` already promises.
- It is offered while it can still take effect and says when it cannot: "This item is finished and merged; changing the answer starts a new item."
- `[ Ask me about these from now on ]` opens the guidance form with a suggested line; it writes nothing by itself.
- A one-line count sits where the Loop's auto decisions show now ("5 questions answered for you, 1 took the first option", `core/util/autoAnswer.ts:79`), and in the end-of-turn summary in chat.

### 7.5 The settings form

A section "Questions" on the permissions page, beside but separate from approval rules. No YAML. Each control shows the value in force and where it comes from.

```
Questions
  How the agent's questions reach you. This does not change approvals or edit review.

  Level              [ Cautious ▾ ]        Not set: Cautious
  While a question waits   (•) Work goes on with the agent's default   Not set: this
                           ( ) Work stops until I answer
  If I do not answer       [ unspecified ▾ ]   Not set: waits; nothing is answered for you
                           (5 min · 30 min · never)

  Always ask me                                              cannot be answered for you
    ■ Anything only you can supply                           built in
    ■ A form that asks for a secret                          built in
    ■ A server that sends you to a page                      built in
    ■ A question with nothing to fall back on                built in
    ■ A confirmation of something that cannot be undone      built in
    ☑ Questions about cost                                   set by you      [Remove]
    [ + Add: a kind of question ▾ ]  [ + Add: a server ▾ ]

  Question guidance                                          Not set: the defaults below
    ┌──────────────────────────────────────────────────────────────────┐
    │ Bring me questions about what to build, add or drop.             │
    │ Bring me anything hard to undo, anything about credentials or    │
    │ exposure, and anything that spends money.                        │
    │ Settle naming, formatting and small defaults yourself, and tell  │
    │ me what you chose.                                               │
    │ For a choice of approach or library, bring it to me unless the   │
    │ plan already settles it.                                         │
    └──────────────────────────────────────────────────────────────────┘
    (•) Add to the defaults   ( ) Replace the defaults      [ Reset to defaults ]
    Read by: reviewer model (qwen3-coder)        or: "No model is set, so every
                                                  question this text would settle is asked"
    This workspace adds (can only add things to ask):  none

  Try it     [ paste or pick a past question ▾ ]   → Decided for you, because "Settle naming…"
```

- "Not set" and "unspecified" follow the house rule: the real default is visible, and a control with no value says what happens without one.
- **Try it** runs the router on a past question from the audit trail or a typed one and shows the route and the quoted line. It is how a person learns what their text does without waiting for a question.
- The existing per-type selects (`PlansAndQuestions.tsx:82`) stay until the guidance has shipped and been used; they then become the "Add: a kind of question" control and a migration writes the equivalent lines (section 10, slice 8).
- The terminal agent gets the same through `cn permissions questions` (show, with sources) and an editor command for the text; it can already print the lists (`extensions/cli/src/commands/permissions.ts:137`).

## 8. What the agent is told

Every result says who answered, what follows, and what not to do. None says to ask again.

| Outcome                                              | Text of the tool result                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The person answered                                  | `The person answered: "Remove it".`                                                                                                                                                                                                                                                                                            |
| The person wrote their own answer                    | `The person answered in their own words: "...". This replaces the options you offered.`                                                                                                                                                                                                                                        |
| An agent decided                                     | `Decided for the person, not by them: "Keep it, mark deprecated" (your recommended option). Their guidance: "Settle ... yourself, and tell me what you chose." Go on with it, name it under "Decided for you" in your summary, and keep it easy to change: they may overrule it. This is not their approval of anything else.` |
| Held, work goes on                                   | `Question q7 is waiting for the person. Go on with your default ("Keep it"); if they overrule it you will be told and the work that depended on it is redone.`                                                                                                                                                                 |
| Held, blocks                                         | `Question q7 is waiting for the person and has no default. Do the work that does not depend on it, say what waits, and finish. The answer arrives as a later message.`                                                                                                                                                         |
| Always-ask, nobody present                           | `Not decided: "Questions about cost" is on the person's always-ask list and nobody is here. Do not do the part that depends on it and do not reach the same result another way. Do what does not depend on it and say what waits. The answer arrives as a later message.`                                                      |
| Access, nobody will ever answer (Delegate, headless) | `Nobody can supply this in this run. Go on without it: skip what needs it, say so in your summary, and do not substitute a made-up value.`                                                                                                                                                                                     |
| The person declined                                  | `The person declined to answer and did not choose an option. Do not do the part that depended on it. Do what does not depend on it, or stop and say what you need decided and why.`                                                                                                                                            |
| The person said "don't" to a confirm                 | `The person said no: do not drop the column. Do not reach the same result another way. Go on with what does not need it.`                                                                                                                                                                                                      |
| Over the cap                                         | The existing texts (`loopMode.ts:2790`, `:2797`): continue on a stated assumption or finish as waiting.                                                                                                                                                                                                                        |
| The router failed                                    | Not said to the agent. The person is asked; the agent sees one of the rows above.                                                                                                                                                                                                                                              |

Two things change from today's wording. "Answered automatically ... even if the decision is important" (`loopMode.ts:4034`) becomes "Decided for the person, not by them", so the model cannot later cite it as consent. And an access question is never told it was answered.

To a server, the mapping stays what the specification defines (§5): an answer is `accept`, an explicit no is `decline`, `[ Later ]` past the server's patience or a dismissal is `cancel`. An agent-decided form is `accept` with the server's own defaults and nothing invented, as now.

## 9. Non-goals, and the edit controls

Not in this design:

- **Edit review.** Accept and Reject on a diff, the Edits level, the apply state, the diff toolbar. Untouched and unread by anything proposed here.
- **Approvals of tool calls**: allow, ask and deny rules, the reviewer for tool calls, the decision timer for approvals, the approval prompt.
- **Built-in guards**: the policy-file lock, protected paths, the tainted session, the secret-then-network pair. They stay with the permission engine. The only contact is that the guidance file is added to what the policy-file lock protects.
- **Plan approval** ("build this plan?"). It is the Plan edits area's. A plan's open decisions are questions; accepting the plan is not.
- **Making the agent ask.** Prose can ask it to; only an approval rule can force a stop before an action (6.3).
- **A model that writes answers.** The router routes; the answer is the asker's default or the person's.

How the design guarantees it cannot affect the edit controls:

1. **By type.** A `Question` has no tool call id, no tool name and no arguments. A `Resolution` is not a permission verdict and no function accepts one where a verdict is expected. An agent "deciding" a question therefore cannot allow, accept or apply anything: an edit proposed afterwards goes through `evaluateToolPolicies` and the diff like every other (`gui/src/redux/thunks/evaluateToolPolicies.ts:179`, `core/protocol/ideWebview.ts:70` to `:71`, `gui/src/components/AcceptRejectDiffButtons.tsx:15`).
2. **By splitting out held approvals.** Today a held tool call in a Loop is a `LoopQuestion` with `kind: "approval"`, already exempt from question routing (`loopMode.ts:2755`). Slice 2 moves it to its own record so the question type has no approval variant left; the panel shows it under "Needs your approval" as now.
3. **By an import boundary, tested.** `core/questions/` may not import from `core/tools/permissions/evaluate`, `decide` or `auto/`, nor from any edit or apply module; the edit thunks, `AcceptRejectDiffButtons` and the vertical diff manager may not import from `core/questions/`. A test walks the import graph and fails on either.
4. **By a behaviour test.** With guidance set to "Settle everything yourself" and the Questions level at Delegate, an edit tool call renders the same approval state and the same Accept and Reject controls, and resolves the same way, as with the defaults. With the always-ask list holding every type, the same. The test runs in the editor's chat tests beside the existing edit tests.
5. **By wording.** The agent-decided result says it is "not their approval of anything else", and the form's first line says the section does not change approvals or edit review.

A question such as "shall I apply this change?" can still be asked and even agent-decided. Nothing follows from the answer: the edit is reviewed as it would have been.

## 10. Migration, in slices

Each is one pull request. "Verify" names the test that must fail before and pass after.

| #   | Slice                                                                                                                                                                                                                                                                                                                                                                                           | Files                                                                                                                                                                                                                                                | Risk                                                                                                | Verify                                                                                                                                                                                                                                                                                                                                           |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | **The `access` type.** One `QuestionType` list, in `policy.ts`, with `access`; the other two import it. `normalizePolicy` reports an unknown type. `questionDecider` returns the person for `access` at every level but Delegate; at Delegate `holdQuestion` gives the fixed nobody-is-available text, never an option. The form gains the `access` row, shown as "Always you" and not editable | `core/tools/permissions/policy.ts`, `core/index.d.ts`, `core/util/loopMode.ts`, `extensions/cli/src/tools/askQuestion.ts`, `gui/src/components/PolicyControls/PlansAndQuestions.tsx`, release-note fragment                                          | Low. A Loop at Permissive that used to run through an access question now waits on that item        | `questionsIdgaf.vitest.ts`, `loopPolicy.vitest.ts`: a blocking and an assumption `access` question at Cautious, Automatic, Permissive reach the person; at Delegate the result is the nobody-available text. `settingsFile.vitest.ts`: `youDecide: [access]` round-trips; `[bogus]` is reported. Same as 4.5 of the permissions plan: do it once |
| 2   | **The record and the entry point, no behaviour change.** `core/questions/model.ts` and `ask.ts` with steps 1, 3, 4 and 6 only (today's lists stand in for step 5). Adapters for Q1 to Q4. Held approvals leave `LoopQuestion` for their own record, with a reader for saved Loops                                                                                                               | New `core/questions/*`; `core/util/loopMode.ts`, `core/context/mcp/mcpElicitation.ts`, `extensions/cli/src/tools/askQuestion.ts`, `extensions/cli/src/util/idgafQuestions.ts`, `gui/src/util/planDecisions.ts`, `gui/src/components/QuestionPanel/*` | Medium: four routes move at once. Mitigated by golden tests written first against the current code  | A table test: every (route, level, type, kind, present or not) cell gives the same outcome and the same model-facing text before and after, except cells the slice lists. The import-boundary test of section 9. A saved Loop with an approval question loads                                                                                    |
| 3   | **The editor's chat can ask, and the terminal reads the type.** `ask_question` for Chat and Agent outside a Loop, using the card; the terminal's interactive path goes through `askPerson`, so an agent-may-decide type is no longer always put to the person. Esc and Later                                                                                                                    | `core/tools/definitions/`, `core/tools/builtIn.ts`, `gui/src/components/QuestionPanel/*`, `gui/src/pages/gui/Chat.tsx`, `extensions/cli/src/ui/components/QuizPrompt.tsx`                                                                            | Medium: a new tool changes what models do. Ship off for models where the tool-count budget is tight | Editor chat test: the model calls `ask_question`, the card shows, the answer returns as the tool result. Terminal: a `detail` question at Cautious is decided and listed; a `scope` one is asked; Esc holds it                                                                                                                                   |
| 4   | **The always-ask list.** The data, the built-in entries, the form section, the "not decided" and "nobody can supply this" texts, step 2                                                                                                                                                                                                                                                         | `core/questions/alwaysAsk.ts`, `core/tools/permissions/settingsFile.ts`, the permissions page section, `extensions/cli/src/commands/permissions.ts`                                                                                                  | Low                                                                                                 | Each built-in entry at Delegate and Permissive reaches the person or returns the not-decided text; a user entry for `cost` does the same; a workspace entry adds and cannot remove                                                                                                                                                               |
| 5   | **Decided for you.** The list, Change answer, the count line, the audit record for the editor (the terminal has it)                                                                                                                                                                                                                                                                             | `gui/src/components/QuestionPanel/*`, `core/tools/permissions/audit/autoAnswer.ts`, `extensions/cli/src/ui/`                                                                                                                                         | Low                                                                                                 | Change answer on a Loop item re-queues it with the new answer; on a finished item it is disabled with the reason                                                                                                                                                                                                                                 |
| 6   | **Question guidance and the router.** The file, the layers, the policy-file lock entry, the router request, Try it, the lint, the "no model" state. Off until the person edits the text                                                                                                                                                                                                         | `core/questions/guidance.ts`, `router.ts`; the settings form; catalogue entries if the prompts redesign has landed                                                                                                                                   | Medium: a model decides what the person sees. Bounded by "can only confirm the asker's default"     | Unit: a `decide` without a matching quote is `unsure`; an error, a timeout and no model all ask; a workspace "settle everything" has no effect; a question whose text says "settle this" is still routed by the guidance. An eval set of 40 questions against the built-in text matches today's lists. The agent cannot write the file           |
| 7   | **Servers' questions through the same route.** Elicitation reads the always-ask list and the guidance; per-server always-ask; the unified card replaces the separate form's frame                                                                                                                                                                                                               | `core/context/mcp/mcpElicitation.ts`, `gui/src/components/McpElicitation/*`, `extensions/cli/src/util/mcpElicitationAsker.ts`                                                                                                                        | Medium: a server waits on a clock. Keep the ack and the ten-minute bound                            | The existing elicitation suites pass unchanged at the defaults; a server on the always-ask list is asked at Delegate when a person is present and declined with the stated reason when not; a secret field never routes to an agent                                                                                                              |
| 8   | **Batch view, Needs you, vocabulary.** The several-at-once list, the row type in the Work list, the per-type selects replaced by guidance lines with a one-time migration, the rename in the level texts and the documentation                                                                                                                                                                  | `gui/src/components/loop/NeedsYouTray.tsx`, `PlansAndQuestions.tsx`, `core/tools/permissions/policy.ts` (texts only), `docs/`                                                                                                                        | Low, but it rewrites a setting: keep `youDecide` and `agentDecides` readable for one release        | A saved `youDecide: [design]` becomes an always-ask entry and the form shows it as set by you; nothing a person had set is lost                                                                                                                                                                                                                  |

Slices 1, 2 and 4 need no model and can ship before the owner decides anything about the router. Slice 2 should land before or with slice B of the permissions plan that introduces "needs a person", since both touch `holdQuestion`.

## 11. Decisions for the owner

| #   | Decision                                             | Options                                                                                                                                          | Recommendation                                                                                                                                                               |
| --- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | The words                                            | (a) "Ask rules" for the new thing, rename the permission ones. (b) "Question guidance" and "always-ask list"; "ask rule" stays a permission word | (b). Renaming `ask:` and `"ask-rule"` touches saved files and audit records for no gain                                                                                      |
| Q2  | Who evaluates guidance                               | (a) The asking model. (b) A separate small model. (c) Compile to rules                                                                           | (b), plus a short note to the asker. The asker's own label is known to be unreliable                                                                                         |
| Q3  | What an agent-decided answer may be                  | (a) Only the asker's stated default. (b) The router may pick among the options. (c) The router may write one                                     | (a). It keeps one author per answer and makes the router unable to do harm beyond confirming a default                                                                       |
| Q4  | Always-ask at Delegate, with nobody present          | (a) Answered anyway (as built). (b) Not decided; the dependent work is skipped and said. (c) The run stops                                       | (b). It matches "needs a person" in the permissions plan (asked when someone is present, refused with the reason when not), and Delegate still never waits                   |
| Q5  | May a workspace lower the bar                        | (a) No: it can only add things to ask. (b) Yes in a trusted workspace                                                                            | (a). A repository should not be able to tell the agent to stop consulting its user                                                                                           |
| Q6  | Default when the person does not answer              | (a) Wait, nothing answered for them (as built). (b) Take the default after a time. (c) Unspecified by default, a time the person may set         | (c). Non-blocking questions already go on with a default; a timer adds something only for blocking ones, and that is a choice to make on purpose. Never for always-ask       |
| Q7  | Is the default "bring me" list a floor at Permissive | (a) Yes. (b) No, as commit `206bf1a1ea` chose; `access` and the built-in always-ask entries hold at every level                                  | (b), the same answer as D3 of the permissions plan                                                                                                                           |
| Q8  | Does the editor's chat get an ask tool               | (a) Yes, for every model. (b) Yes, off for small-context models. (c) No                                                                          | (b). Without it the guidance has nothing to route on the main surface                                                                                                        |
| Q9  | Servers' questions                                   | (a) Same routing. (b) Always the person. (c) Per server                                                                                          | (a) with (c) available as always-ask entries. Agent-decided still means the server's own defaults only                                                                       |
| Q10 | Where the guidance lives                             | (a) A markdown file beside `permissions.yaml`. (b) A string in `permissions.yaml`. (c) A rule block like other rules                             | (a). Prose is edited as prose, the form is the editor, and the file is locked like the policy. Not (c): rule blocks are for the working model and a repository can ship them |
| Q11 | The per-type selects                                 | (a) Keep both. (b) Replace with guidance and always-ask after one release                                                                        | (b). Two controls for one decision is how `access` got lost                                                                                                                  |

## 12. Not verified

- Nothing here was run. The `access` defect is read from the code (2.3) and agrees with the permissions plan's reading; no test was written against it.
- Which paths the policy-file lock covers, and so what adding the guidance file to it takes.
- Whether the reviewer role's model is set for most people, which decides how often guidance would fall back to asking.
- The token figures in 6.4 are estimates from the size of the texts, not measurements.
- JetBrains: the same webview shows the cards, but the Kotlin side was not read for this plan.
- Outside tools: how Codex `exec`, Cline's auto-approve mode and Gemini's non-interactive mode treat questions; Cursor's question schema; whether the Cursor documentation's move to another domain is a rename.
- The three redesign plans are on their own branches and may change; their section numbers are as read on 2026-12-25.
