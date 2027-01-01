import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  hasOpenssl,
  startTlsProxyFixture,
  type TlsProxyFixture,
} from "../test-helpers/tlsProxyFixture.js";

import { chainSummary, doctorCommand, maskProxyUrl } from "./doctor.js";

const ENV = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "NO_PROXY",
  "no_proxy",
];

describe("maskProxyUrl", () => {
  it("never shows credentials", () => {
    const masked = maskProxyUrl("http://alice:hunter2@proxy.corp:3128");
    expect(masked).toBe("http://***@proxy.corp:3128");
    expect(masked).not.toMatch(/alice|hunter2/);
    expect(maskProxyUrl("http://proxy.corp:3128")).toBe(
      "http://proxy.corp:3128",
    );
    expect(maskProxyUrl("alice:hunter2@nonsense")).not.toMatch(/hunter2/);
  });
});

describe("chainSummary", () => {
  it("stops at a self-signed root and does not loop", () => {
    const root: any = {
      subject: { CN: "Root" },
      issuer: { CN: "Root" },
      valid_to: "Jan 1 2030",
      fingerprint256: "AA:BB",
    };
    root.issuerCertificate = root;
    const leaf: any = {
      subject: { CN: "leaf" },
      issuer: { CN: "Root" },
      valid_to: "Jan 1 2027",
      fingerprint256: "CC:DD",
      issuerCertificate: root,
    };
    expect(chainSummary(leaf).map((c) => c.subject)).toEqual(["leaf", "Root"]);
  });
});

describe.skipIf(!hasOpenssl())("doctor network", () => {
  let fixture: TlsProxyFixture;
  beforeAll(async () => {
    fixture = await startTlsProxyFixture();
  });
  afterAll(async () => fixture.close());
  beforeEach(() => {
    for (const k of ENV) delete process.env[k];
  });

  it("reports the route, the result and the certificate chain, masking proxy credentials", async () => {
    const lines: string[] = [];
    const proxy = fixture.proxyUrl.replace("http://", "http://alice:hunter2@");
    const code = await doctorCommand("network", [fixture.url], {
      write: (l) => lines.push(l),
      requestOptions: {
        proxy,
        caBundlePath: fixture.caPath,
        useSystemCa: false,
      },
    });
    const out = lines.join("\n");
    expect(code).toBe(0);
    expect(out).toContain("via proxy http://***@127.0.0.1:");
    expect(out).toContain("HTTP 200");
    expect(out).toMatch(/cert 0: localhost \(issuer Test Inspection Root/);
    expect(out).not.toMatch(/alice|hunter2/);
  });

  it("explains an untrusted certificate", async () => {
    const lines: string[] = [];
    const code = await doctorCommand("network", [fixture.url], {
      write: (l) => lines.push(l),
      requestOptions: { proxy: fixture.proxyUrl, useSystemCa: false },
    });
    const out = lines.join("\n");
    expect(code).toBe(1);
    expect(out).toContain("failed");
    expect(out).toContain("hint:");
  });

  it("prints usage for an unknown topic", async () => {
    const lines: string[] = [];
    expect(
      await doctorCommand("other", [], { write: (l) => lines.push(l) }),
    ).toBe(1);
    expect(lines[0]).toContain("Usage");
  });

  it("lists the two hosts the terminal agent contacts on its own, with when and how to turn them off", async () => {
    const lines: string[] = [];
    await doctorCommand("network", [], {
      write: (l) => lines.push(l),
      modelInfo: { policy: "automatic", refreshHours: 24 },
    });
    const out = lines.join("\n");
    expect(out).toContain("Requests the terminal agent makes on its own");
    expect(out).toContain("Model information updates: automatic");
    expect(out).toMatch(
      /openrouter\.ai\s+GET https:\/\/openrouter\.ai\/api\/v1\/models\n.*only while a configured model uses the openrouter provider/,
    );
    expect(out).toMatch(
      /models\.dev\s+GET https:\/\/models\.dev\/api\.json\n.*only while the run's model has no price/,
    );
    expect(out).toContain("modelCatalog: off");
    expect(out).toContain("CONTINUOUS_MODEL_INFO_UPDATES=off");
    expect(out).toContain("PRIVACY.md");
  });

  it("says so when model information updates are off or manual", async () => {
    const off: string[] = [];
    await doctorCommand("network", [], {
      write: (l) => off.push(l),
      modelInfo: { policy: "off", refreshHours: 24 },
    });
    expect(off.join("\n")).toContain("Model information updates: off");
    expect(off.filter((l) => /when: never/.test(l))).toHaveLength(2);
    const manual: string[] = [];
    await doctorCommand("network", [], {
      write: (l) => manual.push(l),
      modelInfo: { policy: "ask", refreshHours: 24 },
    });
    const out = manual.join("\n");
    expect(out).toContain("Model information updates: manual");
    expect(out).toContain(
      "when: only when you run `continuous models refresh`",
    );
    expect(manual.filter((l) => /when: never/.test(l))).toHaveLength(1);
  });

  it("checks no host by default and prints usage", async () => {
    const lines: string[] = [];
    expect(
      await doctorCommand("network", [], { write: (l) => lines.push(l) }),
    ).toBe(0);
    const out = lines.join(" | ");
    expect(out).toContain("Usage: continuous doctor network <url...>");
    expect(out).not.toContain("continue.dev");
    expect(out).not.toContain("route:");
  });
});
