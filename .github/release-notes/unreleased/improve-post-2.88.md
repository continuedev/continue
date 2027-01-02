## Fixes

- After a tool result, compaction sizes the summary to the planning window, retries when the server's KV pool is full, and says why the summary failed. Saving a long session is no longer cut off at 60 seconds.
- Tool-result clearing still names session ids after the first summary, even with history ageing off. Compact now writes the summary on the chat that started it. The context meter drops the pre-compact fill.
- Stop still cancels a turn while a tool is calling. Reload Resume covers a written tool result. Tab cancels an in-flight completion instead of leaving it running.
- The CLI keeps the newest turn when the planned tail is over budget, recalls from the full session, and does not compact when there is nothing to summarise.
- MCP tools keep images, audio, blobs, resource links, and structured content as text the model can read. Image and audio bytes are not put in the prompt. Standing constraints keep the newest lines when there are more than 40, including under the character cap.
- Stop during an apply no longer starts the turn again. A prepared summary that cannot be saved is reported as a failed compact. Token counting of a long unbroken tool result no longer stalls the host.
- A cloud or compaction-off loop stops instead of dropping the oldest block in silence. Stop during the capacity ask closes the dialog. Tab stops a stalled completion on the first token and between tokens, and JetBrains cancels the request when the wait ends.
