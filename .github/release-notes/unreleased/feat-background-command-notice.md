## New

- When a command the agent started in the background ends, the agent is now told at its next request, and again if the same call id is used for a new run: which command, how it ended (exit code, signal, time limit, stopped, did not start), how long it ran and its last lines, as a new message. It is told once, also after you resume the session, and several endings arrive together. A command that was still running when the session closed is reported as "state unknown" when you resume.
- A "Running commands" button in the chat toolbar lists the commands of this chat (running and recently ended) with their running time, last output line, Stop and Show output. In the terminal, `/jobs` shows the same facts and `x` stops the selected job.
- When a background command ends while the agent is idle you see a line ("npm test finished (exit 1)") with Tell the agent and Dismiss. The setting "When a background command ends and the agent is idle" can instead wake the agent; it is off by default.
- In the terminal, with notifications on, a background command's end rings the bell or shows a desktop notice (the program's name and how it ended only), and fires the `Notification` hook as `background_command_ended`.

## Behaviour changes

- Command ids carry a short tag of the window (`cmd-3-k3f`), and `read_command_output` and `stop_command` only find commands of their own chat, also when no id is given.
- When the terminal's limit of 5 background jobs is reached and the agent asks to start another command in the background, the refusal lists which jobs are running.

## Fixes

- A command moved to the background in the editor is no longer killed by the 2-minute foreground time limit.
- The terminal no longer records a background job ended by a signal as a success with exit code 0.
- The Auto reviewer and the web address policy no longer treat the text of a background command's end notice as something you wrote.
