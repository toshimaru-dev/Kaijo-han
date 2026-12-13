import { resolve } from "node:path";
import { startServer } from "./app.js";

const PORT = Number(process.env.PORT ?? 8787);
const DATA_FILE = process.env.DATA_FILE ?? resolve(process.cwd(), "data/rooms.json");

const running = await startServer({ port: PORT, dataFile: DATA_FILE });
console.log(`解除班 server listening on http://localhost:${running.port}`);

// 止めるときは部屋を保存してから終わる
let stopping = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    await running.close();
    process.exit(0);
  });
}
