// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type {
  BranchAndDir,
  Chunk,
  ContextItem,
  ContinueConfig,
  IDE,
  ILLM,
  Tool,
  ToolExtras,
} from "../../../";
import { LanceDbIndex } from "../../../indexing/LanceDbIndex";
import { BuiltInToolNames } from "../../../tools/builtIn";
import { callBuiltInTool } from "../../../tools/callTool";
import { globSearchTool } from "../../../tools/definitions/globSearch";
import { grepSearchTool } from "../../../tools/definitions/grepSearch";
import { lsTool } from "../../../tools/definitions/ls";
import { readFileTool } from "../../../tools/definitions/readFile";
import { renderChatMessage } from "../../../util/messageContent";

const AVAILABLE_TOOLS: Tool[] = [
  globSearchTool,
  grepSearchTool,
  lsTool,
  readFileTool,
];

export interface RetrievalPipelineOptions {
  llm: ILLM;
  config: ContinueConfig;
  ide: IDE;
  input: string;
  nRetrieve: number;
  nFinal: number;
  tags: BranchAndDir[];
  filterDirectory?: string;
}

export interface RetrievalPipelineRunArguments {
  query: string;
  tags: BranchAndDir[];
  filterDirectory?: string;
  includeEmbeddings: boolean;
}

export interface IRetrievalPipeline {
  run(args: RetrievalPipelineRunArguments): Promise<Chunk[]>;
}

export default class BaseRetrievalPipeline implements IRetrievalPipeline {
  private lanceDbIndex: LanceDbIndex | null = null;
  private lanceDbInitPromise: Promise<void> | null = null;

  constructor(protected readonly options: RetrievalPipelineOptions) {
    void this.initLanceDb();
  }

  protected async initLanceDb() {
    const embedModel = this.options.config.selectedModelByRole.embed;

    if (!embedModel) {
      return;
    }

    this.lanceDbIndex = await LanceDbIndex.create(embedModel, (uri) =>
      this.options.ide.readFile(uri),
    );
  }

  protected async ensureLanceDbInitialized(): Promise<boolean> {
    if (this.lanceDbIndex) {
      return true;
    }

    if (this.lanceDbInitPromise) {
      await this.lanceDbInitPromise;
      return this.lanceDbIndex !== null;
    }

    this.lanceDbInitPromise = this.initLanceDb();
    await this.lanceDbInitPromise;
    this.lanceDbInitPromise = null; // clear after init

    return this.lanceDbIndex !== null;
  }

  protected async retrieveEmbeddings(
    input: string,
    n: number,
  ): Promise<Chunk[]> {
    const initialized = await this.ensureLanceDbInitialized();

    if (!initialized || !this.lanceDbIndex) {
      console.warn(
        "LanceDB index not available, skipping embeddings retrieval",
      );
      return [];
    }

    return this.lanceDbIndex.retrieve(
      input,
      n,
      this.options.tags,
      this.options.filterDirectory,
    );
  }

  run(_args: RetrievalPipelineRunArguments): Promise<Chunk[]> {
    throw new Error("実装されていません");
  }

  protected async retrieveWithTools(input: string): Promise<Chunk[]> {
    // 不変の指示(役割・使用可能なツール・出力形式)はシステムロールへ置く
    const systemPrompt = `assistantはツール選択の専門家です。userの入力に答えるためにどのツールを使用すべきかを判断してください。包括的な結果を得るために役立つのであれば、複数のツールを自由に使用してください。

使用可能なツール:
${AVAILABLE_TOOLS.map((tool) => {
  const requiredParams = tool.function.parameters?.required || [];
  const properties = tool.function.parameters?.properties || {};
  const paramDescriptions = requiredParams
    .map(
      (param: string) =>
        `${param}: ${properties[param]?.description || "string"}`,
    )
    .join(", ");

  return `- ${tool.function.name}: ${tool.function.description}
  必須引数: ${paramDescriptions || "なし"}`;
}).join("\n")}

次に示す内容を含む JSON オブジェクトのみで応答し、それ以外は何も出力しないでください:
{
  "tools": [
    {
      "name": "<tool_name>",
      "args": { "<required_parameter_name>": "<required_parameter_value>" }
    }
  ]
}`;

    // 可変のユーザー入力はユーザーロールへ置く
    const userPrompt = input;

    let toolCalls: { name: string; args: Record<string, unknown> }[];
    // catch のログでも使えるよう、宣言を try の外へ出す
    let responseContent = "";
    try {
      // chat は thinking チャンクも応答へ連結するため、assistant のみを拾える streamChat を使う
      for await (const chunk of this.options.llm.streamChat(
        [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        new AbortController().signal,
      )) {
        if (chunk.role === "assistant") {
          responseContent += renderChatMessage(chunk);
        }
      }
      const parsed = JSON.parse(responseContent);
      toolCalls = parsed.tools || [];
    } catch (e) {
      console.log(
        `Failed to parse tool selection response: ${responseContent}\n\n`,
        e,
      );
      return [];
    }

    // ツールを実行して結果を集める
    const allContextItems: ContextItem[] = [];

    const toolExtras: ToolExtras = {
      ide: this.options.ide,
      llm: this.options.llm,
      fetch: fetch,
      tool: grepSearchTool,
      config: this.options.config,
    };

    for (const toolCall of toolCalls) {
      const tool = AVAILABLE_TOOLS.find(
        (t) => t.function.name === toolCall.name,
      );
      // LLM が未知のツール名を返した場合、`!` は実行時 TypeError を招く。
      // 警告してスキップする。
      if (!tool) {
        console.warn(`Unknown tool requested by model: ${toolCall.name}`);
        continue;
      }

      const args = toolCall.args;
      // LLM 応答のツール名 (string) を組み込みツール名との比較へ絞る。
      if ((toolCall.name as BuiltInToolNames) === BuiltInToolNames.GrepSearch) {
        args.splitByFile = true;
      }

      toolExtras.tool = tool;
      const contextItems = await callBuiltInTool(
        toolCall.name,
        args,
        toolExtras,
      );
      allContextItems.push(...contextItems);
    }

    const chunks: Chunk[] = [];

    // Transform ContextItem[] to Chunk[]
    for (let i = 0; i < allContextItems.length; i++) {
      const contextItem = allContextItems[i];
      const filepath = contextItem.uri?.value || contextItem.name || "unknown";
      const cleanedFilepath = filepath.replace(/^file:\/\/\//, "");

      chunks.push({
        content: contextItem.content,
        startLine: -1,
        endLine: -1,
        digest: `file:///${cleanedFilepath}`,
        filepath: `file:///${cleanedFilepath}`,
        index: i,
      });
    }

    console.log("retrieveWithTools chunks", chunks);
    return chunks;
  }
}
