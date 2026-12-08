import http from "node:http";
import path from "node:path";
import { createApp } from "./app.js";
import { TruthWorkbenchStore } from "./db.js";

const HOST = process.env.HOST ?? "127.0.0.1";
const PORT = Number(process.env.PORT ?? 4190);
const DB_PATH =
  process.env.LITTLEBIRD_DB ?? path.resolve(process.cwd(), "data", "littlebird-truth.sqlite3");

const store = new TruthWorkbenchStore(DB_PATH);
const app = createApp(store);
const server = http.createServer(app);

server.listen(PORT, HOST, () => {
  console.log(`Littlebird Truth Workbench listening at http://${HOST}:${PORT}`);
  console.log(`MCP JSON-RPC 2.0 endpoint: http://${HOST}:${PORT}/mcp`);
  console.log(`SQLite WAL database: ${DB_PATH}`);
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    server.close(() => {
      store.close();
      process.exit(0);
    });
  });
}
