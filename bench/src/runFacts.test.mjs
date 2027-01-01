// node --test bench/src/runFacts.test.mjs
import assert from "node:assert/strict";
import net from "node:net";
import { describe, it } from "node:test";

import {
  budgetStop,
  budgetStopText,
  causeCode,
  causeText,
  errorFacts,
  killedRecord,
  processedTokens,
  serveDied,
  serveExitText,
  uncachedInputTokens,
} from "./runFacts.mjs";

/** A 127.0.0.1 port nothing listens on: bound, read, then closed. */
async function closedPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

describe("errorFacts", () => {
  it("keeps the refused connect under fetch's 'fetch failed'", async () => {
    const port = await closedPort();
    let error;
    try {
      await fetch(`http://127.0.0.1:${port}/state`);
    } catch (e) {
      error = e;
    }
    assert.ok(error, "the fetch to a closed port did not fail");
    // What the runner stored before: no reason, no address, no port.
    assert.doesNotMatch(String(error.stack), /ECONNREFUSED/);
    const facts = errorFacts(error);
    assert.equal(facts.name, "TypeError");
    assert.equal(facts.message, "fetch failed");
    assert.equal(causeCode(facts), "ECONNREFUSED");
    const refused = facts.cause.find((c) => c.code === "ECONNREFUSED");
    assert.equal(refused.syscall, "connect");
    assert.equal(refused.address, "127.0.0.1");
    assert.equal(refused.port, port);
    assert.equal(
      causeText(facts),
      `TypeError: fetch failed (ECONNREFUSED 127.0.0.1:${port})`,
    );
  });

  it("walks nested causes, nearest first", () => {
    const reset = Object.assign(new Error("read ECONNRESET"), {
      code: "ECONNRESET",
      errno: -4077,
      syscall: "read",
    });
    const socket = Object.assign(new Error("other side closed"), {
      code: "UND_ERR_SOCKET",
      cause: reset,
    });
    const facts = errorFacts(new TypeError("fetch failed", { cause: socket }));
    assert.deepEqual(
      facts.cause.map((c) => c.code),
      ["UND_ERR_SOCKET", "ECONNRESET"],
    );
    assert.deepEqual(facts.cause[1], {
      name: "Error",
      message: "read ECONNRESET",
      code: "ECONNRESET",
      errno: -4077,
      syscall: "read",
    });
    assert.equal(causeCode(facts), "UND_ERR_SOCKET");
  });

  it("walks the errors of an aggregate cause", () => {
    const refused = (address) =>
      Object.assign(new Error(`connect ECONNREFUSED ${address}:8000`), {
        code: "ECONNREFUSED",
        syscall: "connect",
        address,
        port: 8000,
      });
    const aggregate = Object.assign(
      new AggregateError([refused("::1"), refused("127.0.0.1")], ""),
      { code: "ECONNREFUSED" },
    );
    const facts = errorFacts(
      new TypeError("fetch failed", { cause: aggregate }),
    );
    assert.deepEqual(
      facts.cause.map((c) => [c.name, c.address ?? null]),
      [
        ["AggregateError", null],
        ["Error", "::1"],
        ["Error", "127.0.0.1"],
      ],
    );
  });

  it("has an empty chain for an error with no cause, and for a non-error", () => {
    assert.deepEqual(errorFacts(new Error("serve did not start in 120 s")), {
      name: "Error",
      message: "serve did not start in 120 s",
      cause: [],
    });
    assert.deepEqual(errorFacts("boom"), {
      name: "string",
      message: "boom",
      cause: [],
    });
    assert.equal(causeCode(errorFacts("boom")), null);
    assert.equal(causeText(errorFacts(new Error("x"))), "Error: x");
  });

  it("stops on a cause that points back at itself", () => {
    const a = new Error("a");
    const b = new Error("b", { cause: a });
    a.cause = b;
    const facts = errorFacts(a);
    assert.deepEqual(
      facts.cause.map((c) => c.message),
      ["b", "a"],
    );
  });

  it("caps a long chain", () => {
    let e = new Error("leaf");
    for (let i = 0; i < 50; i++) e = new Error(`level ${i}`, { cause: e });
    assert.ok(errorFacts(e).cause.length <= 8);
  });
});

describe("budgetStop", () => {
  const budget = { maxRequests: 10, maxTokens: 1000, deadlineSeconds: 60 };
  const deadline = 1_000_000;

  it("is null under every limit, and at each limit exactly", () => {
    assert.equal(
      budgetStop({ requests: 3, tokens: 400 }, budget, deadline - 1, deadline),
      null,
    );
    assert.equal(
      budgetStop({ requests: 10, tokens: 1000 }, budget, deadline, deadline),
      null,
    );
  });

  it("names requests, tokens and deadline with what was seen and the limit", () => {
    assert.deepEqual(
      budgetStop({ requests: 11, tokens: 400 }, budget, 0, deadline),
      { kind: "requests", observed: 11, limit: 10 },
    );
    assert.deepEqual(
      budgetStop({ requests: 3, tokens: 1001 }, budget, 0, deadline),
      { kind: "tokens", observed: 1001, limit: 1000 },
    );
    assert.deepEqual(
      budgetStop(
        { requests: 3, tokens: 400 },
        budget,
        deadline + 2500,
        deadline,
      ),
      { kind: "deadline", observed: 63, limit: 60 },
    );
  });

  it("checks requests before tokens before the deadline", () => {
    const all = { requests: 11, tokens: 1001 };
    assert.equal(
      budgetStop(all, budget, deadline + 1, deadline).kind,
      "requests",
    );
    assert.equal(
      budgetStop({ ...all, requests: 1 }, budget, deadline + 1, deadline).kind,
      "tokens",
    );
  });

  it("prints as the runner always did", () => {
    assert.equal(
      budgetStopText({ kind: "requests", observed: 11, limit: 10 }),
      "requests 11 > 10",
    );
    assert.equal(
      budgetStopText({ kind: "tokens", observed: 1001, limit: 1000 }),
      "tokens 1001 > 1000",
    );
    assert.equal(
      budgetStopText({ kind: "deadline", observed: 63, limit: 60 }),
      "deadline 60s",
    );
  });

  it("records the kill with the budget that applied", () => {
    assert.deepEqual(
      killedRecord({ kind: "tokens", observed: 1001, limit: 1000 }, budget, 42),
      {
        kind: "tokens",
        observed: 1001,
        limit: 1000,
        budget,
        reason: "tokens 1001 > 1000",
        at: 42,
      },
    );
  });
});

describe("processedTokens", () => {
  it("is prompt plus completion: the cache counts are inside promptTokens", () => {
    const usage = {
      promptTokens: 900,
      completionTokens: 100,
      promptTokensDetails: { cachedTokens: 600, cacheWriteTokens: 200 },
    };
    assert.equal(processedTokens(usage), 1000);
    assert.equal(uncachedInputTokens(usage), 100);
  });

  it("is 0 for a missing or empty usage", () => {
    assert.equal(processedTokens(undefined), 0);
    assert.equal(processedTokens({}), 0);
    assert.equal(uncachedInputTokens(null), 0);
  });
});

describe("serveDied", () => {
  it("is true for a non-zero code and for a signal with no code", () => {
    assert.equal(serveDied({ code: 1, signal: null, at: 3 }), true);
    assert.equal(serveDied({ code: null, signal: "SIGKILL", at: 3 }), true);
  });

  it("is false for a clean exit and for a serve still running", () => {
    assert.equal(serveDied({ code: 0, signal: null, at: 3 }), false);
    assert.equal(serveDied(null), false);
  });

  it("says the code, the signal or both", () => {
    assert.equal(serveExitText({ code: 1, signal: null }), "code 1");
    assert.equal(
      serveExitText({ code: null, signal: "SIGKILL" }),
      "signal SIGKILL",
    );
    assert.equal(
      serveExitText({ code: 1, signal: "SIGTERM" }),
      "code 1, signal SIGTERM",
    );
  });
});
