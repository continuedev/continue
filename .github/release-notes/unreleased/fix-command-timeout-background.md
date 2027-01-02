## Behaviour changes

- A terminal command the agent waits for now returns its output when it ends. One still running after 2 minutes moves to the background with the output so far, instead of being killed, and instead of starting in the background so the agent has to ask for the output.
- A poll or stop of a command names the program (`npm`, `git`) on the card. The agent still gets the command id.
