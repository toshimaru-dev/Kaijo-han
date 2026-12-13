// 開発用：ブラウザ側を esbuild で監視ビルドしつつ、サーバーを tsx watch で動かす
import * as esbuild from "esbuild";
import { spawn } from "node:child_process";

const ctx = await esbuild.context({
  entryPoints: ["src/client/main.ts"],
  bundle: true,
  format: "iife",
  target: "es2020",
  sourcemap: true,
  outfile: "public/app.js",
  logLevel: "info",
});
await ctx.watch();

// 本番（自動起動、8787）とぶつからないよう、開発はポートと保存先を分ける
const server = spawn("npx", ["tsx", "watch", "src/server/index.ts"], {
  stdio: "inherit",
  env: { ...process.env, PORT: process.env.PORT ?? "8788", DATA_FILE: process.env.DATA_FILE ?? "data/dev-rooms.json" },
});
const stop = () => { server.kill(); ctx.dispose(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
