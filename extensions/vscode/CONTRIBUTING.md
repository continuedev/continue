# Aivenue VS Code Extension

This is the Aivenue VS Code Extension. Its primary jobs are

1. Implement the IDE side of the Aivenue IDE protocol, allowing a Aivenue server to interact natively in an IDE. This happens in `src/aivenueIdeClient.ts`.
2. Open the Aivenue React app in a side panel. The React app's source code lives in the `gui` directory. The panel is opened by the `aivenue.openAivenueGUI` command, as defined in `src/commands.ts`.

# How to run the extension

See [Environment Setup](../../CONTRIBUTING.md#environment-setup)

# How to run and debug tests

After following the setup in [Environment Setup](../../CONTRIBUTING.md#environment-setup) you can run the `Extension (VSCode)` launch configuration in VS Code.
