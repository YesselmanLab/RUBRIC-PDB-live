// Private visit and download counter for the RUBRIC PDB live site, stored in Cloudflare D1 (SQLite).
//   POST /hit?k=visits              one visit (the site sends it once per browser session)
//   POST /hit?k=views&id=1GID       one view of an entry page
//   POST /hit?k=downloads[&id=1GID] one download (id is sent for single-entry downloads)
//   GET  /stats                     totals, counts per day and top entries (shown on the site's
//                                   unlisted track/ page)
// /hit never returns counts; the public pages do not show them.
const SITE_ORIGIN = "https://yesselmanlab.github.io";
const DEV_ORIGINS = ["http://127.0.0.1:8765", "http://localhost:8765"];
const TOTALS = new Set(["visits", "downloads"]);
const KINDS = new Set(["visits", "views", "downloads"]);
const PDB_ID = /^[0-9A-Z_]{4,12}$/;
const TOP = 25;

function allowedOrigins(env) {
  return env.DEV === "1" ? [SITE_ORIGIN, ...DEV_ORIGINS] : [SITE_ORIGIN];
}

function cors(origin, env) {
  const allowed = allowedOrigins(env);
  return {
    "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : SITE_ORIGIN,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function reply(body, status, origin, env) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors(origin, env) },
  });
}

async function hit(env, kind, id) {
  const db = env.DB;
  const day = new Date().toISOString().slice(0, 10);
  const statements = [];
  if (TOTALS.has(kind)) {
    statements.push(db.prepare("UPDATE counters SET value = value + 1 WHERE name = ?").bind(kind));
    statements.push(db.prepare(
      "INSERT INTO daily (day, name, value) VALUES (?, ?, 1) ON CONFLICT (day, name) DO UPDATE SET value = value + 1",
    ).bind(day, kind));
  }
  if (id && (kind === "views" || kind === "downloads")) {
    statements.push(db.prepare(
      "INSERT INTO entries (pdb_id, kind, value) VALUES (?, ?, 1) ON CONFLICT (pdb_id, kind) DO UPDATE SET value = value + 1",
    ).bind(id, kind));
  }
  if (statements.length) await db.batch(statements);
}

async function stats(db) {
  const [totals, daily, views, downloads] = await db.batch([
    db.prepare("SELECT name, value FROM counters"),
    db.prepare("SELECT day, name, value FROM daily ORDER BY day DESC"),
    db.prepare("SELECT pdb_id, value FROM entries WHERE kind = 'views' ORDER BY value DESC, pdb_id LIMIT ?").bind(TOP),
    db.prepare("SELECT pdb_id, value FROM entries WHERE kind = 'downloads' ORDER BY value DESC, pdb_id LIMIT ?").bind(TOP),
  ]);
  const out = { visits: 0, downloads: 0, daily: [], top_viewed: views.results, top_downloaded: downloads.results };
  for (const r of totals.results) if (TOTALS.has(r.name)) out[r.name] = r.value;
  const byDay = new Map();
  for (const r of daily.results) {
    if (!byDay.has(r.day)) byDay.set(r.day, { day: r.day, visits: 0, downloads: 0 });
    byDay.get(r.day)[r.name] = r.value;
  }
  out.daily = [...byDay.values()];
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin, env) });

    if (request.method === "POST" && url.pathname === "/hit") {
      if (!allowedOrigins(env).includes(origin)) return reply({ error: "not allowed" }, 403, origin, env);
      const kind = url.searchParams.get("k");
      if (!KINDS.has(kind)) return reply({ error: "unknown counter" }, 400, origin, env);
      const raw = (url.searchParams.get("id") || "").toUpperCase();
      const id = PDB_ID.test(raw) ? raw : "";
      if (kind === "views" && !id) return reply({ error: "views need an entry id" }, 400, origin, env);
      await hit(env, kind, id);
      return reply(null, 204, origin, env);
    }

    if (request.method === "GET" && url.pathname === "/stats") return reply(await stats(env.DB), 200, origin, env);

    return reply({ error: "not found" }, 404, origin, env);
  },
};
