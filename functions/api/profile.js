const originAllowed = (request, origin, env) => {
  let requestOrigin = '';
  try { requestOrigin = new URL(request.url).origin; } catch { /* A malformed request URL is not allowed. */ }
  return Boolean(origin && (origin === requestOrigin || new Set([env.APP_ORIGIN, ...(env.APP_ORIGINS || '').split(',').map(value => value.trim())].filter(Boolean)).has(origin)));
};

function json(body, status, origin) {
  const headers = { 'Cache-Control': 'no-store', Vary: 'Origin' };
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  return Response.json(body, { status, headers });
}

export async function onRequestOptions({ request, env }) {
  const origin = request.headers.get('Origin') || '';
  if (!originAllowed(request, origin, env)) return new Response(null, { status: 403 });
  return new Response(null, { status: 204, headers: {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'PATCH, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Cache-Control': 'no-store',
    Vary: 'Origin'
  } });
}

export async function onRequestPatch({ request, env }) {
  const origin = request.headers.get('Origin') || '';
  if (!originAllowed(request, origin, env)) return json({ error: 'أصل الطلب غير مسموح.' }, 403, '');
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: 'إعدادات خدمة الملف الشخصي غير مكتملة.' }, 503, origin);
  }

  const authorization = request.headers.get('Authorization') || '';
  if (!/^Bearer\s+\S+$/i.test(authorization)) return json({ error: 'سجّل الدخول لتعديل ملفك الشخصي.' }, 401, origin);

  let body;
  try {
    const raw = await request.text();
    if (raw.length > 4096) return json({ error: 'حجم الطلب أكبر من المسموح.' }, 413, origin);
    body = JSON.parse(raw);
  } catch { return json({ error: 'بيانات النموذج غير صالحة.' }, 400, origin); }

  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const phoneText = typeof body?.phone === 'string' ? body.phone.trim() : '';
  const subjectText = typeof body?.subject === 'string' ? body.subject.trim() : '';
  const gradeText = typeof body?.grade_level === 'string' ? body.grade_level.trim() : '';
  if (name.length < 2 || name.length > 120) return json({ error: 'الاسم مطلوب ويجب ألا يتجاوز 120 محرفًا.' }, 400, origin);
  if (phoneText.length > 32) return json({ error: 'رقم الهاتف يجب ألا يتجاوز 32 محرفًا.' }, 400, origin);
  if (subjectText.length > 100 || gradeText.length > 100) return json({ error: 'المادة أو المستوى أطول من المسموح.' }, 400, origin);

  const base = env.SUPABASE_URL.replace(/\/$/, '');
  const userHeaders = { apikey: env.SUPABASE_ANON_KEY, Authorization: authorization };
  let userResponse;
  try { userResponse = await fetch(`${base}/auth/v1/user`, { headers: userHeaders }); }
  catch { return json({ error: 'تعذر التحقق من الجلسة.' }, 503, origin); }
  if (!userResponse.ok) return json({ error: 'الجلسة غير صالحة أو منتهية.' }, 401, origin);
  let authUser;
  try { authUser = await userResponse.json(); } catch { return json({ error: 'تعذر التحقق من الحساب.' }, 401, origin); }
  if (!authUser?.id) return json({ error: 'تعذر التحقق من الحساب.' }, 401, origin);

  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  let updateResponse;
  try {
    updateResponse = await fetch(`${base}/rest/v1/profiles?id=eq.${encodeURIComponent(authUser.id)}`, {
      method: 'PATCH',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        name,
        ...(phoneText ? { phone: phoneText } : {}),
        subject: subjectText || 'عام',
        grade_level: gradeText || 'الكل',
        updated_at: new Date().toISOString()
      })
    });
  } catch { return json({ error: 'تعذر حفظ الملف الشخصي. تحقق من الاتصال وحاول مجددًا.' }, 502, origin); }

  if (!updateResponse.ok) {
    let providerError = '';
    try { providerError = (await updateResponse.json()).code || ''; } catch { /* Do not expose provider details. */ }
    console.error('Self profile update failed:', updateResponse.status, providerError);
    if (providerError === '23505') return json({ error: 'رقم الهاتف مستخدم في حساب آخر.' }, 409, origin);
    return json({ error: 'تعذر حفظ الملف الشخصي. راجع صلاحيات جدول profiles وترحيل قاعدة البيانات.' }, 502, origin);
  }

  let rows;
  try { rows = await updateResponse.json(); } catch { return json({ error: 'لم تُرجع قاعدة البيانات الملف المحدّث.' }, 502, origin); }
  const updated = Array.isArray(rows) ? rows[0] : null;
  if (!updated) return json({ error: 'لم يُعثر على ملف الحساب لتحديثه.' }, 404, origin);
  return json({
    success: true,
    profile: {
      id: updated.id,
      name: updated.name,
      phone: updated.phone,
      subject: updated.subject,
      grade_level: updated.grade_level,
      role: updated.role,
      status: updated.status
    }
  }, 200, origin);
}
