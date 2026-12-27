import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CA_BUNDLE_VARS, envFilePath, stdioServerEnv } from "./stdioEnv";

const source = {
  HOME: "/home/u",
  Https_Proxy: "http://proxy:3128",
  SECRET_TOKEN: "never",
};
const context = {
  source,
  commonNames: ["HOME"],
  platform: "win32" as const,
};

/** A working directory that is not the test's own; nothing is read from it. */
const cwd = path.resolve(os.tmpdir(), "stdio-env-server");

describe("stdioServerEnv", () => {
  it("hands over only the common variables when nothing is set", () => {
    expect(stdioServerEnv({}, context)).toEqual({ HOME: "/home/u" });
  });

  it("passes the named variables, ignoring case on Windows only", () => {
    const options = { envPassthrough: ["HTTPS_PROXY", "NOT_THERE"] };
    expect(stdioServerEnv(options, context)).toEqual({
      HOME: "/home/u",
      HTTPS_PROXY: "http://proxy:3128",
    });
    expect(stdioServerEnv(options, { ...context, platform: "linux" })).toEqual({
      HOME: "/home/u",
    });
  });

  it("reads the env file from the working directory, and `env` wins", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stdio-env-"));
    fs.writeFileSync(path.join(dir, ".env"), "A=file\nB=file\n");
    const env = stdioServerEnv(
      { envFile: ".env", env: { B: "set" } },
      { ...context, cwd: dir },
    );
    expect(env).toMatchObject({ A: "file", B: "set" });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("names the env file it cannot read", () => {
    expect(() => stdioServerEnv({ envFile: "missing.env" }, context)).toThrow(
      /missing\.env/,
    );
  });

  it("tells a folder from a missing env file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stdio-env-"));
    try {
      expect(() => stdioServerEnv({ envFile: dir }, context)).toThrow(
        /is a folder/,
      );
      expect(() =>
        stdioServerEnv({ envFile: path.join(dir, "missing.env") }, context),
      ).toThrow(/was not found/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gives the standard variables to the person's own servers only", () => {
    const own = { configSource: "user" as const };
    expect(stdioServerEnv(own, context)).toMatchObject({
      HTTPS_PROXY: "http://proxy:3128",
    });
    // Windows: one variable, however it is spelled
    expect(Object.keys(stdioServerEnv(own, context))).toHaveLength(2);
    expect(stdioServerEnv(own, context)).not.toHaveProperty("SECRET_TOKEN");
    for (const options of [
      {},
      { configSource: "workspace" as const },
      { ...own, projectTrust: "required" as const },
      { ...own, envDefaults: false },
      { ...own, envDefaultNames: [] },
    ]) {
      expect(stdioServerEnv(options, context)).toEqual({ HOME: "/home/u" });
    }
  });

  it("lets a server's CA bundle replace an inherited certificate variable", () => {
    const env = stdioServerEnv(
      {
        configSource: "user",
        requestOptions: { caBundlePath: "corp.pem" },
      },
      { ...context, cwd, source: { SSL_CERT_FILE: "inherited.pem" } },
    );
    expect(env.SSL_CERT_FILE).toBe(path.resolve(cwd, "corp.pem"));
  });

  it("puts a CA bundle in the variables nothing else set", () => {
    const env = stdioServerEnv(
      {
        env: { SSL_CERT_FILE: "mine.pem" },
        requestOptions: { caBundlePath: ["corp.pem"] },
      },
      { ...context, cwd },
    );
    expect(env.SSL_CERT_FILE).toBe("mine.pem");
    for (const name of CA_BUNDLE_VARS.filter((n) => n !== "SSL_CERT_FILE")) {
      expect(env[name]).toBe(path.resolve(cwd, "corp.pem"));
    }
  });

  it("refuses a list of CA bundles and says what to write instead", () => {
    const start = () =>
      stdioServerEnv(
        { requestOptions: { caBundlePath: ["corp.pem", "other.pem"] } },
        { ...context, cwd },
      );
    expect(start).toThrow(
      "A local MCP server takes one CA bundle file, and caBundlePath lists 2. Put the certificates in one PEM file and name that file.",
    );
  });

  it("leaves an absolute CA bundle path as written", () => {
    const bundle = path.resolve(cwd, "roots", "corp.pem");
    const env = stdioServerEnv(
      { requestOptions: { caBundlePath: bundle } },
      { ...context, cwd: path.resolve(cwd, "elsewhere") },
    );
    for (const name of CA_BUNDLE_VARS) expect(env[name]).toBe(bundle);
  });

  describe("the inherited SSL_CERT_DIR", () => {
    const own = { configSource: "user" as const };
    const bundled = { ...own, requestOptions: { caBundlePath: "corp.pem" } };
    const linux = {
      source: { SSL_CERT_DIR: "/etc/ssl/certs" },
      commonNames: [],
      platform: "linux" as const,
      cwd,
    };

    it("passes to a server of the person's own that has no bundle", () => {
      expect(stdioServerEnv(own, linux).SSL_CERT_DIR).toBe("/etc/ssl/certs");
    });

    it("does not pass beside a configured bundle", () => {
      const env = stdioServerEnv(bundled, linux);
      expect(env).not.toHaveProperty("SSL_CERT_DIR");
      expect(env.SSL_CERT_FILE).toBe(path.resolve(cwd, "corp.pem"));
    });

    it("stays when the person names it for the server", () => {
      expect(
        stdioServerEnv({ ...bundled, envPassthrough: ["SSL_CERT_DIR"] }, linux)
          .SSL_CERT_DIR,
      ).toBe("/etc/ssl/certs");
      expect(
        stdioServerEnv({ ...bundled, env: { SSL_CERT_DIR: "/mine" } }, linux)
          .SSL_CERT_DIR,
      ).toBe("/mine");
    });

    it("goes under any spelling on Windows, and stays under the person's own", () => {
      const windows = {
        ...linux,
        source: { ssl_cert_dir: "C:\\certs" },
        commonNames: ["ssl_cert_dir"],
        platform: "win32" as const,
      };
      expect(stdioServerEnv(own, windows).ssl_cert_dir).toBe("C:\\certs");
      const env = stdioServerEnv(bundled, windows);
      expect(
        Object.keys(env).filter((k) => k.toLowerCase() === "ssl_cert_dir"),
      ).toEqual([]);
      expect(
        stdioServerEnv(
          { ...bundled, env: { Ssl_Cert_Dir: "C:\\mine" } },
          windows,
        ),
      ).toMatchObject({ Ssl_Cert_Dir: "C:\\mine" });
    });
  });

  describe("a path under the home folder", () => {
    const saved = {
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
    };
    let home: string;

    beforeEach(() => {
      home = fs.mkdtempSync(path.join(os.tmpdir(), "stdio-home-"));
      process.env.HOME = home;
      process.env.USERPROFILE = home;
    });

    afterEach(() => {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      fs.rmSync(home, { recursive: true, force: true });
    });

    it("reads `~/file.env` from the home folder, not the working directory", () => {
      fs.writeFileSync(path.join(home, "server.env"), "FROM_HOME=yes\n");
      expect(envFilePath("~/server.env", cwd)).toBe(
        path.join(os.homedir(), "server.env"),
      );
      const env = stdioServerEnv(
        { envFile: "~/server.env" },
        { ...context, cwd },
      );
      expect(env.FROM_HOME).toBe("yes");
    });

    it("puts a `~/` CA bundle under the home folder", () => {
      const env = stdioServerEnv(
        { requestOptions: { caBundlePath: "~/roots/corp.pem" } },
        { ...context, cwd },
      );
      expect(env.SSL_CERT_FILE).toBe(
        path.join(os.homedir(), "roots", "corp.pem"),
      );
    });

    it("reads `~\\` as the home folder when the context says Windows", () => {
      fs.writeFileSync(path.join(home, "server.env"), "FROM_HOME=yes\n");
      const env = stdioServerEnv(
        {
          envFile: "~\\server.env",
          requestOptions: { caBundlePath: "~\\corp.pem" },
        },
        { ...context, cwd },
      );
      expect(env.FROM_HOME).toBe("yes");
      expect(env.SSL_CERT_FILE).toBe(path.join(os.homedir(), "corp.pem"));
    });

    it("reads `~\\` as a file name when the context says otherwise", () => {
      const env = stdioServerEnv(
        { requestOptions: { caBundlePath: "~\\corp.pem" } },
        { ...context, platform: "linux", cwd },
      );
      expect(env.SSL_CERT_FILE).toBe(path.resolve(cwd, "~\\corp.pem"));
    });

    it("leaves a name that only starts with `~` under the working directory", () => {
      expect(envFilePath("~server.env", cwd)).toBe(
        path.resolve(cwd, "~server.env"),
      );
    });
  });

  describe("names that differ only in case", () => {
    const proxySource = { HTTPS_PROXY: "http://proxy:1" };
    const options = {
      configSource: "user" as const,
      envPassthrough: ["https_proxy"],
    };

    it("keeps one proxy variable on Windows, the person's own", () => {
      const env = stdioServerEnv(options, {
        source: proxySource,
        commonNames: [],
        platform: "win32",
      });
      expect(env).toEqual({ https_proxy: "http://proxy:1" });
    });

    it("keeps both on other platforms", () => {
      const env = stdioServerEnv(options, {
        source: { HTTPS_PROXY: "http://proxy:1", https_proxy: "http://mine:2" },
        commonNames: [],
        platform: "linux",
      });
      expect(env.HTTPS_PROXY).toBe("http://proxy:1");
      expect(env.https_proxy).toBe("http://mine:2");
    });

    it("does not add a CA bundle variable twice on Windows", () => {
      const env = stdioServerEnv(
        {
          env: { ssl_cert_file: "mine.pem" },
          requestOptions: { caBundlePath: "corp.pem" },
        },
        { source: {}, commonNames: [], platform: "win32", cwd },
      );
      const keys = Object.keys(env).filter(
        (k) => k.toLowerCase() === "ssl_cert_file",
      );
      expect(keys).toEqual(["ssl_cert_file"]);
      expect(env.ssl_cert_file).toBe("mine.pem");
    });
  });
});
