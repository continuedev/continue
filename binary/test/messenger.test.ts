import { EventEmitter } from "node:events";
import { CoreBinaryMessenger } from "../src/IpcMessenger";

class TestMessenger extends CoreBinaryMessenger<any, any> {
  feed(data: string) {
    this._handleData(Buffer.from(data));
  }
}

function createMessenger(): TestMessenger {
  const subprocess = {
    stdout: new EventEmitter(),
    stdin: { on: jest.fn(), write: jest.fn() },
  } as any;
  return new TestMessenger(subprocess);
}

describe("CoreBinaryMessenger message framing", () => {
  it("keeps messages intact when a chunk ends between CR and LF", () => {
    const messenger = createMessenger();
    const received: string[] = [];
    messenger.on("readFile", (msg) => {
      received.push(msg.data);
    });

    messenger.feed(
      '{"messageType":"readFile","messageId":"1","data":"first"}\r',
    );
    messenger.feed(
      '\n{"messageType":"readFile","messageId":"2","data":"second"}\r\n',
    );

    expect(received).toEqual(["first", "second"]);
  });

  it("does not merge the next message into an unfinished line", () => {
    const messenger = createMessenger();
    const received: string[] = [];
    messenger.on("readFile", (msg) => {
      received.push(msg.data);
    });

    messenger.feed('{"messageType":"readFile","messageId":"1","data":"first"}');
    messenger.feed(
      '\r\n{"messageType":"readFile","messageId":"2","data":"second"}\r\n',
    );

    expect(received).toEqual(["first", "second"]);
  });
});
