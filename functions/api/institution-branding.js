export async function onRequestGet({ env }) {
  const headers = { 'Cache-Control': 'no-store' };
  const base = env.SUPABASE_URL?.replace(/\/$/, '');
  if (!base || !env.SUPABASE_ANON_KEY) {
    return Response.json({ error: 'Institution branding is not configured.' }, { status: 503, headers });
  }

  let response;
  try {
    const url = new URL(`${base}/rest/v1/institution_settings`);
    url.searchParams.set('id', 'eq.1');
    url.searchParams.set('select', 'name,logo_path,updated_at');
    response = await fetch(url, { headers: { apikey: env.SUPABASE_ANON_KEY } });
  } catch {
    return Response.json({ error: 'Unable to load institution branding.' }, { status: 502, headers });
  }
  if (!response.ok) {
    console.error('Institution branding read failed:', response.status);
    return Response.json({ error: 'Unable to load institution branding.' }, { status: 502, headers });
  }

  let rows;
  try { rows = await response.json(); } catch { return Response.json({ error: 'Invalid institution branding response.' }, { status: 502, headers }); }
  const settings = Array.isArray(rows) ? rows[0] : null;
  if (!settings) return Response.json({ name: 'مدرستي', logoUrl: null }, { headers });

  const logoUrl = settings.logo_path
    ? `${base}/storage/v1/object/public/institution-branding/${encodeURIComponent(settings.logo_path)}?v=${encodeURIComponent(settings.updated_at || '')}`
    : null;
  return Response.json({ name: settings.name, logoUrl }, { headers });
}
