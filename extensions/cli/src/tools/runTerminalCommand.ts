import type { ChildProcess, ChildProcessByStdio } from "child_process";
import type { Readable } from "stream";

import {
  evaluateTerminalCommandSecurity,
  type ToolPolicy,
} from "@continuedev/terminal-security";
import { resolveRequestedCwd } from "core/tools/implementations/terminalCwd.js";
import { commandLintGate } from "core/tools/permissions/commandLint.js";
import { missingBinaryGate } from "core/tools/permissions/missingBinaryGate.js";
import { modelServerGate } from "core/tools/permissions/modelServerGate.js";
import { shellCheckOn } from "core/tools/permissions/secretSwitch.js";
import { stripAnsi } from "core/util/ansi.js";
import { getCommandExecutor } from "core/util/commandExecutor.js";
import { decodeCommandOutput } from "core/util/commandOutput.js";
import {
  COMMAND_STDIO,
  commandEnvironment,
  spawnAgentCommand,
} from "core/util/commandSpawn.js";
import {
  TERMINAL_ENV_NOTICE,
  terminalEnvironment,
} from "core/util/terminalEnvironment.js";

import { noteBashEnd } from "../audit/bashExit.js";
import { shellChildEnv } from "../childEnv.js";
import {
  environmentDisclosure,
  environmentLegacy,
  isRunningInWsl,
} from "../environmentContext.js";
import { legacyBashDescription } from "../environmentLegacy.js";
import { backgroundJobService } from "../services/BackgroundJobService.js";
import { services } from "../services/index.js";
import { telemetryService } from "../telemetry/telemetryService.js";
import {
  isGitCommitCommand,
  isPullRequestCommand,
} from "../telemetry/utils.js";
import { backgroundSignalManager } from "../util/backgroundSignalManager.js";
import { emitBashToolEnded, emitBashToolStarted } from "../util/cli.js";
import {
  parseEnvNumber,
  truncateOutputFromStart,
} from "../util/truncateOutput.js";

import {
  NOT_RUN_STOPPED,
  stopCommandTree,
  stoppedResult,
} from "./stopCommand.js";
import { Tool, ToolRunContext } from "./types.js";

// Output truncation defaults
const DEFAULT_BASH_MAX_CHARS = 50000; // ~12.5k tokens
const DEFAULT_BASH_MAX_LINES = 1000;

export { isRunningInWsl };

// Main built the description as this module loaded; with the environment
// disclosure off (environment.detail: off, CONTINUOUS_ENV_DISCLOSURE=legacy)
// the tool carries those bytes
const LEGACY_DESCRIPTION = legacyBashDescription();

function getBashMaxChars(): number {
  return parseEnvNumber(
    process.env.CONTINUE_CLI_BASH_MAX_OUTPUT_CHARS,
    DEFAULT_BASH_MAX_CHARS,
  );
}

function getBashMaxLines(): number {
  return parseEnvNumber(
    process.env.CONTINUE_CLI_BASH_MAX_OUTPUT_LINES,
    DEFAULT_BASH_MAX_LINES,
  );
}

/**
 * The Bash tool's shell sentence: the renderer's `toolSentence` for this
 * session's snapshot (core/util/environmentPrompt.ts), the one text the IDE's
 * terminal tool uses too. It names the shell the executor really starts, so
 * the model writes for it: without it, models wrote `a && b` on Windows,
 * which Windows PowerShell rejects, and lost several calls per run. It holds
 * no folder, so the tool list is the same in every folder.
 */
export function describeShell(): string {
  return environmentDisclosure().toolSentence;
}

// The API base of the model running this session, when the service is up
function currentApiBase(): string | undefined {
  try {
    return services.model?.getState()?.model?.apiBase;
  } catch {
    return undefined;
  }
}

// Why a command is not run: its place (WSL) is not there, or, with "Check
// shell commands" turned on, the lint and the missing-program check
function commandBlocked(command: string): string | undefined {
  const executor = getCommandExecutor();
  const checkOn = shellCheckOn();
  return (
    executor.unavailable ??
    commandLintGate(command, executor.shell.kind, process.env, checkOn) ??
    missingBinaryGate(command, executor, { checkOn }) ??
    modelServerGate(command, executor, currentApiBase())
  );
}

// Windows PowerShell on Windows, the login shell elsewhere, or bash in WSL or
// a container, started through the executor (the same place as the IDE's
// tool); PowerShell is asked for the exit code the command's own program chose
function startCommand(
  command: string,
  cwd?: string,
): Promise<ChildProcessByStdio<null, Readable, Readable>> {
  return spawnAgentCommand(getCommandExecutor(), command, {
    ...(cwd ? { cwd } : {}),
    env: commandEnvironment(terminalEnvironment(shellChildEnv())),
    // No open standard input: a prompt must fail, not wait for the timeout
    stdio: COMMAND_STDIO,
  }) as Promise<ChildProcessByStdio<null, Readable, Readable>>;
}

export async function runCommandInBackground(command: string): Promise<{
  success: boolean;
  jobId?: string;
  error?: string;
}> {
  const job = backgroundJobService.createJob(command);
  if (!job) {
    return {
      success: false,
      error: "Cannot create background job: limit of 5 concurrent jobs reached",
    };
  }

  const child = await backgroundJobService.startJob(job.id);

  if (!child) {
    return {
      success: false,
      error: `Failed to start background job ${job.id}`,
    };
  }

  return {
    success: true,
    jobId: job.id,
  };
}

/** The first line of a failed command's result: how it ended. */
function endLine(code: number | null, signal: NodeJS.Signals | null): string {
  if (code !== null) return `Exit code ${code}.`;
  return `No exit code: ended by ${signal ?? "an unknown signal"}.`;
}

const JOB_LIMIT_NOTE =
  "\n\n[Not moved to the background: the most background jobs allowed are already running. The command goes on here, and Esc still stops it. To make room for a later command, cancel a job in /jobs once this turn ends.]";

export const runTerminalCommandTool: Tool = {
  name: "Bash",
  displayName: "Bash",
  // Read when the tool list is built, from the session's frozen snapshot
  get description() {
    if (environmentLegacy()) return LEGACY_DESCRIPTION;
    return `Executes a terminal command and returns the output. ${describeShell()}
${TERMINAL_ENV_NOTICE}

The shell keeps nothing between calls, so to run in a folder inside the working folder, pass cwd instead of starting the command with 'cd'.

IMPORTANT: To edit files, use Edit/MultiEdit tools instead of bash commands (sed, awk, etc). A command that writes a file (redirection, Set-Content, node -e or python -c calling a write) counts as a file edit: use Write or Edit for it, and if Write or Edit was refused, the command is refused too.
`;
  },
  parameters: {
    type: "object",
    required: ["command"],
    properties: {
      command: {
        type: "string",
        description: "The command to execute in the terminal.",
      },
      timeout: {
        type: "number",
        description:
          "Optional timeout in seconds (max 600). Use this parameter for commands that take longer than the default 180 second timeout.",
      },
      cwd: {
        type: "string",
        description:
          "Optional folder to run the command in: the current working directory or a folder inside it, relative to it. Use this instead of starting the command with cd.",
      },
    },
  },
  readonly: false,
  isBuiltIn: true,
  evaluateToolCallPolicy: (
    basePolicy: ToolPolicy,
    parsedArgs: Record<string, unknown>,
  ): ToolPolicy => {
    return evaluateTerminalCommandSecurity(
      basePolicy,
      parsedArgs.command as string,
    );
  },
  preprocess: async (args) => {
    const command = args.command;
    if (!command || typeof command !== "string") {
      throw new Error("command arg is required and must be a non-empty string");
    }
    const truncatedCmd =
      command.length > 60 ? command.substring(0, 60) + "..." : command;
    return {
      args,
      preview: [
        {
          type: "text",
          content: `Will run: ${truncatedCmd}`,
        },
      ],
    };
  },
  run: async (
    {
      command,
      timeout,
      cwd,
    }: {
      command: string;
      timeout?: number;
      cwd?: string;
    },
    context?: ToolRunContext,
  ): Promise<string> => {
    // Divide limits by parallel tool call count to avoid context overflow
    const parallelCount = context?.parallelToolCallCount ?? 1;
    const baseMaxChars = getBashMaxChars();
    const baseMaxLines = getBashMaxLines();
    const maxChars = Math.floor(baseMaxChars / parallelCount);
    const maxLines = Math.floor(baseMaxLines / parallelCount);

    // Where the command runs is missing, or mistakes in how it is written
    const lintMessage = commandBlocked(command);
    if (lintMessage) {
      return lintMessage;
    }

    // The folder asked for, inside the folder the CLI was started in
    const where = resolveRequestedCwd(cwd, {
      defaultCwd: process.cwd(),
      workspaceRoots: [process.cwd()],
    });
    if (!where.ok) return where.error;

    const abortSignal = context?.abortSignal;
    if (abortSignal?.aborted) return NOT_RUN_STOPPED;

    emitBashToolStarted();

    // Same start as the core implementation. A shell that cannot start is
    // reported as its "error" event was
    let child: Awaited<ReturnType<typeof startCommand>>;
    const startedAfter = Date.now();
    try {
      child = await startCommand(
        command,
        where.requested ? where.cwd : undefined,
      );
    } catch (error) {
      emitBashToolEnded();
      throw `Error: ${error instanceof Error ? error.message : String(error)}`;
    }
    const { kind, shell } = getCommandExecutor();
    const place = { kind, executable: shell.executable };

    const terminalOutput = await new Promise<string>((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      let timeoutId: NodeJS.Timeout;
      let isResolved = false;
      // Set by Stop: from then on only the stop answers the call
      let isStopping = false;
      // Set when Ctrl+B was refused: ends the output, apart from stderr,
      // which decides whether a failure is thrown
      let jobLimitNote = "";

      // Determine timeout: use provided timeout (capped at 600s), test env variable, or default 120s
      let TIMEOUT_MS = 180000; // 180 seconds default
      if (timeout !== undefined) {
        // Cap at 600 seconds (10 minutes)
        const cappedTimeout = Math.min(timeout, 600);
        TIMEOUT_MS = cappedTimeout * 1000;
      } else if (
        process.env.NODE_ENV === "test" &&
        process.env.TEST_TERMINAL_TIMEOUT
      ) {
        TIMEOUT_MS = parseInt(process.env.TEST_TERMINAL_TIMEOUT, 10);
      }

      /**
       * Appends a note about reduced limits when parallel tool calls are in effect.
       */
      const appendParallelLimitNote = (output: string): string => {
        if (parallelCount > 1) {
          return (
            output +
            `\n\n(Note: output limit reduced due to ${parallelCount} parallel tool calls. ` +
            `Single-tool limit: ${baseMaxChars.toLocaleString()} characters or ${baseMaxLines.toLocaleString()} lines.)`
          );
        }
        return output;
      };

      /** The output as it stands, within the limits. */
      const limited = (output: string): string => {
        const cut = truncateOutputFromStart(stripAnsi(output), {
          maxChars,
          maxLines,
        });
        const shown = cut.wasTruncated
          ? appendParallelLimitNote(cut.output)
          : cut.output;
        return shown + jobLimitNote;
      };

      const onStop = () => {
        if (isResolved || isStopping) return;
        // The shell has exited: finish() reports how, and nothing is signalled
        if (child.exitCode !== null || child.signalCode !== null) return;
        isStopping = true;
        clearTimeout(timeoutId);
        backgroundSignalManager.off("backgroundRequested", moveToBackground);
        noteBashEnd(context?.toolCallId, { signal: "SIGTERM" });
        // Output keeps being collected until the processes are gone
        void stopCommandTree(child, place.kind, startedAfter).then(
          (outcome) => {
            isResolved = true;
            releaseOutput();
            if (!outcome.confirmed) child.unref?.();
            const output = stdout + (stderr ? `\nStderr: ${stderr}` : "");
            resolve(stoppedResult(limited(output), outcome, place));
          },
        );
      };

      const moveToBackground = () => {
        if (isResolved || isStopping) return;

        const job = backgroundJobService.createJobWithProcess(
          command,
          child as ChildProcess,
          stdout,
        );
        // No room for another job: the command stays this call's, with its
        // timeout and Stop, and its output says why the key did nothing
        if (!job) {
          jobLimitNote = JOB_LIMIT_NOTE;
          showCurrentOutput();
          return;
        }
        isResolved = true;

        if (timeoutId) {
          clearTimeout(timeoutId);
        }
        backgroundSignalManager.off("backgroundRequested", moveToBackground);

        // Detach stdout/stderr listeners so they don't accumulate in local
        // buffers or trigger chat history updates after the tool call resolves.
        // BackgroundJobService.createJobWithProcess attaches its own listeners.
        child.stdout.removeListener("data", onStdout);
        child.stderr.removeListener("data", onStderr);

        // It is the person's background job now: Stop leaves it running
        abortSignal?.removeEventListener("abort", onStop);
        // An earlier refusal no longer holds
        jobLimitNote = "";
        const outputSoFar = limited(stdout);
        resolve(
          `Command moved to background. Job ID: ${job.id}\nOutput so far:\n${outputSoFar}\nUse CheckBackgroundJob("${job.id}") to check status.`,
        );
      };

      backgroundSignalManager.on("backgroundRequested", moveToBackground);

      const resetTimeout = () => {
        if (timeoutId) {
          clearTimeout(timeoutId);
        }
        if (isStopping) return;
        timeoutId = setTimeout(() => {
          if (isResolved) return;
          isResolved = true;
          child.kill();
          // For the audit trail: it ended by our time limit, with no code
          noteBashEnd(context?.toolCallId, {
            signal: "SIGTERM",
            timedOut: true,
          });
          let output = stdout + (stderr ? `\nStderr: ${stderr}` : "");
          output += `\n\n[Command timed out after ${TIMEOUT_MS / 1000} seconds of no output]`;
          resolve(limited(output));
        }, TIMEOUT_MS);
      };

      const showCurrentOutput = () => {
        if (!context?.toolCallId) return;
        try {
          const currentOutput = stdout + (stderr ? `\nStderr: ${stderr}` : "");
          services.chatHistory.addToolResult(
            context.toolCallId,
            currentOutput + jobLimitNote,
            "calling",
          );
        } catch {
          // Ignore errors during streaming updates
        }
      };

      // Start the initial timeout
      resetTimeout();

      const onStdout = (data: Buffer) => {
        // On Windows, PowerShell's code page when the bytes are not UTF-8
        stdout += decodeCommandOutput(data);
        resetTimeout();
        showCurrentOutput();
      };

      const onStderr = (data: Buffer) => {
        stderr += decodeCommandOutput(data);
        resetTimeout();
        showCurrentOutput();
      };

      child.stdout.on("data", onStdout);
      child.stderr.on("data", onStderr);

      // "close" waits for every holder of the output pipes, so a command that
      // leaves a background process (`server &`, `nohup x &`) would only
      // finish at the timeout. Finish shortly after the shell itself exits
      // instead, once buffered output has arrived. The background process
      // keeps running: its output is still drained (so it never blocks on a
      // full pipe) but no longer collected, and the pipes no longer keep this
      // process alive.
      const EXIT_GRACE_MS = 100;
      const releaseOutput = () => {
        for (const stream of [child.stdout, child.stderr]) {
          stream.removeListener(
            "data",
            stream === child.stdout ? onStdout : onStderr,
          );
          stream.resume();
          (stream as { unref?: () => void }).unref?.();
        }
      };
      child.on("exit", (code, signal) => {
        setTimeout(() => {
          // During a stop, output is collected until the stop answers
          if (isResolved || isStopping) return;
          releaseOutput();
          finish(code, signal);
        }, EXIT_GRACE_MS);
      });

      child.on("close", (code, signal) => finish(code, signal));

      function finish(
        code: number | null,
        signal: NodeJS.Signals | null = null,
      ) {
        if (isResolved || isStopping) return;
        isResolved = true;
        abortSignal?.removeEventListener("abort", onStop);
        // For the audit trail: how it ended, which the string this tool
        // returns or throws does not carry. A code if the command chose one;
        // otherwise the signal that ended it.
        if (typeof code === "number") {
          noteBashEnd(context?.toolCallId, {
            exit: code,
            ...(signal ? { signal } : {}),
          });
        } else if (signal) {
          noteBashEnd(context?.toolCallId, { signal });
        }

        if (timeoutId) {
          clearTimeout(timeoutId);
        }

        backgroundSignalManager.removeListener(
          "backgroundRequested",
          moveToBackground,
        );

        // Track specific git operations only after successful execution
        if (code === 0) {
          if (isGitCommitCommand(command)) {
            telemetryService.recordCommitCreated();
          } else if (isPullRequestCommand(command)) {
            telemetryService.recordPullRequestCreated();
          }
        }

        let output = stdout;
        if (stderr) {
          output = stdout + `\nStderr: ${stderr}`;
        }

        const finalOutput = limited(output);
        if (code === 0) {
          resolve(finalOutput);
          return;
        }

        // A failure says how it ended, then gives stdout and stderr under
        // the one cap: a failing test run prints its failures on stdout, and
        // a command that fails with nothing on stderr used to look like a
        // success. The line is added after the cap, which keeps the end of
        // the output and would cut a first line.
        const body = finalOutput.replace(/^\n/, "");
        const failed = [endLine(code, signal), ...(body ? [body] : [])].join(
          "\n",
        );
        // Only reject on non-zero exit code if there's also stderr
        if (stderr) {
          reject(failed);
        } else {
          resolve(failed);
        }
      }

      child.on("error", (error) => {
        if (isResolved || isStopping) return;
        isResolved = true;
        abortSignal?.removeEventListener("abort", onStop);

        if (timeoutId) {
          clearTimeout(timeoutId);
        }
        backgroundSignalManager.off("backgroundRequested", moveToBackground);
        reject(`Error: ${error.message}`);
      });

      abortSignal?.addEventListener("abort", onStop, { once: true });
      // Stopped while the shell was starting
      if (abortSignal?.aborted) onStop();
    }).finally(emitBashToolEnded);

    return terminalOutput;
  },
};
