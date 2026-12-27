## New

- A loop that waits for you says what it waits for and for how long, in one reserved line under the loop's status (above the prompt and in `/loop` in the terminal agent).
- **Go on with defaults** answers the waiting questions that have a default, and names each default before you choose it. Held calls, budget limits and question types that are yours to decide have none. Also in `/loop`, and as `loopAction: "defaults"` in `cn serve`.
- **Reject** on a waiting re-plan keeps the previous plan and its file (a file that could not be read before the re-plan is left alone, and the loop stops using it if it holds the rejected plan): the loop runs the next to-do of it, then stops. Also in `/loop`, and as `loopAction: "reject"` in `cn serve`.

## Behaviour changes

- A loop stopped at its rounds limit no longer offers a plain **Resume**, which would stop again at once: the panel and `/loop` show the limit and offer a higher one. `cn serve` refuses `loopAction: "resume"` for it unless the message carries a higher `loopBudget.maxRounds`. The Start Loop command leaves such a loop stopped and shows the panel.
