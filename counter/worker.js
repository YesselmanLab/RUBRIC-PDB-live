// Visit and download counter for the RUBRIC PDB live site, stored in Cloudflare D1 (SQLite).
//   GET  /counts          -> {"visits": n, "downloads": n}
//   POST /hit?k=visits    -> adds one visit, returns the new counts
//   POST /hit?k=downloads -> adds one download, returns the new counts
const ALLOWED_ORIGINS = ["https://yesselmanlab.github.io"];
const KEYS = new Set(["visits", "downloads"]);

function cors(origin) {
  const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return { "Access-Control-Allow-Origin": allowed, "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
           "Access-Control-Max-Age": "86400", "Vary": "Origin" };
}

async function counts(db) {
  const { results } = await db.prepare("SELECT name, value FROM counters").all();
  const out = { visits: 0, downloads: 0 };
  for (const r of results) if (KEYS.has(r.name)) out[r.name] = r.value;
  return out;
}

function json(body, origin, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors(origin) },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
    if (request.method === "GET" && url.pathname === "/counts") return json(await counts(env.DB), origin);
    if (request.method === "POST" && url.pathname === "/hit") {
      const key = url.searchParams.get("k");
      if (!KEYS.has(key)) return json({ error: "unknown counter" }, origin, 400);
      if (!ALLOWED_ORIGINS.includes(origin)) return json({ error: "not allowed" }, origin, 403);
      await env.DB.prepare("UPDATE counters SET value = value + 1 WHERE name = ?").bind(key).run();
      return json(await counts(env.DB), origin);
    }
    return json({ error: "not found" }, origin, 404);
  },
};
