import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { focusWaiting, KEY_ARM_MS } from "./focusWaiting";

const button = () => {
  const el = document.createElement("button");
  document.body.append(el);
  return el;
};
/** Whether the key would act on what has focus */
const acts = (key: string, repeat = false) =>
  fireEvent.keyDown(document.activeElement!, { key, repeat });

describe("the keyboard on something that waits for an answer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it("ignores Enter and Space at first and while a key repeats, and nothing else", () => {
    const el = button();
    focusWaiting(el);
    expect(document.activeElement).toBe(el);
    expect(acts("Enter")).toBe(false);
    expect(acts(" ")).toBe(false);
    expect(acts("Tab")).toBe(true);
    vi.advanceTimersByTime(KEY_ARM_MS);
    expect(acts("Enter", true)).toBe(false);
    expect(acts("Enter")).toBe(true);
    // From the first answer on it is an ordinary button
    expect(acts("Enter", true)).toBe(true);
  });

  it("leaves other elements alone, also when the first one was taken off the page", () => {
    const first = button();
    const second = button();
    focusWaiting(first);
    second.focus();
    expect(acts("Enter")).toBe(true);

    focusWaiting(first);
    first.remove();
    expect(acts("Enter")).toBe(true);
  });
});
