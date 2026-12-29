// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
// File name: skills.ts
// © 2026 Schwarzemona All rights reserved.
/**
 * CLI の `Skills` は core の `read_skill` 実装を使う。
 * 動的なスキル一覧表示は CLI 側の UX なので、一覧生成は CLI の loadMarkdownSkills を使う。
 */
import { readSkillTool as getCoreReadSkillTool } from "core/tools/definitions/readSkill.js";
import { readSkillImpl } from "core/tools/implementations/readSkill.js";

import { getCliIde } from "../coreBridge/cliIde.js";
import {
  createCoreToolExtras,
  formatCoreContextItems,
} from "../coreBridge/toolExtras.js";
import { t } from "../i18n.js";
import { loadMarkdownSkills } from "../util/loadMarkdownSkills.js";
import { logger } from "../util/logger.js";

import { Tool, ToolParametersSchema } from "./types.js";

const SKILLS_PARAMETERS: ToolParametersSchema = {
  type: "object",
  required: ["skill_name"],
  properties: {
    skill_name: {
      type: "string",
      description:
        "読み取るスキル名。利用可能なスキル一覧の名前と一致する必要があります。",
    },
  },
};

export const SKILLS_TOOL_META: Tool = {
  name: "Skills",
  displayName: "Skills",
  description:
    "スキル名を指定して内容を読み取ります。スキルには特定のタスクに関する詳細な手順が含まれています。",
  readonly: true,
  isBuiltIn: true,
  parameters: SKILLS_PARAMETERS,
  run: async () => "",
};

export const skillsTool = async (): Promise<Tool> => {
  const ide = getCliIde();
  const coreReadSkillTool = await getCoreReadSkillTool({
    rules: [],
    enableExperimentalTools: false,
    isRemote: false,
    modelName: undefined,
    ide,
    subagentModelNames: [],
  });
  const { skills } = await loadMarkdownSkills();

  return {
    ...SKILLS_TOOL_META,

    description: `スキル名を指定して内容を読み取ります。スキル名は以下の一覧に記載されたいずれかの名前と一致する必要があります:
${skills
  .map(
    (skill) =>
      `\nname: ${skill.name}\ndescription: ${Array.isArray(skill.description) ? skill.description.join(" ") : skill.description}\n`,
  )
  .join("")}`,

    preprocess: async (args: any) => {
      const skillName = args.skill_name ?? args.skillName;

      return {
        args: {
          ...args,
          skill_name: skillName,
        },
        preview: [
          {
            type: "text",
            content: t(
              `Reading skill: ${skillName}`,
              `スキルを読み込み中: ${skillName}`,
            ),
          },
        ],
      };
    },

    run: async (args: any, context?: { toolCallId: string }) => {
      const skillName = args.skill_name ?? args.skillName;

      logger.debug(t("skill args", "スキル引数"), { args, context });

      const items = await readSkillImpl(
        { skillName },
        createCoreToolExtras({
          tool: coreReadSkillTool,
          toolCallId: context?.toolCallId,
          ide,
        }),
      );

      return formatCoreContextItems(items);
    },
  };
};

export function buildImportSkillPrompt(identifier: string): string {
  return `
# Overview

The user wants to import skills.

User-provided skill identifier:
${identifier}

# Guidelines
- There can be multiple skills in a single repository.
- Use the available tools to fetch content and write files. When you are done, briefly summarize which skill you imported and where you saved it.
- 必要に応じて "AskQuestion" ツールを使い、ユーザーに確認してください。

# Process:

**Identifier can either be a URL or a skill name**

- If it looks like a URL (for example, it starts with http:// or https://), open that URL and inspect its contents to find the code or files that define the skill. 
- If the URL is a GitHub repository, look for the skills folder. There can be multiple skills within subdirectories.
- If it looks like a skill name, you should search for the most relevant open-source skill or repository that matches the skill identifier.
- Ask questions to the user to clarify which skill they are referring to if there are multiple options in your findings.

**Create the skill files**

- The skills should be created under the directory: ~/.continue/skills/<skill-name>
- The subdirectory name should match the name of the skill directory in the fetched repository.
- The relevant files and folders along with SKILL.md should be present inside the created skill subdirectory.
- If the skill already exists, ask question to the user to clarify whether they want to update it.
- Important: Before writing any files, ask the user if they want to proceed with the import.
`;
}
