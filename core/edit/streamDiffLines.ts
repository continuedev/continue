import {
  ChatMessage,
  DiffLine,
  ILLM,
  Prediction,
  RuleWithSource,
  StreamDiffLinesPayload,
  ToolResultChatMessage,
  UserChatMessage,
} from "../";
import {
  filterCodeBlockLines,
  filterEnglishLinesAtEnd,
  filterEnglishLinesAtStart,
  filterLeadingAndTrailingNewLineInsertion,
  removeTrailingWhitespace,
  skipLines,
  stopAtLines,
} from "../autocomplete/filtering/streamTransforms/lineStream";
import { streamDiff } from "../diff/streamDiff";
import { LineStream, streamLines } from "../diff/util";
import { getSystemMessageWithRules } from "../llm/rules/getSystemMessageWithRules";
import { gptEditPrompt } from "../llm/templates/edit";
import { defaultApplyPrompt } from "../llm/templates/edit/gpt";
import { findLast } from "../util/findLast";
import {
  collectAllLines,
  headerIsMarkdown,
  isMarkdownFile,
} from "../utils/markdownUtils";

import { recursiveStream } from "./recursiveStream";

function constructEditPrompt(
  prefix: string,
  highlighted: string,
  suffix: string,
  llm: ILLM,
  userInput: string,
  language: string | undefined,
): string | ChatMessage[] {
  const template = llm.promptTemplates?.edit ?? gptEditPrompt;
  return llm.renderPromptTemplate(template, [], {
    userInput,
    prefix,
    codeToEdit: highlighted,
    suffix,
    language: language ?? "",
  });
}

function constructApplyPrompt(
  originalCode: string,
  options: Extract<StreamDiffLinesPayload, { type: "apply" }>,
  llm: ILLM,
) {
  const template = llm.promptTemplates?.apply ?? defaultApplyPrompt;
  const markdownFence =
    template === defaultApplyPrompt &&
    (headerIsMarkdown(options.language?.toLowerCase() ?? "") ||
      isMarkdownFile(options.fileUri))
      ? getMarkdownApplyFence(originalCode, options.newCode)
      : undefined;
  const prompt = llm.renderPromptTemplate(template, [], {
    original_code: originalCode,
    new_code: options.newCode,
    ...(markdownFence ? { markdown_fence: markdownFence } : {}),
  });

  return { prompt, markdownFence };
}

function getMarkdownApplyFence(originalCode: string, newCode: string): string {
  // The response wrapper must be longer than the fences inside either input.
  let length = 4;
  for (const match of `${originalCode}\n${newCode}`.matchAll(/`{3,}/g)) {
    length = Math.max(length, match[0].length + 1);
  }
  return "`".repeat(length);
}

async function* unwrapMarkdownApply(lines: LineStream, fence: string) {
  const response = await collectAllLines(lines);
  const first = response.findIndex((line) => line.trim() !== "");
  const start = response[first]?.trim() === `${fence}markdown` ? first + 1 : 0;

  for (let index = start; index < response.length; index++) {
    if (response[index].trim() === fence) return;
    yield response[index];
  }
}

export async function* addIndentation(
  diffLineGenerator: AsyncGenerator<DiffLine>,
  indentation: string,
): AsyncGenerator<DiffLine> {
  for await (const diffLine of diffLineGenerator) {
    yield {
      ...diffLine,
      line: indentation + diffLine.line,
    };
  }
}

function modelIsInept(model: string): boolean {
  return !(model.includes("gpt") || model.includes("claude"));
}

export async function* streamDiffLines(
  options: StreamDiffLinesPayload,
  llm: ILLM,
  abortController: AbortController,
  overridePrompt: ChatMessage[] | undefined,
  rulesToInclude: RuleWithSource[] | undefined,
): AsyncGenerator<DiffLine> {
  const { type, prefix, highlighted, suffix, input, language } = options;

  // Strip common indentation for the LLM, then add back after generation
  let oldLines =
    highlighted.length > 0
      ? highlighted.split("\n")
      : // When highlighted is empty, we need to combine last line of prefix and first line of suffix to determine the line being edited
        [(prefix + suffix).split("\n")[prefix.split("\n").length - 1]];

  // But if that line is empty, we can assume we are insertion-only
  if (oldLines.length === 1 && oldLines[0].trim() === "") {
    oldLines = [];
  }

  const apply =
    type === "apply" && !overridePrompt
      ? constructApplyPrompt(oldLines.join("\n"), options, llm)
      : undefined;
  let prompt =
    overridePrompt ??
    apply?.prompt ??
    constructEditPrompt(prefix, highlighted, suffix, llm, input, language);

  // Rules can be included with edit prompt
  // If any rules are present this will result in using chat instead of legacy completion
  const systemMessage =
    rulesToInclude || llm.baseChatSystemMessage
      ? getSystemMessageWithRules({
          availableRules: rulesToInclude ?? [],
          userMessage:
            typeof prompt === "string"
              ? ({
                  role: "user",
                  content: prompt,
                } as UserChatMessage)
              : (findLast(
                  prompt,
                  (msg) => msg.role === "user" || msg.role === "tool",
                ) as UserChatMessage | ToolResultChatMessage | undefined),
          baseSystemMessage: llm.baseChatSystemMessage,
          contextItems: [],
        }).systemMessage
      : undefined;

  if (systemMessage) {
    if (typeof prompt === "string") {
      prompt = [
        {
          role: "system",
          content: systemMessage,
        },
        {
          role: "user",
          content: prompt,
        },
      ];
    } else {
      const curSysMsg = prompt.find((msg) => msg.role === "system");
      if (curSysMsg) {
        curSysMsg.content = systemMessage + "\n\n" + curSysMsg.content;
      } else {
        prompt.unshift({
          role: "system",
          content: systemMessage,
        });
      }
    }
  }

  const inept = modelIsInept(llm.model);

  const prediction: Prediction = {
    type: "content",
    content: highlighted,
  };

  const completion = recursiveStream(
    llm,
    abortController,
    type,
    prompt,
    prediction,
  );

  let lines = streamLines(completion);

  if (apply?.markdownFence) {
    lines = unwrapMarkdownApply(lines, apply.markdownFence);
  } else {
    lines = filterEnglishLinesAtStart(lines);
    lines = filterCodeBlockLines(lines);
    lines = stopAtLines(lines, () => {});
    lines = skipLines(lines);
    lines = removeTrailingWhitespace(lines);
    if (inept) {
      // lines = fixCodeLlamaFirstLineIndentation(lines);
      lines = filterEnglishLinesAtEnd(lines);
    }
  }

  let diffLines = streamDiff(oldLines, lines);
  if (!apply?.markdownFence) {
    diffLines = filterLeadingAndTrailingNewLineInsertion(diffLines);
  }
  if (highlighted.length === 0) {
    const line = prefix.split("\n").slice(-1)[0];
    const indentation = line.slice(0, line.length - line.trimStart().length);
    diffLines = addIndentation(diffLines, indentation);
  }

  for await (const diffLine of diffLines) {
    yield diffLine;
  }
}
