// Shared by the functions: settings, sign-in cookie and storage. Files starting with _ are not public.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const env = process.env, KEY = "sunil-agent", DAYS = 30;
const redisUrl = () => env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
const redisToken = () => env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;

export const missing = () => [
  !(env.APP_PASSWORD?.length >= 12) && "password",
  !env.ANTHROPIC_API_KEY && "key",
  !(redisUrl() && redisToken()) && "database",
].filter(Boolean);

export const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(body));
};

export async function body(req) {
  if (!/^application\/json\b/.test(req.headers["content-type"] || "")) return {};
  if (req.body !== undefined) return req.body || {};
  let s = "";
  for await (const c of req) s += c;
  return JSON.parse(s || "{}");
}

const hash = s => createHash("sha256").update(String(s)).digest();
export const passwordOk = p => timingSafeEqual(hash(p), hash(env.APP_PASSWORD));
// Changing APP_PASSWORD signs everyone out, because it signs the cookie.
const sign = t => createHmac("sha256", hash("cookie:" + env.APP_PASSWORD)).update(t).digest("base64url");
export const cookie = on => {
  const until = String(Date.now() + DAYS * 864e5);
  return `session=${on ? `${until}.${sign(until)}` : ""}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${on ? DAYS * 86400 : 0}`;
};
const signedIn = req => {
  const [until, sig] = (/(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie || "")?.[1] || "").split(".");
  return !!sig && Number(until) > Date.now() && timingSafeEqual(hash(sig), hash(sign(until)));
};
// Every function except sign-in starts with this. It answers the request itself when access is refused.
export function blocked(req, res) {
  const m = missing();
  if (m.length) return send(res, 503, { missing: m }), true;
  if (!signedIn(req)) return send(res, 401, { error: "Sign in first." }), true;
  return false;
}

export async function redis(...cmd) {
  const many = Array.isArray(cmd[0]);
  const r = await fetch(redisUrl() + (many ? "/pipeline" : ""), {
    method: "POST", headers: { authorization: "Bearer " + redisToken() }, body: JSON.stringify(many ? cmd[0] : cmd),
  });
  const d = await r.json().catch(() => ({}));
  const bad = many ? Array.isArray(d) && d.find(x => x.error) : d;
  if (!r.ok || bad?.error) throw new Error("Database: " + (bad?.error || r.status));
  return many ? d.map(x => x.result) : d.result;
}
export const STORE = KEY + ":data";
// At most 10 wrong passwords per address in 15 minutes.
export async function tooMany(req) {
  const k = `${KEY}:tries:${String(req.headers["x-forwarded-for"] || "local").split(",")[0].trim()}`;
  const [n] = await redis([["INCR", k], ["EXPIRE", k, "900", "NX"]]);
  return { over: n > 10, clear: () => redis("DEL", k) };
}
