import { act, waitFor } from "@testing-library/react";
import { DEFAULT_POLICY_LEVELS } from "core/tools/permissions/policy";
import { Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import Layout from "../components/Layout";
import { MockIdeMessenger } from "../context/MockIdeMessenger";
import Chat from "../pages/gui";
import { renderWithProviders } from "../util/test/render";

const app = (
  <Routes>
    <Route path="/" element={<Layout />}>
      <Route index element={<Chat />} />
    </Route>
  </Routes>
);

describe("largeChangeLines after config.yaml is saved", () => {
  it("is read again, so the settings do not keep the old limit", async () => {
    const messenger = new MockIdeMessenger();
    let limit: number | undefined;
    messenger.responseHandlers["policy/load"] = async () => ({
      settings: { levels: DEFAULT_POLICY_LEVELS },
      notices: [],
      largeChangeLines: limit,
    });
    const config = messenger.responses["config/getSerializedProfileInfo"]!;

    const { store } = await renderWithProviders(app, {
      mockIdeMessenger: messenger,
    });
    const shown = () => store.getState().ui.policyExtras.largeChangeLines;

    for (const next of [50, 1000, undefined]) {
      limit = next;
      await act(async () =>
        messenger.mockMessageToWebview("configUpdate", config),
      );
      await waitFor(() => expect(shown()).toBe(next));
    }
  });
});
