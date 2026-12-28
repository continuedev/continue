// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ToolPolicy } from "@continuedev/terminal-security";
import { evaluateTerminalCommandSecurity } from "@continuedev/terminal-security";
import os from "os";
import type { Tool } from "../..";
import { getWindowsShellLabel } from "../../util/windowsShell";
import { BUILT_IN_GROUP_NAME, BuiltInToolNames } from "../builtIn";

/**
 * Get the preferred shell for the current platform
 * @returns The preferred shell command or path
 */
function getPreferredShell(): string {
  const platform = os.platform();

  if (platform === "win32") {
    // 実 spawn と同じ解決結果を返す（説明文が実環境と乖離しないため）
    return getWindowsShellLabel();
  } else if (platform === "darwin") {
    return process.env.SHELL || "/bin/zsh";
  } else {
    // Linux and other Unix-like systems
    return process.env.SHELL || "/bin/bash";
  }
}

const PLATFORM_INFO = `${getPreferredShell()}での実行結果を返します。環境は${os.platform()}の${os.arch()}です。`;

const RUN_COMMAND_NOTES = `${PLATFORM_INFO}このツールは以前のコマンドを記憶しません。\
特別な権限や管理者権限を必要とするコマンドは実行できません。`;

export const runTerminalCommandTool: Tool = {
  type: "function",
  displayTitle: "Run Terminal Command",
  wouldLikeTo: "コマンドを実行:",
  isCurrently: "コマンドを実行中:",
  hasAlready: "コマンドの実行に成功",
  hasFailed: "コマンドの実行に失敗",
  hasCanceled: "コマンドの実行を中止しました",
  readonly: false,
  group: BUILT_IN_GROUP_NAME,
  function: {
    name: BuiltInToolNames.RunTerminalCommand,
    description: `${RUN_COMMAND_NOTES}`,
    parameters: {
      type: "object",
      required: ["command"],
      properties: {
        command: {
          type: "string",
          description: "入力する文字列。",
        },
        timeoutSeconds: {
          type: "number",
          description:
            "待機する上限秒数(既定30)。30秒超で指定するとバックグラウンド実行となります。",
        },
        //workingDir: {
        //  type: "string",
        //  description:
        //    "コマンドを実行するディレクトリ。省略時はワークスペースルート。",
        //},
        //includePattern: {
        //  type: "string",
        //  description:
        //    "実行結果からこの正規表現パターンに一致のみ返すようにします。",
        //},
        //tailLines: {
        //  type: "number",
        //  description: "実行結果からこの末尾の行数のみ返すようにします。",
        //},
        //maxOutputBytes: {
        //  type: "number",
        //  description:
        //    "返り値出力の最大バイト数(デフォルト8192)。超過時は末尾を保持し先頭を切り捨てます。",
        //},
        //waitForCompletion: {
        //  type: "boolean",
        //  description:
        //    "完了まで待機(既定は timeoutSeconds が30秒以下なら true、超なら false)。",
        //},
      },
    },
  },
  defaultToolPolicy: "allowedWithoutPermission",
  evaluateToolCallPolicy: (
    basePolicy: ToolPolicy,
    parsedArgs: Record<string, unknown>,
  ): ToolPolicy => {
    return evaluateTerminalCommandSecurity(
      basePolicy,
      parsedArgs.command as string,
    );
  },
  systemMessageDescription: {
    prefix: `端末コマンドを実行するには、${BuiltInToolNames.RunTerminalCommand} ツールを使用してください。\n${RUN_COMMAND_NOTES}\ntimeoutSeconds(既定30秒)で調整してください。30秒超の指定はバックグラウンド実行となります。\n例えば、git log を表示するには、次のように応答できます:`,
    exampleArgs: [["command", "git log"]],
  },
};
