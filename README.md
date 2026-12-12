# Continue — VS Code Extension

This fork is focused on the **Continue Visual Studio Code extension**. The CLI and JetBrains extension have been removed, along with their standalone build, documentation, and tooling.

## Repository layout

- `extensions/vscode` — VS Code extension source, tests, packaging, and marketplace metadata.
- `gui` — React webview bundled into the VS Code extension.
- `core` — shared agent, model, context, indexing, and runtime functionality used by the extension.
- `packages` — shared configuration and utility packages required by the extension and core.
- `sync` — native codebase synchronization module used by the extension.
- `scripts/util` — shared build utilities used by the VS Code packaging scripts.

The shared runtime and packages are intentionally retained: they are dependencies of the VS Code extension, not separate products in this fork.

## Development

Use Node.js `>=20.20.1`.

Install the extension, core, and GUI dependencies from their respective directories, then use the scripts in `extensions/vscode/package.json` to build, test, and package the extension. The packaging process builds the GUI webview and copies it into `extensions/vscode/gui`.

For extension-specific instructions, see [extensions/vscode/README.md](extensions/vscode/README.md).

## Upstream

This repository is a focused fork of [Continue](https://github.com/continuedev/continue). It retains the upstream Apache-2.0 license; see [LICENSE](LICENSE).
