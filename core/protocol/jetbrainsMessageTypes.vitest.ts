import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  CORE_TO_WEBVIEW_PASS_THROUGH,
  WEBVIEW_TO_CORE_PASS_THROUGH,
} from "./passThrough";

/**
 * PAR13 (and QA16, the same comparison): the lists in `MessageTypes.kt`
 * against the TypeScript protocol files.
 *
 * This reports first. Each difference that exists today is named below, so a
 * new one (a type added on one side only) fails here, and so does fixing one
 * without removing it from the list. JetBrains is not shipped; if the owner
 * keeps it, the expected lists become empty and the test a plain gate.
 */

const kotlinFile = path.join(
  __dirname,
  "../../extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension/constants/MessageTypes.kt",
);

/** The strings of `val <name> = listOf(...)`, comments dropped. */
function kotlinList(source: string, name: string): string[] {
  const start = source.indexOf(`val ${name} = listOf(`);
  if (start < 0) {
    throw new Error(`MessageTypes.kt has no list named ${name}`);
  }
  const end = source.indexOf("\n        )", start);
  const body = source
    .slice(start, end)
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");
  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

/** The top-level keys of `export type <name> = { ... };`. */
function typeKeys(source: string, name: string): string[] {
  const start = source.indexOf(`export type ${name} = {`);
  if (start < 0) {
    throw new Error(`ide.ts has no type named ${name}`);
  }
  const end = source.indexOf("\n};", start);
  return [...source.slice(start, end).matchAll(/^ {2}"?([\w/]+)"?\s*:/gm)].map(
    (m) => m[1],
  );
}

const difference = (a: string[], b: string[]) =>
  [...new Set(a.filter((x) => !b.includes(x)))].sort();

const kotlin = fs.readFileSync(kotlinFile, "utf8");
const ideSource = fs.readFileSync(path.join(__dirname, "ide.ts"), "utf8");

describe("MessageTypes.kt against the TypeScript protocol", () => {
  it("PASS_THROUGH_TO_CORE: entries only in TypeScript, and only in Kotlin", () => {
    const kt = kotlinList(kotlin, "PASS_THROUGH_TO_CORE");
    expect({
      missingInKotlin: difference(WEBVIEW_TO_CORE_PASS_THROUGH, kt),
      staleInKotlin: difference(kt, WEBVIEW_TO_CORE_PASS_THROUGH),
    }).toEqual({
      missingInKotlin: [],
      staleInKotlin: [
        "controlPlane/getCreditStatus",
        "controlPlane/getEnvironment",
        "controlPlane/openUrl",
        "didChangeSelectedOrg",
        "getDiffLines",
        "history/loadRemote",
        "index/forceReIndexFiles",
      ],
    });
  });

  it("PASS_THROUGH_TO_WEBVIEW matches CORE_TO_WEBVIEW_PASS_THROUGH", () => {
    const kt = kotlinList(kotlin, "PASS_THROUGH_TO_WEBVIEW");
    expect(difference(CORE_TO_WEBVIEW_PASS_THROUGH, kt)).toEqual([]);
    expect(difference(kt, CORE_TO_WEBVIEW_PASS_THROUGH)).toEqual([]);
  });

  it("IDE_MESSAGE_TYPES: IDE requests nothing answers, and entries not in ide.ts", () => {
    const kt = kotlinList(kotlin, "IDE_MESSAGE_TYPES");
    const ts = typeKeys(ideSource, "ToIdeFromWebviewOrCoreProtocol");
    expect(ts.length).toBeGreaterThan(40);
    expect({
      unanswered: difference(ts, kt),
      notInIdeProtocol: difference(kt, ts),
    }).toEqual({
      // Requests in ide.ts that the Kotlin list does not route to the IDE
      unanswered: [
        "closeSidebar",
        "getAvailableThreads",
        "getDebugLocals",
        "getDocumentSymbols",
        "getReferences",
        "getSignatureHelp",
        "getTopLevelCallStackSources",
        "getWorkspaceSymbols",
        "gotoDefinition",
        "gotoTypeDefinition",
        "isTelemetryEnabled",
        "removeFile",
        "reportError",
        "waitForProblems",
      ],
      // Kotlin entries that are not in ToIdeFromWebviewOrCoreProtocol: the
      // webview-only requests of ideWebview.ts and core's own `subprocess`
      notInIdeProtocol: [
        "applyToFile",
        "copyText",
        "insertAtCursor",
        "jetbrains/getColors",
        "jetbrains/isOSREnabled",
        "jetbrains/onLoad",
        "openUntitledDocument",
        "showDiff",
        "showTutorial",
        "subprocess",
        "toggleDevTools",
      ],
    });
  });

  it("the parsers read the lists they are meant to", () => {
    const toCore = kotlinList(kotlin, "PASS_THROUGH_TO_CORE");
    expect(toCore).toContain("tools/call");
    expect(toCore.some((s) => s.includes(" "))).toBe(false);
    expect(typeKeys(ideSource, "ToIdeFromWebviewOrCoreProtocol")).toContain(
      "getCurrentFile",
    );
  });
});
