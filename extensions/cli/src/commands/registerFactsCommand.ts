import type { Command } from "commander";

import { gracefulExit } from "../util/exit.js";

import { factsCommand } from "./facts.js";

/** `facts`: what is known about a model's provider, engine and API surface. Kept out of index.ts to hold its line limit. */
export function registerFactsCommand(program: Command): void {
  program
    .command("facts")
    .description(
      "Show every provider fact for a model: value, which layer answered, level, source, date, stale or drifted (no request is sent)",
    )
    .option("--model <name>", "A model in config.yaml (default: all of them)")
    .option("--provider <name>", "Look up a model by flags, not by config.yaml")
    .option("--api-base <url>", "API base URL, to find a local test result")
    .option("--json", "Machine-readable output")
    .option(
      "--refresh",
      "Ask each local server's status endpoints again first (GET /v1/models, /props, /v1/status; nothing is generated)",
    )
    .option(
      "--accept-capacity",
      "Plan for the size the model's server ran out of room at (needs --model)",
    )
    .option(
      "--clear-capacity",
      "Forget the size the model's server ran out of room at (needs --model), so compaction plans for the configured window again",
    )
    .action(async (options) => {
      await gracefulExit(await factsCommand(options));
    });
}
