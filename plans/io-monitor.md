# I/O monitor: rates in and out, for models and for MCP servers

Status: design, 2026-12-20. Nothing here is built. Companion to `mcp-status-ui.md` (states and per-server details); this note adds the live rates, in the manner of a bandwidth monitor.

## 1. What it answers

- Is anything moving right now, and how fast? The long silent stretches ("Generating", "Checking the tool call") are the ones where a person cannot tell slow from stuck.
- Which model, server or tool is the slow one, measured and not felt.
- What flows through each MCP server: how much the agent sends it, how much comes back, and how much of the context that occupies.

## 2. What already exists

Each request already carries its numbers; nothing aggregates them or shows them live.

- `Usage` (core): prompt, completion and cached tokens; `promptTokensPerSecond` from local servers; `serverTimings` (llama.cpp, Strata, Ollama; Bedrock's `latencyMs`); `timing`, this client's own clock for the request (`core/llm/requestTiming.ts`), with an output rate.
- The console's request details show tokens per second for one finished request (`gui/src/hooks/useLLMSummary.ts`).
- The activity line counts seconds, and characters or lines of a tool call as it streams.
- MCP: nothing is measured.

So the model half is mostly plumbing and a surface. The MCP half is new counters.

## 3. Units, and saying what is measured

A rate is only shown with its source, because three different things are called "tokens per second".

| Quantity                  | Unit                                                         | Source, in order of preference                                                                           | Shown as when estimated                                    |
| ------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Model output              | tokens/s                                                     | provider usage over the stream's duration; server timings; else characters received over time, converted | "about 42 tok/s"                                           |
| Model input (prompt read) | tokens/s                                                     | server timings only (local servers)                                                                      | "unspecified" for hosted providers, which do not report it |
| Time to first token       | s                                                            | client clock                                                                                             | exact                                                      |
| MCP request and result    | bytes and bytes/s; tokens once the result enters the context | byte counts of the JSON sent and received; token count when the result is added to the conversation      | tokens "about" until counted                               |
| MCP response time         | ms                                                           | client clock, call sent to result received                                                               | exact                                                      |

Rules: a rate over less than one second of data is not shown. A live rate is a moving average over the last three seconds. "Unspecified" is a value, and a hosted provider's input rate is honestly that. Nothing is converted from characters to tokens without the word "about".

## 4. Surfaces

### 4.1 The activity line, live

Where the person is already looking. The existing line gains the rate for the phase it is in:

- Writing or thinking: "Writing · 1,240 tokens · 38 tok/s".
- A tool call's arguments streaming: "Writing the edit · 340 lines · 52 tok/s".
- Waiting for the first token: unchanged ("Waiting for the first token · 14 s"), since there is no rate yet; a local server that reports prompt progress keeps its existing "reading" line, with its tok/s.
- A tool running on an MCP server: "Running ghidra.decompile · 8 s · 1.2 MB received". For a tool that returns all at once this is elapsed time only.
- Stalled: when no data has arrived for longer than the model's own usual gap, the rate is replaced by "no data for 20 s". This is the line that separates slow from stuck.

### 4.2 The meter in the toolbar

The MCP chip of `mcp-status-ui.md` and a small meter beside it, or one combined control (owner's choice, section 8). Idle, it shows nothing. During a request it shows two numbers, in and out: `↑ 41k  ↓ 38/s`, meaning tokens sent in this request and the current output rate. Its tooltip spells the numbers out. It is never coloured for speed: slow is not an error.

### 4.3 The popover

The MCP popover gains a first section, "Now", above the servers:

```
Now                                                   request 3 of this turn
  Claude Haiku 4.5 (Bedrock)   ↑ 41,200 tok (38,900 cached)   ↓ 1,240 tok · 38 tok/s
  first token after 1.8 s
MCP servers                                                7 of 8 connected
  *  ghidra       1 call running · 8 s · ↓ 1.2 MB
  *  fido         idle · last call 180 ms
  ...
```

One line per thing that is moving, and the idle servers as they were. No history here.

### 4.4 Settings: the record

A "Usage and speed" view (it can live with the existing usage display), since the editor started and for this conversation:

**Per model** (provider and model, one row each): requests; tokens in, cached, out; output rate, median and range; time to first token, median and slowest; retries and errors; for a local server, prompt read rate.

**Per MCP server**: calls; failed; response time, median and slowest; bytes sent and received; tokens its results put into the context, and its share of all tool results; the largest single result; and from `mcp-status-ui.md`, drops and definition size.

**Per tool**, under its server, only the ten heaviest by tokens returned: calls, median time, tokens returned.

Each table sorts by any column. The one sentence above the tables names the heaviest thing: "ghidra's results are 61% of the tool output in this conversation."

A sparkline of output rate over the last minute sits beside the model in use, and only there. It is the one chart: rate over time is the one thing a number cannot say.

### 4.5 The CLI

`cn` shows the rate on its status line while a reply streams, and `/usage` (or the existing equivalent) prints the per-model and per-server tables as text.

## 5. Where the numbers are kept

- In core, in memory: counters per provider-and-model, per MCP server and per tool, plus a ring of the last sixty one-second samples for the live rate. Reset when the editor restarts.
- No prompt text, no arguments, no results: sizes, counts, durations and names only. Nothing is written to disk and nothing leaves the machine.
- Subagents and background sessions count into the same tables, labelled by session, so a parallel agent's traffic is visible and is not mistaken for the chat's.
- Sent to the webview only while a surface that shows them is open, at most once a second; the activity line's rate rides on the stream chunks it already receives.
- The cost of measuring is a counter increment per chunk. If measuring ever shows in a profile, it is sampled, not dropped silently: the surface says "sampled".

## 6. What it makes possible later

- The stall rule of 4.1 as a real signal: a stream with no data for N seconds can be offered a Stop or a retry by the person, instead of waiting for a fixed time limit.
- Choosing a model for a role by its measured speed on this machine.
- Warning when one server's results are most of the context, with the action that helps (a result size limit for that server).
- An honest "about N s left" for a long generation with a known output cap.

None of these is in this design.

## 7. Order of work

1. Live rate on the activity line and the "no data for N s" stall wording, from data already in the stream. Small, and it helps the reports we are getting now.
2. Core counters for models (aggregating the existing per-request numbers) and the "Now" section.
3. MCP counters (bytes, durations, tokens into the context) and the per-server rows; shares the `health` object of `mcp-status-ui.md`.
4. The Settings record, the sparkline, the CLI.

## 8. For the owner to decide

1. One combined control in the toolbar (servers and rates) or two.
2. Whether the live rate on the activity line is always shown or only after a few seconds of a phase.
3. Bytes or tokens as the main unit for MCP traffic. This note shows bytes while it moves and tokens once it is in the context, because only the second is what the model pays for.
4. Whether any of it is kept across restarts. This note keeps nothing.
