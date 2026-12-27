# MCP server status: what the person sees

**As built (2026-12-25):** checked against `origin/rc/2.76.0-candidate` (bcbbd56349) and `origin/main` (5be1cb0fd3, 2.74.6). The candidate contains main. "Nothing here is built" below was true on 2026-12-20 and is not now. A path is on both unless a note says "candidate only". "Not found" means a search of the code did not find it.

Status: design, 2026-12-20. Nothing here is built. The behaviour it shows (a call waits only on its own server, a brief reconnect changes nothing) is being built on `fix/tool-check-hang`; this note is the surface over it.

## 1. Why

**As built (2026-12-25):** **Partly.** A glance: only for servers that are down (`gui/src/components/mainInput/Lump/LumpToolbar/ServersDownButton.tsx`). A reason where the wait is: only in the result the model reads (`core/context/mcp/mcpCallReady.ts`), not while the call waits. A record: connection history (`core/context/mcp/lifecycleEvents.ts`) and, candidate only, counts per server (`core/context/mcp/mcpHealth.ts`). Prompt cost is not shown.

A tool call sat on "Checking the tool call before it runs" for more than twelve minutes. Whatever the cause turns out to be, the person had no way to see that a server was connecting, reloading or gone, short of opening Settings and reading eight cards. Three things are missing:

- a glance: are my servers fine, without leaving the chat;
- a reason, where the wait is: this call is waiting for this server, for this long, and here is what ends it;
- a record: how often a server drops, how slow it is, and what it costs in the prompt, so a bad server can be found and turned off.

Rules this follows: show the real value or say "unspecified"; a form before a file; a failure message changes something or names what will; a level is data, so nothing here branches on IDGAF.

## 2. What exists today

**As built (2026-12-25):** **Built**, as the starting point. Much of it has since changed. The editor now starts a server that stopped by itself after 1, 5 and 20 s (`MCP_AUTO_RECONNECT_DELAYS_MS` in `core/context/mcp/MCPConnection.ts`); `cn` does not (`extensions/cli/src/services/mcpReconnectHold.ts`, candidate only). The candidate adds a seventh core state, `reconnecting`. Numbers are now kept (`core/context/mcp/mcpHealth.ts`, candidate only). The chat toolbar now shows servers that are down (`gui/src/util/serversDown.ts`).

- Settings > MCP servers: one card per server (`gui/src/pages/config/components/McpServerCard.tsx`) with a status dot, the tool, prompt and resource lists, errors and infos, Refresh, Sign in, and the warm-cache note for a tool held in the list.
- Core's states (`MCPConnectionStatus`): `disabled`, `connecting`, `connected`, `error`, `authenticating`, `not-connected`.
- A connected server that goes away is not reconnected: Refresh starts it again (`core/context/mcp/MCPConnection.ts`).
- Nothing in the chat says anything about a server. No numbers are kept.

## 3. The states, in the person's words

**As built (2026-12-25):** **Partly.** `reconnecting` is a state on the candidate only, and one sentence function words the states for the card and `cn` (`core/context/mcp/mcpStateWords.ts`). Main has the hold and the automatic restarts but no `reconnecting` state (`core/context/mcp/MCPConnection.ts`). Where the build differs:

- The words are not the table's. The card says "Active", "Inactive", "Authenticating" and "Error" (`gui/src/pages/config/components/mcpServerStatus.ts`), `cn` says "connected", "error" and "stopped" (`extensions/cli/src/ui/mcpDetailsText.ts`, candidate only), and the toolbar says "down" or "needs sign-in" (`gui/src/util/serversDown.ts`).
- There are no shapes. The card shows a round dot that differs only by colour, with the label in its tooltip and accessible name (`gui/src/pages/config/components/McpServerCard.tsx`).
- The hold is a fixed 30 s (`core/context/mcp/mcpReconnect.ts`; on main the constant is in `MCPConnection.ts`), and after it the tools leave through the warm-cache hold. A call waits at most 15 s. A server in `error` or `disabled` answers at once.
- A server that comes back unchanged inside the hold reads as it did, because `statusSince` is sent only while it is not connected (`MCPConnection.ts`). A call that waited is refused if the tool's definition or approval marks moved (`core/context/mcp/mcpHeldCall.ts`, candidate only).
- "Needs sign-in" is not its own case in the call's answer (`core/context/mcp/mcpCallReady.ts`): the text does not say to sign in.
- Sentences: there is one for reconnecting, down and, in `cn` only, slow connecting, without the limit. No "Stop" action for a slow connect was found, and the action is called "Reload", "Try again" or "Restart server", not "Reconnect".

One vocabulary on every surface. The dot colour is never the only signal: each state has its words and its own shape.

| Shown as      | Shape               | Core state                             | Tools offered                              | A call to its tool                                     |
| ------------- | ------------------- | -------------------------------------- | ------------------------------------------ | ------------------------------------------------------ |
| Connected     | filled dot          | `connected`                            | its list                                   | runs                                                   |
| Connecting    | hollow dot, turning | `connecting`, first time               | none yet                                   | waits, bounded                                         |
| Reconnecting  | hollow dot, turning | lost, inside the grace period          | last known list, unchanged                 | waits, bounded                                         |
| Signing in    | key                 | `authenticating`                       | last known list, or none                   | waits for the person                                   |
| Needs sign-in | key, outlined       | `not-connected` on a protected server  | none                                       | answered: sign in first                                |
| Down          | triangle            | `error`, or lost past the grace period | held while the cache is warm, then removed | answered at once, naming the server and its last error |
| Off           | dash                | `disabled`                             | none                                       | not offered                                            |

"Reconnecting" is new. It is the state that makes a momentary drop invisible to the model: the list does not change, the request prefix does not change, and a reconnect that returns the same list is not an event. Only "Down" is trouble.

Each state carries one sentence and at most one action:

- Reconnecting: "Lost the connection 8 s ago. Trying again; its tools stay available for 52 s more." No action.
- Down: "Stopped answering at 14:02 (connection refused). Its 41 tools are not offered." Action: Reconnect.
- Needs sign-in: "Sign in to use its tools." Action: Sign in.
- Connecting, slow: "Connecting for 23 s (limit 60 s)." Action: Stop.

Every number in a sentence is core's, not a guess in the webview.

## 4. Surface one: the chip in the input toolbar

**As built (2026-12-25):** **Partly.** The chip with its count of connected servers was not built. What exists is a servers-down indicator beside the warning triangle (`ServersDownButton.tsx`, `gui/src/util/serversDown.ts`, `BlockSettingsTopToolbar.tsx`): shown only while a server is in `error`, with a count when more than one, each server's downtime in the tooltip (up to three names), and a click that opens the MCP servers page. It shows nothing while connecting, reconnecting or signing in, nothing about tools or servers that are off, and no polite screen-reader announcement was found. The triangle drops the errors the indicator already covers.

A small chip beside the model picker. It answers "are my servers fine" and nothing else.

- All connected: a plug and a count, `8`, in the toolbar's quiet colour. Tooltip: "8 MCP servers connected, 266 tools".
- Something in progress (connecting, reconnecting, signing in): the count as `7 of 8` with the turning shape. No colour change: a reconnect is not a warning.
- Something down or needing sign-in: `7 of 8` with the triangle, in the warning colour.
- No servers configured: no chip.
- Servers off are not counted in either number; the tooltip says "2 off".

It never animates for more than the state it shows, never steals focus, and never opens by itself. A screen reader hears a change once, politely: "MCP: ghidra is down".

## 5. Surface two: the popover (the minimal dialog)

**As built (2026-12-25):** **Not built.** No popover, per-server rows, totals footer or shortcut was found. The indicator's tooltip and the Settings page (`gui/src/pages/config/sections/McpServersSection.tsx`) are what there is.

Click the chip, or its keyboard shortcut from the command list. A popover anchored to the chip, not a modal: Escape or a click outside closes it, and the chat stays usable behind it.

```
MCP servers                                   7 of 8 connected
---------------------------------------------------------------
/!\ ghidra        Down since 14:02 · connection refused
                  41 tools not offered               [Reconnect]
 o  primarysource Reconnecting · 8 s
 *  fido          Connected · 12 tools · 180 ms
 *  openspecs     Connected · 5 tools · 95 ms
 *  w3c           Connected · 5 tools · 110 ms
    ... 3 more connected
---------------------------------------------------------------
266 tools offered · about 41k tokens of every request
                                              Open MCP settings
```

Rules:

- One row per server, trouble first, then in-progress, then connected by name. Off servers are a single line at the end, "2 off", that expands.
- At most six rows before "N more connected"; the list scrolls past that. A person with twenty servers sees the three that matter.
- A row is: shape, name, state and one fact, and one action only when one helps. For a connected server the fact is its tool count and its usual response time. Nothing else.
- One footer line of totals: tools offered, and what their definitions cost in every request. This is the number that tells a person a server is expensive; it is "unspecified" when the provider reports no token count and we have no estimate.
- A row's name opens that server's card in Settings.
- No configuration here. No toggles, no edit. The popover reads; Settings writes. The one exception is the action that ends the trouble in the row (Reconnect, Sign in, Stop).

## 6. Surface three: where the wait is

**As built (2026-12-25):** **Partly.**

- Built: a call to a server that is connecting waits, bounded, and a server that cannot connect without the person answers at once (`core/context/mcp/mcpCallReady.ts`, used by `core/tools/callTool.ts`). The result names the tool, the server, its state and its last error, says nothing was sent, and says to use another tool or have the person start the server. Stopping the turn ends the wait with a "stopped while waiting" result.
- Not found: the activity line naming the server (`gui/src/util/streamActivity.ts` has no MCP case), the sentence on the tool call's card, "Stop waiting" apart from stopping the turn, and the once-per-outage notice in the chat. A stop and a restart are noted on the server's card (`MCPConnection.ts`).

The place a person is looking when a call is stuck is the call, so the reason goes there.

- The activity line names the server: "Waiting for ghidra to reconnect · 12 s of 30 s". It replaces the catch-all "Checking the tool call before it runs" for this case.
- The tool call's card shows the same sentence while it waits, with Stop waiting. Stop answers the call now with the result the bound would give; it does not stop the turn.
- When the bound passes, the result the model reads names the server, its state and its last error, and says what is possible instead: another tool that is offered, or that the person must reconnect the server. It never says to send the same call again.
- A call to a server that is Down is answered at once with that result. It does not wait.
- A call to a built-in tool, or to a tool of a healthy server, shows nothing about any other server, because it does not depend on one.
- One notice in the chat, once per outage and not per call, when a server used in this conversation goes Down: "ghidra stopped answering. Its tools are not offered until it reconnects." with Reconnect. A server this conversation never called produces no notice; the chip is enough.

## 7. Surface four: Settings > MCP servers

**As built (2026-12-25):** **Partly.** The candidate adds a closed "Details" disclosure to each card (`gui/src/pages/config/components/McpServerDetails.tsx`). The summary row and the new settings were not built. Not in this design but built, on both: a History disclosure per server (`McpServerCard.tsx`, `McpServerLog.tsx`).

The existing cards stay. Each gains a "Details" disclosure, closed by default, and the section gains a summary row.

### 7.1 Summary row

**As built (2026-12-25):** **Not built.** `McpServersSection.tsx` has no totals row.

Above the cards: servers connected of configured, tools offered, the token cost of their definitions, and tools held in the list while the cache is warm. Each with the same words as the popover's footer.

### 7.2 Details, per server

**As built (2026-12-25):** **Partly**, candidate only (`gui/src/pages/config/components/mcpDetailRows.ts`, `core/context/mcp/mcpHealth.ts`).

- Connection: state and since, connected for, time to connect, connects, disconnects (with how many were by itself), last error, tool-list changes and transport. Only the last disconnect's time is kept, not the last three.
- Calls: since the editor started only; there is no column for this conversation. Calls, failed, timed out, waited (count and longest), not sent, total time, last call, median and slowest ("unspecified under five calls") and the three most called. No last failed call's error line was found. The median is over the latest 50 calls.
- What it costs: none of the table was built. The nearest thing is the count of list changes received and how many reloaded the config. Definition size, share, held while warm and result size: not found.

**Connection**

| Shown           | Meaning                                                                                 |
| --------------- | --------------------------------------------------------------------------------------- |
| State, since    | the state from section 3 and when it began                                              |
| Connected for   | this connection's age                                                                   |
| Time to connect | the last successful connect, start to lists loaded                                      |
| Drops           | connections lost since the editor started, with the last three times                    |
| Last error      | text and time, scrubbed as errors are today                                             |
| Transport       | stdio, SSE or streamable HTTP, and the masked command or address the card already shows |

**Calls**, for this conversation and since the editor started, side by side

| Shown                | Meaning                                                     |
| -------------------- | ----------------------------------------------------------- |
| Calls                | how many ran                                                |
| Failed               | how many ended in an error, and the last error's first line |
| Waited on the server | calls that waited for a reconnect, and the longest wait     |
| Response time        | median and slowest; "unspecified" under five calls          |
| Most called          | the three tools called most, with counts                    |

**What it costs**

| Shown           | Meaning                                                                                                    |
| --------------- | ---------------------------------------------------------------------------------------------------------- |
| Tools offered   | of how many it lists; the rest are off or over the limit                                                   |
| Definition size | tokens its tool definitions add to every request, and its share of all tool definitions                    |
| List changes    | times its tool list changed since the editor started, and the last time: each one can end the prompt cache |
| Held while warm | tools kept in the list for the cache, as the card notes today                                              |
| Result size     | median and largest result returned, in characters                                                          |

A server that lists 200 tools, is called twice and changes its list every minute is now visible as exactly that.

### 7.3 Settings that the behaviour needs

**As built (2026-12-25):** **Partly.** `connectionTimeout` is a field in the server dialog that shows the value in force when empty (`gui/src/components/McpServerDialog/mcpDialogForm.ts`), per server only and not on the card. The hold (30 s), the call's wait (15 s) and the automatic restart are constants with no setting (`core/context/mcp/mcpReconnect.ts`, `MCPConnection.ts`). `cn` honours `connectionTimeout`, default 20 s, also for the first listing, and `envDefaults` (`extensions/cli/src/services/mcpDeadlines.ts`, `MCPService.ts`, `mcpListRefresh.ts`, `mcpServerEnv.ts`; the parity is candidate only).

Shown as form fields on the card with the real default written in, per server, each also settable for all servers:

- Connection time limit (exists: `connectionTimeout`).
- Keep tools through a drop for: the grace period. Default to be set by `fix/tool-check-hang`; shown as its number of seconds.
- A call waits for a reconnect for: the bound on a call's wait.
- Reconnect by itself: on or off. Off is today's behaviour.

A field left empty shows "unspecified, using 60 s" with the value in force, never a blank.

## 8. The numbers: where they come from

**As built (2026-12-25):** **Partly**, candidate only.

- Built: counters and a ring of recent durations in memory, no arguments or results (`core/context/mcp/mcpHealth.ts`); a `health` object beside the status, scrubbed (`core/context/mcp/mcpStatusForWebview.ts`).
- Differs: state changes are sent whether or not a surface is open (`mcp/states`, `core/context/mcp/mcpStatesProtocol.ts`). Counters are asked for by the open Details once a second (`mcp/getStates`), not pushed.
- Differs: "nothing is written to disk" holds for the counters, but connection events, with a scrubbed line of detail, are written to `mcp-events.jsonl` (`core/context/mcp/mcpEventFile.ts`, set up in `core/core.ts`; on main too).
- Not found: anything keyed by session id, and definition size.

- Kept in core, per connection, in memory. Counters and a small ring of recent durations; no argument values, no result text, no tool output. Reset when the editor restarts. Nothing is written to disk and nothing leaves the machine.
- "This conversation" is keyed by session id, which the tool call already carries.
- Sent to the webview as a `health` object beside the existing status, through `mcpStatusForWebview`, so the same scrubbing applies to error text.
- A state change is sent at once. Counters are sent at most once a second, and only while the popover or the Settings section is open: a closed surface costs nothing.
- Definition size uses the token count the prompt-cache work already computes for the tool list when it has one, split by server; otherwise an estimate marked "about"; otherwise "unspecified".

## 9. The CLI

**As built (2026-12-25):** **Partly**, candidate only.

- Built: `/mcp status` prints each server's sentence, counts and timeouts, and a server's page in `/mcp` shows the same (`extensions/cli/src/ui/mcpDetailsText.ts`, `MCPSelector.tsx`, `slashCommands.ts`). A call waits for a restart or reload, bounded (`extensions/cli/src/services/mcpReconnectHold.ts`), and a tool that changed after approval is not sent (`mcpCallGuard.ts`).
- Not found: `MCP 7/8` in the status line, the popover's rows in the `/mcp` list, and a printed sentence while a call waits.
- Differs: a server that stops by itself is not started again, so it goes to `error`; its tools stay offered for the hold.

`cn` has no chip. The same vocabulary appears in three places: the status line shows `MCP 7/8` only when something is not connected; `/mcp` lists servers with the popover's rows and, per server, the Details as plain text; a call that waits prints the sentence from section 6.

## 10. Not in this design

**As built (2026-12-25):** **Partly** kept to. No editing from a popover, charts, telemetry, per-tool statistics beyond the three most called, or health-check calls were found. History across restarts is the exception: `core/context/mcp/mcpEventFile.ts` keeps connection events on this machine across a window reload.

- Editing a server from the popover.
- Charts. The numbers are few; a sentence carries each.
- History across restarts, or any telemetry.
- Per-tool statistics beyond the three most called.
- Health checks that call a server to measure it. Every number comes from traffic that happened anyway.

## 11. Order of work

**As built (2026-12-25):** **Partly.**

- Step 1, partly: the state sentences (`mcpStateWords.ts`, candidate only). No chip, popover, activity line or tool-card sentence.
- Step 2, partly: counters, `health` and Details (candidate only). No popover rows or footer.
- Step 3, not built: no cost table and none of the 7.3 settings beyond the existing `connectionTimeout`.
- Step 4, partly: `/mcp status` (candidate only). No status line or waiting sentence.

1. States and sentences: one function from core's status plus the new reconnect facts to the vocabulary of section 3, shared by every surface. The chip and the popover with states only, no numbers. The activity line and the tool card naming the server. Depends on `fix/tool-check-hang` for Reconnecting and the bounded wait; until then the chip and popover work with today's six states.
2. Counters in core and the `health` object; the popover's fact per row and its footer; the Details disclosure.
3. The cost table (definition size, list changes) and the settings of 7.3.
4. The CLI.

## 12. For the owner to decide

**As built (2026-12-25):** **Partly** settled by what was built; no record of an owner decision was looked for.

- Question 1: shown only when something is down (`ServersDownButton.tsx`), against this note's "always".
- Question 2: yes in the editor, with no off switch; no in `cn`.
- Question 3: 30 s, the same for every server (`mcpReconnect.ts`).
- Question 4: no chat notice was found.
- Question 5: only "since the editor started" exists (`mcpDetailRows.ts`).

1. Whether the chip is always shown or only when something is not connected. This note shows it always, quiet, because a count that is always there is how a person learns what normal is.
2. Whether servers reconnect by themselves by default. Today they do not. The whole "Reconnecting" state assumes they do.
3. The grace period's default, and whether a server that is called often gets a longer one.
4. Whether the chat notice of section 6 is wanted at all, or the tool card and the chip are enough.
5. Whether "this conversation" or "since the editor started" is the column shown first.

## Not yet built

In the order of the sections above.

- Section 3: one vocabulary on every surface, a shape per state, a sign-in answer for a protected server, and "Stop" for a slow connect.
- Section 4: the always-present chip with its count, the in-progress and off states, and the polite announcement.
- Section 5: the popover and its shortcut.
- Section 6: the activity line and tool card naming the server while a call waits, "Stop waiting", and the once-per-outage chat notice.
- Section 7.1: the summary row.
- Section 7.2: the last three drop times, the last failed call's error line, the this-conversation column, and the whole cost table.
- Section 7.3: settings for the hold, the call's wait and automatic reconnect, and a value for all servers.
- Section 8: counts by session id and definition size.
- Section 9: the `cn` status line, the popover's rows in `/mcp`, the sentence while a call waits, and automatic reconnect.
- Section 11: steps 1, 2 and 4 are unfinished and step 3 is not started.
