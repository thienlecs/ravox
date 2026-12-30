// Serves /api/turn. Every other path is a plain file, see wrangler.jsonc.
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/api/turn') return new Response('Not found', { status: 404 });
    // shortcut: this only stops other websites, not scripts. Add a rate limit if TURN usage looks wrong.
    if (request.headers.get('Sec-Fetch-Site') !== 'same-origin') return new Response('Forbidden', { status: 403 });
    if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return new Response('TURN is not set up', { status: 503 });
    const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: 21600 })
    });
    if (!res.ok) return new Response('TURN unavailable', { status: 502 });
    return new Response(res.body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  }
};
