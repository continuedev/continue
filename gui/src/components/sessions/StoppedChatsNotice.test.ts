import { describe, expect, it } from "vitest";
import {
  DOINGS,
  type Doing,
  type StoppedChat,
} from "../../redux/sessions/backgroundRecord";
import { stoppedChatText } from "./StoppedChatsNotice";

const WHEN = " when the window reloaded or closed";
const chat = (doing: Doing, extra: object = {}): StoppedChat => ({
  id: "a",
  title: "alpha",
  doing,
  since: 1,
  ...extra,
});

/** The whole sentence of every state, as it is shown and read aloud */
const SENTENCES: Record<Doing, string> = {
  working: "“alpha” was working when the window reloaded or closed.",
  queued:
    "“alpha” was waiting its turn to ask the model when the window reloaded or closed.",
  paused: "“alpha” was paused when the window reloaded or closed.",
  approval:
    "“alpha” was waiting for your approval when the window reloaded or closed.",
  plan: "“alpha” had a plan for you to look at when the window reloaded or closed. The plan is in the chat.",
  loop: "“alpha” had a loop under way when the window reloaded or closed. The loop does not run now. It goes on from the chat.",
  hold: "“alpha” had a message waiting for your choice about compaction when the window reloaded or closed. The message was not sent and is not kept.",
  messages:
    "“alpha” had queued messages when the window reloaded or closed. They were not sent and are held in the chat.",
  unsaved:
    "“alpha” was cut off when the window reloaded or closed. Its last turn was not saved, so it cannot be resumed. The chat holds what came before it.",
};

describe("what the line says of one chat", () => {
  it.each(DOINGS.map((doing) => [doing] as const))("%s", (doing) => {
    expect(stoppedChatText(chat(doing), WHEN)).toBe(SENTENCES[doing]);
    // In a list the time is in the heading
    expect(stoppedChatText(chat(doing))).toBe(
      SENTENCES[doing].replace(WHEN, ""),
    );
  });

  it("queued messages beside a turn are said to stay held", () => {
    expect(stoppedChatText(chat("working", { heldMessages: true }), WHEN)).toBe(
      "“alpha” was working when the window reloaded or closed. Its queued messages stay held until you send them from the chat.",
    );
  });
});
