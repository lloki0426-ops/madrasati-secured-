export async function onRequestGet({ env }) {
  const url = env.SUPABASE_URL;
  const anonKey = env.SUPABASE_ANON_KEY;
  if (!url || !anonKey || anonKey.startsWith('sb_secret_')) {
    return Response.json({ error: 'Supabase settings are not configured for this Pages environment.' }, {
      status: 503,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
  const jwtParts = anonKey.split('.');
  if (jwtParts.length === 3) {
    try {
      const payload = JSON.parse(atob(jwtParts[1].replace(/-/g, '+').replace(/_/g, '/')));
      if (payload.role === 'service_role') {
        return Response.json({ error: 'A server-only key was configured as the public client key.' }, {
          status: 503,
          headers: { 'Cache-Control': 'no-store' }
        });
      }
    } catch {
      return Response.json({ error: 'Supabase public key is invalid.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
  }

  return Response.json({ supabaseUrl: url.replace(/\/$/, ''), supabaseAnonKey: anonKey }, {
    headers: { 'Cache-Control': 'no-store' }
  });
}
