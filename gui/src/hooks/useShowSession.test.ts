import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOCUS_WAIT_MS, focusInChat } from "./useShowSession";

const accept = () => {
  const button = document.createElement("button");
  button.id = "accept";
  document.body.append(button);
  return button;
};
const input = () =>
  document.querySelector<HTMLElement>("[contenteditable=true]")!;

describe("focusInChat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML =
      '<input id="other"><div data-testid="editor-input-main" contenteditable="true" tabindex="0"></div>';
  });
  afterEach(() => vi.useRealTimers());

  it("waits for an approval that renders late", () => {
    focusInChat("#accept", () => true);
    vi.advanceTimersByTime(400);
    expect(document.activeElement).toBe(document.body);
    const button = accept();
    vi.advanceTimersByTime(60);
    expect(document.activeElement).toBe(button);
  });

  it("takes it from the empty input, but not from one with text in it", () => {
    for (const [text, taken] of [
      ["", true],
      ["a draft", false],
    ] as const) {
      document.querySelector("#accept")?.remove();
      (document.activeElement as HTMLElement | null)?.blur();
      input().textContent = text;
      focusInChat("#accept", () => true);
      vi.advanceTimersByTime(200);
      input().focus();
      const button = accept();
      vi.advanceTimersByTime(100);
      expect(document.activeElement === button, text).toBe(taken);
    }
  });

  it("gives the input the keyboard when it does not come", () => {
    focusInChat("#accept", () => true);
    vi.advanceTimersByTime(FOCUS_WAIT_MS + 60);
    expect(document.activeElement).toBe(input());
  });

  it("goes to the input at once when nothing is waited for", () => {
    focusInChat(undefined, () => true);
    vi.advanceTimersByTime(60);
    expect(document.activeElement).toBe(input());
  });

  it("also guards an approval that took the keyboard itself", () => {
    focusInChat("#accept", () => true);
    vi.advanceTimersByTime(80);
    const button = accept();
    button.focus();
    vi.advanceTimersByTime(60);
    input().focus();
    vi.advanceTimersByTime(60);
    expect(document.activeElement).toBe(button);
  });

  it("keeps it while the page settles, until the person does something", () => {
    const button = accept();
    focusInChat("#accept", () => true);
    vi.advanceTimersByTime(60);
    input().focus();
    vi.advanceTimersByTime(60);
    expect(document.activeElement).toBe(button);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    input().focus();
    vi.advanceTimersByTime(FOCUS_WAIT_MS);
    expect(document.activeElement).toBe(input());
  });

  it("leaves the keyboard where the person put it, and a chat that was left", () => {
    focusInChat("#accept", () => true);
    vi.advanceTimersByTime(200);
    document.querySelector<HTMLElement>("#other")!.focus();
    accept();
    vi.advanceTimersByTime(FOCUS_WAIT_MS);
    expect(document.activeElement?.id).toBe("other");

    document.querySelector<HTMLElement>("#other")!.blur();
    focusInChat("#accept", () => false);
    vi.advanceTimersByTime(FOCUS_WAIT_MS);
    expect(document.activeElement).toBe(document.body);
  });
});
