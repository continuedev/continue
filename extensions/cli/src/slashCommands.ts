import fs from "fs";

import type { AssistantUnrolled as AssistantConfig } from "@continuedev/config-yaml";
import chalk from "chalk";
import type { Session } from "core/index.js";
import { POLICY_PRESET_ORDER } from "core/tools/permissions/policy.js";
import { raiseConfirmation } from "core/tools/permissions/settingChanges.js";
import historyManager from "core/util/history.js";
import { v4 as uuidv4 } from "uuid";

import { getAllSlashCommands } from "./commands/commands.js";
import { handleInit } from "./commands/init.js";
import {
  exportCurrentSession,
  withoutEnvironment,
} from "./export/exportCommand.js";
import { handleInfoSlashCommand } from "./infoScreen.js";
import { syncRunningLoopPolicy } from "./loop/loopSession.js";
import { handleUntaint } from "./permissions/cliTaint.js";
import {
  auditLevelChange,
  rememberSavedPolicyFile,
} from "./permissions/policyAudit.js";
import {
  describePolicy,
  getPolicyExtras,
  getPolicyLevels,
  parsePolicySpec,
  persistPolicyChange,
  savePolicyFile,
  setPolicyBuiltin,
  setPolicyLevels,
} from "./permissions/policyLevels.js";
import { services } from "./services/index.js";
import {
  forkIntoNewSession,
  getCurrentSession,
  saveSession,
  updateSessionTitle,
} from "./session.js";
import { telemetryService } from "./telemetry/telemetryService.js";
import { buildImportSkillPrompt } from "./tools/skills.js";
import {
  applyCliToolChangesNow,
  cliPendingToolChangesLine,
} from "./tools/toolListHold.js";
import { SlashCommandResult } from "./ui/hooks/useChat.types.js";
import { mcpStatusText } from "./ui/mcpDetailsText.js";
import {
  getThinkingDisplay,
  parseThinkingDisplay,
  setThinkingDisplay,
  THINKING_DISPLAYS,
} from "./ui/thinkingDisplay.js";
import {
  getSkillSlashCommandName,
  loadMarkdownSkills,
} from "./util/loadMarkdownSkills.js";

type CommandHandler = (
  args: string[],
  assistant: AssistantConfig,
) => Promise<SlashCommandResult> | SlashCommandResult;

async function handleHelp(_args: string[], _assistant: AssistantConfig) {
  const helpMessage = [
    chalk.bold("Keyboard Shortcuts:"),
    "",
    chalk.white("Navigation:"),
    `  ${chalk.cyan("↑/↓")}        Navigate command/file suggestions or history`,
    `  ${chalk.cyan("Tab")}        Complete command or file selection`,
    `  ${chalk.cyan("Enter")}      Submit message`,
    `  ${chalk.cyan("Shift+Enter")} New line`,
    `  ${chalk.cyan("\\")}          Line continuation (at end of line)`,
    `  ${chalk.cyan("!")}          Shell mode - run shell commands`,
    "",
    chalk.white("Controls:"),
    `  ${chalk.cyan("Ctrl+C")}     Clear input`,
    `  ${chalk.cyan("Ctrl+D")}     Exit application`,
    `  ${chalk.cyan("Ctrl+L")}     Clear screen`,
    `  ${chalk.cyan("Shift+Tab")}  Cycle modes (normal/plan/loop/auto)`,
    `  ${chalk.cyan("Esc")}        Cancel streaming or close suggestions`,
    "",
    chalk.white("Special Characters:"),
    `  ${chalk.cyan("@")}          Search and attach files for context`,
    `  ${chalk.cyan("/")}          Access slash commands`,
    `  ${chalk.cyan("!")}          Execute bash commands directly`,
    "",
    chalk.white("Available Commands:"),
    `  Type ${chalk.cyan("/")} to see available slash commands`,
    `  Type ${chalk.cyan("!")} followed by a command to execute bash directly`,
  ].join("\n");
  return { output: helpMessage };
}

/**
 * Fork the current session into a new one and carry on in the fork. The fork
 * keeps the history unchanged (so its next request can read the prompt cache
 * the original built), the mode, the model, the task plan and the cache
 * record; the original stays on disk as it is, and /resume reaches it.
 */
function handleFork(): SlashCommandResult {
  try {
    const parent = getCurrentSession();
    if (!parent.history.some((item) => item.message.role !== "system")) {
      return {
        exit: false,
        output: chalk.yellow("Nothing to fork yet: send a message first."),
      };
    }
    // The original as it is now, so /resume finds every message of it
    saveSession();
    const fork = forkIntoNewSession(parent);
    services.chatHistory.adoptSession(fork.sessionId);
    return {
      exit: false,
      output: chalk.gray(
        `Forked into a new session (${fork.sessionId}); you are in the fork now. The original (${parent.sessionId}) is unchanged: /resume opens it.`,
      ),
    };
  } catch (error: any) {
    return {
      exit: false,
      output: chalk.red(`Failed to fork the session: ${error.message}`),
    };
  }
}

function handleTitle(args: string[]) {
  const title = args.join(" ").trim();
  if (!title) {
    return {
      exit: false,
      output: chalk.yellow(
        "Please provide a title. Usage: /title <your title>",
      ),
    };
  }

  try {
    updateSessionTitle(title);
    return {
      exit: false,
      output: chalk.green(`Session title updated to: "${title}"`),
    };
  } catch (error: any) {
    return {
      exit: false,
      output: chalk.red(`Failed to update title: ${error.message}`),
    };
  }
}

function handlePolicy(args: string[]): SlashCommandResult {
  // `--yes` answers the question a raise asks; it is not part of the spec
  const confirmed = args.some((a) => a === "--yes" || a === "-y");
  const spec = args
    .filter((a) => a !== "--yes" && a !== "-y")
    .join(" ")
    .trim();
  if (spec) {
    const parsed = parsePolicySpec(spec);
    if (!parsed.ok) {
      return { exit: false, output: chalk.yellow(parsed.error) };
    }
    const before = getPolicyLevels();
    // Lowering never asks. Moving an area up to Automatic, Permissive or IDGAF
    // asks once, in a line that names what changes.
    // The switches a preset turns off count too: IDGAF levels with the checks
    // on, moved to the IDGAF preset, is a raise
    const builtinBefore = getPolicyExtras().builtin;
    const question = raiseConfirmation(before, parsed.levels, {
      before: builtinBefore,
      after: parsed.builtin ?? builtinBefore,
    });
    if (question && !confirmed) {
      return {
        exit: false,
        output: chalk.yellow(
          `${question} Nothing was changed. Run "/policy ${spec} --yes" to apply it.`,
        ),
      };
    }
    setPolicyLevels(parsed.levels);
    // A preset sets the safety checks with the levels, and they are saved with them
    if (parsed.builtin) setPolicyBuiltin(parsed.builtin);
    // A flag's levels and switches (--policy idgaf) are for this run: the
    // file gets the file's own state with this change, not the flag's
    persistPolicyChange(spec);
    auditLevelChange(
      before,
      parsed.levels,
      "cli-policy",
      question ? "prompt" : undefined,
      { builtin: builtinBefore },
    );
    if (parsed.deprecated) process.stderr.write(`${parsed.deprecated}\n`);
    syncRunningLoopPolicy();
    try {
      // Saved for the next session, and for the IDE: IDGAF is a preset like the others
      savePolicyFile();
      rememberSavedPolicyFile();
    } catch (e: any) {
      return {
        exit: false,
        output: chalk.yellow(
          `Set for this session, but not saved: ${e.message}`,
        ),
      };
    }
  }
  const lines = describePolicy(getPolicyLevels());
  if (!spec) {
    lines.push(
      "",
      "Set with /policy <preset | area=level ...>. Presets: " +
        POLICY_PRESET_ORDER.join(", "),
    );
  }
  return { exit: false, output: lines.join("\n") };
}

function handleJobs() {
  return { openJobsSelector: true };
}

async function handleSkills(): Promise<SlashCommandResult> {
  const { skills } = await loadMarkdownSkills();

  if (!skills.length) {
    return {
      exit: false,
      output: chalk.yellow(
        "No skills found. Add skills under .continuous/skills or .claude/skills.",
      ),
    };
  }

  const header = chalk.bold("Available skills:");
  const lines = skills.map(
    (skill) =>
      `${chalk.cyan(skill.name)} - ${skill.description} ${chalk.gray(
        `(${skill.path})`,
      )}`,
  );

  return {
    exit: false,
    output: [header, "", ...lines].join("\n"),
  };
}

async function handleImportSkill(args: string[]): Promise<SlashCommandResult> {
  const query = args.join(" ").trim();

  if (!query) {
    return {
      exit: false,
      output: chalk.yellow(
        "Please provide a skill URL or name. Usage: /import-skill <url-or-name>",
      ),
    };
  }

  return {
    newInput: buildImportSkillPrompt(query),
  };
}

/** `/thinking [fold|expanded|hide]`: shows or sets the thinking display. */
function handleThinking(args: string[]) {
  const value = args.join(" ").trim();
  const choices = THINKING_DISPLAYS.join(", ");
  if (!value) {
    return { output: `Thinking display: ${getThinkingDisplay()} (${choices})` };
  }
  const mode = parseThinkingDisplay(value);
  if (!mode) {
    return {
      output: `"${value}" is not a thinking display; use ${choices}`,
    };
  }
  setThinkingDisplay(mode);
  return { output: `Thinking display: ${mode}` };
}

/** `/tools`: tool changes waiting for a cold cache; `/tools apply` applies them. */
function handleTools(args: string[]) {
  const sub = args.join(" ").trim();
  if (!sub) return { output: cliPendingToolChangesLine() };
  if (sub === "apply") return { output: applyCliToolChangesNow() };
  return {
    output: `Unknown /tools option "${sub}"; use /tools or /tools apply`,
  };
}

/**
 * `/mcp` opens the server list; `/mcp status` prints every server's state
 * and counts (the same as the editor's Details); `/mcp pending` lists the tools waiting for
 * approval (TR4) with their descriptions; `/mcp approve <server> [tool...]`
 * approves them (all of the server's when no tool is named). An approval is
 * a tool list change: it waits for the prompt cache to cool like any other
 * (`/tools`).
 */
async function handleMcp(args: string[]): Promise<SlashCommandResult> {
  const [sub, server, ...tools] = args;
  if (!sub) return { openMcpSelector: true };
  const mcp = services.mcp;
  if (sub === "status") {
    return { output: mcpStatusText(mcp?.getState?.().connections ?? []) };
  }
  if (sub === "pending") {
    const pending = mcp?.listPendingApproval?.() ?? [];
    if (!pending.length) {
      return { output: "No MCP tool is waiting for approval." };
    }
    const lines = pending.map(
      (p) =>
        `  ${p.server}/${p.tool}${p.kind === "changed" ? " (changed)" : ""}${p.description ? `: ${p.description.slice(0, 160)}` : ""}`,
    );
    return {
      output: [
        "Not offered to the model until you approve them:",
        ...lines,
        "Approve with /mcp approve <server> [tool...]",
      ].join("\n"),
    };
  }
  if (sub === "approve") {
    if (!server || !mcp) {
      return { output: "Usage: /mcp approve <server> [tool...]" };
    }
    try {
      const pinned = await mcp.approveTools(
        server,
        tools.length && tools[0] !== "all" ? tools : "all",
      );
      if (!pinned.length) {
        return { output: `Nothing to approve on ${server}.` };
      }
      return {
        output: `Approved ${pinned.join(", ")} on ${server}. ${pinned.length === 1 ? "It is" : "They are"} offered from the next request, or when the prompt cache goes cold (see /tools).`,
      };
    } catch (e) {
      return { output: e instanceof Error ? e.message : String(e) };
    }
  }
  return {
    output: `Unknown /mcp option "${sub}"; use /mcp, /mcp status, /mcp pending or /mcp approve <server> [tool...]`,
  };
}

function handleSessions() {
  return { openSessionSelector: true };
}

const EXPORTED_SESSION_VERSION = 1;

interface ExportedSession {
  version: number;
  exportedAt: string;
  session: Session;
}

function isValidExportedSession(data: unknown): data is ExportedSession {
  if (typeof data !== "object" || data === null) {
    return false;
  }
  const obj = data as Record<string, unknown>;
  return (
    obj.version === EXPORTED_SESSION_VERSION &&
    typeof obj.exportedAt === "string" &&
    typeof obj.session === "object" &&
    obj.session !== null &&
    typeof (obj.session as Record<string, unknown>).sessionId === "string" &&
    typeof (obj.session as Record<string, unknown>).title === "string" &&
    Array.isArray((obj.session as Record<string, unknown>).history)
  );
}

/**
 * `/export [path]`: a masked transcript of this session (Markdown, or HTML
 * for a .html path). `/export --json` opens the session picker that writes
 * the session JSON `/import` reads, scrubbed too. `--raw` masks nothing and
 * says so (V13).
 */
function handleExport(args: string[]): SlashCommandResult {
  if (args.includes("--json")) {
    return {
      exit: false,
      openExportSelector: args.includes("--raw") ? { raw: true } : true,
    };
  }
  const result = exportCurrentSession(args);
  let color = result.ok ? chalk.green : chalk.red;
  if (result.warning) color = chalk.yellow;
  return { exit: false, output: color(result.message) };
}

function handleImport(args: string[]): SlashCommandResult {
  const filePath = args.join(" ").trim();
  if (!filePath) {
    return {
      exit: false,
      output: chalk.yellow(
        "Please provide a file path. Usage: /import <file-path>",
      ),
    };
  }

  if (!fs.existsSync(filePath)) {
    return {
      exit: false,
      output: chalk.red(`File not found: ${filePath}`),
    };
  }

  try {
    const fileContent = fs.readFileSync(filePath, "utf-8");
    const exportedData: unknown = JSON.parse(fileContent);

    if (!isValidExportedSession(exportedData)) {
      return {
        exit: false,
        output: chalk.red(
          "Invalid session file: expected a valid Continuous exported session (version 1).",
        ),
      };
    }

    // The environment snapshot is the exporting machine's: this one
    // gathers its own when the session is next used (ENV6)
    let session = withoutEnvironment(exportedData.session);

    const existing = historyManager.load(session.sessionId);
    const sessionExists = existing.history.length > 0;

    if (sessionExists) {
      const originalId = session.sessionId;
      session = {
        ...session,
        sessionId: uuidv4(),
      };
      historyManager.save(session);
      return {
        exit: false,
        output: chalk.green(
          `Session imported with new ID: ${session.sessionId}\n` +
            chalk.gray(`(original ID: ${originalId} already existed)`),
        ),
      };
    }

    historyManager.save(session);
    return {
      exit: false,
      output: chalk.green(
        `Session imported: ${session.sessionId} (${session.title})`,
      ),
    };
  } catch (error: any) {
    return {
      exit: false,
      output: chalk.red(`Failed to import session: ${error.message}`),
    };
  }
}

const commandHandlers: Record<string, CommandHandler> = {
  help: handleHelp,
  clear: () => {
    return { clear: true, output: "Chat history cleared" };
  },
  exit: () => {
    return { exit: true, output: "Goodbye!" };
  },
  config: () => {
    return { openConfigSelector: true };
  },
  info: handleInfoSlashCommand,
  model: () => ({ openModelSelector: true }),
  compact: () => {
    return { compact: true };
  },
  // Intercepted before a turn on every CLI surface. If a path still reaches
  // here, say so rather than sending `/btw` to the model as a normal message.
  btw: () => ({
    output:
      "/btw is a side question and is not written to the conversation. Ask it from the chat prompt.",
  }),
  mcp: handleMcp,
  resume: () => {
    return { openSessionSelector: true };
  },
  fork: handleFork,
  title: handleTitle,
  rename: handleTitle,
  init: (args, assistant) => {
    return handleInit(args, assistant);
  },
  update: () => {
    return { openUpdateSelector: true };
  },
  jobs: handleJobs,
  policy: handlePolicy,
  untaint: handleUntaint,
  // Loop mode's inbox: questions, answers, the level, Stop loop
  loop: () => ({ openLoopInbox: true }),
  skills: () => handleSkills(),
  "import-skill": (args) => handleImportSkill(args),
  sessions: handleSessions,
  thinking: handleThinking,
  tools: handleTools,
  export: handleExport,
  rewind: () => ({ openRewindSelector: true }),
  import: handleImport,
};

export async function handleSlashCommands(
  input: string,
  assistant: AssistantConfig,
): Promise<SlashCommandResult | null> {
  // Only trigger slash commands if slash is the very first character
  if (!input.startsWith("/") || !input.trim().startsWith("/")) {
    return null;
  }

  const [command, ...args] = input.slice(1).split(" ");

  telemetryService.recordSlashCommand(command);

  const handler = commandHandlers[command];
  if (handler) {
    return await handler(args, assistant);
  }

  // Check for custom assistant prompts
  const assistantPrompt = assistant.prompts?.find(
    (prompt) => prompt?.name === command,
  );
  if (assistantPrompt) {
    const newInput = assistantPrompt.prompt + args.join(" ");
    return { newInput };
  }

  // Check for invokable rules
  const invokableRule = assistant.rules?.find((rule) => {
    // Handle both string rules and rule objects
    if (!rule || typeof rule === "string") {
      return false;
    }
    const ruleObj = rule as any;
    return ruleObj.invokable === true && ruleObj.name === command;
  });
  if (invokableRule) {
    const ruleObj = invokableRule as any;
    const newInput = ruleObj.rule + " " + args.join(" ");
    return { newInput };
  }

  const { skills } = await loadMarkdownSkills();
  if (skills.length) {
    const normalizedCommand = command.trim().toLowerCase();
    const matchingSkill = skills.find(
      (skill) => getSkillSlashCommandName(skill) === normalizedCommand,
    );

    if (matchingSkill) {
      return {
        newInput: `Load the skill using the **Skills** tool and then set the **skill_name** parameter to "${matchingSkill.name}".`,
      };
    }
  }

  // Check if this command would match any available commands (same logic as UI)
  const allCommands = await getAllSlashCommands(assistant);
  const hasMatches = allCommands.some((cmd) =>
    cmd.name.toLowerCase().includes(command.toLowerCase()),
  );

  // If no commands match, treat this as regular text instead of an unknown command
  if (!hasMatches) {
    return null;
  }

  return { output: `Unknown command: ${command}` };
}
