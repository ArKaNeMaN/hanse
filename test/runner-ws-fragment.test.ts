import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  type AcceptWebSocketOptions,
  acceptWebSocket,
  type WebSocketPeer,
} from "../src/runner/ws.js";
import { type ParsedFrame, parseFrame, requestUpgrade } from "./ws-client.js";

const servers: Server[] = [];
const sockets: Duplex[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

function encodeClientFrame(
  opcode: number,
  payload: Buffer,
  options: { fin?: boolean; masked?: boolean } = {},
): Buffer {
  const fin = options.fin ?? true;
  const masked = options.masked ?? true;
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.alloc(2);
    header[1] = length;
  } else if (length <= 0xffff) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  header[0] = (fin ? 0x80 : 0) | opcode;
  if (!masked) return Buffer.concat([header, payload]);
  header[1] = (header[1] ?? 0) | 0x80;
  const mask = randomBytes(4);
  const body = Buffer.from(payload);
  for (let index = 0; index < body.length; index += 1) {
    body[index] = (body[index] ?? 0) ^ (mask[index % 4] ?? 0);
  }
  return Buffer.concat([header, mask, body]);
}

interface RawClient {
  readonly socket: Duplex;
  send(frame: Buffer): void;
  nextFrame(timeoutMs?: number): Promise<ParsedFrame>;
  close(): void;
}

async function connectRaw(port: number): Promise<RawClient> {
  const result = await requestUpgrade({ port, path: "/ws" });
  if (result.socket === undefined) {
    throw new Error(`expected upgrade, got ${result.status}: ${result.body}`);
  }
  const socket = result.socket;
  sockets.push(socket);
  let buffer = result.head;
  const frames: ParsedFrame[] = [];
  const waiters: Array<(frame: ParsedFrame) => void> = [];
  socket.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const parsed = parseFrame(buffer, false);
      if (parsed === undefined) return;
      buffer = parsed.rest;
      const waiter = waiters.shift();
      if (waiter === undefined) frames.push(parsed);
      else waiter(parsed);
    }
  });
  return {
    socket,
    send: (frame) => {
      socket.write(frame);
    },
    nextFrame: (timeoutMs = 2000) => {
      const queued = frames.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error("timed out waiting for websocket frame"));
        }, timeoutMs);
        timer.unref?.();
        waiters.push((frame) => {
          clearTimeout(timer);
          resolve(frame);
        });
      });
    },
    close: () => socket.destroy(),
  };
}

interface TestServer {
  readonly port: number;
  readonly getPeer: () => WebSocketPeer | undefined;
}

async function startServer(options: AcceptWebSocketOptions): Promise<TestServer> {
  const server = createServer();
  servers.push(server);
  let peer: WebSocketPeer | undefined;
  server.on("upgrade", (request, socket, head) => {
    sockets.push(socket);
    peer = acceptWebSocket(request, socket, head, options);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return { port: address.port, getPeer: () => peer };
}

function closeCode(frame: ParsedFrame): number {
  expect(frame.opcode).toBe(0x8);
  return frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 0;
}

function closeReason(frame: ParsedFrame): string {
  return frame.payload.length > 2 ? frame.payload.subarray(2).toString("utf8") : "";
}

describe("acceptWebSocket options", () => {
  it("keeps the 1 MiB default per-frame cap", async () => {
    const { port } = await startServer({});
    const client = await connectRaw(port);
    client.send(encodeClientFrame(0x1, Buffer.alloc(1024 * 1024 + 1, 0x61)));
    const frame = await client.nextFrame();
    expect(closeCode(frame)).toBe(1009);
    expect(closeReason(frame)).toBe("message too large");
  });

  it("enforces the total cap across continuation fragments before buffering", async () => {
    const { port, getPeer } = await startServer({
      maxMessageBytes: 16,
      closeReasons: { messageTooLarge: "message_too_large" },
    });
    const received: string[] = [];
    const client = await connectRaw(port);
    getPeer()?.onMessage((data) => received.push(data.toString("utf8")));
    client.send(encodeClientFrame(0x1, Buffer.alloc(10, 0x61), { fin: false }));
    client.send(encodeClientFrame(0x0, Buffer.alloc(10, 0x62), { fin: true }));
    const frame = await client.nextFrame();
    expect(closeCode(frame)).toBe(1009);
    expect(closeReason(frame)).toBe("message_too_large");
    expect(received).toEqual([]);
  });

  it("assembles in-cap fragmented text and forwards it once", async () => {
    const { port, getPeer } = await startServer({
      maxMessageBytes: 32,
      closeReasons: { messageTooLarge: "message_too_large" },
    });
    const received: Array<{ text: string; type: string }> = [];
    const client = await connectRaw(port);
    getPeer()?.onMessage((data, type) => received.push({ text: data.toString("utf8"), type }));
    client.send(encodeClientFrame(0x1, Buffer.from("abcdefghij"), { fin: false }));
    client.send(encodeClientFrame(0x0, Buffer.from("klmnopqrst"), { fin: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(received).toEqual([{ text: "abcdefghijklmnopqrst", type: "text" }]);
  });

  it("rejects binary frames when local-link mode is enabled", async () => {
    const { port } = await startServer({
      rejectBinary: true,
      closeReasons: { binaryRejected: "protocol_error" },
    });
    const client = await connectRaw(port);
    client.send(encodeClientFrame(0x2, Buffer.from("bin!")));
    const frame = await client.nextFrame();
    expect(closeCode(frame)).toBe(1003);
    expect(closeReason(frame)).toBe("protocol_error");
  });

  it("still accepts binary frames by default (runner behavior preserved)", async () => {
    const { port, getPeer } = await startServer({});
    const received: Array<{ text: string; type: string }> = [];
    const client = await connectRaw(port);
    getPeer()?.onMessage((data, type) => received.push({ text: data.toString("utf8"), type }));
    client.send(encodeClientFrame(0x2, Buffer.from("bin!")));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(received).toEqual([{ text: "bin!", type: "binary" }]);
  });

  it("rejects unmasked client frames with 1002", async () => {
    const { port } = await startServer({});
    const client = await connectRaw(port);
    client.send(encodeClientFrame(0x1, Buffer.from("hi"), { masked: false }));
    const frame = await client.nextFrame();
    expect(closeCode(frame)).toBe(1002);
    expect(closeReason(frame)).toBe("client frame is not masked");
  });

  it("answers ping with pong and echoes a close handshake", async () => {
    const { port, getPeer } = await startServer({});
    const client = await connectRaw(port);
    let closed = false;
    getPeer()?.onClose(() => {
      closed = true;
    });
    client.send(encodeClientFrame(0x9, Buffer.from("ping")));
    const pong = await client.nextFrame();
    expect(pong.opcode).toBe(0xa);
    expect(pong.payload.toString("utf8")).toBe("ping");
    const closePayload = Buffer.alloc(2);
    closePayload.writeUInt16BE(1000, 0);
    client.send(encodeClientFrame(0x8, closePayload));
    const echo = await client.nextFrame();
    expect(closeCode(echo)).toBe(1000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closed).toBe(true);
  });
});
