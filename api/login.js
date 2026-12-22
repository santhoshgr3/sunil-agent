import { body, cookie, missing, passwordOk, send, tooMany } from "./_lib.js";

export default async function handler(req, res) {
  try {
    if (req.method === "DELETE") return send(res, 200, {}, { "set-cookie": cookie(false) });
    if (req.method !== "POST") return send(res, 405, { error: "Use POST." });
    const m = missing();
    if (m.length) return send(res, 503, { missing: m });
    const tries = await tooMany(req);
    if (tries.over) return send(res, 429, { error: "Too many tries. Wait 15 minutes." });
    if (!passwordOk((await body(req)).password)) return send(res, 401, { error: "That password is not right." });
    await tries.clear();
    send(res, 200, {}, { "set-cookie": cookie(true) });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: "The database is not answering. Try again." });
  }
}
