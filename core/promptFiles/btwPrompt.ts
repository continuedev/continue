import { SlashCommandWithSource } from "..";

/**
 * Side question: answered from the current conversation, not written to the
 * history. The GUI intercepts `/btw` before a turn is started; this entry
 * only puts the command in the slash-command list.
 */
export const btwSlashCommand: SlashCommandWithSource = {
  name: "btw",
  description: "Ask a side question about this conversation",
  source: "built-in",
  prompt: "",
};
