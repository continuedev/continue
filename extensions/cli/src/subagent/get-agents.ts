// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { ModelService } from "../services/ModelService.js";
import type { ModelServiceState } from "../services/types.js";

/**
 * Get an agent by name
 */
export function getSubagent(modelState: ModelServiceState, name: string) {
  return (
    ModelService.getSubagentModels(modelState).find(
      (model) => model.model.name === name,
    ) ?? null
  );
}

/**
 * Generate dynamic tool description listing available agents
 */
export function generateSubagentToolDescription(
  modelState: ModelServiceState,
): string {
  const agentList = ModelService.getSubagentModels(modelState)
    .map(
      (subagentModel) =>
        `  - ${subagentModel.model.name}: ${subagentModel.model.chatOptions?.baseSystemMessage}`,
    )
    .join("\n");

  // todo: refine this prompt later
  return `専門化されたサブエージェントを起動して、特定のタスクを処理させます。

利用可能なサブエージェント:
${agentList}
`;
}

export function getAgentNames(modelState: ModelServiceState): string[] {
  return ModelService.getSubagentModels(modelState).map(
    (model) => model.model.name,
  );
}
