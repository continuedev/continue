## Behaviour changes

- A loaded session takes less memory, and new saves are smaller. Finished tool calls no longer keep a full copy of their tool definition (the model-facing description, parameters and system-message text, which the chat never shows). The conversation, tool outputs, arguments, the details a tool card shows and each request's saved completion are unchanged. A session saved earlier is slimmed as it loads; its file on disk keeps the old lines, and only new saves are slim.

## Fixes

- Loading a saved session no longer decodes its log a second time.
