## Behaviour changes

- An `access` question (something only you can supply) now waits for you at every Questions level except Delegate, also at Permissive and Automatic, where the agent used to answer it with one of its own options. At Delegate the agent is told nobody can supply it and goes on without it.
- The Questions settings list `access`, shown as "Always you".

## Fixes

- `questions.youDecide: [access]` in `permissions.yaml` was silently dropped.
- A question type in `permissions.yaml` that does not exist is now reported with the valid names.
