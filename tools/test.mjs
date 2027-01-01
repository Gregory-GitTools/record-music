// Проверка в браузере (демо-плеер bridge.js вместо телефона): node tools/test.mjs
// Свой сервер на свободном порту, Chrome без окна, размер телефона; снимки окна приложения и текста поверх
// экрана (на картинке-подложке) — в test-output/, ошибки страницы — в консоль. Только встроенное в Node
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WWW = path.join(ROOT, "www");
const OUT = path.join(ROOT, "test-output");
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = [process.env.CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome"].find((p) => p && fs.existsSync(p));

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };
const server = http.createServer((q, r) => {
  const f = path.join(WWW, decodeURIComponent(new URL(q.url, "http://x").pathname));
  if (!f.startsWith(WWW) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(r);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "rm-test-"));
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--window-size=412,860", "about:blank"], { stdio: "ignore" });
let port;
for (let i = 0; i < 100 && !port; i++) { await sleep(100); try { port = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { /* ещё не встал */ } }
const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page");
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0;
const pending = new Map();
const errors = [];
ws.addEventListener("message", ({ data }) => {
  const m = JSON.parse(data);
  if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); }
  if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
});
const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
const run = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, "base64")); };

await send("Runtime.enable");
await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 412, height: 860, deviceScaleFactor: 2, mobile: true });

// окно приложения: текст нашёлся, строки со временем, перевод на русский (качает модели ~55 МБ при первом запуске)
await send("Page.navigate", { url: BASE + "index.html" });
let info;
for (let i = 0; i < 240; i++) {
  await sleep(1000);
  info = await run(`({ state: document.getElementById("state").textContent, lines: document.querySelectorAll("#lyrics .line").length, tr: [...document.querySelectorAll("#lyrics .tr")].filter(e => e.textContent).length })`);
  if (info.lines && info.tr) break;
}
console.log("окно приложения:", JSON.stringify(info));
await sleep(1500);
await shot("app.png");
// строка в середине песни: перемотка на 40 с — закрашена часть слов
await run(`import("./core/bridge.js").then(b => b.control("seek", 40000))`);
await sleep(1200);
const now = await run(`document.querySelector("#lyrics .line.now .o")?.textContent`);
console.log("поётся на 0:40:", now);
await shot("app-40s.png");
await run(`document.getElementById("settings-btn").click()`);
await sleep(300);
await shot("app-settings.png");
await run(`document.getElementById("sheet").scrollTop = 9999`);
await sleep(300);
await shot("app-settings-voice.png");
// плееры в заголовке: установленные, играющий — кругом
console.log("плееры в заголовке:", await run(`[...document.querySelectorAll("#heads .btn")].map(b => b.className).join(", ")`));
await run(`document.getElementById("sheet").hidden = true`);
await sleep(300);
await shot("app-heads.png");
// пустой экран (ничего не играет): кнопки плееров
await run(`document.getElementById("sheet").hidden = true; document.getElementById("lyrics").hidden = true; document.getElementById("idle").hidden = false`);
await sleep(300);
await shot("app-idle.png");

// текст поверх экрана — на подложке-«видео»
await send("Page.navigate", { url: BASE + "overlay.html" });
await sleep(3000);
await run(`document.body.style.background = "url(icon.svg) center/cover, linear-gradient(#3b6e8f, #c9a46b)"`);
await run(`import("./core/bridge.js").then(b => b.control("seek", 40000))`);
await sleep(1500);
await shot("overlay-bottom.png");
await run(`import("./core/bridge.js").then(b => b.setSettings({ place: "top", shade: false, size: 34 }))`);
await sleep(800);
await shot("overlay-top.png");
const ovl = await run(`({ cur: document.querySelector("#cur .o")?.textContent, tr: document.querySelector("#cur .tr")?.textContent, lines: document.querySelectorAll("#box .o").length })`);
console.log("поверх экрана:", JSON.stringify(ovl));
await run(`import("./core/bridge.js").then(b => b.setSettings({ place: "bottom", shade: true, size: 26 }))`);

console.log(errors.length ? "ОШИБКИ:\n" + errors.join("\n") : "ошибок нет");
ws.close();
chrome.kill();
server.close();
setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome держит файлы */ } process.exit(errors.length ? 1 : 0); }, 500);
