import { act, screen, waitFor } from "@testing-library/react";
import type { ProviderSetupInfo } from "core/config/providerSetup";
import { detectLocalServers } from "core/llm/localServers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { resetCatalogueAnswers } from "../../pages/AddNewModel/configs/fetchProviderModels";
import { updateConfig } from "../../redux/slices/configSlice";
import { renderWithProviders } from "../../util/test/render";
import { ProviderSetupFlow } from "./ProviderSetupFlow";
import { LOOK_TIMEOUT_MS } from "./useLocalServerDetection";

/** Entries in config.yaml; the last one is for embeddings, not for chat. */
const CONFIGURED: ProviderSetupInfo = {
  connections: [
    {
      provider: "bedrock",
      connection: { region: "us-east-1" },
      key: { state: "none", envVar: "AWS_BEARER_TOKEN_BEDROCK" },
      models: ["a", "b", "c", "d", "e"].map((n) => ({ name: n, model: n })),
    },
    {
      provider: "openai",
      connection: { apiBase: "http://172.19.144.1:18080/v1" },
      key: { state: "inline" },
      models: [{ name: "Embedder", model: "embed" }],
    },
  ],
  secureStorageAvailable: true,
  preferredKeyStorage: "secure",
  editable: true,
};

function messengerWith(
  detect: () => Promise<unknown>,
  setup: ProviderSetupInfo = CONFIGURED,
) {
  const messenger = new MockIdeMessenger();
  const h = messenger.responseHandlers as any;
  h["config/getProviderSetup"] = async () => setup;
  h["models/detectLocal"] = detect;
  h["models/fetch"] = async () => [];
  return messenger;
}

const flow = (messenger: MockIdeMessenger) =>
  renderWithProviders(<ProviderSetupFlow onDone={vi.fn()} />, {
    mockIdeMessenger: messenger,
  });

const found = () => screen.getByTestId("found-servers").textContent;

/** What the chat's model selector lists, once the config has loaded. */
async function flowWithChatModels(
  messenger: MockIdeMessenger,
  titles: string[],
) {
  const rendered = await flow(messenger);
  const { config } = rendered.store.getState().config;
  act(() => {
    rendered.store.dispatch(
      updateConfig({
        ...config,
        modelsByRole: {
          ...config.modelsByRole,
          chat: titles.map((title) => ({
            title,
            model: title,
            provider: "mock",
            underlyingProviderName: "mock",
          })),
        },
      }),
    );
  });
  return rendered;
}

/** Nothing answers on this computer; records what was asked. */
function silentComputer() {
  const fetchFn = vi.fn(async (_url: unknown) => {
    throw new TypeError("fetch failed");
  });
  const detect = () =>
    detectLocalServers({ fetchFn: fetchFn as unknown as typeof fetch });
  return { fetchFn, detect };
}

describe("Add a model: nothing to list under 'A server on this computer'", () => {
  beforeEach(() => resetCatalogueAnswers());
  afterEach(() => vi.useRealTimers());

  it("says where it looked, and how many models the chat selector lists", async () => {
    const { fetchFn, detect } = silentComputer();
    await flowWithChatModels(messengerWith(detect), ["a", "b", "c", "d", "e"]);
    await waitFor(() => expect(found()).toContain("None found."));
    expect(found()).toContain(
      "127.0.0.1, ports 1234, 1337, 5000, 5001, 8000, 8080-8089, 11434, 30000",
    );
    expect(found()).toContain("enter its address");
    // The embeddings entry is in config.yaml and not in the selector
    expect(found()).toContain(
      "The chat's model selector already lists 5 models. They are not listed here.",
    );
    expect(found()).not.toContain("already set up");
    expect(
      new Set(fetchFn.mock.calls.map(([u]) => new URL(String(u)).hostname)),
    ).toEqual(new Set(["127.0.0.1"]));
  });

  it("counts one model as one", async () => {
    await flowWithChatModels(messengerWith(silentComputer().detect), ["a"]);
    await waitFor(() =>
      expect(found()).toContain(
        "The chat's model selector already lists 1 model. It is not listed here.",
      ),
    );
  });

  it("points at no chat selector when it lists nothing", async () => {
    // config.yaml has entries, none of them a chat model
    await flowWithChatModels(messengerWith(silentComputer().detect), []);
    await waitFor(() =>
      expect(found()).toContain("Looked for a model list at"),
    );
    expect(found()).not.toContain("selector");
    expect(found()).not.toContain("in your config");
  });

  it("no answer within the wait is not reported as none found", async () => {
    vi.useFakeTimers();
    await flow(messengerWith(() => new Promise(() => {})));
    await act(async () => void vi.advanceTimersByTime(LOOK_TIMEOUT_MS));
    expect(found()).not.toContain("None found");
    expect(found()).toContain("No answer after 5 seconds");
    expect(found()).toContain("Look again");
  });

  it("a failed lookup is shown as a failure, also on 'Nothing yet'", async () => {
    const messenger = messengerWith(async () => {
      throw new Error("core is not running");
    });
    const { user } = await flow(messenger);
    await waitFor(() =>
      expect(found()).toContain("Could not look: core is not running"),
    );
    expect(found()).not.toContain("None found");
    await user.click(screen.getByRole("button", { name: 'See "Nothing yet"' }));
    expect(screen.getByTestId("ny-ollama-status").textContent).toBe(
      "Could not look: core is not running",
    );
  });
});
