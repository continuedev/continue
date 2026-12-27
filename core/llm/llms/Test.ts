// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ChatMessage, CompletionOptions } from "../../index.js";
import { BaseLLM } from "../index.js";

const HARDCODED_CHAT_RESPONSE = "THIS IS A HARDCODED RESPONSE";
const NEXT_EDIT_COMPLETION = "<|editable_region_start|>\nHELLO\n";

class TestLLM extends BaseLLM {
  static providerName = "test";

  private findResponse(prompt: string) {
    // Matches TEST_USER_MESSAGE_ followed by digits, preceded and followed by non-digit characters
    const matches = Array.from(
      prompt.matchAll(/[^0-9]*TEST_USER_MESSAGE_(\d+)[^0-9]*/g),
    );
    if (matches.length > 0) {
      const lastMatch = matches[matches.length - 1];
      const number = lastMatch[1];
      return `TEST_LLM_RESPONSE_${number}`;
    }
    return undefined;
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- AsyncGenerator 契約のため async を維持、await は意味を持たない
  protected async *_streamComplete(
    prompt: string,
    _signal: AbortSignal,
    _options: CompletionOptions,
  ): AsyncGenerator<string> {
    if (
      prompt === "NEXT_EDIT" ||
      prompt ===
        "<|im_start|>user\nNEXT_EDIT<|im_end|>\n<|im_start|>assistant\n"
    ) {
      yield NEXT_EDIT_COMPLETION;
    } else {
      yield this.findResponse(prompt) || `PROMPT: ${prompt}`;
    }
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- AsyncGenerator 契約のため async を維持、await は意味を持たない
  protected async *_streamChat(
    _messages: ChatMessage[],
    _signal: AbortSignal,
    _options: CompletionOptions,
  ): AsyncGenerator<ChatMessage> {
    for (const char of HARDCODED_CHAT_RESPONSE) {
      yield {
        role: "assistant",
        content: char,
      };
    }
  }
}

export default TestLLM;
