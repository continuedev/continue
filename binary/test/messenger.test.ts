import { createMessageHandler } from "../src/messageFraming";

describe("message framing", () => {
  it("preserves messages across every UTF-8 and CRLF boundary", () => {
    const lines = ['{"data":"café 🌍"}', '{"data":"second"}'];
    const bytes = Buffer.from(lines.join("\r\n") + "\r\n");

    for (let split = 1; split < bytes.length; split++) {
      const received: string[] = [];
      const feed = createMessageHandler((line) => received.push(line));
      feed(bytes.subarray(0, split));
      feed(bytes.subarray(split));
      expect(received).toEqual(lines);
    }
  });

  it("waits for a terminator and skips blank lines", () => {
    const received: string[] = [];
    const feed = createMessageHandler((line) => received.push(line));

    feed(Buffer.from(' \r\n\n{"id":1}'));
    expect(received).toEqual([]);
    feed(Buffer.from('\n{"id":2}\r\n'));
    expect(received).toEqual(['{"id":1}', '{"id":2}']);
  });

  it("keeps partial messages separate between connections", () => {
    const received: string[] = [];
    const first = createMessageHandler((line) => received.push(line));
    const second = createMessageHandler((line) => received.push(line));

    first(Buffer.from('{"id":'));
    second(Buffer.from('{"id":2}\r\n'));
    first(Buffer.from("1}\r\n"));
    expect(received).toEqual(['{"id":2}', '{"id":1}']);
  });
});
