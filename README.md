<h1 align="center">Aivenue</h1>

<p align="center">Open-source AI coding agent for VS Code, JetBrains, and the terminal</p>

<div align="center">

<a href="https://opensource.org/licenses/Apache-2.0"><img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg" /></a>
<a href="https://docs.aivenue.dev"><img src="https://img.shields.io/badge/Docs-docs.aivenue.dev-blue" /></a>

</div>

<p align="center">
  <img src="media/github-readme.png" alt="Banner" />
</p>

## About this fork

Aivenue is a community fork of [Continue](https://github.com/continuedev/continue). Continue was discontinued and its repository is no longer maintained, so Aivenue picks up where it left off: fixing bugs, keeping dependencies and model support current, and continuing development.

Configuration lives in `~/.aivenue` (previously `~/.continue`). To carry over an existing setup, copy your old folder:

```bash
cp -r ~/.continue ~/.aivenue
```

## What's included

| Component                              | Description                                    |
| -------------------------------------- | ---------------------------------------------- |
| [VS Code extension](extensions/vscode) | Agent, chat, edit, and autocomplete in VS Code |
| [JetBrains plugin](extensions/intellij) | The same features in IntelliJ-based IDEs       |
| [CLI](extensions/cli) (`cn`)           | Terminal coding agent with a headless mode     |

## Getting started

Aivenue is not published to the extension marketplaces or npm yet, so you need to build it from source. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, debugging, and packaging a `.vsix`.

## Documentation

The documentation source is in [`docs/`](docs) and is published at [docs.aivenue.dev](https://docs.aivenue.dev).

## Contributing

Bug reports and pull requests are welcome. Please [open an issue](https://github.com/itslowis/aivenue/issues) first for anything non-trivial.

## Acknowledgements

Aivenue is built on the work of the Continue team and its [contributors](https://github.com/continuedev/continue/graphs/contributors).

## License

[Apache 2.0](LICENSE). Original work © 2023-2026 Continue Dev, Inc.
