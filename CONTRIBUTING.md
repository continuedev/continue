# Contributing to Aivenue

## Table of Contents

- [Contributing to Aivenue](#contributing-to-aivenue)
  - [Table of Contents](#table-of-contents)
- [❤️ Ways to Contribute](#️-ways-to-contribute)
  - [🐛 Report Bugs](#-report-bugs)
  - [✨ Suggest Enhancements](#-suggest-enhancements)
  - [📖 Updating / Improving Documentation](#-updating--improving-documentation)
    - [Running the Documentation Server Locally](#running-the-documentation-server-locally)
      - [Method 1: NPM Script](#method-1-npm-script)
      - [Method 2: VS Code Task](#method-2-vs-code-task)
  - [🧑‍💻 Contributing Code](#-contributing-code)
    - [Environment Setup](#environment-setup)
      - [Pre-requisites](#pre-requisites)
      - [Fork the Aivenue Repository](#fork-the-aivenue-repository)
      - [VS Code](#vs-code)
        - [Debugging](#debugging)
      - [JetBrains](#jetbrains)
    - [Our Git Workflow](#our-git-workflow)
    - [Development Workflow](#development-workflow)
    - [Formatting](#formatting)
    - [Theme Colors](#theme-colors)
    - [Testing](#testing)
    - [Review Process](#review-process)
    - [Getting Help](#getting-help)
  - [Contributing new LLM Providers/Models](#contributing-new-llm-providersmodels)
    - [Adding an LLM Provider](#adding-an-llm-provider)
    - [Adding Models](#adding-models)

# ❤️ Ways to Contribute

Aivenue is a fork of [Continue](https://github.com/continuedev/continue), which is no longer maintained. Bug fixes,
dependency updates, and new model support are all welcome.

## 🐛 Report Bugs

If you find a bug, please [create an issue](https://github.com/itslowis/aivenue/issues) to report it! A great bug
report includes:

- A description of the bug
- Steps to reproduce
- What you expected to happen
- What actually happened
- Screenshots or videos

## ✨ Suggest Enhancements

[Create an issue](https://github.com/itslowis/aivenue/issues) describing the enhancement and why it would be useful.
Please check first whether a similar proposal already exists.

## 📖 Updating / Improving Documentation

A feature isn't complete until it is reflected in the documentation. The docs live in the [`docs/`](docs) folder, and
much of them still describe upstream Continue, so fixes for outdated pages are especially welcome.

### Running the Documentation Server Locally

You can run the documentation server locally using either of the following methods:

#### Method 1: NPM Script

1. Open your terminal and navigate to the `docs` subdirectory of the project. The `favicon.png` file you'll see
   there is a sign you're in the right place.

2. Run the following command to install the necessary dependencies for the documentation server:

   ```bash
   npm install
   ```

3. Run the following command to start the documentation server:

   ```bash
   npm run dev
   ```

#### Method 2: VS Code Task

1. Open VS Code in the root directory of the project.

2. Open the VS Code command pallet (`cmd/ctrl+shift+p`) and select `Tasks: Run Task`.

3. Look for the `docs:start` task and select it.

This will start a local server and you can see the documentation rendered in your default browser, typically accessible
at `http://localhost:3000`.

## 🧑‍💻 Contributing Code

Contributions from developers of all experience levels are welcome.

### Environment Setup

#### Pre-requisites

You should have Node.js version 20.20.1 (LTS) or higher installed. You can get it
on [nodejs.org](https://nodejs.org/en/download) or, if you are using NVM (Node Version Manager), you can set the correct
version of Node.js for this project by running the following command in the root of the project:

```bash
nvm use
```

Then, install Vite globally

```bash
npm i -g vite
```

#### Fork the Aivenue Repository

1. Go to the [Aivenue GitHub repository](https://github.com/itslowis/aivenue) and fork it to your GitHub account.

2. Clone your forked repository to your local machine. Use: `git clone https://github.com/YOUR_USERNAME/aivenue.git`

3. Navigate to the cloned directory and make sure you are on the main branch. Create your feature/fix branch from there,
   like so: `git checkout -b 123-my-feature-branch`

4. Send your pull request to the main branch.

#### VS Code

1. Open the VS Code command pallet (`cmd/ctrl+shift+p`) and select `Tasks: Run Task` and then select
   `install-all-dependencies`

2. Start debugging:

   1. Switch to Run and Debug view
   2. Select `Launch extension` from drop down
   3. Hit play button
   4. This will start the extension in debug mode and open a new VS Code window with it installed
      1. The new VS Code window with the extension is referred to as the _Host VS Code_
      2. The window you started debugging from is referred to as the _Main VS Code_

3. To package the extension, run `npm run package` in the `extensions/vscode` directory, select `Tasks: Run Task` and
   then select `vscode-extension:package`. This will generate `extensions/vscode/build/aivenue-{VERSION}.vsix`, which
   you can install by right-clicking and selecting "Install Extension VSIX".

##### Debugging

**Breakpoints** can be used in both the `core` and `extensions/vscode` folders while debugging, but are not currently
supported inside of `gui` code.

**Hot-reloading** is enabled with Vite, so if you make any changes to the `gui`, they should be automatically reflected
without rebuilding. In some cases, you may need to refresh the _Host VS Code_ window to see the changes.

Similarly, any changes to `core` or `extensions/vscode` will be automatically included by just reloading the _Host VS
Code_ window with cmd/ctrl+shift+p "Reload Window".

#### JetBrains

See [`intellij/CONTRIBUTING.md`](./extensions/intellij/CONTRIBUTING.md) for the JetBrains extension.

### Our Git Workflow

There is a single permanent branch, `main`. Create a feature branch from `main` and open your pull request against it.

### What makes a good PR?

To keep the codebase clean and maintainable, please:

- Open a new issue or comment on an existing one before writing code. This ensures your proposed changes are aligned
  with the project direction
- Keep changes focused. Multiple unrelated fixes should be opened as separate PRs
- Write or update tests for new functionality
- Update relevant documentation in the `docs` folder
- **For new features**: Include a short screen recording or screenshot demonstrating the new functionality. This makes your changes much easier to review
- Open a PR against the `main` branch. Make sure to fill in the PR template

### Formatting

Aivenue uses [Prettier](https://marketplace.visualstudio.com/items?itemName=esbenp.prettier-vscode) to format
JavaScript/TypeScript. Please install the Prettier extension in VS Code and enable "Format on Save" in your settings.

### Theme Colors

Aivenue has a set of named theme colors that we map to extension colors and tailwind classes, which can be found in [gui/src/styles/theme.ts](gui/src/styles/theme.ts)

Guidelines for using theme colors:

- Use Tailwind colors whenever possible. If developing in VS Code, download the [Tailwind CSS Intellisense extension](https://marketplace.visualstudio.com/items?itemName=bradlc.vscode-tailwindcss) for great suggestions
- Avoid using any explicit classes and CSS variables outside the theme (e.g. `text-yellow-400`)

Guidelines for adding/updating theme colors:

- Choose sensible VS Code variables to add/update in [gui/src/styles/theme.ts](gui/src/styles/theme.ts) (see [here](https://code.visualstudio.com/api/references/theme-color) and [here](https://www.notion.so/1fa1d55165f78097b551e3bc296fcf76?pvs=25) for inspiration)
- Choose sensible JetBrains named colors to add/update in `GetTheme.kt` (flagship LLMs can give you good suggestions to try)
- Update `tailwind.config.js` if needed
- Use the Theme Test Page to check colors. This can be accessed by going to `Settings` -> `Help` -> `Theme Test Page` in dev/debug mode.

### Testing

There is a mix of unit, functional, and e2e test suites, with a primary focus on functional testing. If your PR breaks
a test, please fix it before it is merged.

When contributing, please update or create the appropriate tests to help verify the correctness of your implementation.

### Review Process

The maintainer reviews each PR, may request changes, and merges it into `main` once approved.

### Getting Help

[Open an issue](https://github.com/itslowis/aivenue/issues) if you get stuck.

## Contributing New LLM Providers/Models

### Adding an LLM Provider

Aivenue has support for more than a dozen different LLM "providers", making it easy to use models running on OpenAI,
Ollama, Together, LM Studio, Msty, and more. You can find all of the existing
providers [here](https://github.com/itslowis/aivenue/tree/main/core/llm/llms), and if you see one missing, you can
add it with the following steps:

1. Create a new file in the `core/llm/llms` directory. The name of the file should be the name of the provider, and it
   should export a class that extends `BaseLLM`. This class should contain the following minimal implementation. We
   recommend viewing pre-existing providers for more details. The [LlamaCpp Provider](./core/llm/llms/LlamaCpp.ts) is a
   good simple example.
2. Add your provider to the `LLMs` array in [core/llm/llms/index.ts](./core/llm/llms/index.ts).
3. If your provider supports images, add it to the `PROVIDER_SUPPORTS_IMAGES` array
   in [core/llm/autodetect.ts](./core/llm/autodetect.ts).
4. Add a documentation page for your provider in [
   `docs/customize/model-providers/more`](./docs/customize/model-providers/more). This should show an example
   of configuring your provider in `config.yaml` and explain what options are available.

### Adding Models

While any model that works with a supported provider can be used with Aivenue, we keep a list of recommended models
that can be automatically configured from the UI or `config.json`. The following files should be updated when adding a
model:

- [AddNewModel page](./gui/src/pages/AddNewModel/configs/) - This directory defines which model options are shown in the
  side bar model selection UI. To add a new model:
  1. Add a `ModelPackage` entry for the model into [configs/models.ts](./gui/src/pages/AddNewModel/configs/models.ts),
     following the lead of the many examples near the top of the file
  2. Add the model within its provider's array
     to [configs/providers.ts](./gui/src/pages/AddNewModel/configs/providers.ts) (add provider if needed)
- LLM Providers: Since many providers use their own custom strings to identify models, you'll have to add the
  translation from Aivenue's model name (the one you added to `index.d.ts`) and the model string for each of these
  providers: [Ollama](./core/llm/llms/Ollama.ts), [Together](./core/llm/llms/Together.ts),
  and [Replicate](./core/llm/llms/Replicate.ts). You can find their full model lists
  here: [Ollama](https://ollama.ai/library), [Together](https://docs.together.ai/docs/inference-models), [Replicate](https://replicate.com/collections/streaming-language-models).
- [Prompt Templates](./core/llm/autodetect.ts) - In this file you'll find the `autodetectTemplateType` function. Make
  sure that for the model name you just added, this function returns the correct template type. This is assuming that
  the chat template for that model is already built in Aivenue. If not, you will have to add the template type and
  corresponding edit and chat templates.
