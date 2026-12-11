# @aivenue/sdk

> **⚠️ EXPERIMENTAL: This package is in early development and subject to frequent breaking changes without notice.**

This SDK provides a drop-in replacement for OpenAI libraries to easily integrate with Aivenue assistants.

## Installation

```bash
npm install @aivenue/sdk
```

## Usage

The SDK provides a `Aivenue.from()` method that initializes an assistant and returns a client you can use as a drop-in replacement for the OpenAI SDK:

```typescript
import { Aivenue } from "@aivenue/sdk";

// Initialize the Aivenue client with your API key and assistant
const { client, assistant } = await Aivenue.from({
  apiKey: process.env.AIVENUE_API_KEY,
  assistant: "owner-slug/assistant-slug", // The assistant identifier
});

// Use the client just like the OpenAI SDK
const response = await client.chat.completions.create({
  model: assistant.getModel("claude-3-7-sonnet-latest"), // Use the assistant's model
  messages: [
    { role: "system", content: assistant.systemMessage }, // Use the assistant's system message
    { role: "user", content: "Hello!" },
  ],
});

console.log(response.choices[0].message.content);
```

You can also use the SDK without specifying an assistant to just get the Aivenue API client:

```typescript
import { Aivenue } from "@aivenue/sdk";

// Initialize just the Aivenue API client
const { api } = await Aivenue.from({
  apiKey: process.env.AIVENUE_API_KEY,
});

// Make calls to the Aivenue API
const assistants = await api.listAssistants({});
```

## API Reference

### Aivenue.from(options)

Creates a Aivenue instance with a pre-configured OpenAI client and assistant.

#### Options

- `apiKey` (string, required): Your Aivenue API key
- `assistant` (string, optional): The assistant identifier in the format `owner-slug/assistant-slug`
- `organizationId` (string, optional): Optional organization ID
- `baseURL` (string, optional): Base URL for the Aivenue API (defaults to `https://api.aivenue.dev/`)

#### Returns

When `assistant` is provided, returns an object containing:

- `api`: The Aivenue API client for direct API access
- `client`: An OpenAI-compatible client configured to use the Aivenue API
- `assistant`: The assistant configuration with utility methods

When assistant is not provided, returns an object containing:

- `api`: The Aivenue API client for direct API access
