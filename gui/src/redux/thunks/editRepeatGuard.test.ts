import { ChatHistoryItem, ToolCallState } from "core";
import { singleFindAndReplaceTool } from "core/tools/definitions/singleFindAndReplace";
import { ContinueErrorReason } from "core/util/errors";
import { describe, expect, it } from "vitest";
import { IIdeMessenger } from "../../context/IdeMessenger";
import { AppThunkDispatch } from "../store";
import { toolStepsOf } from "../util/toolSteps";
import {
  preprocessToolCalls,
  refuseTruncatedToolCalls,
} from "./preprocessToolCallArgs";

/**
 * The IDE's edit tools run in the GUI, outside core's repeat guard: an edit
 * identical to the one that just failed is answered here, from the history.
 */

const ARGS = { filepath: "src/a.ts", old_string: "a = 1", new_string: "a = 2" };
const NOT_FOUND =
  'old_string was not found in the file. Its first line: "a = 1"';

function state(
  id: string,
  over: Partial<ToolCallState> = {},
  name = "single_find_and_replace",
): ToolCallState {
  return {
    toolCallId: id,
    toolCall: {
      id,
      type: "function",
      function: { name, arguments: JSON.stringify(ARGS) },
    },
    status: "generated",
    parsedArgs: ARGS,
    tool: singleFindAndReplaceTool,
    ...over,
  };
}

function assistant(...calls: ToolCallState[]): ChatHistoryItem {
  return {
    message: { role: "assistant", content: "", toolCalls: [] },
    contextItems: [],
    toolCallStates: calls,
  } as unknown as ChatHistoryItem;
}
const user = {
  message: { role: "user", content: "go on" },
  contextItems: [],
} as unknown as ChatHistoryItem;

/** A failed call as the history holds it, with the result the model read. */
function failed(
  id: string,
  content: string,
  over: Partial<ToolCallState> = {},
) {
  return state(id, {
    status: "errored",
    output: [{ name: "Invalid Tool Call", description: "", content }],
    ...over,
  });
}

async function preprocess(
  history: ChatHistoryItem[],
  content: Record<string, unknown>,
) {
  const actions: { type: string; payload: any }[] = [];
  const dispatch = ((action: { type: string; payload: any }) => {
    actions.push(action);
    return action;
  }) as unknown as AppThunkDispatch;
  const ideMessenger = {
    request: async () => ({ status: "success", content }),
  } as unknown as IIdeMessenger;
  await preprocessToolCalls(
    dispatch,
    ideMessenger,
    [state("now")],
    false,
    toolStepsOf(history),
  );
  const outputs = actions
    .filter((a) => a.type.endsWith("updateToolCallOutput"))
    .map((a) => a.payload.contextItems[0].content as string);
  const ran = actions.some((a) => a.type.endsWith("setProcessedToolCallArgs"));
  return { outputs, ran };
}

const notFound = {
  errorReason: ContinueErrorReason.FindAndReplaceOldStringNotFound,
  errorMessage: NOT_FOUND,
};
const FIRST =
  "single_find_and_replace did not change src/a.ts: the old text was not found in the file.";

describe("an edit identical to the one that just failed", () => {
  it("the first failure is the plain result", async () => {
    const { outputs } = await preprocess([], notFound);
    expect(outputs[0]).toMatch(new RegExp(`^${FIRST.replace(/\./g, "\\.")}`));
    expect(outputs[0]).not.toContain("identical");
  });

  it("the 2nd says it already failed, quotes how, and does not coach a rewrite", async () => {
    const history = [assistant(failed("t1", `${FIRST}\nmore`))];
    const { outputs } = await preprocess(history, notFound);
    expect(outputs[0]).toContain(
      `this call is identical to the one just before it, which failed: "${FIRST}".`,
    );
    expect(outputs[0]).toContain("so this call fails the same way");
    expect(outputs[0]).toContain("Do not send this call again");
    expect(outputs[0]).not.toContain("Read the part of src/a.ts you mean");
  });

  it("the 3rd says to stop and tell the person", async () => {
    const history = [
      assistant(failed("t1", `${FIRST}\nmore`)),
      assistant(
        failed(
          "t2",
          "single_find_and_replace did not change src/a.ts: this call is identical",
        ),
      ),
    ];
    const { outputs } = await preprocess(history, notFound);
    expect(outputs[0]).toContain(
      "this is the 3rd identical single_find_and_replace call in a row",
    );
    expect(outputs[0]).toContain("Stop sending this edit.");
    expect(outputs[0]).toContain("Do not send this call again");
  });

  it("a read in between does not reset it; a command or the person does", async () => {
    const read = state("r", {
      status: "done",
      toolCall: {
        id: "r",
        type: "function",
        function: { name: "read_file", arguments: "{}" },
      },
      parsedArgs: { filepath: "src/a.ts" },
      tool: { ...singleFindAndReplaceTool, readonly: true },
    });
    const command = state("c", {
      status: "done",
      toolCall: {
        id: "c",
        type: "function",
        function: { name: "run_terminal_command", arguments: "{}" },
      },
      parsedArgs: { command: "npm run fix" },
      tool: { ...singleFindAndReplaceTool, readonly: false },
    });
    const prior = assistant(failed("t1", `${FIRST}\nmore`));
    expect(
      (await preprocess([prior, assistant(read)], notFound)).outputs[0],
    ).toContain("identical");
    expect(
      (await preprocess([prior, assistant(command)], notFound)).outputs[0],
    ).not.toContain("identical");
    expect(
      (await preprocess([prior, user], notFound)).outputs[0],
    ).not.toContain("identical");
  });

  it("a different failure this time is news, not a repeat", async () => {
    const history = [assistant(failed("t1", `${FIRST}\nmore`))];
    const { outputs } = await preprocess(history, {
      errorReason: ContinueErrorReason.FindAndReplaceMultipleOccurrences,
      errorMessage: "appears 2 times",
    });
    expect(outputs[0]).toContain("the old text was found more than once");
    expect(outputs[0]).not.toContain("identical");
  });

  it("an edit that passes the check now is run", async () => {
    const history = [assistant(failed("t1", `${FIRST}\nmore`))];
    const { outputs, ran } = await preprocess(history, {
      preprocessedArgs: { ...ARGS, editingFileContents: "a = 1\n" },
    });
    expect(outputs).toEqual([]);
    expect(ran).toBe(true);
  });

  it("after an apply failure, the identical call is not run on the same file", async () => {
    const applyFailed =
      "single_find_and_replace did not change src/a.ts: the apply step failed. No editor could be opened for the file. Nothing was written.\nThis does not depend on the edit's text";
    const prior = failed("t1", applyFailed, {
      processedArgs: { editingFileContents: "a = 1\n" },
    });
    const same = await preprocess([assistant(prior)], {
      preprocessedArgs: { ...ARGS, editingFileContents: "a = 1\n" },
    });
    expect(same.ran).toBe(false);
    expect(same.outputs[0]).toContain("this call is identical");
    expect(same.outputs[0]).toContain("Do not send this call again");
    expect(same.outputs[0]).not.toContain(
      "create_new_file and overwrite set to true",
    );
    // The file changed since: the call meets other text, and runs
    const changed = await preprocess([assistant(prior)], {
      preprocessedArgs: { ...ARGS, editingFileContents: "a = 1\nb = 2\n" },
    });
    expect(changed.ran).toBe(true);
  });
});

describe("calls whose arguments keep arriving incomplete", () => {
  const PARTIAL = '{"filepath": "a.ts", "old_string": "a';
  function run(history: ChatHistoryItem[]) {
    const actions: { type: string; payload: any }[] = [];
    const dispatch = ((action: { type: string; payload: any }) => {
      actions.push(action);
      return action;
    }) as unknown as AppThunkDispatch;
    const now = state("now");
    now.toolCall.function.arguments = PARTIAL;
    refuseTruncatedToolCalls(
      dispatch,
      [now],
      128000,
      "tool_use",
      toolStepsOf(history),
    );
    return actions
      .filter((a) => a.type.endsWith("updateToolCallOutput"))
      .map((a) => a.payload.contextItems[0].content as string)[0];
  }
  const incomplete = (id: string) =>
    failed(
      id,
      "Your single_find_and_replace call's arguments arrived incomplete, so it was not run",
    );

  it("the 1st says how to build it differently, the 2nd changes its shape, the 3rd stops", () => {
    expect(run([])).toContain("Build the call differently");
    expect(run([assistant(incomplete("i1"))])).toContain(
      "This is the 2nd single_find_and_replace call in a row to arrive incomplete",
    );
    expect(
      run([assistant(incomplete("i1")), assistant(incomplete("i2"))]),
    ).toContain("Stop calling single_find_and_replace");
  });
});
