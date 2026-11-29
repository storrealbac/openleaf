// Spike relay on Node: same wire behavior as worker/src/index.ts.
// Join a room by URL path (/room/<id>), broadcast each binary message to every other socket
// in the room, hold nothing after the last socket closes. Also counts messages and handler time
// so the Worker's billed duration can be estimated (workerd freezes Date.now() inside handlers).
import http from "node:http";
import { WebSocketServer } from "ws";

const PORT = Number(process.env.PORT ?? 8788);
const MAX_PEERS = 32;
const MAX_MESSAGE_BYTES = 256 * 1024;
const MAX_MESSAGES_PER_SECOND = 50;

/** @type {Map<string, Set<import('ws').WebSocket>>} */
const rooms = new Map();
const stats = { messages: 0, bytesIn: 0, handlerNs: 0n, closedForLimit: {} };

const server = http.createServer((req, res) => {
  if (req.url === "/__debug/stats") {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        ...stats,
        handlerNs: Number(stats.handlerNs),
        rooms: [...rooms].map(([id, s]) => ({ id, sockets: s.size })),
      }),
    );
    return;
  }
  if (req.url === "/__debug/reset") {
    Object.assign(stats, { messages: 0, bytesIn: 0, handlerNs: 0n, closedForLimit: {} });
    res.end("ok");
    return;
  }
  res.statusCode = 426;
  res.end("expected websocket");
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });

server.on("upgrade", (req, socket, head) => {
  const m = (req.url ?? "").match(/^\/room\/([A-Za-z0-9_-]{1,64})$/);
  if (!m) {
    socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
    return;
  }
  const roomId = m[1];
  const peers = rooms.get(roomId) ?? new Set();
  if (peers.size >= MAX_PEERS) {
    socket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n");
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => join(roomId, ws));
});

function closeFor(ws, code, reason) {
  stats.closedForLimit[reason] = (stats.closedForLimit[reason] ?? 0) + 1;
  ws.close(code, reason);
}

function join(roomId, ws) {
  let peers = rooms.get(roomId);
  if (!peers) rooms.set(roomId, (peers = new Set()));
  peers.add(ws);
  let windowStart = 0;
  let count = 0;

  ws.on("message", (data, isBinary) => {
    const t0 = process.hrtime.bigint();
    stats.messages++;
    if (!isBinary) {
      // Heartbeat, same as the Worker's setWebSocketAutoResponse("ping" -> "pong").
      if (data.toString() === "ping") return ws.send("pong");
      return closeFor(ws, 1003, "binary only");
    }
    const len = data.byteLength;
    stats.bytesIn += len;
    if (len > MAX_MESSAGE_BYTES) return closeFor(ws, 1009, "message too big");
    const now = Date.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      count = 1;
    } else if (++count > MAX_MESSAGES_PER_SECOND) {
      return closeFor(ws, 1008, "rate limit");
    }
    for (const peer of peers) {
      if (peer !== ws && peer.readyState === 1) peer.send(data, { binary: true });
    }
    stats.handlerNs += process.hrtime.bigint() - t0;
  });

  ws.on("close", () => {
    peers.delete(ws);
    if (peers.size === 0) rooms.delete(roomId); // hold nothing after the last socket closes
  });
  ws.on("error", () => {});
}

server.listen(PORT, "127.0.0.1", () => console.log(`node relay on ws://127.0.0.1:${PORT}`));
