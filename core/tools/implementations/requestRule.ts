// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ToolImpl } from ".";
import { ContinueError, ContinueErrorReason } from "../../util/errors";
import { getStringArg } from "../parseArgs";

export const requestRuleImpl: ToolImpl = (args, extras) => {
  const name = getStringArg(args, "name");

  // Find the rule by name in the config
  const rule = extras.config.rules.find((r) => r.name === name);

  if (!rule?.sourceFile) {
    throw new ContinueError(
      ContinueErrorReason.RuleNotFound,
      `「${name}」が見つかりません`,
    );
  }

  return Promise.resolve([
    {
      name: rule.name ?? "",
      description: rule.description ?? "",
      content: rule.rule,
      uri: {
        type: "file",
        value: rule.sourceFile,
      },
    },
  ]);
};
