import { JSONSchema7Object } from "json-schema";
import { ChatCompletionTool } from "openai/resources/index.mjs";

// https://ai.google.dev/api/generate-content
export interface GeminiGenerationConfig {
  stopSequences?: string[];
  responseMimeType?: string;
  candidateCount?: number;
  maxOutputTokens?: number;
  temperature?: number;
  topP?: number;
  topK?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  responseLogprobs?: boolean;
  logprobs?: number;
  // responseSchema?: object; // https://ai.google.dev/api/caching#Schema
}

export type GeminiObjectSchemaType =
  | "TYPE_UNSPECIFIED"
  | "STRING"
  | "NUMBER"
  | "INTEGER"
  | "BOOLEAN"
  | "ARRAY"
  | "OBJECT";

export interface GeminiObjectSchema {
  type: GeminiObjectSchemaType;
  format?: string;
  title?: string;
  description?: string;
  nullable?: boolean;
  enum?: string[];
  maxItems?: string;
  minItems?: string;
  properties?: Record<string, GeminiObjectSchema>;
  required?: string[];
  anyOf?: GeminiObjectSchema[];
  propertyOrdering?: string[];
  items?: GeminiObjectSchema;
  minimum?: number;
  maximum?: number;
}

const jsonSchemaTypeToGeminiType = (
  jsonSchemaType: string,
): GeminiObjectSchemaType => {
  switch (jsonSchemaType.toLowerCase()) {
    case "string":
      return "STRING";
    case "object":
      return "OBJECT";
    case "number":
      return "NUMBER";
    case "integer":
      return "INTEGER";
    case "array":
      return "ARRAY";
    case "boolean":
      return "BOOLEAN";
    default:
      return "TYPE_UNSPECIFIED";
  }
};

function convertJsonSchemaToGeminiSchema(jsonSchema: any): GeminiObjectSchema {
  const jsonSchemaType = jsonSchema["type"];
  if (!jsonSchemaType || typeof jsonSchema.type !== "string") {
    throw new Error(
      `Invalid type property in function declaration\n${JSON.stringify(jsonSchema, null, 2)}`,
    );
  }
  const geminiSchema: GeminiObjectSchema = {
    type: jsonSchemaTypeToGeminiType(jsonSchemaType),
  };

  // if (jsonSchema.format) geminiSchema.format = jsonSchema.format;
  if (jsonSchema.title) geminiSchema.title = jsonSchema.title;
  if (jsonSchema.description) geminiSchema.description = jsonSchema.description;

  // Handle nullable
  if (jsonSchemaType === "null" || jsonSchema.nullable) {
    geminiSchema.nullable = true;
  }

  // Handle enum values
  if (Array.isArray(jsonSchema.enum)) {
    geminiSchema.enum = jsonSchema.enum.map(String);
  }

  // Handle array constraints
  if (jsonSchemaType === "array") {
    if (typeof jsonSchema.maxItems !== "undefined") {
      geminiSchema.maxItems = String(jsonSchema.maxItems);
    }
    if (typeof jsonSchema.minItems !== "undefined") {
      geminiSchema.minItems = String(jsonSchema.minItems);
    }
    // Handle array items
    if (jsonSchema.items) {
      geminiSchema.items = convertJsonSchemaToGeminiSchema(jsonSchema.items);
    }
  }

  // Handle numeric constraints
  if (typeof jsonSchema.minimum !== "undefined") {
    geminiSchema.minimum = Number(jsonSchema.minimum);
  }
  if (typeof jsonSchema.maximum !== "undefined") {
    geminiSchema.maximum = Number(jsonSchema.maximum);
  }

  // Handle properties for objects
  if (jsonSchema.properties) {
    geminiSchema.properties = {};
    for (const [key, value] of Object.entries(jsonSchema.properties)) {
      geminiSchema.properties[key] = convertJsonSchemaToGeminiSchema(value);
    }
  }

  // Handle required properties
  if (Array.isArray(jsonSchema.required)) {
    geminiSchema.required = jsonSchema.required;
  }

  // Handle anyOf
  if (Array.isArray(jsonSchema.anyOf)) {
    geminiSchema.anyOf = jsonSchema.anyOf.map(convertJsonSchemaToGeminiSchema);
  }

  // TODO/UNSUPPORTED:
  // format
  // property ordering:
  // if (Array.isArray(jsonSchema.propertyOrdering)) {
  //   geminiSchema.propertyOrdering = jsonSchema.propertyOrdering;
  // }

  return geminiSchema;
}

// https://ai.google.dev/api/caching#FunctionDeclaration
// Note "reponse" field (schema showing function output structure) is not supported at the moment
export function convertOpenAIToolToGeminiFunction(
  tool: ChatCompletionTool,
): GeminiToolFunctionDeclaration {
  // Type guard for function tools
  if (tool.type !== "function" || !tool.function) {
    throw new Error(`Unsupported tool type: ${tool.type}`);
  }

  if (!tool.function.name) {
    throw new Error("Function name required");
  }
  const description = tool.function.description ?? "";
  const name = tool.function.name;

  const fn: GeminiToolFunctionDeclaration = {
    description,
    name,
  };

  if (
    tool.function.parameters &&
    "type" in tool.function.parameters &&
    typeof tool.function.parameters.type === "string"
  ) {
    // Gemini can't take an empty object
    // So if empty object param is present just don't add parameters
    if (tool.function.parameters.type === "object") {
      if (JSON.stringify(tool.function.parameters.properties) === "{}") {
        return fn;
      }
    }

    fn.parameters = convertJsonSchemaToGeminiSchema(tool.function.parameters);
  }

  return fn;
}

export type GeminiTextContentPart = {
  text: string;
};

export type GeminiInlineDataContentPart = {
  inlineData: {
    mimeType: string;
    data: string;
  };
};

export type GeminiFunctionCallContentPart = {
  functionCall: {
    id?: string;
    name: string;
    args: JSONSchema7Object;
  };
};

export type GeminiFunctionResponseContentPart = {
  functionResponse: {
    id?: string;
    name: string;
    response: JSONSchema7Object;
  };
};

export type GeminiFileDataContentPart = {
  fileData: {
    fileUri: string;
    mimeType: string; // See possible values here: https://cloud.google.com/vertex-ai/generative-ai/docs/model-reference/inference#filedata
  };
};

export type GeminiExecutableCodeContentPart = {
  executableCode: {
    language: "PYTHON" | "LANGUAGE_UNSPECIFIED";
    code: string;
  };
};

export type GeminiCodeExecutionResultContentPart = {
  codeExecutionResult: {
    outcome:
      | "OUTCOME_UNSPECIFIED"
      | "OUTCOME_OK"
      | "OUTCOME_FAILED"
      | "OUTCOME_DEADLINE_EXCEEDED";
    output: string;
  };
};

export type GeminiChatContentPart =
  | GeminiTextContentPart
  | GeminiInlineDataContentPart
  | GeminiFunctionCallContentPart
  | GeminiFunctionResponseContentPart
  | GeminiFileDataContentPart
  | GeminiExecutableCodeContentPart
  | GeminiCodeExecutionResultContentPart;

export interface GeminiChatContent {
  role?: "user" | "model";
  parts: GeminiChatContentPart[];
}

export interface GeminiToolFunctionDeclaration {
  name: string;
  description: string;
  parameters?: GeminiObjectSchema;
  response?: GeminiObjectSchema;
}
export interface GeminiTool {
  functionDeclarations?: GeminiToolFunctionDeclaration[];
  googleSearchRetrieval?: {
    dynamicRetrievalConfig: {
      mode?: "MODE_DYNAMIC" | "MODE_UNSPECIFIED";
      dynamicThreshold?: number;
    };
  };
  codeExecution?: {};
}

export interface GeminiToolConfig {
  functionCallingConfig?: {
    mode?: "NONE" | "ANY" | "AUTO";
    allowedFunctionNames?: string[];
  };
}

// https://ai.google.dev/api/generate-content#request-body
export interface GeminiChatRequestBody {
  contents: GeminiChatContent[];
  tools?: GeminiTool[];
  toolConfig?: GeminiToolConfig;
  systemInstruction?: GeminiChatContent;
  generationConfig?: GeminiGenerationConfig;
  // cachedContent?: string;
}

export interface GeminiChatResponseSuccess {
  candidates: Candidate[];
  promptFeedback: PromptFeedback;
  usageMetadata: UsageMetadata;
}

export interface GeminiChatResponseError {
  error: {
    message: string;
  };
}

export type GeminiChatResponse =
  GeminiChatResponseError | GeminiChatResponseSuccess;

interface PromptFeedback {
  blockReason?: BlockReason;
  safetyRatings: SafetyRating[];
}

enum BlockReason {
  BLOCK_REASON_UNSPECIFIED = "BLOCK_REASON_UNSPECIFIED",
  SAFETY = "SAFETY",
  OTHER = "OTHER",
  BLOCKLIST = "BLOCKLIST",
  PROHIBITED_CONTENT = "PROHIBITED_CONTENT",
}

interface SafetyRating {
  harmCategory: HarmCategory;
  harmProbability: HarmProbability;
  blocked: boolean;
}

enum HarmCategory {
  HARM_CATEGORY_UNSPECIFIED = "HARM_CATEGORY_UNSPECIFIED",
  HARM_CATEGORY_DEROGATORY = "HARM_CATEGORY_DEROGATORY",
  HARM_CATEGORY_TOXICITY = "HARM_CATEGORY_TOXICITY",
  HARM_CATEGORY_VIOLENCE = "HARM_CATEGORY_VIOLENCE",
  HARM_CATEGORY_SEXUAL = "HARM_CATEGORY_SEXUAL",
  HARM_CATEGORY_MEDICAL = "HARM_CATEGORY_MEDICAL",
  HARM_CATEGORY_DANGEROUS = "HARM_CATEGORY_DANGEROUS",
  HARM_CATEGORY_HARASSMENT = "HARM_CATEGORY_HARASSMENT",
  HARM_CATEGORY_HATE_SPEECH = "HARM_CATEGORY_HATE_SPEECH",
  HARM_CATEGORY_SEXUALLY_EXPLICIT = "HARM_CATEGORY_SEXUALLY_EXPLICIT",
  HARM_CATEGORY_DANGEROUS_CONTENT = "HARM_CATEGORY_DANGEROUS_CONTENT",
  HARM_CATEGORY_CIVIC_INTEGRITY = "HARM_CATEGORY_CIVIC_INTEGRITY",
}

enum HarmProbability {
  HARM_PROBABILITY_UNSPECIFIED = "HARM_PROBABILITY_UNSPECIFIED",
  NEGLIGIBLE = "NEGLIGIBLE",
  LOW = "LOW",
  MEDIUM = "MEDIUM",
  HIGH = "HIGH",
}

interface UsageMetadata {
  promptTokenCount: number;
  cachedContentTokenCount: number;
  candidatesTokenCount: number;
  totalTokenCount: number;
}

interface Candidate {
  content: GeminiChatContent;
  finishReason: FinishReason;
  finishMessage?: string;
  safetyRatings: SafetyRating[];
  tokenCount: number;
  groundingAttribution?: GroundingAttribution;
  groundingMetadata?: GroundingMetadata;
  avgLogprobs?: number;
  logprobs?: LogprobsResult;
  index: number;
}

/**
 * Gemini's `finishReason` as OpenAI's `finish_reason`. The names are the
 * FinishReason enum below and the one in @google/genai's types. The safety,
 * recitation, blocklist, prohibited-content and SPII stops (and their image
 * forms) are a filter; the rest stay "stop". The reasons that are failures
 * are raised before this is read (geminiStopProblem).
 */
export function geminiFinishReason(
  finishReason: string | null | undefined,
): "stop" | "length" | "content_filter" {
  switch (finishReason) {
    case "MAX_TOKENS":
    case "CONTINUATION":
      return "length";
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
    case "IMAGE_SAFETY":
    case "IMAGE_PROHIBITED_CONTENT":
    case "IMAGE_RECITATION":
    case "MODEL_ARMOR":
    case "ESCALATION":
      return "content_filter";
    default:
      return "stop";
  }
}

/**
 * Why a Gemini reply ended when it did not end normally, in a sentence that
 * says what happened and what the person can do. The names are the
 * FinishReason and BlockReason enums of
 * https://ai.google.dev/api/generate-content and of Vertex AI's
 * GenerateContentResponse reference (read 2026-12-24), which adds
 * MODEL_ARMOR and JAILBREAK. `filtered` is reported as finish_reason
 * "content_filter"; `error` has no finish_reason in OpenAI's vocabulary and
 * fails the request. STOP, MAX_TOKENS, CONTINUATION and a reason not in
 * these tables are neither.
 */
export interface GeminiStopProblem {
  kind: "filtered" | "error";
  message: string;
}

const CHANGE_REQUEST =
  "Change the request or the text attached to it, or choose another model; sent unchanged it will most likely be stopped again.";

const FILTERED_REASONS: Record<string, string> = {
  SAFETY: "it was flagged for safety",
  RECITATION: "it was too close to existing published text",
  BLOCKLIST: "it contained a term on a blocklist",
  PROHIBITED_CONTENT: "it may contain prohibited content",
  SPII: "it may contain sensitive personal information",
  MODEL_ARMOR: "Model Armor blocked it",
  ESCALATION: "an escalation rule filtered it",
  JAILBREAK: "it was flagged as a jailbreak attempt",
  IMAGE_SAFETY: "an image broke a safety policy",
  IMAGE_PROHIBITED_CONTENT: "an image may contain prohibited content",
  IMAGE_RECITATION: "an image was too close to existing material",
};

const ERROR_REASONS: Record<string, string> = {
  MALFORMED_FUNCTION_CALL:
    "Gemini wrote a tool call that could not be parsed, so that call was not run. Ask for a smaller step, such as one short edit at a time, or choose another model.",
  UNEXPECTED_TOOL_CALL:
    "Gemini called a tool that this request did not offer, so nothing was run for it. Use Agent mode if the task needs tools, or ask for an answer without them.",
  TOO_MANY_TOOL_CALLS:
    "Gemini stopped after too many tool calls in a row. Split the request into smaller steps.",
  MALFORMED_RESPONSE:
    "Gemini produced a response that could not be read. Ask for a shorter or simpler reply, or choose another model.",
  MISSING_THOUGHT_SIGNATURE:
    "Gemini refused the conversation because a tool call in it lacks its thought signature. Start a new session, or choose another model.",
  LANGUAGE:
    "Gemini does not support the language of this conversation. Write the request in a supported language, such as English, or choose another model.",
  OTHER:
    "Gemini stopped the reply and gave no further reason. Reword the request or remove attached content, or choose another model.",
  NO_IMAGE:
    "Gemini produced no image where one was expected. Ask for text, or choose a model that makes images.",
  IMAGE_OTHER:
    "Gemini could not finish the image. Change what the image should show, or choose another model.",
  PUP_LIMITED_DISABLED:
    "Google has limited or disabled this account for violations of its use policy. Check the account in Google AI Studio or Google Cloud.",
};

export function geminiStopProblem(
  finishReason: string | null | undefined,
  finishMessage?: string,
): GeminiStopProblem | undefined {
  if (!finishReason) return undefined;
  const said = finishMessage ? ` Gemini said: ${finishMessage}` : "";
  const tag = ` (finishReason ${finishReason})`;
  if (Object.hasOwn(ERROR_REASONS, finishReason)) {
    return {
      kind: "error",
      message: `${ERROR_REASONS[finishReason]}${tag}${said}`,
    };
  }
  if (Object.hasOwn(FILTERED_REASONS, finishReason)) {
    return {
      kind: "filtered",
      message: `Gemini held the reply back because ${FILTERED_REASONS[finishReason]}${tag}. ${CHANGE_REQUEST}${said}`,
    };
  }
  return undefined;
}

/** A prompt Gemini refused to answer: no candidates, only `promptFeedback`. */
export function geminiBlockedPrompt(
  response: any,
): GeminiStopProblem | undefined {
  const blockReason: string | undefined = response?.promptFeedback?.blockReason;
  if (!blockReason || /UNSPECIFIED$/.test(blockReason)) return undefined;
  const why = Object.hasOwn(FILTERED_REASONS, blockReason)
    ? FILTERED_REASONS[blockReason]
    : "of a reason it does not describe";
  const note = response.promptFeedback.blockReasonMessage;
  return {
    kind: "filtered",
    message: `Gemini blocked the request before answering because ${why} (blockReason ${blockReason}). ${CHANGE_REQUEST} If the text is earlier in the conversation, start a new session.${note ? ` Gemini said: ${note}` : ""}`,
  };
}

enum FinishReason {
  FINISH_REASON_UNSPECIFIED = "FINISH_REASON_UNSPECIFIED",
  STOP = "STOP",
  MAX_TOKENS = "MAX_TOKENS",
  SAFETY = "SAFETY",
  RECITATION = "RECITATION",
  LANGUAGE = "LANGUAGE",
  OTHER = "OTHER",
  BLOCKLIST = "BLOCKLIST",
  PROHIBITED_CONTENT = "PROHIBITED_CONTENT",
  SPII = "SPII",
  MALFORMED_FUNCTION_CALL = "MALFORMED_FUNCTION_CALL",
}

interface GroundingAttribution {
  attributionSourceId: AttributionSourceId;
  groundingSourceContent: string;
}

interface AttributionSourceId {
  groundingPassage?: GroundingPassageId;
  semanticRetrieverChunk?: SemanticRetrieverChunk;
}

interface GroundingPassageId {
  passageId: string;
  partIndex: number;
}

interface SemanticRetrieverChunk {
  source: string;
  chunk: string;
}

interface GroundingMetadata {
  groundingSupport?: GroundingSupport[];
  webSearchQueries?: string[];
  searchEntryPoint?: SearchEntryPoint;
  retrievalMetadata?: RetrievalMetadata;
}

interface SearchEntryPoint {
  renderedContent?: string;
  sdkBlob?: string;
}

interface RetrievalMetadata {
  googleSearchDynamicRetrievalScore?: number;
}

interface GroundingSupport {
  groundingChunkIndices: number[];
  confidenceScores: number[];
  segment: Segment;
}

interface Segment {
  partIndex: number;
  startIndex: number;
  endIndex: number;
  text: string;
}

interface LogprobsResult {
  topCandidates: TopCandidates[];
  chosenCandidates: Candidate[];
}

interface TopCandidates {
  candidates: Candidate[];
}

// Gemini requires strict user/model role alternation.
export function mergeConsecutiveGeminiMessages(
  contents: GeminiChatContent[],
): GeminiChatContent[] {
  if (contents.length === 0) {
    return contents;
  }

  const merged: GeminiChatContent[] = [contents[0]];

  for (let i = 1; i < contents.length; i++) {
    const current = contents[i];
    const previous = merged[merged.length - 1];

    if (current.role === previous.role) {
      previous.parts = [...previous.parts, ...current.parts];
    } else {
      merged.push(current);
    }
  }

  return merged;
}
