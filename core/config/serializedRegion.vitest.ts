import { describe, expect, it } from "vitest";
import Bedrock from "../llm/llms/Bedrock.js";
import { llmToSerializedModelDescription } from "./load.js";

describe("llmToSerializedModelDescription", () => {
  // GUI price estimates need it: `auto` sends a `us-gov.` ID in GovCloud
  it("keeps a Bedrock model's region", () => {
    const llm = new Bedrock({
      model: "anthropic.claude-sonnet-4-6",
      region: "us-gov-west-1",
      crossRegionInference: "auto",
    });
    expect(llmToSerializedModelDescription(llm).region).toBe("us-gov-west-1");
  });
});
