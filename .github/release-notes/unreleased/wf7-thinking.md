## New

- **Thinking Display** in Settings > User replaces the **Keep Thinking Expanded** switch with three choices: **Live, then fold** (the default), **Always folded**, and **Always expanded**. The setting is `ui.thinkingDisplay`; a saved `keepThinkingExpanded: true` still reads as **Always expanded**, and `cn` starts in `expanded` for that choice.

## Behaviour changes

- With **Live, then fold**, a finished thought now stays open until something newer replaces it: the next thought, or your next message. It no longer folds on a timer (2.64.0 folded it after 5 to 20 seconds, which was too soon and moved the page while you read). Older thoughts fold to one line, and a thought you open or close by hand stays as you left it.
- The folded line now shows the first words of the thinking after "Thought for 4.2s", and while the model thinks the open block is shorter (at most 20rem), so the answer is not pushed off the screen. A screen reader hears "Thought for 4.2s" once when the thinking ends, never the streaming text.

## Fixes

- "Jump to latest" no longer appears for no reason during a reply. A thought folding above the view lowers the scroll position; if the reply grew at the same moment, the chat took that for you scrolling up and stopped following. A scroll while the content above shrank is now left alone, and only your own move upward pauses following.
- Thinking from `<think>` tags in an earlier turn of a saved chat no longer opens and says "Thinking..." when the chat had no end time for it; only the reply being written now is live.
