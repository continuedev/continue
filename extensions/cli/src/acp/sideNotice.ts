import type { ModelConfig } from "@continuedev/config-yaml";
import type { BaseLlmApi } from "@continuedev/openai-adapters";
import type { ChatHistoryItem } from "core/index.js";

import {
  answerParsedSideQuestion,
  parseSideQuestion,
  type SideQuestionParse,
} from "../sideQuestion.js";
import type { StreamCallbacks } from "../stream/streamChatResponse.types.js";

/**
 * A `/btw` answer for the editor. ACP v1 has a `notice` update: a live event
 * the client may dismiss, and not session history. The client must advertise
 * `session.notices` before the agent may send it.
 *
 * StreamCallbacks can send content (`onContent` → `agent_message_chunk`),
 * thought (`onReasoning` → `agent_thought_chunk`) and status
 * (`onStatusMessage`). This agent maps content only. Thought is the model's
 * reasoning, and a side question is not that. Status is a short request
 * notice, and this agent does not map it. Neither is a dismissable side
 * notice of the kind the TUI `SideQuestionNotice` and the GUI `sideQuestion`
 * show above the input.
 */
export interface AcpSideNotice {
  title: string;
  description: string;
  severity: "info" | "error";
}

/** Callbacks of one ACP prompt, including the `/btw` notice channel. */
export type AcpTurnCallbacks = StreamCallbacks & {
  onSideNotice?: (notice: AcpSideNotice) => void;
};

/**
 * Whether the client advertised `clientCapabilities.session.notices`.
 * Omitting `session` or `notices`, or setting either to `null`, means no.
 */
export function clientAdvertisesNotices(caps: unknown): boolean {
  if (!caps || typeof caps !== "object") return false;
  const session = (caps as { session?: unknown }).session;
  if (!session || typeof session !== "object") return false;
  const notices = (session as { notices?: unknown }).notices;
  return notices !== null && typeof notices === "object";
}

/** Title and body of a `/btw` notice, matching the TUI and GUI heading. */
export function sideNoticeFromAnswer(args: {
  question: string;
  answer?: string;
  error?: string;
}): AcpSideNotice {
  const title = args.question ? `/btw ${args.question}` : "/btw";
  if (args.error) {
    return { title, description: args.error, severity: "error" };
  }
  return {
    title,
    description: args.answer || "No answer.",
    severity: "info",
  };
}

/**
 * Marked text for a client that did not advertise notices. ACP v1 then has
 * no dismissable notice channel, so the answer is sent as a chunk the editor
 * can tell apart from an unmarked assistant turn. This agent still does not
 * write `/btw` to history.
 */
export function formatMarkedSideNotice(notice: AcpSideNotice): string {
  return `${notice.title}\n${notice.description}`;
}

/**
 * The `session/update` payload for a `/btw` answer. With `session.notices`,
 * a `notice`. Without it, a marked `agent_message_chunk` (see
 * `formatMarkedSideNotice`).
 */
export function sideNoticeUpdate(
  notice: AcpSideNotice,
  clientNotices: boolean,
): Record<string, unknown> {
  if (clientNotices) {
    return {
      sessionUpdate: "notice",
      severity: notice.severity,
      title: notice.title,
      description: notice.description,
    };
  }
  return {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: formatMarkedSideNotice(notice) },
  };
}

function questionOf(parsed: SideQuestionParse): string {
  return parsed.kind === "question" ? parsed.question : "";
}

/**
 * Answer `/btw` for an ACP prompt. Does not write history, the queue, or a
 * conversation turn. Empty `/btw` still asks for a question. Errors stay on
 * the notice. Returns false when `text` is not a side question.
 */
export async function runAcpSideQuestion(args: {
  text: string;
  chatHistory: ChatHistoryItem[];
  model: ModelConfig;
  llmApi: BaseLlmApi;
  abortSignal: AbortSignal;
  show: (notice: AcpSideNotice) => void;
}): Promise<boolean> {
  const parsed = parseSideQuestion(args.text);
  if (parsed.kind === "none") return false;
  try {
    const result = await answerParsedSideQuestion({
      parsed,
      chatHistory: args.chatHistory,
      model: args.model,
      llmApi: args.llmApi,
      abortSignal: args.abortSignal,
    });
    args.show(
      sideNoticeFromAnswer({
        question: result.question || questionOf(parsed),
        answer: result.answer,
        error: result.error,
      }),
    );
  } catch (error) {
    args.show(
      sideNoticeFromAnswer({
        question: questionOf(parsed),
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
  return true;
}
