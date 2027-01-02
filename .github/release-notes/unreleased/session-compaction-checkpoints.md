## Fixes

- History search looks through large session logs instead of skipping files over 32 MB. Tool-output blobs are not decoded for that scan.

## Behaviour changes

- Compacting a conversation records a checkpoint at the summary. Earlier turns stay in the session. A range of history can be loaded without reading the whole log.
- Opening a large session after a restart starts from its newest checkpoint. Earlier turns stay on disk and load when asked. A save of that open chat does not drop them.
