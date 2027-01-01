import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { renderWithProviders } from "../../util/test/render";
import StyledMarkdownPreview from "./index";
import { EMPTY_RUN_TOAST } from "./StepContainerPreToolbar/RunInTerminalButton";

function fence(lang: string, body: string) {
  return `\`\`\`${lang}\n${body}\n\`\`\`\n`;
}

async function renderBlock(source: string) {
  const ideMessenger = new MockIdeMessenger();
  const post = vi.spyOn(ideMessenger, "post");
  const view = await renderWithProviders(
    <StyledMarkdownPreview isRenderingInStepContainer source={source} />,
    { mockIdeMessenger: ideMessenger },
  );
  return { ...view, ideMessenger, post };
}

describe("code block toolbar: Run vs Apply", () => {
  it("shows Run on a powershell fence and posts runCommand", async () => {
    const { user, post } = await renderBlock(
      fence("powershell", "Get-ChildItem"),
    );

    const run = screen.getByRole("button", { name: "Run" });
    expect(run.tagName).toBe("BUTTON");
    expect(screen.queryByTestId("codeblock-toolbar-apply")).toBeNull();

    await user.click(run);

    expect(post).toHaveBeenCalledWith("runCommand", {
      command: "Get-ChildItem",
    });
    expect(post).not.toHaveBeenCalledWith("applyToFile", expect.anything());
  });

  it("shows Run on a shell fence and posts runCommand", async () => {
    const { user, post } = await renderBlock(fence("shell", "git status"));

    await user.click(screen.getByRole("button", { name: "Run" }));

    expect(post).toHaveBeenCalledWith("runCommand", { command: "git status" });
    expect(screen.queryByTestId("codeblock-toolbar-apply")).toBeNull();
  });

  it("shows Run on a pwsh fence", async () => {
    await renderBlock(fence("pwsh", "npm test"));
    expect(screen.getByRole("button", { name: "Run" })).toBeTruthy();
    expect(screen.queryByTestId("codeblock-toolbar-apply")).toBeNull();
  });

  it("shows Run on a shell-session fence", async () => {
    await renderBlock(fence("shell-session", "npm test"));
    expect(screen.getByRole("button", { name: "Run" })).toBeTruthy();
    expect(screen.queryByTestId("codeblock-toolbar-apply")).toBeNull();
  });

  it("still shows Apply on a ts fence", async () => {
    await renderBlock(fence("ts", "export const x = 1;"));

    const apply = screen.getByTestId("codeblock-toolbar-apply");
    expect(apply).toBeTruthy();
    expect(apply.textContent).toContain("Apply");
    expect(apply.querySelector("path")?.getAttribute("d")).not.toBe(
      "M5.25 5.653c0-.856.917-1.398 1.667-.986l11.54 6.347a1.125 1.125 0 0 1 0 1.972l-11.54 6.347a1.125 1.125 0 0 1-1.667-.986V5.653Z",
    );
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
  });

  it("runs a PowerShell block that is only a #Requires directive", async () => {
    const { user, post } = await renderBlock(
      fence("powershell", "#Requires -Version 5.1"),
    );

    await user.click(screen.getByRole("button", { name: "Run" }));

    expect(post).toHaveBeenCalledWith("runCommand", {
      command: "#Requires -Version 5.1",
    });
  });

  it("toasts and does not post runCommand when Run finds no command", async () => {
    const { user, post } = await renderBlock(
      fence("powershell", "# just a comment"),
    );

    await user.click(screen.getByRole("button", { name: "Run" }));

    expect(post).toHaveBeenCalledWith("showToast", [
      "warning",
      EMPTY_RUN_TOAST,
    ]);
    expect(post).not.toHaveBeenCalledWith("runCommand", expect.anything());
  });

  it("runs a shell block from the apply shortcut instead of applying", async () => {
    const { ideMessenger, post } = await renderBlock(
      fence("powershell", "Get-Process"),
    );

    ideMessenger.mockMessageToWebview("applyCodeFromChat", undefined);

    await waitFor(() => {
      expect(post).toHaveBeenCalledWith("runCommand", {
        command: "Get-Process",
      });
    });
    expect(post).not.toHaveBeenCalledWith("applyToFile", expect.anything());
  });

  it("toasts on the apply shortcut when a shell block has no command", async () => {
    const { ideMessenger, post } = await renderBlock(
      fence("powershell", "# just a comment"),
    );

    ideMessenger.mockMessageToWebview("applyCodeFromChat", undefined);

    await waitFor(() => {
      expect(post).toHaveBeenCalledWith("showToast", [
        "warning",
        EMPTY_RUN_TOAST,
      ]);
    });
    expect(post).not.toHaveBeenCalledWith("runCommand", expect.anything());
    expect(post).not.toHaveBeenCalledWith("applyToFile", expect.anything());
  });
});
