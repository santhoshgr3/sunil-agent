// The saved documents: one Redis hash, path to JSON.
import { STORE, blocked, body, redis, send } from "./_lib.js";

const PATH = /^(jobs|app|data)(\/[\w-]{1,80}){1,5}$/;
const okPath = p => typeof p === "string" && PATH.test(p) && p.split("/").length % 2 === 0;
const okDoc = d => d && typeof d === "object" && !Array.isArray(d) && JSON.stringify(d).length < 3e5;

export default async function handler(req, res) {
  try {
    if (blocked(req, res)) return;
    if (req.method === "GET") {
      const flat = await redis("HGETALL", STORE) || [], docs = {};
      for (let i = 0; i < flat.length; i += 2) docs[flat[i]] = JSON.parse(flat[i + 1]);
      return send(res, 200, { docs });
    }
    if (req.method !== "POST") return send(res, 405, { error: "Use GET or POST." });
    const { op, path, data } = await body(req);
    if (op === "import") {
      const list = Object.entries(data || {});
      if (!list.length || list.length > 2000 || !list.every(([p, d]) => okPath(p) && okDoc(d))) return send(res, 400, { error: "That is not a data file for this app." });
      // Never replaces something already saved, such as a job's status.
      const added = await redis(list.map(([p, d]) => ["HSETNX", STORE, p, JSON.stringify(d)]));
      return send(res, 200, { added: added.filter(Boolean).length });
    }
    if (!okPath(path) || (op !== "delete" && !okDoc(data))) return send(res, 400, { error: "That could not be saved." });
    if (op === "delete") { await redis("HDEL", STORE, path); return send(res, 200, {}); }
    let doc = data;
    if (op === "update") {
      const old = await redis("HGET", STORE, path);
      if (!old) return send(res, 404, { error: "That item was deleted. Reload the page." });
      doc = { ...JSON.parse(old), ...data };
    } else if (op !== "set") return send(res, 400, { error: "That could not be saved." });
    await redis("HSET", STORE, path, JSON.stringify(doc));
    send(res, 200, { doc });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: "The database is not answering. Try again." });
  }
}
