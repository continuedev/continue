import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import { renderWithProviders } from "../../../util/test/render";
import { CreateFile } from "./CreateFile";
import { EditFile } from "./EditFile";

async function renderCard(ui: React.ReactElement, fileExists: boolean) {
  const ideMessenger = new MockIdeMessenger();
  ideMessenger.responses.fileExists = fileExists;
  const post = vi.spyOn(ideMessenger, "post");
  const view = await renderWithProviders(ui, {
    mockIdeMessenger: ideMessenger,
  });
  return { ...view, post };
}

describe("file cards that hold a shell script", () => {
  it("does not offer Run on create_new_file of a .sh file", async () => {
    const { post } = await renderCard(
      <CreateFile
        relativeFilepath="scripts/deploy.sh"
        fileContents={"#!/bin/sh\nnpm test\n"}
        historyIndex={0}
      />,
      false,
    );

    await waitFor(() => {
      expect(screen.getByTestId("codeblock-toolbar-create")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    expect(screen.queryByTestId("codeblock-toolbar-apply")).toBeNull();
    expect(post).not.toHaveBeenCalledWith("runCommand", expect.anything());
    expect(post).not.toHaveBeenCalledWith("applyToFile", expect.anything());
  });

  it("does not offer Run on create_new_file of a .ps1 file", async () => {
    await renderCard(
      <CreateFile
        relativeFilepath="scripts/deploy.ps1"
        fileContents={"Get-ChildItem\n"}
        historyIndex={0}
      />,
      false,
    );

    await waitFor(() => {
      expect(screen.getByTestId("codeblock-toolbar-create")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    expect(screen.queryByTestId("codeblock-toolbar-apply")).toBeNull();
  });

  it("does not offer Run or Apply on an edit of a .sh file", async () => {
    await renderCard(
      <EditFile
        relativeFilePath="scripts/deploy.sh"
        changes={"npm test"}
        historyIndex={0}
        toolCallId="edit-1"
      />,
      true,
    );

    await waitFor(() => {
      expect(screen.getByText("deploy.sh")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    expect(screen.queryByTestId("codeblock-toolbar-apply")).toBeNull();
  });
});
