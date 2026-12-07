import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname || new URL('.', import.meta.url).pathname);
const source = await readFile(resolve(root, 'functions/api/admin/branding.js'), 'utf8');
const branding = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const readSource = await readFile(resolve(root, 'functions/api/institution-branding.js'), 'utf8');
const publicBranding = await import(`data:text/javascript;base64,${Buffer.from(readSource).toString('base64')}`);
const env = {
  APP_ORIGIN: 'https://portal.example.test',
  APP_ORIGINS: 'https://preview.example.test',
  SUPABASE_URL: 'https://project-ref.supabase.co',
  SUPABASE_ANON_KEY: 'test-publishable-key',
  SUPABASE_SERVICE_ROLE_KEY: 'test-server-secret'
};

function request(body, origin = env.APP_ORIGIN, authorization = 'Bearer valid-user-session') {
  return new Request('https://portal.example.test/api/admin/branding', {
    method: 'PATCH',
    headers: { Origin: origin, Authorization: authorization },
    body
  });
}

async function withFetch(mock, action) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try { return await action(); } finally { globalThis.fetch = original; }
}
const readJson = async response => ({ status: response.status, body: await response.json() });

function principalFetch(calls, onAfterPrincipal = async () => Response.json({})) {
  return async (url, options = {}) => {
    const href = String(url);
    calls.push({ href, options });
    if (href.endsWith('/auth/v1/user')) return Response.json({ id: 'principal-1' });
    if (href.includes('/rest/v1/profiles?id=eq.')) return Response.json({ role: 'principal', status: 'active' });
    return onAfterPrincipal(href, options);
  };
}

test('public branding endpoint returns only institution name and public logo URL without caching', async () => {
  const calls = [];
  const mock = async (url, options) => {
    calls.push({ url: String(url), options });
    return Response.json([{ name: 'مدرسة النور', logo_path: 'logo', updated_at: '2026-12-01T00:00:00Z' }]);
  };
  const result = await withFetch(mock, async () => {
    const response = await publicBranding.onRequestGet({ env });
    return { status: response.status, headers: response.headers, body: await response.json() };
  });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('Cache-Control'), 'no-store');
  assert.equal(result.body.name, 'مدرسة النور');
  assert.equal(result.body.logoUrl, 'https://project-ref.supabase.co/storage/v1/object/public/institution-branding/logo?v=2026-12-01T00%3A00%3A00Z');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.headers.apikey, env.SUPABASE_ANON_KEY);
  assert.equal(JSON.stringify(result.body).includes(env.SUPABASE_SERVICE_ROLE_KEY), false);
});

test('public branding endpoint fails closed when Supabase settings are missing', async () => {
  const response = await publicBranding.onRequestGet({ env: {} });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

test('branding update rejects a foreign origin before contacting Supabase', async () => {
  let called = false;
  const body = new FormData();
  body.set('name', 'مدرسة النور');
  const result = await withFetch(async () => { called = true; }, async () => readJson(await branding.onRequestPatch({ request: request(body, 'https://attacker.invalid'), env })));
  assert.equal(result.status, 403);
  assert.equal(called, false);
});

test('branding update requires active principal before using the service key', async () => {
  const calls = [];
  const mock = async (url, options = {}) => {
    calls.push({ href: String(url), options });
    if (String(url).endsWith('/auth/v1/user')) return Response.json({ id: 'teacher-1' });
    return Response.json({ role: 'teacher', status: 'active' });
  };
  const form = new FormData();
  form.set('name', 'مدرسة النور');
  const result = await withFetch(mock, async () => readJson(await branding.onRequestPatch({ request: request(form), env })));
  assert.equal(result.status, 403);
  assert.equal(calls.length, 2);
  assert.equal(calls.some(call => call.options.headers?.Authorization === `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`), false);
});

test('branding update rejects oversized request body before parsing the form', async () => {
  const calls = [];
  const body = new FormData();
  body.set('name', 'مدرسة النور');
  body.set('logo', new Blob([new Uint8Array(1024 * 1024 + 32_769)], { type: 'image/png' }), 'logo.png');
  const mock = principalFetch(calls);
  const result = await withFetch(mock, async () => readJson(await branding.onRequestPatch({ request: request(body), env })));
  assert.equal(result.status, 413);
  assert.equal(calls.length, 2);
});

test('branding update rejects mismatched image content before storage upload', async () => {
  const calls = [];
  const form = new FormData();
  form.set('name', 'مدرسة النور');
  form.set('logo', new Blob(['not actually a PNG'], { type: 'image/png' }), 'logo.png');
  const mock = principalFetch(calls);
  const result = await withFetch(mock, async () => readJson(await branding.onRequestPatch({ request: request(form), env })));
  assert.equal(result.status, 400);
  assert.match(result.body.error, /التحقق من صيغة الصورة/);
  assert.equal(calls.length, 2);
});

test('active principal can save name and a valid logo using server credentials only', async () => {
  const calls = [];
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  const form = new FormData();
  form.set('name', 'مدرسة النور');
  form.set('logo', new Blob([png], { type: 'image/png' }), 'logo.png');
  const mock = principalFetch(calls, async (href, options) => {
    if (href.includes('/storage/v1/object/institution-branding/logo')) return Response.json({ Key: 'institution-branding/logo' });
    if (href.includes('/rest/v1/institution_settings?id=eq.1')) return new Response(null, { status: 204 });
    throw new Error(`Unexpected request: ${href}`);
  });
  const result = await withFetch(mock, async () => readJson(await branding.onRequestPatch({ request: request(form), env })));
  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.name, 'مدرسة النور');
  assert.equal(calls.length, 4);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer valid-user-session');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer valid-user-session');
  assert.equal(calls[2].options.headers.Authorization, `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`);
  assert.equal(calls[3].options.headers.Authorization, `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`);
  assert.equal(JSON.stringify(result.body).includes(env.SUPABASE_SERVICE_ROLE_KEY), false);
});
