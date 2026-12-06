const originAllowed = (origin, env) => new Set([env.APP_ORIGIN, ...(env.APP_ORIGINS || '').split(',').map(value => value.trim())].filter(Boolean)).has(origin);

const headersFor = origin => {
  const headers = {
    'Access-Control-Allow-Methods': 'PATCH, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    Vary: 'Origin',
    'Cache-Control': 'no-store'
  };
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
};

function json(body, status, origin) {
  return Response.json(body, { status, headers: headersFor(origin) });
}

export async function onRequestOptions({ request, env }) {
  const origin = request.headers.get('Origin') || '';
  if (!originAllowed(origin, env)) return new Response(null, { status: 403 });
  return new Response(null, { status: 204, headers: headersFor(origin) });
}

export async function onRequestPatch({ request, env }) {
  const origin = request.headers.get('Origin') || '';
  if (!env.APP_ORIGIN || (origin && !originAllowed(origin, env))) return json({ error: 'Origin not allowed.' }, 403, '');
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'Admin actions are not configured.' }, 503, origin);
  const authorization = request.headers.get('Authorization') || '';
  if (!/^Bearer\s+\S+$/i.test(authorization)) return json({ error: 'Authentication required.' }, 401, origin);

  let body;
  try {
    const raw = await request.text();
    if (raw.length > 4096) return json({ error: 'Request too large.' }, 413, origin);
    body = JSON.parse(raw);
  } catch { return json({ error: 'Invalid JSON.' }, 400, origin); }
  const id = body?.id;
  const status = body?.status;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) || !['active', 'pending', 'suspended'].includes(status)) {
    return json({ error: 'بيانات الحساب أو الحالة غير صالحة.' }, 400, origin);
  }

  const base = env.SUPABASE_URL.replace(/\/$/, '');
  const clientHeaders = { apikey: env.SUPABASE_ANON_KEY, Authorization: authorization };
  let principalResponse;
  try { principalResponse = await fetch(`${base}/auth/v1/user`, { headers: clientHeaders }); }
  catch { return json({ error: 'تعذر التحقق من الجلسة.' }, 503, origin); }
  if (!principalResponse.ok) return json({ error: 'جلسة غير صالحة أو منتهية.' }, 401, origin);
  let principal;
  try { principal = await principalResponse.json(); } catch { return json({ error: 'جلسة غير صالحة.' }, 401, origin); }
  if (!principal?.id) return json({ error: 'جلسة غير صالحة.' }, 401, origin);

  let profileResponse;
  try {
    profileResponse = await fetch(`${base}/rest/v1/profiles?id=eq.${encodeURIComponent(principal.id)}&select=role,status`, {
      headers: { ...clientHeaders, Accept: 'application/vnd.pgrst.object+json' }
    });
  } catch { return json({ error: 'تعذر التحقق من صلاحية المدير.' }, 503, origin); }
  if (!profileResponse.ok) return json({ error: 'تعذر التحقق من صلاحية المدير.' }, 403, origin);
  let profile;
  try { profile = await profileResponse.json(); } catch { return json({ error: 'تعذر التحقق من صلاحية المدير.' }, 403, origin); }
  if (profile?.role !== 'principal' || profile?.status !== 'active') return json({ error: 'هذه العملية متاحة للمدير النشط فقط.' }, 403, origin);

  const result = await fetch(`${base}/rest/v1/profiles?id=eq.${encodeURIComponent(id)}&role=eq.teacher`, {
    method: 'PATCH',
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: JSON.stringify({ status, updated_at: new Date().toISOString() })
  });
  if (result.status === 204) return json({ success: true }, 200, origin);
  if (!result.ok) {
    console.error('Profile status update failed:', result.status);
    return json({ error: 'تعذر تحديث حالة الحساب.' }, 502, origin);
  }
  return json({ success: true }, 200, origin);
}
