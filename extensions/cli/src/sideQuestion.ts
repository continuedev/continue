import type { ModelConfig } from "@continuedev/config-yaml";
import type { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem } from "core/index.js";
import { acquireLocalRequestSlot } from "core/llm/localRequestGate.js";
import type { ChatCompletionCreateParamsStreaming } from "openai/resources.mjs";

import { currentModelUse } from "./loop/loopSession.js";
import { services } from "./services/index.js";
import { buildChatRequestBody } from "./stream/requestBody.js";
import { sentHistory } from "./stream/sentHistory.js";
import { chatCompletionStreamWithBackoff } from "./util/exponentialBackoff.js";

/** Appended after the conversation so the cached prefix stays the same. */
export const SIDE_QUESTION_INSTRUCTION =
  "This is a side question about the conversation so far. Answer it directly from that context. Do not call tools. This exchange is not part of the conversation.";

export const EMPTY_SIDE_QUESTION = "Type a question after /btw.";

/** Shown when a path cannot answer `/btw` without writing history. */
export const SIDE_QUESTION_UNAVAILABLE =
  "/btw is a side question and is not written to the conversation. This session cannot answer it.";

const BTW_TEXT = /^\/btw(?:\s+([\s\S]*))?$/i;

export type SideQuestionParse =
  { kind: "none" } | { kind: "empty" } | { kind: "question"; question: string };

export interface SideQuestionState {
  question: string;
  answer: string;
  status: "loading" | "ready" | "error";
  error?: string;
}

/**
 * `/btw` typed as text. Anything else is a normal message.
 */
export function parseSideQuestion(text: string): SideQuestionParse {
  const match = text.trim().match(BTW_TEXT);
  if (!match) return { kind: "none" };
  const question = (match[1] ?? "").trim();
  return question ? { kind: "question", question } : { kind: "empty" };
}

export function isSideQuestion(text: string): boolean {
  return parseSideQuestion(text).kind !== "none";
}

function chunkText(chunk: unknown): string {
  const delta = (
    chunk as { choices?: Array<{ delta?: { content?: unknown } }> }
  )?.choices?.[0]?.delta;
  const content = delta?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        typeof (part as { text?: unknown })?.text === "string"
          ? (part as { text: string }).text
          : "",
      )
      .join("");
  }
  return "";
}

function withoutTools(
  body: ChatCompletionCreateParamsStreaming,
): ChatCompletionCreateParamsStreaming {
  const {
    tools: _tools,
    tool_choice: _toolChoice,
    ...rest
  } = body as ChatCompletionCreateParamsStreaming & {
    tool_choice?: unknown;
  };
  return rest as ChatCompletionCreateParamsStreaming;
}

/**
 * One answer from the current conversation. Does not write history, the
 * message queue, or the running turn. Tools are left off.
 */
export async function streamSideQuestion(args: {
  question: string;
  chatHistory: ChatHistoryItem[];
  model: ModelConfig;
  llmApi: BaseLlmApi;
  abortSignal: AbortSignal;
  onAnswer?: (answer: string) => void;
  systemMessage?: string;
  turnTail?: string;
}): Promise<string> {
  const {
    question,
    chatHistory,
    model,
    llmApi,
    abortSignal,
    onAnswer,
    systemMessage: givenSystem,
    turnTail: givenTail,
  } = args;

  const history = chatHistory.filter((item) => item.message.role !== "system");
  const sent = sentHistory(history, false, model.model, givenSystem);
  let systemMessage = givenSystem;
  let turnTail = givenTail;
  if (systemMessage === undefined) {
    const use = currentModelUse();
    const mode =
      services.toolPermissions?.getState?.()?.currentMode ?? "normal";
    systemMessage = await services.systemMessage.getSystemMessage(mode, use);
    turnTail = givenTail ?? services.systemMessage.turnTail?.(use);
  }

  const built = buildChatRequestBody({
    model,
    chatHistory: sent.history,
    systemMessage,
    turnTail,
    userTurnBase: sent.userTurnBase,
  });
  const body = withoutTools(built);
  body.messages = [
    ...body.messages,
    {
      role: "user",
      content: `${SIDE_QUESTION_INSTRUCTION}\n\n${question}`,
    },
  ];

  // Same slot as the running CLI turn: a local server takes one chat-sized
  // request at a time. Waiting here does not mark the session busy.
  const releaseLocalSlot = await acquireLocalRequestSlot(
    model.apiBase,
    abortSignal,
  );
  try {
    const stream = await chatCompletionStreamWithBackoff(
      llmApi,
      body,
      abortSignal,
    );

    let answer = "";
    for await (const chunk of stream) {
      if (abortSignal.aborted) return answer;
      const piece = chunkText(chunk);
      if (piece) {
        answer += piece;
        onAnswer?.(answer);
      }
    }
    return answer.trim();
  } finally {
    releaseLocalSlot();
  }
}

/**
 * Answer a parsed `/btw` from the current conversation. Does not write
 * history. Empty `/btw` returns the prompt to type a question.
 */
export async function answerParsedSideQuestion(args: {
  parsed: SideQuestionParse;
  chatHistory: ChatHistoryItem[];
  model: ModelConfig;
  llmApi: BaseLlmApi;
  abortSignal: AbortSignal;
  onAnswer?: (answer: string) => void;
}): Promise<{ question: string; answer: string; error?: string }> {
  const { parsed, chatHistory, model, llmApi, abortSignal, onAnswer } = args;
  if (parsed.kind === "empty") {
    return { question: "", answer: "", error: EMPTY_SIDE_QUESTION };
  }
  if (parsed.kind !== "question") {
    return { question: "", answer: "", error: SIDE_QUESTION_UNAVAILABLE };
  }
  const answer = await streamSideQuestion({
    question: parsed.question,
    chatHistory,
    model,
    llmApi,
    abortSignal,
    onAnswer,
  });
  return { question: parsed.question, answer };
}

/**
 * Headless `/btw`: answer from the current conversation and return the text
 * to print. Undefined when the input is not a side question.
 */
export async function answerHeadlessSideQuestion(args: {
  userInput: string;
  model: ModelConfig;
  llmApi: BaseLlmApi;
}): Promise<string | undefined> {
  const parsed = parseSideQuestion(args.userInput);
  if (parsed.kind === "none") return undefined;
  const result = await answerParsedSideQuestion({
    parsed,
    chatHistory: services.chatHistory.getHistory(),
    model: args.model,
    llmApi: args.llmApi,
    abortSignal: new AbortController().signal,
  });
  return result.error ?? (result.answer || "No answer.");
}
