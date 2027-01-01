import { ToolImpl } from ".";
import { ContextItem } from "../..";
import { ContinueError, ContinueErrorReason } from "../../util/errors";
import { emptyGlobResult } from "../emptySearch";
import { getStringArg } from "../parseArgs";

const MAX_AGENT_GLOB_RESULTS = 100;

export const fileGlobSearchImpl: ToolImpl = async (args, extras) => {
  const pattern = getStringArg(args, "pattern");
  // The IDE type is Promise<string[]>, but JetBrains/IPC can return error
  // text as a string. Treat the awaited value as unknown so the runtime
  // guard below is not narrowed away.
  const results: unknown = await extras.ide.getFileResults(
    pattern,
    MAX_AGENT_GLOB_RESULTS,
  );

  // JetBrains used to swallow a failed glob as [] and, if the protocol
  // answers a throw with the error text, that text is not a file list.
  if (!Array.isArray(results)) {
    throw new ContinueError(
      ContinueErrorReason.SearchExecutionFailed,
      typeof results === "string" && results.trim()
        ? results.trim()
        : "File search failed",
    );
  }

  // VS Code used to return the grep no-matches sentence as a one-item list.
  const files = results.filter(
    (line) =>
      line.trim() &&
      line.trim() !==
        "No matches found. Build, secrets, etc. dirs and files are not included.",
  );

  if (files.length === 0) {
    return [
      {
        name: "File results",
        description: "glob search",
        content: emptyGlobResult(pattern),
      },
    ];
  }
  const contextItems: ContextItem[] = [
    {
      name: "File results",
      description: "glob search",
      content: files.join("\n"),
    },
  ];

  // In case of truncation, add a warning
  if (files.length === MAX_AGENT_GLOB_RESULTS) {
    contextItems.push({
      name: "Truncation warning",
      description: "",
      content: `Warning: the results above were truncated to the first ${MAX_AGENT_GLOB_RESULTS} files. The rest of the matches were left out.`,
    });
  }

  return contextItems;
};
