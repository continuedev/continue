## Fixes

- From Enter until the request is sent, the activity line reads "Preparing the request" and Stop ends the turn; nothing is sent after Stop.
- While an overloaded server is waited out, the line counts down with "Retry now" and Stop, the message stays in the chat, and a message typed then is queued.
- When the extension has not finished preparing a request after 60 s, or an action has not returned after 10 min, the chat says so and offers Keep waiting or Stop. Nothing is ended without that choice.
- Stop no longer stays stuck when the extension does not answer the request to end a command or a tool.
