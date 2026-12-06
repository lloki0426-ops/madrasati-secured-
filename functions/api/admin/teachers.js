const originAllowed = (origin, env) => new Set([env.APP_ORIGIN, ...(env.APP_ORIGINS || '').split(',').map(value => value.trim())].filter(Boolean)).has(origin);

const cors = origin => {
  const headers = {
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    Vary: 'Origin',
    'Cache-Control': 'no-store'
  };
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
};

function json(body, status, origin) { return Response.json(body, { status, headers: cors(origin) }); }

export async function onRequestOptions({ request, env }) {
  const origin = request.headers.get('Origin') || '';
  if (!originAllowed(origin, env)) return new Response(null, { status: 403 });
  return new Response(null, { status: 204, headers: cors(origin) });
}

export async function onRequestGet({ request, env }) {
  const origin = request.headers.get('Origin') || '';
  if (!env.APP_ORIGIN || (origin && !originAllowed(origin, env))) return json({ error: 'Origin not allowed.' }, 403, '');
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'Admin actions are not configured.' }, 503, origin);
  const authorization = request.headers.get('Authorization') || '';
  if (!/^Bearer\s+\S+$/i.test(authorization)) return json({ error: 'Authentication required.' }, 401, origin);

  const base = env.SUPABASE_URL.replace(/\/$/, '');
  const userHeaders = { apikey: env.SUPABASE_ANON_KEY, Authorization: authorization };
  let userResponse;
  try { userResponse = await fetch(`${base}/auth/v1/user`, { headers: userHeaders }); }
  catch { return json({ error: 'تعذر التحقق من الجلسة.' }, 503, origin); }
  if (!userResponse.ok) return json({ error: 'جلسة غير صالحة أو منتهية.' }, 401, origin);
  let user;
  try { user = await userResponse.json(); } catch { return json({ error: 'جلسة غير صالحة.' }, 401, origin); }
  if (!user?.id) return json({ error: 'جلسة غير صالحة.' }, 401, origin);

  let roleResponse;
  try {
    roleResponse = await fetch(`${base}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role,status`, {
      headers: { ...userHeaders, Accept: 'application/vnd.pgrst.object+json' }
    });
  } catch { return json({ error: 'تعذر التحقق من الصلاحية.' }, 503, origin); }
  if (!roleResponse.ok) return json({ error: 'تعذر التحقق من الصلاحية.' }, 403, origin);
  let profile;
  try { profile = await roleResponse.json(); } catch { return json({ error: 'تعذر التحقق من الصلاحية.' }, 403, origin); }
  if (profile?.role !== 'principal' || profile?.status !== 'active') return json({ error: 'هذه البيانات متاحة للمدير النشط فقط.' }, 403, origin);

  let response;
  try {
    response = await fetch(`${base}/rest/v1/profiles?role=eq.teacher&select=id,name,email,phone,subject,grade_level,status,created_at&order=created_at.desc&limit=200`, {
      headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` }
    });
  } catch { return json({ error: 'تعذر تحميل الحسابات.' }, 502, origin); }
  if (!response.ok) {
    console.error('Teacher listing failed:', response.status);
    return json({ error: 'تعذر تحميل الحسابات.' }, 502, origin);
  }
  let teachers;
  try { teachers = await response.json(); } catch { return json({ error: 'تعذر تحميل الحسابات.' }, 502, origin); }
  if (!Array.isArray(teachers)) return json({ error: 'تعذر تحميل الحسابات.' }, 502, origin);
  return json({ teachers }, 200, origin);
}
