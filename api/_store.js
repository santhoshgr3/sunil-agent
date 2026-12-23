// Saved data in Supabase Postgres. Everything is in its own schema, sunil_agent, which Supabase's public API does not serve.
import pg from "pg";
import supabaseCa from "./_supabase_ca.js";

// Reads the address by hand, so a password with @ or # in it works without being encoded.
function address() {
  const m = /^postgres(?:ql)?:\/\/([^:/]+):(.+)@([^@:/]+)(?::(\d+))?\/([^?]+)/.exec((process.env.DATABASE_URL || "").trim());
  if (!m) return null;
  const plain = s => { try { return decodeURIComponent(s); } catch { return s; } };
  return { user: plain(m[1]), password: plain(m[2]), host: m[3], port: Number(m[4] || 5432), database: m[5] };
}
export function addressProblem() {
  if (custom) return false;
  if (!process.env.DATABASE_URL) return "database";
  const a = address();
  if (!a || /^\[.*\]$|^YOUR-|^PASSWORD$/.test(a.password)) return "address";
  if (/\.pooler\.supabase\.com$/.test(a.host) && !a.user.includes(".")) return "user";
  return /^db\..+\.supabase\.co$/.test(a.host) && "pooler"; // IPv6 only, which Vercel cannot reach.
}
// The server name as typed in Vercel, to see whether a change there has arrived.
export const serverName = () => address()?.host;
export const setupProblem = e => e.code === "ENOTFOUND" ? "host" : /tenant/i.test(e.message) ? "tenant"
  : ["28P01", "28000"].includes(e.code) || /password authentication/i.test(e.message) ? "dbpassword" : null;

let pool, ready;
function open(a) {
  const local = ["localhost", "127.0.0.1"].includes(a.host);
  pool = new pg.Pool({ ...a, max: 2, idleTimeoutMillis: 5000, connectionTimeoutMillis: 8000, ssl: local ? false : /\.supabase\.(com|co)$/.test(a.host) ? { ca: supabaseCa } : true });
  pool.on("error", e => console.error("Database:", e.message)); // A dropped idle connection is replaced on the next request.
  return pool.query(`
    create schema if not exists sunil_agent;
    create table if not exists sunil_agent.docs (path text primary key, data jsonb not null);
    create table if not exists sunil_agent.tries (who text primary key, n int not null, until timestamptz not null);
    alter table sunil_agent.docs enable row level security;
    alter table sunil_agent.tries enable row level security;`);
}
async function start() {
  const a = address(), old = pool;
  old?.end().catch(() => {});
  try { return await open(a); } catch (e) {
    // Supabase has two servers in each region, aws-0 and aws-1, and a project is on only one of them.
    const host = a.host.replace(/^aws-[01](?=-.+\.pooler\.supabase\.com$)/, x => x === "aws-0" ? "aws-1" : "aws-0");
    if (host === a.host || setupProblem(e) !== "tenant") throw e;
    pool.end().catch(() => {});
    return open({ ...a, host });
  }
}
const db = () => ready ||= start().catch(e => { ready = null; throw e; });
const query = async (sql, values) => { await db(); return pool.query(sql, values); };
// Postgres refuses broken characters, which cut-off emoji and some PDFs contain.
const clean = d => JSON.stringify(d, (k, v) => typeof v === "string" ? v.toWellFormed().replaceAll("\0", "") : v);

const postgres = {
  all: async () => Object.fromEntries((await query("select path, data from sunil_agent.docs")).rows.map(r => [r.path, r.data])),
  set: async (path, d) => (await query("insert into sunil_agent.docs values ($1, $2) on conflict (path) do update set data = excluded.data returning data", [path, clean(d)])).rows[0].data,
  update: async (path, d) => (await query("update sunil_agent.docs set data = data || $2::jsonb where path = $1 returning data", [path, clean(d)])).rows[0]?.data,
  addNew: async all => (await query("insert into sunil_agent.docs select key, value from jsonb_each($1::jsonb) on conflict do nothing", [clean(all)])).rowCount,
  remove: path => query("delete from sunil_agent.docs where path = $1", [path]),
  tries: async who => (await query(`insert into sunil_agent.tries as t values ($1, 1, now() + interval '15 minutes') on conflict (who) do update set
    n = case when t.until < now() then 1 else t.n + 1 end, until = case when t.until < now() then excluded.until else t.until end returning n`, [who])).rows[0].n,
  clearTries: who => query("delete from sunil_agent.tries where who = $1", [who]),
};
let custom = false;
export let store = postgres;
export const useStore = s => { store = s; custom = true; }; // npm run dev saves to a file instead.
