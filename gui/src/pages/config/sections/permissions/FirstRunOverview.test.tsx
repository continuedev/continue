import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { FirstRunOverview } from "./FirstRunOverview";

/*
 * jsdom lays nothing out and applies no stylesheet, so a width of 300 px or
 * 200% text cannot be measured here. What can be checked is what decides them:
 * the classes that fold the card below 400 px, and that nothing in it has a
 * size or a rule that would cut text or widen the panel.
 */
describe("FirstRunOverview in a narrow panel", () => {
  const card = () => screen.getByTestId("permissions-intro");
  const details = () => screen.getByTestId("permissions-intro-details");
  const toggle = () => screen.getByTestId("permissions-intro-toggle");

  it("folds below 400 px to the heading and first sentence, and opens from the keyboard", async () => {
    const user = userEvent.setup();
    render(<FirstRunOverview onDismiss={vi.fn()} />);

    // Hidden while narrow, whatever the width from 400 px up
    expect(details()).toHaveClass("hidden", "min-[400px]:block");
    expect(toggle()).toHaveClass("min-[400px]:hidden");
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(details()).not.toHaveTextContent("five areas");
    expect(card()).toHaveTextContent(
      "The agent's power is split into five areas.",
    );

    toggle().focus();
    await user.keyboard("{Enter}");
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(toggle()).toHaveTextContent("Show less");
    expect(details()).not.toHaveClass("hidden");

    await user.keyboard("{Enter}");
    expect(details()).toHaveClass("hidden");
  });

  it("has no rule that would clip text or scroll sideways, at any text size", () => {
    render(<FirstRunOverview onDismiss={vi.fn()} />);
    const classes = [card(), ...card().querySelectorAll("*")]
      .filter((element) => element.tagName !== "svg" && !element.closest("svg"))
      .flatMap((element) => [...element.classList]);
    // A fixed height or width cuts enlarged text; these cut or widen it
    const clipping = classes.filter((name) =>
      /^(h-\d|w-\d|max-h-|whitespace-nowrap|truncate|line-clamp|overflow-)/.test(
        name,
      ),
    );
    expect(clipping).toEqual([]);
  });
});
