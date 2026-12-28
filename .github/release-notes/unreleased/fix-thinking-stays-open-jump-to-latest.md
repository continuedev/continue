## Behaviour changes

- A finished thought now stays open until something newer replaces it: the next thought, or your next message. It no longer folds on a timer (2.64.0 folded it after 5 to 20 seconds, which was too soon and moved the page while you read). Older thoughts fold to one line, `ui.keepThinkingExpanded` keeps every one open, and a thought you open or close by hand stays as you left it.

## Fixes

- "Jump to latest" no longer appears for no reason during a reply. A thought folding above the view lowers the scroll position; if the reply grew at the same moment, the chat took that for you scrolling up and stopped following. A scroll while the content above shrank is now left alone, and only your own move upward pauses following.
