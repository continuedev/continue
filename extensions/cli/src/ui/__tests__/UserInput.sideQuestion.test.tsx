import { render } from "ink-testing-library";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { messageQueue } from "../../stream/messageQueue.js";
import { UserInput } from "../UserInput.js";

const ENTER = "\r";

function renderInput(props: Partial<React.ComponentProps<typeof UserInput>>) {
  const onSubmit = vi.fn();
  const result = render(
    React.createElement(UserInput, {
      onSubmit,
      isWaitingForResponse: false,
      inputMode: true,
      onInterrupt: vi.fn(),
      ...props,
    }),
  );
  return { onSubmit, ...result };
}

describe("UserInput and /btw", () => {
  beforeEach(() => {
    messageQueue.clear();
    messageQueue.resume();
  });

  afterEach(() => {
    messageQueue.clear();
    messageQueue.resume();
  });

  it("submits /btw while the agent works instead of queueing it", () => {
    const { onSubmit, stdin, unmount } = renderInput({
      isWaitingForResponse: true,
    });
    try {
      stdin.write("/btw what file is open?");
      stdin.write(ENTER);
      expect(onSubmit.mock.calls[0]?.[0]).toBe("/btw what file is open?");
      expect(messageQueue.getQueueLength()).toBe(0);
    } finally {
      unmount();
    }
  });

  it("still queues an ordinary message while the agent works", () => {
    const { onSubmit, stdin, unmount } = renderInput({
      isWaitingForResponse: true,
    });
    try {
      stdin.write("do this next");
      stdin.write(ENTER);
      expect(onSubmit).not.toHaveBeenCalled();
      expect(messageQueue.list().map((m) => m.message)).toEqual([
        "do this next",
      ]);
    } finally {
      unmount();
    }
  });
});
