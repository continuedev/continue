// Guards the shape of .github/dependabot.yml that keeps Dependabot quiet (roadmap row CI34).
// GitHub reports a bad file only on the repository's Dependabot page, after merge, so the
// keys this file relies on are checked here against the options reference.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const file = fileURLToPath(
  new URL("../../.github/dependabot.yml", import.meta.url),
);
const config = parse(readFileSync(file, "utf8"));
const entry = (ecosystem) => {
  const found = config.updates.filter(
    (u) => u["package-ecosystem"] === ecosystem,
  );
  assert.equal(found.length, 1, `one ${ecosystem} entry`);
  return found[0];
};

const COOLDOWN_KEYS = [
  "default-days",
  "semver-major-days",
  "semver-minor-days",
  "semver-patch-days",
  "include",
  "exclude",
];
// Ecosystems whose cooldown takes `default-days` only.
const NO_SEMVER_COOLDOWN = ["github-actions", "docker"];
const AI_SDK = ["ai", "@ai-sdk/*"];

test("the file parses as a version 2 config", () => {
  assert.equal(config.version, 2);
  assert.ok(Array.isArray(config.updates) && config.updates.length > 0);
});

test("npm and cargo run monthly with at most 3 open pull requests", () => {
  for (const ecosystem of ["npm", "cargo"]) {
    const e = entry(ecosystem);
    assert.equal(e.schedule.interval, "monthly", ecosystem);
    assert.equal(e["open-pull-requests-limit"], 3, ecosystem);
  }
});

test("version updates are off for gradle, pip and docker", () => {
  for (const ecosystem of ["gradle", "pip", "docker"]) {
    assert.equal(entry(ecosystem)["open-pull-requests-limit"], 0, ecosystem);
  }
});

test("every entry that raises version updates has an explicit cooldown", () => {
  for (const e of config.updates) {
    const ecosystem = e["package-ecosystem"];
    if (e["open-pull-requests-limit"] === 0) continue;
    assert.ok(e.cooldown, `${ecosystem} needs a cooldown block`);
    assert.ok(e.cooldown["default-days"] > 0, `${ecosystem} default-days`);
  }
});

test("cooldown blocks use only keys the ecosystem supports", () => {
  for (const e of config.updates) {
    const ecosystem = e["package-ecosystem"];
    for (const key of Object.keys(e.cooldown ?? {})) {
      assert.ok(COOLDOWN_KEYS.includes(key), `${ecosystem}: unknown ${key}`);
      if (NO_SEMVER_COOLDOWN.includes(ecosystem)) {
        assert.ok(!key.startsWith("semver-"), `${ecosystem}: ${key}`);
      }
    }
  }
});

test("ai and @ai-sdk/* move together, majors included, in one group", () => {
  const groups = entry("npm").groups;
  const names = Object.keys(groups);
  assert.deepEqual(groups["ai-sdk"].patterns, AI_SDK);
  assert.equal(groups["ai-sdk"]["update-types"], undefined);
  assert.ok(names.indexOf("ai-sdk") < names.indexOf("npm-minor-patch"));
  assert.deepEqual(groups["npm-minor-patch"]["exclude-patterns"], AI_SDK);
});

test("every ignore entry names a dependency", () => {
  for (const e of config.updates) {
    for (const rule of e.ignore ?? []) {
      assert.equal(typeof rule["dependency-name"], "string");
    }
  }
});

// The job that runs this file installs the root package only, so a package that is there
// just because some other dependency lists it can disappear with that dependency's next release.
test("every package this file imports is declared in the root package.json", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const { devDependencies } = JSON.parse(read("../../package.json"));
  const imported = [
    ...read(import.meta.url).matchAll(/^import .* from "([^"]+)";$/gm),
  ]
    .map((match) => match[1])
    .filter((name) => !name.startsWith("node:"));
  assert.ok(imported.includes("yaml"));
  for (const name of imported) {
    assert.ok(name in devDependencies, `${name} is not a root devDependency`);
  }
});
