import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const allowedOrigins = new Set([
  "https://bouyontyme.co.uk",
  "https://www.bouyontyme.co.uk",
  "http://localhost:3000",
]);

function response(data: unknown, status = 200, origin = "") {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Origin",
  });
  if (origin && allowedOrigins.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "content-type, apikey");
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function keyFromEnv(name: string, legacyName: string) {
  const collection = Deno.env.get(name);
  if (collection) {
    try {
      const keys = JSON.parse(collection);
      if (typeof keys.default === "string") return keys.default;
    } catch { /* use the legacy key if the current key map is unavailable */ }
  }
  return Deno.env.get(legacyName) ?? "";
}

function londonDateParts(date: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(parts.map(({ type, value }) => [type, Number(value)]));
}

function londonMidnight(year: number, month: number, day: number) {
  const utcMidnight = Date.UTC(year, month - 1, day);
  const local = londonDateParts(new Date(utcMidnight));
  const localAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
  return new Date(utcMidnight - (localAsUtc - utcMidnight));
}

async function hashVisitorId(visitorId: string, secret: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(visitorId)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function countSince(baseUrl: string, serviceKey: string, start: Date, end?: Date) {
  const url = new URL(`${baseUrl}/rest/v1/site_visitor_registry`);
  url.searchParams.set("select", "visitor_hash");
  url.searchParams.set("last_seen", `gte.${start.toISOString()}`);
  if (end) url.searchParams.set("and", `(last_seen.lt.${end.toISOString()})`);
  const headers = new Headers({ apikey: serviceKey, Prefer: "count=exact" });
  if (!serviceKey.startsWith("sb_secret_")) headers.set("Authorization", `Bearer ${serviceKey}`);
  const result = await fetch(url, { method: "HEAD", headers });
  if (!result.ok) throw new Error(`Count query failed (${result.status})`);
  const range = result.headers.get("content-range") ?? "";
  const count = Number(range.slice(range.lastIndexOf("/") + 1));
  if (!Number.isFinite(count)) throw new Error("Count query returned no total");
  return count;
}

async function removeExpiredVisitors(baseUrl: string, serviceKey: string, yearStart: Date) {
  const url = new URL(`${baseUrl}/rest/v1/site_visitor_registry`);
  url.searchParams.set("last_seen", `lt.${yearStart.toISOString()}`);
  const headers = new Headers({ apikey: serviceKey });
  if (!serviceKey.startsWith("sb_secret_")) headers.set("Authorization", `Bearer ${serviceKey}`);
  const result = await fetch(url, { method: "DELETE", headers });
  if (!result.ok) throw new Error(`Visitor cleanup failed (${result.status})`);
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("origin") ?? "";
  if (origin && !allowedOrigins.has(origin)) return response({ error: "Origin not allowed" }, 403);
  if (request.method === "OPTIONS") return response({ ok: true }, 200, origin);
  if (request.method !== "POST") return response({ error: "Method not allowed" }, 405, origin);

  const publishableKey = keyFromEnv("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
  const suppliedKey = request.headers.get("apikey") ?? "";
  if (!publishableKey || suppliedKey !== publishableKey) return response({ error: "Unauthorized" }, 401, origin);

  let visitorId = "";
  try {
    const body = await request.json();
    visitorId = typeof body?.visitorId === "string" ? body.visitorId : "";
  } catch { /* return a client error below */ }
  if (!/^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.test(visitorId)) {
    return response({ error: "Invalid visitor id" }, 400, origin);
  }

  const baseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = keyFromEnv("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");
  if (!baseUrl || !serviceKey) return response({ error: "Analytics storage is not configured" }, 503, origin);

  try {
    const now = new Date();
    const { year, month, day } = londonDateParts(now);
    const today = londonMidnight(year, month, day);
    const tomorrow = londonMidnight(year, month, day + 1);
    const monthStart = londonMidnight(year, month, 1);
    const yearStart = londonMidnight(year, 1, 1);
    const visitorHash = await hashVisitorId(visitorId, serviceKey);

    await removeExpiredVisitors(baseUrl, serviceKey, yearStart);
    const upsertUrl = new URL(`${baseUrl}/rest/v1/site_visitor_registry`);
    upsertUrl.searchParams.set("on_conflict", "visitor_hash");
    const headers = new Headers({
      apikey: serviceKey,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    });
    if (!serviceKey.startsWith("sb_secret_")) headers.set("Authorization", `Bearer ${serviceKey}`);
    const saved = await fetch(upsertUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ visitor_hash: visitorHash, last_seen: now.toISOString() }),
    });
    if (!saved.ok) throw new Error(`Visitor record failed (${saved.status})`);

    const [todayCount, monthCount, yearCount] = await Promise.all([
      countSince(baseUrl, serviceKey, today, tomorrow),
      countSince(baseUrl, serviceKey, monthStart),
      countSince(baseUrl, serviceKey, yearStart),
    ]);
    return response({ today: todayCount, month: monthCount, year: yearCount }, 200, origin);
  } catch (error) {
    console.error("Visitor stats request failed:", error instanceof Error ? error.message : "unknown error");
    return response({ error: "Visitor stats are temporarily unavailable" }, 503, origin);
  }
});
