import { CompletionOptions, ILLM } from "../..";
import { modelAvailability } from "../../llm/modelAvailability";
import { StreamTransformPipeline } from "../filtering/streamTransforms/StreamTransformPipeline";
import { HelperVars } from "../util/HelperVars";

import { GeneratorReuseManager } from "./GeneratorReuseManager";
import { stopAfterMaxProcessingTime } from "./utils";

/** Records whether the model answered; a cancelled request says nothing. */
async function* trackAvailability(
  llm: ILLM,
  signal: AbortSignal,
  source: AsyncGenerator<string>,
): AsyncGenerator<string> {
  try {
    for await (const chunk of source) {
      modelAvailability.succeeded(llm);
      yield chunk;
    }
    if (!signal.aborted) {
      modelAvailability.succeeded(llm);
    }
  } catch (e) {
    if (!signal.aborted) {
      modelAvailability.failed(llm, e);
    }
    throw e;
  }
}

export class CompletionStreamer {
  private streamTransformPipeline = new StreamTransformPipeline();
  private generatorReuseManager: GeneratorReuseManager;

  constructor(onError: (err: any) => void) {
    this.generatorReuseManager = new GeneratorReuseManager(onError);
  }

  cancel() {
    this.generatorReuseManager.cancel();
  }

  cancelUnlessReusable(prefix: string) {
    this.generatorReuseManager.cancelUnlessReusable(prefix);
  }

  async *streamCompletionWithFilters(
    token: AbortSignal,
    llm: ILLM,
    prefix: string,
    suffix: string,
    prompt: string,
    multiline: boolean,
    completionOptions: Partial<CompletionOptions> | undefined,
    helper: HelperVars,
  ) {
    // Full stop means to stop the LLM's generation, instead of just truncating the displayed completion
    const fullStop = () =>
      this.generatorReuseManager.currentGenerator?.cancel();

    await llm.prepareForCompletion?.(token);
    if (token.aborted) {
      return;
    }

    // Try to reuse pending requests if what the user typed matches start of completion
    const generator = this.generatorReuseManager.getGenerator(
      prefix,
      (abortSignal: AbortSignal) => {
        const generator = trackAvailability(
          llm,
          abortSignal,
          llm.supportsFim()
            ? llm.streamFim(prefix, suffix, abortSignal, completionOptions)
            : llm.streamComplete(prompt, abortSignal, {
                ...completionOptions,
                raw: true,
              }),
        );

        /**
         * This transformer applies even on reused generator. We are deliberately
         * not using streamTransformPipeline because we want to capture and stop
         * the request even if the generator is being reused.
         */
        return helper.options.transform
          ? stopAfterMaxProcessingTime(
              generator,
              helper.options.modelTimeout * 2.5,
              fullStop,
            )
          : generator;
      },
      multiline,
    );

    // LLM
    const generatorWithCancellation = async function* () {
      const iterator = generator[Symbol.asyncIterator]();
      const aborted = new Promise<"abort">((resolve) => {
        if (token.aborted) {
          resolve("abort");
          return;
        }
        token.addEventListener("abort", () => resolve("abort"), { once: true });
      });
      while (true) {
        if (token.aborted) {
          // Leave the shared generator running: the next keystroke may reuse
          // it. cancelUnlessReusable stops it when the prefix changed.
          return;
        }
        const winner = await Promise.race([
          iterator.next().then((r) => ({ tag: "next" as const, r })),
          aborted.then(() => ({ tag: "abort" as const })),
        ]);
        if (winner.tag === "abort") {
          return;
        }
        if (winner.r.done) {
          return;
        }
        yield winner.r.value;
      }
    };

    const initialGenerator = generatorWithCancellation();
    const transformedGenerator = helper.options.transform
      ? this.streamTransformPipeline.transform(
          initialGenerator,
          prefix,
          suffix,
          multiline,
          completionOptions?.stop || [],
          fullStop,
          helper,
        )
      : initialGenerator;

    for await (const update of transformedGenerator) {
      yield update;
    }
  }
}
