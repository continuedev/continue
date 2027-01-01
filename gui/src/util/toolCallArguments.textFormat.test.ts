import type { ChatMessage, PromptLog, ToolCallState } from "core";
import { interceptSystemToolCalls } from "core/tools/systemMessageTools/interceptSystemToolCalls";
import { SystemMessageToolCodeblocksFramework } from "core/tools/systemMessageTools/toolCodeblocks";
import { describe, expect, it } from "vitest";
import { addToolCallDeltaToState } from "./toolCallState";
import { describeArguments } from "./toolCallArguments";

/**
 * A model with its tools in the system message writes a call as text. Core
 * reads that text as it streams and hands the IDE the same deltas a native
 * call gives, so the Arguments view shows what the parser has so far.
 */
async function callAfter(chunks: string[]): Promise<ToolCallState | undefined> {
  async function* stream(): AsyncGenerator<
    ChatMessage[],
    PromptLog | undefined
  > {
    for (const content of chunks) yield [{ role: "assistant", content }];
    // The stream has not ended: more of the call is to come
    await new Promise<never>(() => {});
    return undefined;
  }
  const out = interceptSystemToolCalls(
    stream(),
    new AbortController(),
    new SystemMessageToolCodeblocksFramework(),
  );
  let state: ToolCallState | undefined;
  for (;;) {
    const next = await Promise.race([
      out.next(),
      new Promise<"waiting">((resolve) => setTimeout(resolve, 50, "waiting")),
    ]);
    if (next === "waiting" || next.done) return state;
    for (const message of next.value) {
      if (message.role !== "assistant") continue;
      for (const delta of message.toolCalls ?? []) {
        state = addToolCallDeltaToState(delta, state);
      }
    }
  }
}

describe("the Arguments view of a call written as text", () => {
  it("shows the finished argument whole and the one being written as arriving", async () => {
    const state = await callAfter([
      "```tool\n",
      "TOOL_NAME: create_new_file\n",
      "BEGIN_ARG: filepath\n",
      "src/foo.ts\n",
      "END_ARG\n",
      "BEGIN_ARG: contents\n",
      "line one\n",
    ]);
    expect(state?.status).toBe("generating");
    expect(state?.toolCall.function.name).toBe("create_new_file");
    const view = describeArguments(state!);
    expect(view.state).toBe("arriving");
    const byName = Object.fromEntries(view.sent.map((e) => [e.name, e]));
    expect(byName.filepath).toMatchObject({
      text: "src/foo.ts",
      arriving: false,
    });
    // Core's parser hands over an argument's value when its END_ARG arrives:
    // until then the view names the argument and marks it as arriving
    expect(byName.contents).toMatchObject({ text: "", arriving: true });
    // Raw is the argument text the parser has built from the reply so far
    expect(view.raw).toBe('{"filepath":"src/foo.ts","contents":');
  });
});
