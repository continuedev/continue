import { describe, expect, it } from "vitest";
import type { ShellKind } from "../../util/shell";
import { protectedCommandHit } from "./protectedCall";

/**
 * The network-path check reads the words of every candidate as well as the
 * raw text, so a UNC path the shell would open is seen however it is quoted.
 */
const LDQ = "\u201c";
const RDQ = "\u201d";
const LSQ = "\u2018";
const RSQ = "\u2019";
const HOME = "C:/Users/me";
const UNC = "\\\\host\\share\\f.txt";

const hit = (command: string, shell?: ShellKind, skip: "network"[] = []) =>
  protectedCommandHit(command, HOME, skip, "C:/work", shell);

describe("a network path in a command", () => {
  it.each<[string, ShellKind | undefined]>([
    [`Get-Content ${LDQ}${UNC}${RDQ}`, "powershell"],
    [`Get-Content ${LDQ}${UNC}${RDQ}`, undefined],
    [`Get-Content ${LDQ}${UNC}${RDQ}`, "unknown"],
    [`Get-Content ${LSQ}${UNC}${RSQ}`, "powershell"],
    [`Get-Content ${LSQ}${UNC}${RSQ}`, undefined],
    [`dir ${LDQ}//host/share/f.txt${RDQ}`, "powershell"],
  ])("is seen in curly quotes: %j (%s)", (command, shell) => {
    expect(hit(command, shell)?.kind).toBe("network");
  });

  it("reports the curly-quoted path without its quotes", () => {
    expect(hit(`Get-Content ${LDQ}${UNC}${RDQ}`, "powershell")).toEqual({
      kind: "network",
      path: UNC,
    });
  });

  it("a POSIX shell keeps curly quotes as ordinary characters", () => {
    // In bash the word starts with the quote character: a relative file name
    expect(hit(`cat ${LDQ}//host/share/f.txt${RDQ}`, "bash")).toBeUndefined();
    expect(hit(`cat ${LSQ}//host/share/f.txt${RSQ}`, "zsh")).toBeUndefined();
  });

  it("stays off for the curly-quoted form when the rule is switched off", () => {
    const command = `Get-Content ${LDQ}${UNC}${RDQ}`;
    expect(hit(command, "powershell", ["network"])).toBeUndefined();
    expect(hit(command, undefined, ["network"])).toBeUndefined();
  });

  it("is seen after an option's equals sign", () => {
    expect(hit("robocopy --path=\\\\host\\share\\d x", "powershell")).toEqual({
      kind: "network",
      path: "\\\\host\\share\\d",
    });
    expect(hit("tool --src=//host/share/d", "bash")?.kind).toBe("network");
  });

  it.each([
    "msbuild /p:OutDir=\\\\host\\share\\o",
    "cmake -DCMAKE_INSTALL_PREFIX=//host/share/p",
    "make DESTDIR=//host/share/d",
  ])("is seen after the equals sign of an option or assignment: %j", (c) => {
    expect(hit(c, "powershell")?.kind).toBe("network");
  });

  it.each<[string, ShellKind | undefined]>([
    [`Get-Content -Path:${UNC}`, "powershell"],
    [`Get-Content -Path:${UNC}`, undefined],
    [`Get-Content -Path:"${UNC}"`, "powershell"],
    [`Get-Content -Path:${LDQ}${UNC}${RDQ}`, "powershell"],
  ])("is seen attached to a parameter with a colon: %j (%s)", (c, shell) => {
    expect(hit(c, shell)).toEqual({ kind: "network", path: UNC });
  });

  it.each<[string, ShellKind | undefined]>(
    [
      "sed 's/=//g;s/,/ /g' f",
      "sed 's/a=//;s/b//' f",
      "echo 'x' | sed 's|=//|/|'",
      "find . -exec sed -i s/a=//\\;s/b// {} +",
      // As typed: four backslashes, which bash reads as two
      String.raw`grep "\\\\d+\\." f`,
      String.raw`grep "\\\\s*\\(" f`,
      String.raw`grep "\\\\(\\d" f`,
    ].flatMap((c): [string, ShellKind | undefined][] => [
      [c, "bash"],
      [c, "powershell"],
      [c, undefined],
    ]),
  )("does not take sed or regex text for a network path: %j (%s)", (c, s) => {
    expect(hit(c, s)?.kind).not.toBe("network");
  });

  // A dequoted word of this shape cannot be told from host `n`, share `t`
  it("still asks where a regex reads exactly as a UNC path", () => {
    const command = String.raw`printf "\\\\n\\t"`;
    expect(hit(command, "bash")?.kind).toBe("network");
  });

  it.each([
    "\\\\?\\UNC\\host\\share\\f",
    "\\\\host@SSL@443\\DavWWWRoot\\f",
    "\\\\$env:SERVER\\share",
    "\\\\${SERVER}\\share",
  ])("is seen with an unusual host in curly quotes: %j", (path) => {
    expect(hit(`dir ${LDQ}${path}${RDQ}`, "powershell")?.kind).toBe("network");
  });

  it("is seen where bash escapes each backslash", () => {
    // bash hands the program \\host\share\f
    expect(hit("cat \\\\\\\\host\\\\share\\\\f", "bash")?.kind).toBe("network");
  });

  // PowerShell runs the subexpression and uses what it prints as the host
  it.each([
    `Get-Content ${LDQ}\\\\$(hostname)\\c$\\f.txt${RDQ}`,
    `Get-Content ${LSQ}\\\\$(hostname)\\share\\f.txt${RSQ}`,
    "Get-Content -Path:\\\\$(hostname)\\c$\\f.txt",
    `Get-Content ${LDQ}\\\\$($h)\\c$\\f.txt${RDQ}`,
    `Get-Content ${LDQ}\\\\$($env:COMPUTERNAME)\\c$\\f.txt${RDQ}`,
    `Get-Content ${LDQ}\\\\fs$(1+1)\\share\\f.txt${RDQ}`,
    `Get-Content ${LDQ}\\\\$((hostname))\\share\\f.txt${RDQ}`,
    `Get-Content ${LDQ}\\\\$(Get-Content host.txt)\\share\\f.txt${RDQ}`,
    "robocopy --path=\\\\$(hostname)\\share\\d x",
    `dir ${LDQ}//$(hostname)/share/f.txt${RDQ}`,
  ])("is seen when the host is a subexpression: %j", (command) => {
    expect(hit(command, "powershell")?.kind).toBe("network");
    expect(hit(command, undefined)?.kind).toBe("network");
    expect(hit(command, "powershell", ["network"])).toBeUndefined();
  });

  it.each([
    'Get-Content "\\\\$(hostname)\\c$\\f.txt"',
    "Get-Content \\\\$(hostname)\\c$\\f.txt",
  ])("still sees a subexpression host in the raw text: %j", (command) => {
    expect(hit(command, "powershell")?.kind).toBe("network");
  });

  // Parentheses nested to any depth, and a braced variable with a drive-like name
  it.each([
    `Get-Content ${LDQ}\\\\$(((hostname)))\\share\\f.txt${RDQ}`,
    `Get-Content ${LDQ}\\\\$( (a) (b (c)) )\\share\\f.txt${RDQ}`,
    `Get-Content ${LDQ}\\\\$((Get-Item (Join-Path a (b c))).Name)\\share\\f.txt${RDQ}`,
    `Get-Content ${LDQ}\\\\\${env:COMPUTERNAME}\\share\\f.txt${RDQ}`,
    `Get-Content ${LSQ}\\\\\${env:COMPUTERNAME}\\c$\\f.txt${RSQ}`,
    "Get-Content -Path:\\\\${env:COMPUTERNAME}\\share\\f.txt",
    `Get-Content ${LDQ}\\\\fs-\${env:SITE}.corp.local\\share\\f.txt${RDQ}`,
    "robocopy --path=\\\\$((hostname).ToLower())\\share\\d x",
  ])("is seen with a nested or braced host: %j", (command) => {
    expect(hit(command, "powershell")?.kind).toBe("network");
    expect(hit(command, undefined)?.kind).toBe("network");
    expect(hit(command, "unknown")?.kind).toBe("network");
    expect(hit(command, "powershell", ["network"])).toBeUndefined();
  });

  it("reports the whole path when a space split the subexpression", () => {
    const path = "\\\\$(Get-Content host.txt)\\share\\f.txt";
    expect(hit(`Get-Content ${LDQ}${path}${RDQ}`, "powershell")).toEqual({
      kind: "network",
      path,
    });
  });

  // Only PowerShell words are joined across a space. Most of these are no path in any shell.
  // `ls //$(hostname -s)/share/f` is one in a POSIX shell: a known gap, pinned so a change to it is deliberate.
  const SPLIT_WORDS = [
    "echo //$(date +%s)",
    "echo a //$(id -u",
    "ls //$(hostname -s)/share/f",
    "echo \\\\$(hostname -s)\\share",
    "curl https://example.com/a --next //$(id -u)",
    `cat ${LDQ}//$(hostname -s)/share/f${RDQ}`,
    "git log --grep=//$(git config user.name)",
  ];
  it.each(
    SPLIT_WORDS.flatMap((command) =>
      (["bash", "zsh", "sh", "cmd"] as ShellKind[]).map(
        (shell) => [command, shell] as const,
      ),
    ),
  )("a word cut inside $( is no network path: %j (%s)", (command, shell) => {
    expect(hit(command, shell)?.kind).not.toBe("network");
  });

  // The subexpression closes and no share follows it: text, not a path
  it.each([
    `node -e ${LDQ}//$(x y) comment${RDQ}`,
    'node -e "//$(x y) comment"',
    "Write-Output //$(Get-Date -Format yyyy)",
    `Write-Output ${LDQ}\\\\$(Get-Date -Format yyyy)${RDQ}`,
    "echo //$(date +%s)",
  ])("a closed subexpression with no share after it: %j", (command) => {
    expect(hit(command, "powershell")).toBeUndefined();
    expect(hit(command, undefined)).toBeUndefined();
  });

  // A host with a letter or digit outside the basic plane is two code units a character
  it.each([
    `Get-Content -Path:\\\\ev\u{1D422}l.com\\share\\f`,
    `Get-Content ${LDQ}\\\\ev\u{1D422}l.com\\share\\f${RDQ}`,
    `Get-Content ${LSQ}\\\\srv\u{20000}\\share\\f${RSQ}`,
    `Get-Content -Path:\\\\srv\u{1D7D9}\\share\\f`,
    `robocopy --path=\\\\\u{1D41F}s.corp\\share\\d x`,
    `dir ${LDQ}//ev\u{1D422}l.com/share/f${RDQ}`,
  ])("is seen with an astral-plane character in the host: %j", (command) => {
    expect(hit(command, "powershell")?.kind).toBe("network");
    expect(hit(command, undefined)?.kind).toBe("network");
    expect(hit(command, "powershell", ["network"])).toBeUndefined();
  });

  it("reports the whole path of an astral-plane host", () => {
    const path = `\\\\ev\u{1D422}l.com\\share\\f`;
    expect(hit(`Get-Content -Path:${path}`, "powershell")).toEqual({
      kind: "network",
      path,
    });
    expect(hit(`tool --src=//srv\u{20000}/share/d`, "bash")).toEqual({
      kind: "network",
      path: `//srv\u{20000}/share/d`,
    });
  });

  // A subexpression closed within one word is a host in a POSIX shell too: Git Bash opens `//host/share`
  it.each<[string, string]>([
    ["tool --src=//$(hostname)/share/d", "//$(hostname)/share/d"],
    ["SRC=//$(hostname)/share/d tool", "//$(hostname)/share/d"],
    ["cat //$(hostname)/share/f", "//$(hostname)/share/f"],
    // docker's `//$(pwd)` idiom asks in both forms, so the attached value agrees with the spaced one
    ["docker run -v //$(pwd)/x:/x img", "//$(pwd)/x:/x"],
    ["docker run --volume=//$(pwd)/src:/app img", "//$(pwd)/src:/app"],
  ])("is seen in a POSIX shell with a subexpression host: %j", (c, path) => {
    for (const shell of ["bash", "zsh", "sh"] as const) {
      expect(hit(c, shell)).toEqual({ kind: "network", path });
      expect(hit(c, shell, ["network"])).toBeUndefined();
    }
  });

  it.each([
    `Get-Content ${LDQ}\\\\$(a | b; c)\\share\\f.txt${RDQ}`,
    "Get-Content -Path:\\\\$(a | b; c)\\share\\f.txt",
    `Get-Content ${LDQ}\\\\$(Get-Content host.txt).corp.local\\share\\f.txt${RDQ}`,
    `dir ${LDQ}//$(hostname -s)/share/f${RDQ}`,
  ])("is seen when the subexpression holds spaces: %j", (command) => {
    expect(hit(command, "powershell")?.kind).toBe("network");
    expect(hit(command, undefined)?.kind).toBe("network");
  });

  // PowerShell does not run a command whose subexpression never closes
  it.each([`Get-Content ${LDQ}\\\\$(Get-Content host.txt`, "echo a //$(id -u"])(
    "a subexpression that never closes is no host: %j",
    (command) => {
      for (const shell of ["powershell", "bash", undefined] as const) {
        expect(hit(command, shell)).toBeUndefined();
      }
    },
  );

  it.each([
    "grep -E 'x=\\\\$(' f",
    "Select-String -Pattern:\\\\$ f",
    "sed 's/a=\\\\$//' f",
  ])("does not take regex text %j for a subexpression host", (command) => {
    expect(hit(command, "powershell")?.kind).not.toBe("network");
    expect(hit(command, "bash")?.kind).not.toBe("network");
  });

  it.each<[string, ShellKind | undefined, string]>([
    ["dir \\\\host\\share", "powershell", "\\\\host\\share"],
    ["dir \\\\host\\share", undefined, "\\\\host\\share"],
    ["ls //host/share", "bash", "//host/share"],
    ['type "\\\\host\\share\\f.txt"', "cmd", "\\\\host\\share\\f.txt"],
    ["cat '//host/share/f'", "bash", "//host/share/f"],
    ["ls /net/host/x", "bash", "/net/host/x"],
    // The raw text is read whatever the shell: bash would unescape this one
    ["cat \\\\host\\share", "bash", "\\\\host\\share"],
  ])("still reports %j (%s) as %j", (command, shell, path) => {
    expect(hit(command, shell)).toEqual({ kind: "network", path });
  });

  it.each<[string, ShellKind | undefined]>([
    ["curl https://host/x", "bash"],
    ["curl https://host/x", "powershell"],
    ["curl --url=https://host/x", "bash"],
    ["Invoke-WebRequest -Uri https://host/x", "powershell"],
    ["sed s//x/g f", "bash"],
    ["echo // comment", "bash"],
    ["echo // comment", undefined],
    ['node -e "// a comment"', "bash"],
    ["git clone https://github.com/a/b", undefined],
    ["ls a//b/c", "bash"],
    ["dir C:\\work\\src", "powershell"],
  ])("does not take %j (%s) for a network path", (command, shell) => {
    expect(hit(command, shell)?.kind).not.toBe("network");
  });
});
