## New

- The terminal agent's spinner row now says what the turn is doing: waiting for the model, thinking, writing a reply or writing a tool call (with the tool's name), checking the tool calls, or running tools. While the model thinks or writes it shows that step's time and how many characters have arrived, beside the rate it already showed. The "no data" notice after 15 seconds of silence now also covers the wait for the first data, and it says when this provider sends a tool call only when it is whole. The row stays on one line and redraws at most once a second.

## Behaviour changes

- A prompt that waits for your approval no longer counts as agent time in the terminal agent. The spinner row reads "Waiting for your approval" with the tool's name and your wait on its own, and the turn timer stops until you answer.
