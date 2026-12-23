// Runs the app outside claude.ai. It gives app.js the same services Claude would:
// claude.use("user" | "db" | "sample"). Gmail and Indeed exist only inside Claude.
"use strict";
(() => {
  const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const json = (method, data) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(data) });

  // ---- Sign-in and first setup ----
  const NEED = {
    password: "APP_PASSWORD: a password you choose, at least 12 characters.",
    database: "DATABASE_URL: in Supabase, choose Connect, copy the Transaction pooler address, and put your database password in it.",
    pooler: "DATABASE_URL has the direct address. In Supabase, choose Connect and copy the Transaction pooler address instead.",
    address: "DATABASE_URL is not complete. Copy the Transaction pooler address from Supabase again and replace [YOUR-PASSWORD], brackets included.",
    user: "DATABASE_URL has the wrong user. It must be postgres, a dot, then your project's ID. Copy the Transaction pooler address from Supabase again.",
    host: "DATABASE_URL has a server name that does not exist. Copy the Transaction pooler address from Supabase again.",
    tenant: "DATABASE_URL has the wrong project ID or region. Copy the Transaction pooler address from Supabase again.",
    dbpassword: "DATABASE_URL has the wrong database password. Reset it in Supabase, under Database settings, and put the new one in the address.",
  };
  let asking;
  const panel = (...kids) => { const d = make("dialog", { className: "signin" }, ...kids); d.oncancel = e => e.preventDefault(); document.body.append(d); d.showModal(); return d; };
  function setup(missing) {
    if (!document.querySelector(".signin")) panel(make("h2", { textContent: "Finish the setup" }), make("p", { textContent: "This site still needs these in Vercel, under Settings, Environment Variables. Fix them, then redeploy." }), make("ul", {}, ...missing.map(m => make("li", { textContent: NEED[m] || m }))));
    return new Promise(() => {}); // Nothing can work until the site is redeployed.
  }
  const signIn = () => asking ||= new Promise(done => {
    const pass = make("input", { type: "password", autocomplete: "current-password", required: true, id: "sitepass" });
    const say = make("p", { role: "status" }), go = make("button", { className: "go", textContent: "Sign in" });
    const form = make("form", {}, make("h2", { textContent: "Sunil's job agent" }), make("label", { htmlFor: "sitepass" }, "Password", pass), say, go);
    const d = panel(form);
    form.onsubmit = async e => {
      e.preventDefault(); go.disabled = true; say.textContent = "";
      try {
        const r = await fetch("/api/login", json("POST", { password: pass.value })), b = await r.json();
        if (r.ok) { d.remove(); asking = null; return done(); }
        if (b.missing) { d.remove(); return setup(b.missing); }
        say.textContent = b.error;
      } catch { say.textContent = "The site is not answering. Try again."; }
      go.disabled = false; pass.select();
    };
  });
  // Asks for the password when needed, then repeats the request.
  async function call(path, init) {
    for (;;) {
      let r;
      try { r = await fetch(path, init); } catch (e) { if (init?.signal?.aborted) throw e; throw new Error("The site is not answering. Check the internet connection."); }
      if (r.status === 401) { await signIn(); continue; }
      if (r.status === 503) { const b = await r.json().catch(() => ({})); if (b.missing) await setup(b.missing); }
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || (r.status === 413 ? "That is too large to send." : "Something went wrong. Try again."));
      return r;
    }
  }

  // ---- Saved data ----
  let docs = {};
  const subs = [], fire = path => subs.forEach(s => (!path || path === s.path || path.startsWith(s.path + "/")) && s.run());
  const load = async () => { docs = (await (await call("/api/data")).json()).docs; };
  const save = async (op, path, data) => {
    const { doc } = await (await call("/api/data", json("POST", { op, path, data }))).json();
    if (op === "delete") delete docs[path]; else docs[path] = doc;
    fire(path);
  };
  const watch = (path, get, f) => { const s = { path, run: () => f(get()) }; subs.push(s); setTimeout(s.run); return () => subs.splice(subs.indexOf(s), 1); };
  const snap = path => ({ id: path.split("/").pop(), exists: path in docs, data: () => docs[path], metadata: { fromCache: false } });
  const doc = path => ({ id: path.split("/").pop(), path, set: d => save("set", path, d), update: d => save("update", path, d), delete: () => save("delete", path), onSnapshot: f => watch(path, () => snap(path), f) });
  const collection = (path, order, max) => {
    const depth = path.split("/").length + 1;
    const get = () => {
      const list = Object.keys(docs).filter(p => p.startsWith(path + "/") && p.split("/").length === depth);
      if (order) list.sort((a, b) => { const x = docs[a][order[0]], y = docs[b][order[0]]; return (x > y ? 1 : x < y ? -1 : 0) * (order[1] === "desc" ? -1 : 1); });
      return { docs: list.slice(0, max).map(snap), metadata: { fromCache: false } };
    };
    const child = id => doc(`${path}/${id || crypto.randomUUID()}`);
    return { doc: child, orderBy: (f, dir) => collection(path, [f, dir], max), limit: n => collection(path, order, n), add: async d => { const r = child(); await r.set(d); return r; }, onSnapshot: f => watch(path, get, f) };
  };

  // ---- Claude ----
  async function turn(request, signal, onText) {
    const r = await call("/api/ai", { ...json("POST", request), signal }), reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = "", done;
    for (;;) {
      const { value, done: end } = await reader.read();
      const lines = (rest + (value || "")).split("\n"); rest = end ? "" : lines.pop();
      for (const l of lines) {
        if (!l) continue;
        const m = JSON.parse(l);
        if (m.t) onText(m.t);
        if (m.code) throw { code: m.code };
        if (m.error) throw new Error(m.error);
        if (m.done) done = m.done;
      }
      if (end) break;
    }
    if (!done) throw new Error("The answer took too long and was cut off. Try again, or ask for less at once.");
    return done;
  }
  async function sample(input, o = {}) {
    const messages = typeof input === "string" ? [{ role: "user", content: input }] : input.map(m => ({ role: m.role, content: m.content }));
    const tools = (o.tools || []).map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
    const sources = new Map(); let text = "", container;
    try {
      for (let step = 0; step < 25; step++) {
        if (text && !text.endsWith("\n")) text += "\n\n";
        const r = await turn({ messages, tools, web: !!o.webSearch, cache: o.cache !== false, container }, o.signal, t => { text += t; o.onText?.({ text, delta: t }); });
        container = r.container || container;
        for (const b of r.content) for (const c of b.citations || []) if (c.url) sources.set(c.url, { url: c.url, title: c.title || c.url });
        if (r.stop === "refusal") throw { code: "refused" };
        // Continue only after a tool call or a pause; replies go back exactly as they came.
        if (r.stop !== "tool_use" && r.stop !== "pause_turn") return { text: text.trim(), truncated: r.stop === "max_tokens", sources: [...sources.values()] };
        messages.push({ role: "assistant", content: r.content });
        if (r.stop === "pause_turn") continue;
        const results = [];
        for (const b of r.content.filter(b => b.type === "tool_use")) {
          if (o.signal?.aborted) throw { code: "cancelled" };
          const t = (o.tools || []).find(t => t.name === b.name);
          let content, is_error = false;
          try { if (!t) throw new Error("There is no such tool."); content = await t.execute(b.input); } catch (e) { content = "Failed: " + (e?.message || e?.code || "unknown error"); is_error = true; }
          results.push({ type: "tool_result", tool_use_id: b.id, content: typeof content === "string" ? content || "Done." : JSON.stringify(content ?? "Done."), is_error });
        }
        messages.push({ role: "user", content: results });
      }
      throw new Error("The agent needed too many steps. Ask for a smaller piece of work.");
    } catch (e) {
      if (o.signal?.aborted) throw { code: "cancelled", text: text.trim() };
      throw e;
    }
  }
  sample.json = async (input, o) => {
    const { text } = await sample(input, o), end = Math.max(text.lastIndexOf("]"), text.lastIndexOf("}")) + 1;
    // The answer may have words around it, so take the first part that is a list of objects.
    for (const m of text.matchAll(/[[{]/g)) {
      try { const v = JSON.parse(text.slice(m.index, end)); if (!Array.isArray(v) || v.every(x => x && typeof x === "object")) return v; } catch { /* keep looking */ }
    }
    throw { code: "invalid_json" };
  };
  sample.limits = async () => ({ webSearch: true, tools: { maxCount: 20 } });

  const first = load().catch(e => {
    panel(make("h2", { textContent: "Your data did not load" }), make("p", { textContent: e.message }), make("button", { className: "go", textContent: "Try again", onclick: () => location.reload() }));
    return new Promise(() => {});
  });
  const user = { id: async () => { await first; return "sunil"; } };
  window.claude = { use: async name => ({ user, sample, db: { doc, collection } })[name] || null };

  // ---- Import, sign out, and staying up to date between devices ----
  const file = make("input", { type: "file", accept: ".json,application/json", id: "datafile" }), told = make("p", { role: "status" });
  file.onchange = async () => {
    try {
      told.textContent = "Adding your data…";
      let data; try { data = JSON.parse(await file.files[0].text()); } catch { throw new Error("That is not a data file for this app."); }
      const { added } = await (await call("/api/data", json("POST", { op: "import", data }))).json();
      await load(); fire(); told.textContent = `Added ${added} items. Anything already saved was kept.`;
    } catch (e) { told.textContent = e.message; }
    file.value = "";
  };
  const out = make("button", { type: "button", textContent: "Sign out", onclick: async () => { await fetch("/api/login", { method: "DELETE" }); location.reload(); } });
  const intro = document.querySelector("#v-details .board p");
  if (intro) intro.textContent = "Your pay, resume, chats and documents are saved in this website's own database. Anyone with the password can see them.";
  document.querySelector("#v-details .wrap")?.append(make("section", { className: "sitedata" }, make("h2", { textContent: "This website" }), make("label", { htmlFor: "datafile" }, "Add jobs and resume from a data file", file), told, out));
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !asking) load().then(() => fire(), () => {}); });
  document.head.append(make("link", { rel: "stylesheet", href: "cloud.css" }));
})();
