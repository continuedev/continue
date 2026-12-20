import { StringDecoder } from "node:string_decoder";

export function createMessageHandler(handleLine: (line: string) => void) {
  const decoder = new StringDecoder("utf8");
  let pending = "";

  return (data: Buffer) => {
    const lines = (pending + decoder.write(data)).split(/\r?\n/);
    pending = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim()) {
        handleLine(line);
      }
    }
  };
}
