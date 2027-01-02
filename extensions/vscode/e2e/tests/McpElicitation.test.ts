import { expect } from "chai";
import { VSBrowser, WebView } from "vscode-extension-tester";

import {
  LEGACY_SERVER,
  McpElicitationActions as Actions,
  McpElicitationEnv,
  MODERN_SERVER,
  waitFor,
} from "../actions/McpElicitation.actions";
import { DEFAULT_TIMEOUT } from "../constants";
import {
  CAPABILITIES_META,
  FORM_TITLE,
  TOOL_NAME,
} from "../fixtures/mcpElicitation/modernServer";
import { McpElicitationSelectors as Form } from "../selectors/McpElicitation.selectors";

/**
 * MCP form elicitation in a real VS Code window with the built extension: an
 * MCP server asks the person a question in the middle of a tool call, the form
 * appears in the chat, and the answer reaches the server.
 *
 * The tool call comes from the mock model (test-continue/config.json and
 * test-continue-yaml/config.yaml, the ELICIT models): its first turn calls one
 * server's tool, its second repeats the tool's result, so the chat shows what
 * the model was given. Two servers, both configured in the global mcpServers
 * folder (McpElicitationEnv):
 *
 * - elicit-legacy: a stdio server on the repository's @modelcontextprotocol/sdk
 *   (fixtures/mcpElicitation/stdioServer.cjs) that calls `elicitInput` with a
 *   Google-style form: a required enum with display names, a string, a
 *   boolean and an integer.
 * - elicit-modern: an HTTP server of revision 2026-07-28 shaped like the
 *   Google Workspace servers (fixtures/mcpElicitation/modernServer.ts): error
 *   -32021 without the elicitation capability in `_meta`, else an
 *   `input_required` approval form, then the retry completes.
 */
describe("MCP form elicitation", function () {
  let env: McpElicitationEnv;
  let view: WebView;

  before(async function () {
    this.timeout(DEFAULT_TIMEOUT.XXLP);
    env = await McpElicitationEnv.setup();
    try {
      // Opening the view also activates the extension if it has not started
      await Actions.showChat();
      // Both servers connected and listed their tools after the reload
      await env.waitForEvent((e) => e.type === "tools/list", "tools/list");
      await waitFor(
        () => env.modern.requests.find((r) => r.method === "tools/list"),
        "the HTTP server: tools/list",
        DEFAULT_TIMEOUT.XL,
      );
    } catch (e) {
      console.log(`--- servers ---\n${env.describe()}`);
      throw e;
    }
    // The chat receives the new tools with the configuration that follows
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  });

  after(async function () {
    this.timeout(DEFAULT_TIMEOUT.MD);
    await env?.teardown();
  });

  afterEach(async function () {
    this.timeout(DEFAULT_TIMEOUT.MD);
    if (this.currentTest?.state === "failed") {
      let text = "(the chat frame could not be read)";
      try {
        await Actions.enterChat();
        text = await Actions.pageText();
      } catch {
        // the log below still says what the servers saw
      }
      console.log(
        `--- chat text ---\n${text}\n--- servers ---\n${env?.describe()}`,
      );
    }
    await VSBrowser.instance.driver.switchTo().defaultContent();
  });

  it("shows a stdio server's form with its defaults and returns the answer to the server and the model", async function () {
    this.timeout(DEFAULT_TIMEOUT.XL * 2);
    view = await Actions.startSession("ELICIT LEGACY LLM", "Update d1");
    await Actions.approveToolCall(view);
    await Actions.waitForForm(view);

    // The server said it can be asked: the client declared form elicitation
    const call = await env.waitForEvent(
      (e) => e.type === "tools/call" && e.arguments?.documentId === "d1",
      "tools/call d1",
    );
    expect(call.capabilities).to.have.nested.property("elicitation");

    const form = await Form.getForm(view);
    expect(await form.getText()).to.include(`${LEGACY_SERVER} asks you`);
    expect(await (await Form.getMessage(view)).getText()).to.include(
      "Confirm the update to document d1",
    );
    const approval = await (
      await Form.getField(view, "approval_choice")
    ).getText();
    expect(approval).to.include("Allow this client to update the document?");
    expect(approval).to.include("Default: unspecified.");
    expect(await (await Form.getField(view, "title")).getText()).to.include(
      "Default: Quarterly plan.",
    );
    expect(await (await Form.getField(view, "notify")).getText()).to.include(
      "Default: false.",
    );
    const copies = await (await Form.getField(view, "copies")).getText();
    expect(copies).to.include("Default: unspecified.");
    expect(copies).to.include("1 to 5");
    // The enum shows the server's display names, not its values
    for (const label of [
      "Allow once",
      "Always allow this tool",
      "Don't allow",
    ]) {
      await Form.getOption(view, "approval_choice", label);
    }
    // The defaults are filled in
    expect(
      await (await Form.getControl(view, "title")).getAttribute("value"),
    ).to.equal("Quarterly plan");

    await Actions.choose(view, "approval_choice", "Allow once");
    await Actions.type(view, "title", "Q3 plan");
    await Actions.choose(view, "notify", "Yes");
    await Actions.type(view, "copies", "3");
    await (await Form.getSubmit(view)).click();

    const received = await env.waitForEvent(
      (e) => e.type === "elicit-result" && e.documentId === "d1",
      "the answer for d1",
    );
    expect(received.result).to.deep.equal({
      action: "accept",
      content: {
        approval_choice: "ALLOW_ONCE",
        title: "Q3 plan",
        notify: true,
        copies: 3,
      },
    });
    // The form is gone and the model was given the server's result
    await waitFor(
      async () => (await Form.getForms(view)).length === 0,
      "the form to close",
      DEFAULT_TIMEOUT.SM,
    );
    await Actions.waitForText('"approval_choice":"ALLOW_ONCE"');
    await Actions.waitForText('"title":"Q3 plan"');
    console.log(`legacy: the chat shows\n${await Actions.pageText()}`);
  });

  it("answers a 2026-07-28 server's approval form: Allow once completes the call", async function () {
    this.timeout(DEFAULT_TIMEOUT.XL * 2);
    view = await Actions.startSession("ELICIT MODERN LLM", "Update d1");
    await Actions.approveToolCall(view);
    await Actions.waitForForm(view);

    // The first call declared form elicitation in _meta (without it the
    // server refuses with -32021) and was answered with input_required
    const first = await waitFor(
      () =>
        env
          .modernCalls()
          .find(
            (r) =>
              r.params.arguments?.documentId === "d1" &&
              !r.params.inputResponses,
          ),
      "the first tools/call",
      DEFAULT_TIMEOUT.SM,
    );
    expect(first.params.name).to.equal(TOOL_NAME);
    expect(first.params._meta?.[CAPABILITIES_META]).to.deep.equal({
      elicitation: { form: {} },
    });

    const form = await Form.getForm(view);
    expect(await form.getText()).to.include(`${MODERN_SERVER} asks you`);
    const message = await (await Form.getMessage(view)).getText();
    expect(message).to.include("Quarterly plan");
    expect(message).to.include("Edit by you");
    // Markdown is rendered, not shown as source
    expect(message).not.to.include("**");
    const field = await (
      await Form.getField(view, "approval_choice")
    ).getText();
    expect(field).to.include(FORM_TITLE);
    expect(field).to.include("Default: unspecified.");

    await Actions.choose(view, "approval_choice", "Allow once");
    await (await Form.getSubmit(view)).click();

    const retry = await waitFor(
      () =>
        env
          .modernCalls()
          .find(
            (r) =>
              r.params.arguments?.documentId === "d1" &&
              r.params.inputResponses,
          ),
      "the retry with the answer",
      DEFAULT_TIMEOUT.SM,
    );
    expect(retry.params.inputResponses).to.deep.equal({
      approval_choice: {
        action: "accept",
        content: { approval_choice: "ALLOW_ONCE" },
      },
    });
    expect(retry.params.requestState).to.be.a("string");
    await Actions.waitForText("document updated");
    console.log(`modern allow: the chat shows\n${await Actions.pageText()}`);
  });

  it("answers a 2026-07-28 server's approval form: Don't allow gives the denial", async function () {
    this.timeout(DEFAULT_TIMEOUT.XL * 2);
    view = await Actions.startSession("ELICIT DENY LLM", "Update d3");
    await Actions.approveToolCall(view);
    await Actions.waitForForm(view);

    await Actions.choose(view, "approval_choice", "Don't allow");
    await (await Form.getSubmit(view)).click();

    const retry = await waitFor(
      () =>
        env
          .modernCalls()
          .find(
            (r) =>
              r.params.arguments?.documentId === "d3" &&
              r.params.inputResponses,
          ),
      "the retry with the answer",
      DEFAULT_TIMEOUT.SM,
    );
    expect(retry.params.inputResponses.approval_choice).to.deep.equal({
      action: "accept",
      content: { approval_choice: "DENY_ONCE" },
    });
    await Actions.waitForText("UserDeniedAction");
  });

  it("answers a 2026-07-28 server's approval form: Decline gives the denial", async function () {
    this.timeout(DEFAULT_TIMEOUT.XL * 2);
    view = await Actions.startSession("ELICIT DECLINE LLM", "Update d4");
    await Actions.approveToolCall(view);
    await Actions.waitForForm(view);

    const decline = await Form.getDecline(view);
    await VSBrowser.instance.driver.executeScript(
      "arguments[0].scrollIntoView({block:'center'}); arguments[0].click();",
      decline,
    );
    await waitFor(
      async () => (await Form.getForms(view)).length === 0,
      "the form to close after Decline",
      DEFAULT_TIMEOUT.SM,
    );

    const retry = await waitFor(
      () =>
        env
          .modernCalls()
          .find(
            (r) =>
              r.params.arguments?.documentId === "d4" &&
              r.params.inputResponses,
          ),
      "the retry with the answer",
      DEFAULT_TIMEOUT.SM,
    );
    expect(retry.params.inputResponses.approval_choice).to.deep.equal({
      action: "decline",
    });
    await Actions.waitForText("UserDeniedAction");
  });

  it("brings a hidden chat forward when a server asks, and sends the server's defaults", async function () {
    this.timeout(DEFAULT_TIMEOUT.XL * 2);
    view = await Actions.startSession("ELICIT HIDDEN LLM", "Update d5");
    await Actions.approveToolCall(view, () =>
      env
        .events()
        .some(
          (e) => e.type === "tools/call" && e.arguments?.documentId === "d5",
        ),
    );
    await Actions.runCommand("View: Close Primary Side Bar");
    await waitFor(
      async () => !(await Actions.chatDisplayed()),
      "the chat to be hidden",
      DEFAULT_TIMEOUT.SM,
    );
    expect(
      env.events().find((e) => e.type === "elicit" && e.documentId === "d5"),
      "the chat was hidden before the server asked",
    ).to.equal(undefined);

    await env.waitForEvent(
      (e) => e.type === "elicit" && e.documentId === "d5",
      "the question for d5",
      DEFAULT_TIMEOUT.MD,
    );
    // The extension focuses the chat when a form arrives
    await waitFor(
      () => Actions.chatDisplayed(),
      "the chat to come forward",
      DEFAULT_TIMEOUT.SM,
    );
    view = await Actions.enterChat();
    await Actions.waitForForm(view);
    expect(await (await Form.getForm(view)).getText()).to.include(
      "Confirm the update to document d5",
    );
    // Only the required field is filled in: the rest keep the server's defaults
    await Actions.choose(view, "approval_choice", "Allow once");
    await (await Form.getSubmit(view)).click();

    const received = await env.waitForEvent(
      (e) => e.type === "elicit-result" && e.documentId === "d5",
      "the answer for d5",
      DEFAULT_TIMEOUT.SM,
    );
    expect(received.result).to.deep.equal({
      action: "accept",
      content: {
        approval_choice: "ALLOW_ONCE",
        title: "Quarterly plan",
        notify: false,
      },
    });
    await Actions.waitForText('"title":"Quarterly plan"');
  });

  it("tells the person a server is waiting when the form arrives on another page, and keeps it past the ack deadline", async function () {
    this.timeout(DEFAULT_TIMEOUT.XL * 2);
    // The server waits 10 s before it asks: time to leave the chat
    view = await Actions.startSession("ELICIT WAITING LLM", "Update d2");
    await Actions.approveToolCall(view, () =>
      env
        .events()
        .some(
          (e) => e.type === "tools/call" && e.arguments?.documentId === "d2",
        ),
    );
    await env.waitForEvent(
      (e) => e.type === "tools/call" && e.arguments?.documentId === "d2",
      "tools/call d2",
      DEFAULT_TIMEOUT.SM,
    );
    await Actions.runCommand("Continuous: Open Settings");
    view = await Actions.enterChat();
    expect(
      (await env.events()).find(
        (e) => e.type === "elicit" && e.documentId === "d2",
      ),
      "the settings page opened before the server asked",
    ).to.equal(undefined);

    const banner = await waitFor(
      async () => (await Form.getWaitingBanners(view)).at(0),
      "the waiting banner",
      DEFAULT_TIMEOUT.MD,
    );
    expect(await banner.getText()).to.include(
      `${LEGACY_SERVER} is waiting for your answer`,
    );
    // The chat is not on screen, yet the form was acknowledged where it was
    // queued: core's 10 s clock stopped, so nothing is cancelled meanwhile
    await new Promise((resolve) => setTimeout(resolve, 12_000));
    expect(
      env
        .events()
        .find(
          (e) =>
            (e.type === "elicit-result" || e.type === "elicit-error") &&
            e.documentId === "d2",
        ),
      "nothing answered the server while the person was away",
    ).to.equal(undefined);
    expect(await (await Form.getWaitingBanner(view)).getText()).to.include(
      LEGACY_SERVER,
    );

    await (await Form.getOpenChatButton(view)).click();
    await Actions.waitForForm(view);
    expect(await (await Form.getForm(view)).getText()).to.include(
      "Confirm the update to document d2",
    );
    await (await Form.getDecline(view)).click();

    const received = await env.waitForEvent(
      (e) => e.type === "elicit-result" && e.documentId === "d2",
      "the answer for d2",
      DEFAULT_TIMEOUT.SM,
    );
    expect(received.result).to.deep.equal({ action: "decline" });
    await Actions.waitForText('server received {"action":"decline"}');
  });
});
