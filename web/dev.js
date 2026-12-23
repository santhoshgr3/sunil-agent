// npm run dev: the website on this computer only, at http://localhost:8766.
// Data is saved in data/dev-db.json. Put ANTHROPIC_API_KEY=... in .env.local to use the AI.
import http from "node:http";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { extname } from "node:path";
import { useStore } from "../api/_store.js";

const PORT = 8766, DB = "data/dev-db.json", SEED = "data/online-seed.json", OWN = `localhost:${PORT}`;
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const hasKey = !!process.env.ANTHROPIC_API_KEY;

// Saves to a file instead of the online database, so testing never touches the real data.
const load = f => existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
const docs = load(DB) || load(SEED) || {};
const put = (p, d) => { docs[p] = d; mkdirSync("data", { recursive: true }); writeFileSync(DB, JSON.stringify(docs, null, 1)); return d; };
useStore({
  all: async () => docs, set: async (p, d) => put(p, d), update: async (p, d) => p in docs ? put(p, { ...docs[p], ...d }) : null,
  addNew: async all => Object.entries(all).filter(([p, d]) => !(p in docs) && put(p, d)).length,
  remove: async p => { put(p, 0); delete docs[p]; writeFileSync(DB, JSON.stringify(docs, null, 1)); },
  tries: async () => 1, clearTries: async () => {},
});
process.env.APP_PASSWORD = randomBytes(24).toString("hex");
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
