import { describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";

import { openUntitledDocument } from "./openUntitledDocument";

vi.mock("vscode", () => ({
  languages: {
    getLanguages: vi.fn(async () => ["plaintext", "python"]),
  },
  workspace: { openTextDocument: vi.fn(async () => "document") },
  window: { showTextDocument: vi.fn() },
}));

describe("openUntitledDocument", () => {
  it("opens an untitled document in the block's language", async () => {
    await openUntitledDocument("print(1)\n", "python");

    expect(vscode.workspace.openTextDocument).toHaveBeenLastCalledWith({
      content: "print(1)\n",
      language: "python",
    });
    expect(vscode.window.showTextDocument).toHaveBeenLastCalledWith(
      "document",
      { preview: false },
    );
  });

  it("opens a language the editor does not have as plain text", async () => {
    await openUntitledDocument("x", "cobol");

    expect(vscode.workspace.openTextDocument).toHaveBeenLastCalledWith({
      content: "x",
      language: "plaintext",
    });
  });
});
