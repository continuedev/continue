import fs from "fs";
import { IDE } from "..";
import { getGlobalAivenueIgnorePath } from "../util/paths";
import { gitIgArrayFromFile } from "./ignore";

export const getGlobalAivenueIgArray = () => {
  const contents = fs.readFileSync(getGlobalAivenueIgnorePath(), "utf8");
  return gitIgArrayFromFile(contents);
};

export const getWorkspaceAivenueIgArray = async (ide: IDE) => {
  const dirs = await ide.getWorkspaceDirs();
  return await dirs.reduce(
    async (accPromise, dir) => {
      const acc = await accPromise;
      try {
        const contents = await ide.readFile(`${dir}/.aivenueignore`);
        return [...acc, ...gitIgArrayFromFile(contents)];
      } catch (err) {
        console.error(err);
        return acc;
      }
    },
    Promise.resolve([] as string[]),
  );
};
