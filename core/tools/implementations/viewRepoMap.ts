import generateRepoMap from "../../util/generateRepoMap";

import { ToolImpl } from ".";

function emptyRepoMapResult(): string {
  return [
    "view_repo_map finished.",
    "The map is empty.",
    "This is not an error: the listing ran.",
  ].join("\n");
}

export const viewRepoMapImpl: ToolImpl = async (args, extras) => {
  const repoMap = await generateRepoMap(extras.llm, extras.ide, {
    outputRelativeUriPaths: true,
    includeSignatures: true,
  });
  return [
    {
      name: "Repo map",
      description: "Overview of the repository structure",
      content: repoMap.trim() ? repoMap : emptyRepoMapResult(),
    },
  ];
};
