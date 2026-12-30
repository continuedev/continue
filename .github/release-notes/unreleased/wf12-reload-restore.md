## New

- After a reload, a crash or a closed window, the chat panel says which chats in the background were stopped and what each was doing. **Resume** carries one on in the background, **Resume all** carries on all that can be, **Open** shows one, and **Dismiss** removes the list. Nothing starts by itself. A chat that is open in another window or terminal is not offered, and with session tabs on the chats have their tabs back. This only concerns people who set **When You Switch Chats** to keep or pause chats: with the default, Stop, no chat runs in the background.

## Behaviour changes

- History and the tabs show **Stopped** instead of **Was working** for a background chat that a reload ended.

## Fixes

- A tool call that waited for approval with a decision timer no longer runs, or is refused, as soon as its chat is opened after the timer ran out with the window closed. The timer starts again when the call is shown.
