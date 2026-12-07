const MAX_LOGO_BYTES = 1024 * 1024;
const originAllowed = (request, origin, env) => {
  let requestOrigin = '';
  try { requestOrigin = new URL(request.url).origin; } catch { /* Malformed request URL cannot establish a trusted origin. */ }
  return Boolean(origin && (origin === requestOrigin || new Set([env.APP_ORIGIN, ...(env.APP_ORIGINS || '').split(',').map(value => value.trim())].filter(Boolean)).has(origin)));
};

const corsHeaders = origin => {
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
  return Response.json(body, { status, headers: corsHeaders(origin) });
}

async function verifyPrincipal(request, env, origin) {
  if (!originAllowed(request, origin, env)) {
    return { response: json({ error: 'Origin not allowed.' }, 403, '') };
  }
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return { response: json({ error: 'Admin actions are not configured.' }, 503, origin) };
  }
  const authorization = request.headers.get('Authorization') || '';
  if (!/^Bearer\s+\S+$/i.test(authorization)) {
    return { response: json({ error: 'Authentication required.' }, 401, origin) };
  }

  const base = env.SUPABASE_URL.replace(/\/$/, '');
  const userHeaders = { apikey: env.SUPABASE_ANON_KEY, Authorization: authorization };
  let userResponse;
  try { userResponse = await fetch(`${base}/auth/v1/user`, { headers: userHeaders }); }
  catch { return { response: json({ error: 'تعذر التحقق من الجلسة.' }, 503, origin) }; }
  if (!userResponse.ok) return { response: json({ error: 'جلسة غير صالحة أو منتهية.' }, 401, origin) };

  let user;
  try { user = await userResponse.json(); } catch { return { response: json({ error: 'جلسة غير صالحة.' }, 401, origin) }; }
  if (!user?.id) return { response: json({ error: 'جلسة غير صالحة.' }, 401, origin) };

  let profileResponse;
  try {
    profileResponse = await fetch(`${base}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role,status`, {
      headers: { ...userHeaders, Accept: 'application/vnd.pgrst.object+json' }
    });
  } catch { return { response: json({ error: 'تعذر التحقق من صلاحية المدير.' }, 503, origin) }; }
  if (!profileResponse.ok) return { response: json({ error: 'تعذر التحقق من صلاحية المدير.' }, 403, origin) };

  let profile;
  try { profile = await profileResponse.json(); } catch { return { response: json({ error: 'تعذر التحقق من صلاحية المدير.' }, 403, origin) }; }
  if (profile?.role !== 'principal' || profile?.status !== 'active') {
    return { response: json({ error: 'هذه العملية متاحة للمدير النشط فقط.' }, 403, origin) };
  }
  return { base };
}

async function readBoundedBody(request, maxBytes) {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    try { await reader.cancel(); } catch { /* Stream is already closed. */ }
    return null;
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return body;
}

function validImageSignature(bytes, type) {
  if (type === 'image/png') return bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
  if (type === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (type === 'image/webp') return bytes.length >= 12
    && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF'
    && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';
  return false;
}

export async function onRequestOptions({ request, env }) {
  const origin = request.headers.get('Origin') || '';
  if (!originAllowed(request, origin, env)) return new Response(null, { status: 403 });
  return new Response(null, { status: 204, headers: corsHeaders(origin) });
}

export async function onRequestPatch({ request, env }) {
  const origin = request.headers.get('Origin') || '';
  const verified = await verifyPrincipal(request, env, origin);
  if (verified.response) return verified.response;

  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > MAX_LOGO_BYTES + 32_768) return json({ error: 'حجم الطلب أكبر من المسموح.' }, 413, origin);

  const boundedBody = await readBoundedBody(request, MAX_LOGO_BYTES + 32_768);
  if (!boundedBody) return json({ error: 'حجم الطلب أكبر من المسموح.' }, 413, origin);
  let form;
  try {
    const headers = new Headers(request.headers);
    headers.delete('content-length');
    form = await new Request(request.url, { method: 'POST', headers, body: boundedBody }).formData();
  } catch { return json({ error: 'بيانات النموذج غير صالحة.' }, 400, origin); }

  const name = typeof form.get('name') === 'string' ? form.get('name').trim() : '';
  if (name.length < 2 || name.length > 160) {
    return json({ error: 'اسم المؤسسة مطلوب، ويجب ألا يتجاوز 160 محرفًا.' }, 400, origin);
  }

  const candidate = form.get('logo');
  const logo = typeof File !== 'undefined' && candidate instanceof File && candidate.size > 0 ? candidate : null;
  if (logo) {
    if (logo.size > MAX_LOGO_BYTES || !['image/png', 'image/jpeg', 'image/webp'].includes(logo.type)) {
      return json({ error: 'الشعار يجب أن يكون PNG أو JPEG أو WebP وألا يتجاوز 1MB.' }, 400, origin);
    }
    const signature = new Uint8Array(await logo.slice(0, 12).arrayBuffer());
    if (!validImageSignature(signature, logo.type)) {
      return json({ error: 'تعذر التحقق من صيغة الصورة. SVG والملفات غير الصورية غير مسموحة.' }, 400, origin);
    }
  }

  const base = verified.base;
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const serviceHeaders = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
  if (logo) {
    let uploadResponse;
    try {
      uploadResponse = await fetch(`${base}/storage/v1/object/institution-branding/logo`, {
        method: 'POST',
        headers: { ...serviceHeaders, 'Content-Type': logo.type, 'x-upsert': 'true' },
        body: await logo.arrayBuffer()
      });
    } catch { return json({ error: 'تعذر رفع الشعار.' }, 502, origin); }
    if (!uploadResponse.ok) {
      console.error('Institution logo upload failed:', uploadResponse.status);
      return json({ error: 'تعذر رفع الشعار. تحقق من إعداد bucket المؤسسة.' }, 502, origin);
    }
  }

  const update = { name, updated_at: new Date().toISOString() };
  if (logo) update.logo_path = 'logo';
  let updateResponse;
  try {
    updateResponse = await fetch(`${base}/rest/v1/institution_settings?id=eq.1`, {
      method: 'PATCH',
      headers: { ...serviceHeaders, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify(update)
    });
  } catch { return json({ error: 'تعذر حفظ إعدادات المؤسسة.' }, 502, origin); }
  if (!updateResponse.ok) {
    console.error('Institution settings update failed:', updateResponse.status);
    return json({ error: 'تعذر حفظ إعدادات المؤسسة. تحقق من تطبيق ترحيل إعدادات الهوية.' }, 502, origin);
  }
  return json({ success: true, name, logoPath: logo ? 'logo' : undefined }, 200, origin);
}
