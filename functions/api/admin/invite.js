const corsHeaders = origin => {
  const headers = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    Vary: 'Origin',
    'Cache-Control': 'no-store'
  };
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
};

function json(body, status, origin) {
  return Response.json(body, { status, headers: corsHeaders(origin) });
}

function originAllowed(origin, env) {
  const allowed = new Set([env.APP_ORIGIN, ...(env.APP_ORIGINS || '').split(',').map(value => value.trim())].filter(Boolean));
  return allowed.has(origin);
}

function isEmail(value) {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export async function onRequestOptions({ request, env }) {
  const origin = request.headers.get('Origin') || '';
  if (!originAllowed(origin, env)) return new Response(null, { status: 403 });
  return new Response(null, { status: 204, headers: corsHeaders(origin) });
}

export async function onRequestPost({ request, env }) {
  const origin = request.headers.get('Origin') || '';
  if (!env.APP_ORIGIN || (origin && !originAllowed(origin, env))) return json({ error: 'Origin not allowed.' }, 403, '');
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: 'Admin invitations are not configured.' }, 503, origin);
  }

  const authorization = request.headers.get('Authorization') || '';
  if (!/^Bearer\s+\S+$/i.test(authorization)) return json({ error: 'Authentication required.' }, 401, origin);

  let input;
  try {
    const raw = await request.text();
    if (raw.length > 8192) return json({ error: 'Request too large.' }, 413, origin);
    input = JSON.parse(raw);
  } catch {
    return json({ error: 'Invalid JSON.' }, 400, origin);
  }

  const { email, name, phone, subject, grade_level } = input || {};
  if (!isEmail(email) || typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 120 || (phone != null && (typeof phone !== 'string' || phone.length > 32)) || (subject != null && (typeof subject !== 'string' || subject.length > 100)) || (grade_level != null && (typeof grade_level !== 'string' || grade_level.length > 100))) {
    return json({ error: 'الاسم والبريد الإلكتروني صالحان ومطلوبان.' }, 400, origin);
  }

  const baseUrl = env.SUPABASE_URL.replace(/\/$/, '');
  const headers = {
    apikey: env.SUPABASE_ANON_KEY,
    Authorization: authorization,
    'Content-Type': 'application/json'
  };

  let userResponse;
  try {
    userResponse = await fetch(`${baseUrl}/auth/v1/user`, { headers });
  } catch {
    return json({ error: 'تعذر التحقق من جلسة المستخدم.' }, 503, origin);
  }
  if (!userResponse.ok) return json({ error: 'جلسة غير صالحة أو منتهية.' }, 401, origin);

  let user;
  try { user = await userResponse.json(); } catch { return json({ error: 'تعذر التحقق من الجلسة.' }, 401, origin); }
  if (!user?.id) return json({ error: 'جلسة غير صالحة.' }, 401, origin);

  let profileResponse;
  try {
    profileResponse = await fetch(`${baseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=id,role,status`, {
      headers: { ...headers, Accept: 'application/vnd.pgrst.object+json' }
    });
  } catch {
    return json({ error: 'تعذر التحقق من صلاحية المدير.' }, 503, origin);
  }
  if (!profileResponse.ok) return json({ error: 'تعذر التحقق من صلاحية المدير.' }, 403, origin);
  let profile;
  try { profile = await profileResponse.json(); } catch { return json({ error: 'تعذر التحقق من صلاحية المدير.' }, 403, origin); }
  if (profile?.role !== 'principal' || profile?.status !== 'active') return json({ error: 'هذه العملية متاحة للمدير النشط فقط.' }, 403, origin);

  let inviteResponse;
  try {
    const inviteUrl = new URL(`${baseUrl}/auth/v1/invite`);
    inviteUrl.searchParams.set('redirect_to', `${env.APP_ORIGIN.replace(/\/$/, '')}/`);
    inviteResponse = await fetch(inviteUrl, {
      method: 'POST',
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        email: email.trim().toLowerCase(),
        data: {
          name: name.trim(),
          phone: typeof phone === 'string' ? phone.trim() : null,
          subject: typeof subject === 'string' ? subject.trim() : 'عام',
          grade_level: typeof grade_level === 'string' ? grade_level.trim() : 'الكل'
        }
      })
    });
  } catch {
    return json({ error: 'تعذر إرسال الدعوة. حاول لاحقًا.' }, 502, origin);
  }

  if (!inviteResponse.ok) {
    let error = 'تعذر إرسال الدعوة.';
    try {
      const result = await inviteResponse.json();
      if (inviteResponse.status === 429) error = 'طلبات كثيرة. حاول لاحقًا.';
      else if (inviteResponse.status === 422) error = 'البريد موجود مسبقًا أو تعذر إرسال دعوة إليه.';
      else console.error('Supabase invitation failed:', result?.code || result?.error_code || inviteResponse.status);
    } catch { /* Keep provider details private. */ }
    return json({ error }, inviteResponse.status === 429 ? 429 : inviteResponse.status >= 500 ? 502 : 400, origin);
  }

  return json({ success: true, message: 'تم إرسال الدعوة. سيصبح الحساب معلّقًا حتى تفعيله من الإدارة.' }, 201, origin);
}
