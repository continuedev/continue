import {
  ChatHistoryItem,
  ChatMessage,
  ILLM,
  LLMFullCompletionOptions,
  MessagePart,
} from "..";
import { DEFAULT_CONTEXT_LENGTH } from "../llm/constants";
import { contextClassFor, contextLimits } from "../llm/contextThresholds";
import { countTokens } from "../llm/countTokens";
import { firstRequestToQuote, withQuotedFirstRequest } from "./compactionPlan";
import {
  summariseSpan,
  type SummariseSpanResult,
  type SummaryRequest,
} from "./compactionSummarizer";
import { HistoryManager } from "./history";
import {
  CHECKPOINT_TOOL_NAMES,
  checkpointIndex,
  withCheckpointIndex,
} from "./historyCheckpoint";
import { normalizeToMessageParts, stripImages } from "./messageContent";
import { withOverflowRetry } from "./overflowRetry";

export interface CompactionParams {
  sessionId: string;
  index: number;
  historyManager: HistoryManager;
  currentModel: ILLM;
  /**
   * The conversation as the chat last sent it: the compiled messages, system
   * message first, and the completion options (tools, cache settings). Only
   * its head is used: the summary request starts with the same system
   * message and tools, the checkpoint a prompt cache already holds, and
   * carries the deduplicated span after it instead of the conversation
   * (compactionSummarizer.ts). Left out, the summary request has no system
   * message and no tools.
   */
  conversationPrefix?: {
    messages: ChatMessage[];
    options: LLMFullCompletionOptions;
  };
  /** Cancels the summary request (a background summary, on activity). */
  signal?: AbortSignal;
}

export interface ApplyCompactionParams extends CompactionParams {
  /**
   * A summary made earlier for exactly this span (planned compaction, C105):
   * saved as it is, with no summary request.
   */
  summary?: string;
}

/**
 * Compacts conversation history up to a specified index by generating a summary.
 * This helper function extracts the compaction logic from the main core handler.
 * With `summary`, that summary is saved and no request is sent.
 *
 * @param params - Object containing sessionId, index, historyManager, and currentModel
 * @returns Promise<void> - Updates the session with the conversation summary
 */
export async function compactConversation(
  params: ApplyCompactionParams,
): Promise<void> {
  const { sessionId, index, historyManager } = params;
  const made = params.summary ?? (await summarizeConversation(params));
  const session = historyManager.load(sessionId);
  if (!session.history[index]) {
    throw new Error(`No message ${index} in this session to compact at`);
  }
  // A short first request is quoted word for word, as planned compaction
  // does (compactionPlan.ts). A summary made earlier was quoted then.
  const written =
    params.summary ??
    withQuotedFirstRequest(
      made,
      firstRequestToQuote(session.history, index + 1, (text) =>
        countTokens(text, params.currentModel.model),
      ),
    );
  // After the summary, the results it replaced that recall still returns
  const summary = withCheckpointIndex(
    written,
    checkpointIndex(session.history, index, CHECKPOINT_TOOL_NAMES),
  );

  // Update the target message with the conversation summary. Every message
  // stays in the session: the summary only changes what is sent.
  const updatedHistory = [...session.history];
  updatedHistory[index] = {
    ...updatedHistory[index],
    conversationSummary: summary,
    // Reasoning minted before this point saw the summarised turns (C104)
    conversationSummaryHistoryLength: session.history.length,
  };

  // Update the session with the new history. The saved prompt cache record
  // described the old, longer conversation; the next request builds a new one.
  const updatedSession = {
    ...session,
    history: updatedHistory,
    promptCache: undefined,
    // The last request counted the conversation before this summary.
    usage: session.usage
      ? { ...session.usage, lastRequest: undefined }
      : session.usage,
  };

  historyManager.save(updatedSession);
}

/** Share of the prune threshold one summary request may use: counting error. */
const REQUEST_MARGIN = 0.9;

/**
 * The span a summary of the history up to and including `index` replaces:
 * the newest summary before it (the checkpoint it continues from) and the
 * messages after that, as the model sees them: attachments before the user's
 * text, every tool result after its call, a cancelled call answered as such.
 * Old turns removed with "Choose what to keep" are left out, as the chat
 * leaves them out; reasoning is not summarised.
 */
export function summarySpan(
  history: readonly ChatHistoryItem[],
  index: number,
): { previousSummary?: string; messages: ChatMessage[]; notes: string[] } {
  const upTo = history.slice(0, index + 1);
  // A summary already on the target is being replaced: start before it
  let start = 0;
  let previousSummary: string | undefined;
  for (let i = upTo.length - 2; i >= 0; i--) {
    const summary = upTo[i].conversationSummary;
    if (summary) {
      previousSummary = summary;
      start = i + 1;
      break;
    }
  }
  const span = upTo.slice(start);
  const answered = new Set(
    span.flatMap((item) =>
      item.message.role === "tool" ? [item.message.toolCallId] : [],
    ),
  );
  const messages: ChatMessage[] = [];
  let removed = 0;
  let reasoning = 0;
  for (const item of span) {
    if (item.removedByUser?.turn) {
      removed++;
      continue;
    }
    const message = item.message;
    if (message.role === "thinking") {
      reasoning++;
      continue;
    }
    if (message.role === "system") continue;
    if (message.role === "user" && item.contextItems?.length) {
      const attached: MessagePart[] = item.contextItems
        .filter((c) => c.content.trim())
        .map((c) => ({ type: "text", text: `${c.content}\n` }));
      messages.push({
        ...message,
        content: [...attached, ...normalizeToMessageParts(message)],
      });
      continue;
    }
    messages.push(message);
    if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) {
        if (call.id && !answered.has(call.id)) {
          // The output on the call's state, when no tool message carries it
          const output = item.toolCallStates
            ?.find((s) => s.toolCallId === call.id)
            ?.output?.map((o) => o.content)
            .join("\n");
          messages.push({
            role: "tool",
            content: output || "Tool cancelled",
            toolCallId: call.id,
          });
        }
      }
    }
  }
  const notes: string[] = [];
  if (removed) {
    notes.push(
      `${removed} messages removed with Choose what to keep were not summarised`,
    );
  }
  if (reasoning) {
    notes.push(`${reasoning} reasoning blocks were not summarised`);
  }
  return { previousSummary, messages, notes };
}

/**
 * The model's answer only: reasoning chunks are left out, so they never
 * become part of the summary (they did, through `chat`, which joins every
 * streamed message). Falls back to `chat` for a model without `streamChat`.
 */
async function answerText(
  model: ILLM,
  messages: ChatMessage[],
  signal: AbortSignal,
  options: LLMFullCompletionOptions,
): Promise<string> {
  if (typeof model.streamChat !== "function") {
    const reply = await model.chat(messages, signal, options);
    return stripImages(reply.content);
  }
  let text = "";
  for await (const chunk of model.streamChat(messages, signal, options)) {
    if (chunk.role === "assistant") text += stripImages(chunk.content);
  }
  return text;
}

/**
 * The summary of the session's history up to and including `index`, without
 * saving anything: what "Compact" stores, and what a background summary
 * (planned compaction) prepares ahead of time.
 */
export async function summarizeConversation(
  params: CompactionParams,
): Promise<string> {
  return (await summarizeConversationWithRecord(params)).summary;
}

/** As summarizeConversation, with what compaction did (the record). */
export async function summarizeConversationWithRecord({
  sessionId,
  index,
  historyManager,
  currentModel,
  conversationPrefix,
  signal = new AbortController().signal,
}: CompactionParams): Promise<SummariseSpanResult> {
  const session = historyManager.load(sessionId);
  if (!session.history[index]) {
    throw new Error(`No message ${index} in this session to summarise`);
  }
  const span = summarySpan(session.history, index);

  // The checkpoint: the chat's own system message and tools, so the start of
  // the request is what the provider's cache already holds
  const system = conversationPrefix?.messages[0];
  const head: ChatMessage[] = system?.role === "system" ? [system] : [];
  const headOptions = conversationPrefix?.options ?? {};
  const modelName = currentModel.model;
  const count = (text: string) => countTokens(text, modelName);
  const headTokens =
    head.reduce((n, m) => n + count(stripImages(m.content)), 0) +
    (headOptions.tools ? count(JSON.stringify(headOptions.tools)) : 0);
  // Plan against the same window the GUI uses: an accepted capacity cap
  // lowers it, and a summary sized for the configured window can be refused
  // by a server that already ran out of room.
  const window =
    currentModel.planningContextLength ||
    currentModel.contextLength ||
    DEFAULT_CONTEXT_LENGTH;
  const limits = contextLimits(
    window,
    undefined,
    contextClassFor(currentModel.apiBase),
  );
  // Below the prune threshold, so no block of the summary request is dropped
  const requestTokens = Math.max(
    1_024,
    Math.floor(limits.forceAt * REQUEST_MARGIN) - headTokens,
  );

  // Our estimate of the request last sent, for what a refusal teaches
  let lastRequestEstimate: number | undefined;
  const complete = async (request: SummaryRequest) => {
    const own = { maxTokens: request.maxTokens, reasoning: false };
    const prompt: ChatMessage = { role: "user", content: request.prompt };
    lastRequestEstimate = headTokens + count(request.prompt);
    const text = await answerText(currentModel, [...head, prompt], signal, {
      ...headOptions,
      ...own,
    });
    // A reply with no text (a tool call): ask again without the tools
    if (text.trim() || (!head.length && !headOptions.tools)) return text;
    return answerText(currentModel, [prompt], signal, own);
  };

  // The provider's own count is the truth: a summary request it refuses as
  // too long ("prompt is too long: 1000003 tokens > 1000000 maximum", from a
  // window set larger than the model's, or an estimate that ran low) is built
  // again to a smaller budget, so a compaction does not fail on a count.
  return withOverflowRetry(
    requestTokens,
    (budget) =>
      summariseSpan({
        previousSummary: span.previousSummary,
        messages: span.messages,
        requestTokens: budget,
        countTokens: count,
        complete,
        notes: span.notes,
        taskPlan: session.taskPlan,
      }),
    {
      headTokens,
      model: modelName,
      lastRequestEstimate: () => lastRequestEstimate,
      signal,
    },
  );
}
