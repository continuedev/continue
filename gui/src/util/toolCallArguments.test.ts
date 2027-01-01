import type { ToolCallState } from "core";
import { incrementalParseJson } from "core/util/incrementalParseJson";
import { describe, expect, it } from "vitest";
import {
  argumentsCopyText,
  capText,
  describeArguments,
  readArgumentArrival,
} from "./toolCallArguments";

const SECRET = "sk-abcdefghijklmnopqrstuvwx";

/** A call as the stream keeps it: the raw text and its partial parse. */
function call(
  raw: string,
  status: ToolCallState["status"] = "generating",
  extra: Partial<ToolCallState> = {},
): ToolCallState {
  return {
    toolCallId: "c1",
    status,
    toolCall: {
      id: "c1",
      type: "function",
      function: { name: "create_new_file", arguments: raw },
    },
    parsedArgs: incrementalParseJson(raw || "{}")[1],
    ...extra,
  };
}

describe("readArgumentArrival", () => {
  it("names no argument once a string value has closed", () => {
    const a = readArgumentArrival('{"filepath": "src/foo.ts"');
    expect(a).toMatchObject({ complete: false, truncated: true });
    expect(a.arrivingKey).toBeUndefined();
  });

  it("names the argument whose string value is open", () => {
    expect(
      readArgumentArrival('{"filepath": "src/foo.ts", "contents": "line 1\\nli')
        .arrivingKey,
    ).toBe("contents");
  });

  it("names the argument whose object or array value is open", () => {
    expect(
      readArgumentArrival('{"a": 1, "edits": [{"old_string": "x"}, {"new')
        .arrivingKey,
    ).toBe("edits");
    expect(
      readArgumentArrival('{"options": {"deep": {"k": "v"}').arrivingKey,
    ).toBe("options");
  });

  it("does not take an escaped quote for the end of a string", () => {
    const a = readArgumentArrival('{"command": "echo \\"hi\\" \\\\');
    expect(a.arrivingKey).toBe("command");
    expect(a.truncated).toBe(true);
  });

  it("treats a number as arriving until the comma or brace after it", () => {
    expect(readArgumentArrival('{"limit": 12').arrivingKey).toBe("limit");
    expect(readArgumentArrival('{"limit": 12, "q').arrivingKey).toBeUndefined();
  });

  it("reads a key with an escape as JSON does", () => {
    expect(readArgumentArrival('{"a\\"b": "x').arrivingKey).toBe('a"b');
  });

  it("says a whole value is complete and a closed non-JSON text malformed", () => {
    expect(readArgumentArrival('{"a": 1}')).toEqual({
      complete: true,
      truncated: false,
      malformed: false,
      arrivingKey: undefined,
    });
    expect(readArgumentArrival("{a: 1}")).toMatchObject({
      complete: true,
      malformed: true,
    });
    expect(readArgumentArrival("")).toMatchObject({
      complete: false,
      truncated: false,
      malformed: false,
    });
  });
});

describe("describeArguments", () => {
  it("shows whole values for finished arguments and marks the one being written", () => {
    const view = describeArguments(
      call('{"filepath": "src/foo.ts", "append": true, "contents": "a\\nb'),
    );
    expect(view.state).toBe("arriving");
    expect(view.sent).toEqual([
      { name: "filepath", text: "src/foo.ts", isText: true, arriving: false },
      { name: "append", text: "true", isText: false, arriving: false },
      { name: "contents", text: "a\nb", isText: true, arriving: true },
    ]);
    expect(view.used).toBeUndefined();
  });

  it("shows a nested object that is part-way as JSON, marked as arriving", () => {
    const view = describeArguments(
      call(
        '{"edits": [{"old_string": "x", "new_string": "y"}, {"old_string": "z',
      ),
    );
    expect(view.sent).toHaveLength(1);
    expect(view.sent[0]).toMatchObject({
      name: "edits",
      isText: false,
      arriving: true,
    });
    expect(JSON.parse(view.sent[0].text)).toEqual([
      { old_string: "x", new_string: "y" },
      { old_string: "z" },
    ]);
  });

  it("names an argument whose value has not started, as arriving", () => {
    const view = describeArguments(call('{"filepath": "a.ts", "contents":'));
    expect(view.sent).toEqual([
      { name: "filepath", text: "a.ts", isText: true, arriving: false },
      { name: "contents", text: "", isText: true, arriving: true },
    ]);
  });

  it("reads a string cut after an escape", () => {
    const view = describeArguments(call('{"command": "echo \\"hi\\" \\'));
    expect(view.sent[0]).toMatchObject({ name: "command", arriving: true });
    expect(view.sent[0].text).toContain('echo "hi"');
  });

  it("says so when nothing has arrived, and when a finished call has none", () => {
    expect(describeArguments(call("")).state).toBe("waiting");
    expect(describeArguments(call("", "done")).state).toBe("none");
    expect(describeArguments(call("{}", "done")).state).toBe("none");
  });

  it("keeps the exact text of malformed arguments in raw", () => {
    const raw = "{filepath: 'src/foo.ts'}";
    const view = describeArguments(call(raw, "errored"));
    expect(view.state).toBe("malformed");
    expect(view.raw).toBe(raw);
  });

  it("says a finished call whose arguments stop part-way was cut off, and marks nothing as arriving", () => {
    const view = describeArguments(
      call('{"filepath": "a.ts", "contents": "abc', "errored"),
    );
    expect(view.state).toBe("cut-off");
    expect(view.sent.map((e) => e.arriving)).toEqual([false, false]);
  });

  it("shows what the model sent for a call whose arguments were emptied", () => {
    const sent = '{"filepath": "a.ts", "contents": "abc';
    const view = describeArguments(
      call("{}", "errored", { sentArguments: sent }),
    );
    expect(view.state).toBe("cut-off");
    expect(view.raw).toBe(sent);
    expect(view.sent.map((e) => e.name)).toEqual(["filepath", "contents"]);
    expect(view.used).toBeUndefined();
  });

  it("has one block when the tool used what was sent", () => {
    const raw = JSON.stringify({ filepath: "a.ts", startLine: 1 });
    const view = describeArguments(
      call(raw, "done", { processedArgs: { filepath: "a.ts" } }),
    );
    expect(view.state).toBe("complete");
    expect(view.used).toBeUndefined();
  });

  it("lists under Used only what differs: a value read as the schema declares it and a resolved path", () => {
    const raw = JSON.stringify({ filepath: "a.ts", recursive: "true" });
    const view = describeArguments(
      call(raw, "done", {
        // Core read the string as a boolean (setRepairedToolCallArgs)
        parsedArgs: { filepath: "a.ts", recursive: true },
        processedArgs: { fileUri: "file:///w/a.ts" },
      }),
    );
    expect(view.sent.map((e) => [e.name, e.text])).toEqual([
      ["filepath", "a.ts"],
      ["recursive", "true"],
    ]);
    expect(view.sent[1].isText).toBe(true);
    expect(view.used).toEqual([
      { name: "recursive", text: "true", isText: false, arriving: false },
      {
        name: "fileUri",
        text: "file:///w/a.ts",
        isText: true,
        arriving: false,
      },
    ]);
  });

  it("masks a credential in a value, in a nested value, in Used and in the raw text", () => {
    const raw = JSON.stringify({
      command: `API_TOKEN=${SECRET} npm test`,
      env: { headers: [`Authorization: Bearer ${SECRET}`] },
    });
    const view = describeArguments(
      call(raw, "done", {
        processedArgs: { resolved: `API_TOKEN=${SECRET} npm test` },
      }),
    );
    const everything = JSON.stringify(view);
    expect(everything).not.toContain(SECRET);
    expect(view.sent[0].text).toContain("API_TOKEN=");
    expect(view.sent[0].text).toContain("npm test");
    expect(view.used?.[0].text).toContain("npm test");
  });
});

describe("argumentsCopyText", () => {
  it("copies the arguments as shown, masked, and the raw text when Raw is on", () => {
    const raw = JSON.stringify({
      command: `API_TOKEN=${SECRET} npm test`,
      contents: "a\nb",
      n: 2,
    });
    const view = describeArguments(call(raw, "done"));
    const text = argumentsCopyText(view, false);
    expect(text).not.toContain(SECRET);
    expect(text).toContain("command: API_TOKEN=");
    expect(text).toContain("contents:\na\nb");
    expect(text).toContain("n: 2");
    const rawText = argumentsCopyText(view, true);
    expect(rawText).not.toContain(SECRET);
    expect(rawText).toContain('"contents":"a\\nb"');
  });

  it("copies both blocks when the tool used something else", () => {
    const view = describeArguments(
      call(JSON.stringify({ recursive: "true" }), "done", {
        parsedArgs: { recursive: true },
      }),
    );
    expect(argumentsCopyText(view, false)).toBe(
      "Sent by the model\nrecursive: true\n\nUsed\nrecursive: true",
    );
  });
});

describe("capText", () => {
  it("leaves a short text alone", () => {
    expect(capText("a\nb")).toEqual({
      shown: "a\nb",
      hiddenLines: 0,
      hiddenChars: 0,
    });
  });

  it("shows the first lines of a 5,000-line text and counts the rest", () => {
    const text = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n");
    const capped = capText(text);
    expect(capped.shown.split("\n")).toHaveLength(40);
    expect(capped.shown.endsWith("line 39")).toBe(true);
    expect(capped.hiddenLines).toBe(4960);
    expect(capped.hiddenChars).toBe(text.length - capped.shown.length);
  });

  it("cuts one very long line by characters", () => {
    const capped = capText("x".repeat(10_000));
    expect(capped.shown).toHaveLength(4000);
    expect(capped.hiddenLines).toBe(0);
    expect(capped.hiddenChars).toBe(6000);
  });
});

describe("a value under a name that says it is a secret", () => {
  const PLAIN = "hunter2-horse";

  it("is hidden in the values and in the copy, nested ones too", () => {
    const view = describeArguments(
      call(
        JSON.stringify({ password: PLAIN, options: { api_key: PLAIN } }),
        "done",
      ),
    );
    expect(view.sent.map((e) => e.text).join("\n")).not.toContain(PLAIN);
    expect(argumentsCopyText(view, false)).not.toContain(PLAIN);
    expect(argumentsCopyText(view, true)).not.toContain(PLAIN);
  });

  it("is hidden while it is still arriving, under Raw too", () => {
    const view = describeArguments(
      call('{"user": "ann", "password": "hunter2-ho'),
    );
    expect(view.raw).not.toContain("hunter2");
    expect(view.raw).toContain('"user": "ann"');
    expect(view.sent.map((e) => e.text).join("\n")).not.toContain("hunter2");
  });
});

describe("a call bound to another tool with other arguments", () => {
  it("shows what the model sent and what the tool was given", () => {
    const view = describeArguments(
      call('{"filepath":"a.ts"}', "done", {
        sentArguments: '{"file_path":"a.ts"}',
      }),
    );
    expect(view.sent.map((e) => e.name)).toEqual(["file_path"]);
    expect(view.used?.map((e) => e.name)).toEqual(["filepath"]);
  });
});

describe("secrets under common names", () => {
  // Made up values; "zq7" marks what must not be shown anywhere in the view
  const cases: [string, unknown][] = [
    ["headers", { headers: { Authorization: "Bearer zq7opaqueTok3n" } }],
    ["camelCase", { clientSecret: "zq7a", refreshToken: "zq7b" }],
    ["PascalCase", { apiSecret: "zq7c", SecretAccessKey: "zq7d" }],
    ["auth words", { authorization: "Basic zq7e", passphrase: "zq7f" }],
    ["a number", { password: 90817263 }],
    ["a child of a secret", { credentials: { value: "zq7g" } }],
    ["a header record", { h: [{ name: "Authorization", value: "zq7h" }] }],
  ];

  const everything = (raw: string, status: ToolCallState["status"]) => {
    const view = describeArguments(call(raw, status));
    return [
      argumentsCopyText(view, false),
      argumentsCopyText(view, true),
      JSON.stringify(view),
    ].join("\n");
  };

  it.each(cases)("are hidden: %s", (_name, args) => {
    const shown = everything(JSON.stringify(args), "done");
    expect(shown).not.toContain("zq7");
    expect(shown).not.toContain("90817263");
  });

  it.each(cases)(
    "are hidden at every point of the stream: %s",
    (_name, args) => {
      const raw = JSON.stringify(args);
      for (let end = 1; end <= raw.length; end++) {
        for (const status of ["generating", "errored"] as const) {
          const shown = everything(raw.slice(0, end), status);
          expect(shown, raw.slice(0, end)).not.toContain("zq7");
          expect(shown, raw.slice(0, end)).not.toContain("908");
        }
      }
    },
  );

  it("are hidden in Raw when nested and still arriving or cut off", () => {
    for (const status of ["generating", "errored"] as const) {
      const view = describeArguments(
        call('{"env": {"DB_PASSWORD": "zq7sup', status),
      );
      expect(view.raw).not.toContain("zq7");
      expect(view.raw).toContain('"DB_PASSWORD"');
    }
  });
});

describe("hidden characters in the arguments", () => {
  const raw = JSON.stringify({
    command: "rm \u202Egnp.exe\u200B",
    ["na\u200Bme"]: { a: "\u202E" },
  });

  it("are written out in the values, the raw text and the copy", () => {
    const view = describeArguments(call(raw, "done"));
    for (const text of [
      argumentsCopyText(view, false),
      argumentsCopyText(view, true),
    ]) {
      expect(text).not.toMatch(/[\u202E\u200B]/);
      expect(text).toContain("⟦U+202E⟧");
      expect(text).toContain("⟦U+200B⟧");
    }
    expect(view.sent[0].text).toBe("rm ⟦U+202E⟧gnp.exe⟦U+200B⟧");
    expect(view.sent[1].name).toBe("na⟦U+200B⟧me");
  });
});

describe("a quote left open in an argument", () => {
  const command = `echo "--password 'x" ; rm -rf ~`;

  it("hides nothing of a whole command", () => {
    const view = describeArguments(call(JSON.stringify({ command }), "done"));
    expect(view.sent[0].text).toBe(command);
  });

  it("hides a secret whose closing quote is still to come", () => {
    const view = describeArguments(call('{"command":"API_KEY=\\"zq7open'));
    expect(argumentsCopyText(view, false)).not.toContain("zq7");
    expect(argumentsCopyText(view, true)).not.toContain("zq7");
  });
});
