import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * What the JetBrains plugin puts in `updateApplyState`. The GUI takes the
 * `fileContent` of a closed update for the file as written, and makes "Copy
 * as patch" from it, so it must be the document's text and nothing else.
 * This reads the Kotlin source: it does not compile or run it.
 */

const source = (file: string) =>
  fs.readFileSync(
    path.join(
      __dirname,
      "../../extensions/intellij/src/main/kotlin/com/github/continuedev/continueintellijextension",
      file,
    ),
    "utf8",
  );

describe("JetBrains updateApplyState", () => {
  it("sends the document's text when a diff closes, and no placeholder", () => {
    const handler = source("editor/DiffStreamHandler.kt");
    expect(handler).not.toMatch(/fileContent\s*=\s*"/);
    expect(handler).toMatch(
      /fileContent = if \(status == ApplyStateStatus\.CLOSED\) editor\.document\./,
    );
  });

  it("does not send the model's sketch as the file of a closed edit", () => {
    const handler = source("continue/ApplyToFileHandler.kt");
    expect(handler).not.toMatch(/fileContent = params\.text,/);
  });

  it("says when the edit creates the file", () => {
    const handler = source("continue/ApplyToFileHandler.kt");
    expect(handler).toMatch(/createsFile = /);
    expect(source("types.kt")).toMatch(/val createsFile: Boolean\? = null/);
  });

  it("says which closes leave the file written", () => {
    expect(source("types.kt")).toMatch(/val fileWritten: Boolean\? = null/);
    const diff = source("editor/DiffStreamHandler.kt");
    expect(diff).not.toMatch(/setClosed\(\)/);
    expect(diff).toMatch(/undoChanges\(\)[^}]*setClosed\(written = false\)/);
    expect(source("continue/ApplyToFileHandler.kt")).not.toMatch(
      /notifyStreamClosed\(\)/,
    );
  });
});
