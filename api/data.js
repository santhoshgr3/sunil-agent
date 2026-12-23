// The saved documents, each with a path and its JSON.
import { blocked, body, failed, send } from "./_lib.js";
import { store } from "./_store.js";

const PATH = /^(jobs|app|data)(\/[\w-]{1,80}){1,5}$/;
const okPath = p => typeof p === "string" && PATH.test(p) && p.split("/").length % 2 === 0;
const okDoc = d => d && typeof d === "object" && !Array.isArray(d) && JSON.stringify(d).length < 3e5;

export default async function handler(req, res) {
  try {
    if (blocked(req, res)) return;
    if (req.method === "GET") return send(res, 200, { docs: await store.all() });
    if (req.method !== "POST") return send(res, 405, { error: "Use GET or POST." });
    const { op, path, data } = await body(req);
    if (op === "import") {
      const list = Object.entries(data || {});
      if (!list.length || list.length > 2000 || !list.every(([p, d]) => okPath(p) && okDoc(d))) return send(res, 400, { error: "That is not a data file for this app." });
      // Never replaces something already saved, such as a job's status.
      return send(res, 200, { added: await store.addNew(data) });
    }
    if (!okPath(path) || (op !== "delete" && !okDoc(data))) return send(res, 400, { error: "That could not be saved." });
    if (op === "delete") { await store.remove(path); return send(res, 200, {}); }
    if (op !== "set" && op !== "update") return send(res, 400, { error: "That could not be saved." });
    const doc = await store[op](path, data);
    if (!doc) return send(res, 404, { error: "That item was deleted. Reload the page." });
    send(res, 200, { doc });
  } catch (e) {
    failed(res, e);
  }
}
