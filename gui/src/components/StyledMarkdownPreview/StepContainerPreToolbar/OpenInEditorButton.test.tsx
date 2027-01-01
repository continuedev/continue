import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import { renderWithProviders } from "../../../util/test/render";
import { StepContainerPreToolbar } from ".";

describe("Open in editor", () => {
  it("opens a code block as an unsaved document, from the keyboard", async () => {
    const ide = new MockIdeMessenger();
    const post = vi.spyOn(ide, "post");
    const { user } = await renderWithProviders(
      <StepContainerPreToolbar
        codeBlockContent={"print(1)\n"}
        language="py"
        codeBlockIndex={0}
        isLastCodeblock={false}
        codeBlockStreamId="s"
      >
        <pre>print(1)</pre>
      </StepContainerPreToolbar>,
      { mockIdeMessenger: ide },
    );

    screen.getByRole("button", { name: "Open in editor" }).focus();
    await user.keyboard("{Enter}");

    expect(post).toHaveBeenCalledWith("openUntitledDocument", {
      content: "print(1)\n",
      languageId: "python",
      name: "snippet.py",
    });
  });
});
