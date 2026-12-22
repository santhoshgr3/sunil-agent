// npm run dev: the website on this computer only, at http://localhost:8766.
// Data is saved in data/dev-db.json. Put ANTHROPIC_API_KEY=... in .env.local to use the AI.
import http from "node:http";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { extname } from "node:path";

const PORT = 8766, DB = "data/dev-db.json", SEED = "data/online-seed.json", OWN = `localhost:${PORT}`;
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const hasKey = !!process.env.ANTHROPIC_API_KEY;

// A small stand-in for the online database, so testing never touches the real one.
const load = f => existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
const pack = d => Object.fromEntries(Object.entries(d || {}).map(([k, v]) => [k, JSON.stringify(v)]));
const docs = pack(load(DB) || load(SEED));
const save = () => { mkdirSync("data", { recursive: true }); writeFileSync(DB, JSON.stringify(Object.fromEntries(Object.entries(docs).map(([k, v]) => [k, JSON.parse(v)])), null, 1)); };
const COMMANDS = {
  HGETALL: () => Object.entries(docs).flat(), HGET: k => docs[k] ?? null,
  HSET: (k, v) => { docs[k] = v; save(); return 1; }, HSETNX: (k, v) => k in docs ? 0 : COMMANDS.HSET(k, v),
  HDEL: k => { delete docs[k]; save(); return 1; }, INCR: () => 1, EXPIRE: () => 1, DEL: () => 1,
};
const token = randomBytes(24).toString("hex");
const db = http.createServer(async (req, res) => {
  let s = ""; for await (const c of req) s += c;
  if (req.headers.authorization !== "Bearer " + token) { res.writeHead(401); return res.end("{}"); }
  const b = JSON.parse(s), run = ([c, , ...a]) => ({ result: COMMANDS[c](...a) });
  res.end(JSON.stringify(req.url === "/pipeline" ? b.map(run) : run(b)));
});
await new Promise(ok => db.listen(0, "127.0.0.1", ok));
Object.assign(process.env, { KV_REST_API_URL: `http://127.0.0.1:${db.address().port}`, KV_REST_API_TOKEN: token, APP_PASSWORD: randomBytes(24).toString("hex") });
if (!hasKey) process.env.ANTHROPIC_API_KEY = "not-set";

await import("./build.js");
const { cookie } = await import("../api/_lib.js"), session = cookie(true).split(";")[0];
const api = { "/api/login": (await import("../api/login.js")).default, "/api/data": (await import("../api/data.js")).default, "/api/ai": (await import("../api/ai.js")).default };
const headers = JSON.parse(readFileSync("vercel.json", "utf8")).headers[0].headers;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

http.createServer((req, res) => {
  // No password here, so only this page on this computer may ask.
  if (req.headers.host !== OWN || (req.headers.origin && req.headers.origin !== "http://" + OWN)) { res.writeHead(403); return res.end("Open http://" + OWN); }
  for (const h of headers) res.setHeader(h.key, h.value);
  const path = new URL(req.url, "http://" + OWN).pathname;
  if (path === "/api/ai" && !hasKey) { res.writeHead(400, { "content-type": "application/json" }); return res.end('{"error":"The AI needs a Claude API key. Add ANTHROPIC_API_KEY to .env.local and restart."}'); }
  if (Object.hasOwn(api, path)) { req.headers.cookie = session; return api[path](req, res); }
  const name = path === "/" ? "index.html" : path.slice(1), file = "dist/" + name;
  if (!/^[\w-]+\.(html|js|css)$/.test(name) || !existsSync(file)) { res.writeHead(404); return res.end("Not found"); }
  res.writeHead(200, { "content-type": TYPES[extname(name)] + "; charset=utf-8", "cache-control": "no-store" });
  res.end(readFileSync(file));
}).listen(PORT, "127.0.0.1", () => console.log(`Open http://${OWN}\nAI: ${hasKey ? "ready" : "off, add ANTHROPIC_API_KEY to .env.local"}`));
