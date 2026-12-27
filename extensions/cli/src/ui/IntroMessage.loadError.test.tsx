import { render } from "ink-testing-library";
import React from "react";
import { describe, expect, it } from "vitest";

import { ConfigLoadError } from "../configLoader.js";

import { IntroMessage } from "./IntroMessage.js";

describe("a config that did not load", () => {
  it("is shown with what to change, not Loading...", () => {
    const { lastFrame } = render(
      <IntroMessage
        loadError={new ConfigLoadError("cfg.yaml", ["bad line 3, column 1"])}
      />,
    );
    const frame = lastFrame() ?? "";
    expect(frame).not.toContain("Loading...");
    expect(frame).toContain("cfg.yaml");
    expect(frame).toContain("line 3");
    expect(frame).toContain("continuous config check");
  });
});
