## New

- **When You Switch Chats** in Settings > General chooses what happens to the chat you leave: **Keep running** in the background, **Pause** until you press Resume in it, **Stop** (the default, as before) or **Ask each time**. With Keep running, two chats working at once can edit the same files.
- A paused chat says so above the input, with **Resume**.
- Tabs and History rows show where each chat stands: Working, Needs you, Queued, Paused, Failed, Stopped or Done. Their **...** menu has **Open**, **Pause**, **Resume** and **Stop** for a chat that is open in this window, also when it is not on screen.
- At most 2 background chats start a model request at once, so the chat on screen never waits; a reply already being written goes on. A background chat beyond that shows **Queued** and how many are ahead of it. On a local server that says how many requests it serves, background chats and subagents share its slots.
- When a chat that is not on screen waits for an approval, an answer or a plan, a line above the input names it, and **Open** shows it with the call in view. With the chat panel hidden, the editor's notification names the chat.

## Behaviour changes

- Tabs show by themselves while two or more chats are open, also with **Show Session Tabs** off.
- While a chat is paused, decision-timer countdowns and an Unattended loop's wait for answers stand still, and go on from the time that was left when you resume.
- **Notify When Waiting For You** and **Notify When Approval Is Needed** cover every chat open in the window. For one that is not on screen, the notification contains its title, cut to 40 characters.
- An approval that has just taken the keyboard ignores `Enter` and `Space` for 0.3 seconds and while the key is held, so the key that opened a chat cannot accept a command in it.
- **Open in new window** asks once before it stops chats that work in the background.
- **Archive** on a chat that works in the background asks, and stops it.

## Fixes

- In VS Code, **Notify When Approval Is Needed** now also shows its notification while the chat panel is hidden behind another view or editor tab.
- A chat that has no title yet is shown by the start of its first message in tabs, History and notifications, so several new chats can be told apart.
- When a request fails in a chat that is not on screen, the error dialog names that chat and its model, and **Change model** and **New session** act on it while it is open in the window.
- Going to Settings and back while a loop takes a step no longer lets it start a second step at the same time.
- When a local MCP server times out on Linux or macOS because your login shell is slow to start, the error names the shell instead of the editor.
