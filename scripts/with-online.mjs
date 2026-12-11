// Runs a build or the dev server with Relay Online turned on: the server's live address
// (written by scripts/publish-online.ps1 into server/url.txt, which never enters the
// repository) becomes the address baked into the build.
//
//   node scripts/with-online.mjs tauri build --no-bundle ...
//   node scripts/with-online.mjs tauri dev ...
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const urlFile = new URL("../server/url.txt", import.meta.url);
const env = { ...process.env };
if (existsSync(urlFile)) {
  const url = readFileSync(urlFile, "utf8").trim();
  if (/^https:\/\/[a-zA-Z0-9.-]+/.test(url)) env.RELAY_ONLINE_URL = url;
}
if (!env.RELAY_ONLINE_URL) console.warn("Relay Online stays off in this build: no address in server/url.txt");

const [cmd, ...args] = process.argv.slice(2);
const run = spawnSync(cmd ?? "npx", cmd ? args : ["tauri", "build", "--no-bundle", "--config", "src-tauri/tauri.dev.conf.json"], {
  stdio: "inherit",
  env,
  shell: process.platform === "win32",
});
process.exit(run.status ?? 1);
