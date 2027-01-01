import type { AssistantUnrolled as AssistantConfig } from "@continuedev/config-yaml";

import {
  getSkillSlashCommandName,
  loadMarkdownSkills,
} from "../util/loadMarkdownSkills.js";

// Export command functions
export { chat } from "./chat.js";
export { listSessionsCommand } from "./ls.js";
export { review } from "./review.js";
export { serve } from "./serve.js";

export interface SlashCommand {
  name: string;
  description: string;
  category: "system" | "assistant";
}

export interface SystemCommand extends SlashCommand {
  category: "system";
}

// Central definition of all system slash commands
export const SYSTEM_SLASH_COMMANDS: SystemCommand[] = [
  {
    name: "help",
    description: "Show help message",
    category: "system",
  },
  {
    name: "clear",
    description: "Clear the chat history",
    category: "system",
  },
  {
    name: "update",
    description: "Update Continuous",
    category: "system",
  },
  {
    name: "info",
    description: "Show session information",
    category: "system",
  },
  {
    name: "model",
    description: "Switch between available chat models",
    category: "system",
  },
  {
    name: "config",
    description: "Switch configuration",
    category: "system",
  },
  {
    name: "mcp",
    description: "Manage MCP server connections",
    category: "system",
  },
  {
    name: "init",
    description: "Create an AGENTS.md file",
    category: "system",
  },
  {
    name: "compact",
    description: "Summarize chat history into a compact form",
    category: "system",
  },
  {
    name: "resume",
    description: "Resume a previous chat session",
    category: "system",
  },
  {
    name: "fork",
    description:
      "Fork this session into a new one (history, mode, model, task plan) and continue there",
    category: "system",
  },
  {
    name: "title",
    description: "Set the title for the current session",
    category: "system",
  },
  {
    name: "rename",
    description: "Rename the current session",
    category: "system",
  },
  {
    name: "exit",
    description: "Exit the chat",
    category: "system",
  },
  {
    name: "jobs",
    description: "List background jobs",
    category: "system",
  },
  {
    name: "untaint",
    description:
      "Acknowledge the untrusted content in this session (taintedSessionRule): /untaint, or /untaint <label> for one, such as mcp:github",
    category: "system",
  },
  {
    name: "policy",
    description:
      "Show or set who decides per area: /policy, /policy idgaf, /policy tools=permissive",
    category: "system",
  },
  {
    name: "loop",
    description: "Open the loop's inbox: questions, answers, Stop loop",
    category: "system",
  },
  {
    name: "sessions",
    description: "Show all chat sessions",
    category: "system",
  },
  {
    name: "btw",
    description: "Ask a side question about this conversation",
    category: "system",
  },
  {
    name: "thinking",
    description:
      "How the model's reasoning shows: /thinking fold (one line after the answer), expanded, or hide",
    category: "system",
  },
  {
    name: "tools",
    description:
      "Tool changes waiting for the prompt cache to go cold: /tools, or /tools apply to apply them now",
    category: "system",
  },
  {
    name: "skills",
    description: "List all available skills",
    category: "system",
  },
  {
    name: "import-skill",
    description: "Import a skill from a URL or name into ~/.continuous/skills",
    category: "system",
  },
  {
    name: "rewind",
    description:
      "Restore files the agent wrote, rewind the conversation, or both; redo the last rewind",
    category: "system",
  },
  {
    name: "export",
    description:
      "Export this session as a masked Markdown transcript: /export [path] [--force]; --json for the session file /import reads; --raw masks nothing",
    category: "system",
  },
  {
    name: "import",
    description: "Import a session from JSON file",
    category: "system",
  },
];

export const REMOTE_MODE_SLASH_COMMANDS: SlashCommand[] = [
  {
    name: "exit",
    description: "Exit the remote environment",
    category: "system",
  },
  {
    name: "diff",
    description: "Show the current diff from the remote environment",
    category: "system",
  },
  {
    name: "apply",
    description: "Apply the current diff to the local working tree",
    category: "system",
  },
];

/**
 * Get all available slash commands including system commands and assistant prompts
 */
export async function getAllSlashCommands(
  assistant: AssistantConfig,
  options: { isRemoteMode?: boolean } = {},
): Promise<SlashCommand[]> {
  const { isRemoteMode = false } = options;

  // In remote mode, only show the exit command
  if (isRemoteMode) {
    return REMOTE_MODE_SLASH_COMMANDS;
  }

  // All system commands are available
  const systemCommands = SYSTEM_SLASH_COMMANDS;

  // Get assistant prompt commands
  const assistantCommands: SlashCommand[] =
    assistant?.prompts?.map((prompt) => ({
      name: prompt?.name || "",
      description: prompt?.description || "",
      category: "assistant" as const,
    })) || [];

  // Get invokable rule commands
  const invokableRuleCommands = getInvokableRuleSlashCommands(assistant);

  // Get skill commands
  const skillCommands = await getSkillSlashCommands();

  return [
    ...systemCommands,
    ...assistantCommands,
    ...invokableRuleCommands,
    ...skillCommands,
  ];
}

/**
 * Get assistant prompt commands only
 */
export function getAssistantSlashCommands(
  assistant: AssistantConfig,
): SlashCommand[] {
  return (
    assistant?.prompts?.map((prompt) => ({
      name: prompt?.name || "",
      description: prompt?.description || "",
      category: "assistant" as const,
    })) || []
  );
}

/**
 * Get invokable rule commands from assistant config
 */
export function getInvokableRuleSlashCommands(
  assistant: AssistantConfig,
): SlashCommand[] {
  if (!assistant?.rules) {
    return [];
  }

  return assistant.rules
    .filter((rule) => {
      // Handle both string rules and rule objects
      if (!rule || typeof rule === "string") {
        return false;
      }
      // Only include rules with invokable: true
      return rule.invokable === true;
    })
    .map((rule) => {
      // TypeScript now knows rule is an object with invokable: true
      const ruleObj = rule as any;
      return {
        name: ruleObj.name || "",
        description: ruleObj.description || "",
        category: "assistant" as const,
      };
    });
}

/**
 * Get skill-based slash commands from Markdown skills
 */
export async function getSkillSlashCommands(): Promise<SlashCommand[]> {
  const { skills } = await loadMarkdownSkills();

  return skills.map((skill) => ({
    name: getSkillSlashCommandName(skill),
    description: skill.description,
    category: "assistant" as const,
  }));
}
