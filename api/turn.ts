/**
 * Vercel function: hands out TURN credentials so players behind strict networks can still connect.
 * Set ONE provider in Vercel → Project → Settings → Environment Variables (server-side, never sent to the browser):
 *
 *   Metered / Open Relay (free sign-up, no card):
 *     METERED_APP      your app name, the "xxx" in https://xxx.metered.live
 *     METERED_API_KEY  the TURN API key from the Metered dashboard
 *
 *   Cloudflare Realtime TURN (paid per GB):
 *     CF_TURN_KEY_ID     the TURN key id
 *     CF_TURN_API_TOKEN  that key's secret
 */
const TTL = 6 * 60 * 60;

type Ice = { urls: string | string[]; username?: string; credential?: string };

export async function GET(): Promise<Response> {
  try {
    const app = process.env.METERED_APP, key = process.env.METERED_API_KEY;
    if (app && key) {
      const host = app.replace(/^https?:\/\//, "").replace(/\.metered\.live.*$/, "");
      const r = await fetch(`https://${encodeURIComponent(host)}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(key)}`);
      if (!r.ok) return json({ iceServers: [], error: `metered ${r.status}` });
      const list = (await r.json()) as Ice[];
      return json({ iceServers: Array.isArray(list) ? list : [], ttl: TTL });
    }

    const id = process.env.CF_TURN_KEY_ID, token = process.env.CF_TURN_API_TOKEN;
    if (id && token) {
      const base = `https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials`;
      const init = { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ ttl: TTL }) };
      let r = await fetch(`${base}/generate-ice-servers`, init);
      if (r.status === 404) r = await fetch(`${base}/generate`, init); // older endpoint returns a single object
      if (!r.ok) return json({ iceServers: [], error: `cloudflare ${r.status}` });
      const data = (await r.json()) as { iceServers?: Ice | Ice[] };
      const list = Array.isArray(data.iceServers) ? data.iceServers : data.iceServers ? [data.iceServers] : [];
      return json({ iceServers: list, ttl: TTL });
    }

    return json({ iceServers: [] }); // no provider configured: direct connections only
  } catch {
    return json({ iceServers: [], error: "unreachable" });
  }
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
