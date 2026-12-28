import { act, fireEvent, screen } from "@testing-library/react";
import type { ChatHistoryItem } from "core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getAnnouncement,
  resetAnnouncer,
} from "../../../components/a11y/announcer";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import { EMPTY_CONFIG, updateConfig } from "../../../redux/slices/configSlice";
import { setActive, setInactive } from "../../../redux/slices/sessionSlice";
import { setupStore } from "../../../redux/store";
import { renderWithProviders } from "../../../util/test/render";
import StepContainer from "../../StepContainer/StepContainer";
import ThinkingBlockPeek from "./ThinkingBlockPeek";

type Ui = NonNullable<typeof EMPTY_CONFIG.ui>;

afterEach(() => {
  resetAnnouncer();
});

async function setup(ui: boolean | Ui = false) {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  const props = { index: 1, prevItem: null };
  const view = await renderWithProviders(
    <ThinkingBlockPeek {...props} content="Reading" inProgress />,
    { store, mockIdeMessenger: ideMessenger },
  );
  // After the render: the initial config load would replace it
  await act(async () => {
    store.dispatch(
      updateConfig({
        ...EMPTY_CONFIG,
        ui: typeof ui === "boolean" ? { keepThinkingExpanded: ui } : ui,
      }),
    );
  });
  const rerender = async (
    content: string,
    inProgress: boolean,
    isLatest = false,
  ) => {
    await act(async () => {
      view.rerender(
        <ThinkingBlockPeek
          {...props}
          content={content}
          inProgress={inProgress}
          isLatest={isLatest}
        />,
      );
    });
  };
  return { ...view, rerender };
}

const toggle = () => screen.getByTestId("thinking-block-peek");
const body = () => screen.getByTestId("thinking-block-content");

describe("ThinkingBlockPeek", () => {
  it("is open while the model thinks, and shows the text as it streams", async () => {
    const { rerender } = await setup();
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(toggle()).toHaveTextContent("Thinking");
    expect(body()).toBeVisible();
    await rerender("Reading the parser first", true);
    expect(body()).toHaveTextContent("Reading the parser first");
  });

  it("follows the newest text while it streams", async () => {
    const { rerender } = await setup();
    const el = body();
    Object.defineProperty(el, "scrollHeight", {
      configurable: true,
      value: 900,
    });
    await rerender("Reading the parser first, then the tests", true);
    expect(el.scrollTop).toBe(900);
  });

  it("stops following once the person scrolls up to read", async () => {
    const { rerender } = await setup();
    const el = body();
    Object.defineProperty(el, "scrollHeight", {
      configurable: true,
      value: 900,
    });
    Object.defineProperty(el, "clientHeight", {
      configurable: true,
      value: 300,
    });
    el.scrollTop = 100;
    fireEvent.scroll(el);
    await rerender("More thinking", true);
    expect(el.scrollTop).toBe(100);
  });

  it("stays open when the answer starts, for as long as it is the latest thought, with no timer", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      vi.setSystemTime(new Date("2026-11-13T10:00:00Z"));
      const { rerender } = await setup();
      vi.setSystemTime(new Date("2026-11-13T10:00:04.200Z"));
      await rerender("Reading the parser first", false, true);
      expect(toggle()).toHaveAttribute("aria-expanded", "true");
      expect(toggle()).toHaveTextContent("Thought for 4.2s");
      await act(async () => {
        vi.advanceTimersByTime(10 * 60_000);
      });
      expect(toggle()).toHaveAttribute("aria-expanded", "true");
      expect(body()).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it("folds to one line when something newer replaces it, and reopens", async () => {
    const { rerender } = await setup();
    await rerender("Reading the parser first", false, true);
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    await rerender("Reading the parser first", false, false);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(body()).not.toBeVisible();

    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(body()).toBeVisible();
    // Still there: folding never removes the thinking
    expect(body()).toHaveTextContent("Reading the parser first");
  });

  it("stays as the person left it: folded by hand, it stays folded while latest", async () => {
    const { rerender } = await setup();
    fireEvent.click(toggle());
    await rerender("Reading the parser first", false, true);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("an older thought loaded from a saved conversation starts folded", async () => {
    await renderWithProviders(
      <ThinkingBlockPeek index={0} prevItem={null} content="saved" />,
    );
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("the latest thought of a saved conversation is open", async () => {
    await renderWithProviders(
      <ThinkingBlockPeek index={0} prevItem={null} content="saved" isLatest />,
    );
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
  });

  it("stays folded when the person folds it while it streams", async () => {
    const { rerender } = await setup();
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    await rerender("Reading the parser first", true);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("stays open after the answer with ui.keepThinkingExpanded, even when not the latest", async () => {
    const { rerender } = await setup(true);
    await rerender("Reading the parser first", false, false);
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(body()).toBeVisible();
  });

  it("shows the first words beside the folded line, not while it is open", async () => {
    const { rerender } = await setup();
    expect(screen.queryByTestId("thinking-block-preview")).toBeNull();
    await rerender("**Plan**: read the parser,\nthen the tests", false);
    expect(screen.getByTestId("thinking-block-preview")).toHaveTextContent(
      "Plan: read the parser, then the tests",
    );
    fireEvent.click(toggle());
    expect(screen.queryByTestId("thinking-block-preview")).toBeNull();
  });

  it("keeps it open after the answer when the person opened it by hand", async () => {
    const { rerender } = await setup();
    // Closed and opened again while it streams: a choice, not the default
    fireEvent.click(toggle());
    fireEvent.click(toggle());
    await rerender("Reading the parser first", false);
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(body()).toBeVisible();
  });

  it("is folded from the start with thinkingDisplay: collapsed, and still opens", async () => {
    const { rerender } = await setup({ thinkingDisplay: "collapsed" });
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(toggle()).toHaveTextContent("Thinking");
    await rerender("Reading the parser first", true);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle());
    expect(body()).toHaveTextContent("Reading the parser first");
  });

  it("stays folded with thinkingDisplay: collapsed, even as the latest thought", async () => {
    const { rerender } = await setup({ thinkingDisplay: "collapsed" });
    await rerender("Reading the parser first", false, true);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("stays open after the answer with thinkingDisplay: expanded", async () => {
    const { rerender } = await setup({ thinkingDisplay: "expanded" });
    await rerender("Reading the parser first", false);
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
  });

  it("lets thinkingDisplay win over the older keepThinkingExpanded", async () => {
    const { rerender } = await setup({
      thinkingDisplay: "live",
      keepThinkingExpanded: true,
    });
    await rerender("Reading the parser first", false);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("is not a live region, and says once that the thinking ended", async () => {
    const { rerender } = await setup();
    expect(body().closest("[aria-live]")).toBeNull();
    await rerender("Reading the parser first", true);
    expect(getAnnouncement("polite").text).toBe("");
    await rerender("Reading the parser first", false);
    expect(getAnnouncement("polite").text).toMatch(/^Thought for \d/);
  });

  it("is folded and silent for an earlier turn's thinking", async () => {
    await renderWithProviders(
      <ThinkingBlockPeek index={0} prevItem={null} content="Earlier" />,
    );
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(getAnnouncement("polite").text).toBe("");
  });

  it("uses the times it is given for thinking from <think> tags", async () => {
    await renderWithProviders(
      <ThinkingBlockPeek
        index={0}
        prevItem={null}
        content="tagged"
        startAt={1000}
        endAt={3500}
      />,
    );
    expect(toggle()).toHaveTextContent("Thought for 2.5s");
  });
});

describe("thinking from <think> tags in a reply", () => {
  const reply = (endAt?: number): ChatHistoryItem => ({
    message: { role: "assistant", content: "The answer." },
    contextItems: [],
    reasoning: {
      active: endAt === undefined,
      text: "Weighing it",
      startAt: 1000,
      endAt,
    },
  });

  it("is live only in the reply that is streaming now", async () => {
    const store = setupStore({ ideMessenger: new MockIdeMessenger() });
    await renderWithProviders(
      <StepContainer item={reply()} index={1} isLast />,
      { store },
    );
    // After the render: the first session load would reset it
    await act(async () => {
      store.dispatch(setActive());
    });
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(toggle()).toHaveTextContent("Thinking");
  });

  it("is folded in an earlier turn, even one saved without an end time", async () => {
    const store = setupStore({ ideMessenger: new MockIdeMessenger() });
    await renderWithProviders(
      <StepContainer item={reply()} index={1} isLast={false} />,
      { store },
    );
    await act(async () => {
      store.dispatch(setActive());
    });
    expect(store.getState().session.isStreaming).toBe(true);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(toggle()).toHaveTextContent("Thought");
  });

  it("is folded once nothing is streaming", async () => {
    const store = setupStore({ ideMessenger: new MockIdeMessenger() });
    await act(async () => {
      store.dispatch(setInactive());
    });
    await renderWithProviders(
      <StepContainer item={reply(3500)} index={1} isLast />,
      { store },
    );
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(toggle()).toHaveTextContent("Thought for 2.5s");
  });
});
