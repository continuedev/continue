// File name: Selector.test.tsx
// © 2026 Schwarzemona All rights reserved.
import { render } from "ink-testing-library";
import React from "react";
import { describe, expect, it, vi } from "vitest";

import { Selector } from "./Selector.js";

const options = [
  { id: "a", name: "model-a" },
  { id: "b", name: "model-b" },
];

const baseProps = {
  title: "Select Model",
  options,
  selectedIndex: 0,
  loadingMessage: "Loading available models...",
  onSelect: vi.fn(),
  onCancel: vi.fn(),
  onNavigate: vi.fn(),
};

describe("Selector", () => {
  it("shows the loading message while loading", () => {
    const { lastFrame } = render(
      <Selector {...baseProps} loading error={null} />,
    );

    expect(lastFrame()).toContain("Loading available models...");
  });

  it("shows the error message when an error is set", () => {
    const { lastFrame } = render(
      <Selector {...baseProps} loading={false} error="boom" />,
    );

    expect(lastFrame()).toContain("boom");
  });

  // Regression test: useMemo was previously called after the loading/error
  // early returns, so transitioning from loading to loaded changed the hook
  // order and crashed with "Rendered more hooks than during the previous
  // render".
  it("does not break hook order when transitioning from loading to loaded", () => {
    const { lastFrame, rerender } = render(
      <Selector {...baseProps} loading error={null} />,
    );

    rerender(<Selector {...baseProps} loading={false} error={null} />);

    const frame = lastFrame();
    expect(frame).toContain("model-a");
    expect(frame).toContain("model-b");
    expect(frame).not.toContain("Loading available models...");
  });

  it("does not break hook order when transitioning from error to loaded", () => {
    const { lastFrame, rerender } = render(
      <Selector {...baseProps} loading={false} error="boom" />,
    );

    rerender(<Selector {...baseProps} loading={false} error={null} />);

    const frame = lastFrame();
    expect(frame).toContain("model-a");
    expect(frame).not.toContain("boom");
  });
});
