## Fixes

- In the CLI, a file the model wrote no longer counts as read after the conversation is cleared, resumed, compacted, rewound or edited, or for a different subagent, so the model reads it before editing it.
- The CLI's Edit and MultiEdit descriptions tell the model that a file it wrote can be edited without reading it first.
- When a Gemini reply is stopped and no token counts come with it, the editor still shows the named reason (Vertex without streaming lost it), and the request is no longer recorded as zero tokens.
