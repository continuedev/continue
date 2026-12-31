## New

- After a reload, a crash, a killed editor or a closed window, the chat panel says which chats in the background were stopped and what each was doing. **Resume** carries one on in the background, **Resume all** carries on all that can be, **Open** shows one, and **Dismiss** removes the list. Nothing starts by itself. A chat that is open in another window or terminal is not resumed here, and with session tabs on the chats have their tabs back. This only concerns people who set **When You Switch Chats** to Keep running, Pause or Ask each time: with the default, Stop, no chat runs in the background.

## Behaviour changes

- History and the tabs show **Stopped** instead of **Was working** for a background chat whose work a reload ended. One that waits for you still says so.

## Fixes

- The status of a new chat is no longer lost when it is set before the chat is first saved. A chat in its first reply was listed without one until its next change.
- A window no longer counts as having a chat open because it only read it, for example when a window of another folder starts. Deleting such a chat no longer says that it is open in another window.
- A tool call that waited for approval with a decision timer no longer runs, or is refused, as soon as its chat is opened after the timer ran out with the window closed. The timer starts again when the call is shown.
- **Open** and an editor notification's **Show** keep the keyboard on the approval; on a slow computer the message box could take it back. When nothing waits, they put it in the message box.
