import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { refusalMessage } from "../../redux/thunks/evaluateToolPolicies";
import { renderWithProviders } from "../../util/test/render";
import { builtinForBlockedCall } from "../SafetyShield/safetyChecks";
import { BuiltinRulesCard } from "./BuiltinRulesCard";

describe("the web search and URL secret switch", () => {
  it("is in the Protections list, on when nothing is set", async () => {
    await renderWithProviders(<BuiltinRulesCard />);
    const row = screen.getByTestId("builtin-protect-web-queries");
    expect(row.textContent).toContain(
      "Never send a secret in a web search or URL",
    );
    expect(within(row).getByRole("switch").getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("shows what to change for a call it refused, without the call's text", () => {
    const reason = "Refused: ... Remove the credential from the query.";
    const message = refusalMessage("search ghp_value", "web-secret", reason);
    expect(message.content).toBe(reason);
    expect(builtinForBlockedCall({ source: "web-secret" })).toBe(
      "protect-web-queries",
    );
  });
});
