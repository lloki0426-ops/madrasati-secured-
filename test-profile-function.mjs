import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname || new URL('.', import.meta.url).pathname);
const source = await readFile(resolve(root, 'functions/api/profile.js'), 'utf8');
const profileModule = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const env = {
  APP_ORIGIN: 'https://portal.example.test',
  SUPABASE_URL: 'https://project-ref.supabase.co',
  SUPABASE_ANON_KEY: 'test-public-key',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key'
};

function request(body, { url = 'https://portal.example.test/api/profile', origin = 'https://portal.example.test', authorization = 'Bearer signed-user-session' } = {}) {
  return new Request(url, {
    method: 'PATCH',
    headers: { Origin: origin, Authorization: authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

async function withFetch(mock, action) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try { return await action(); } finally { globalThis.fetch = original; }
}
const json = async response => ({ status: response.status, body: await response.json(), headers: response.headers });

test('profile update rejects foreign and missing origins before contacting Supabase', async () => {
  for (const options of [{ origin: 'https://attacker.invalid' }, { origin: '' }]) {
    let called = false;
    const result = await withFetch(async () => { called = true; }, async () => json(await profileModule.onRequestPatch({ request: request({ name: 'مدير المؤسسة' }, options), env })));
    assert.equal(result.status, 403);
    assert.equal(called, false);
  }
});

test('profile update requires an authenticated session', async () => {
  let called = false;
  const result = await withFetch(async () => { called = true; }, async () => json(await profileModule.onRequestPatch({ request: request({ name: 'مدير المؤسسة' }, { authorization: '' }), env })));
  assert.equal(result.status, 401);
  assert.equal(called, false);
});

test('profile update modifies only the current user allowed fields', async () => {
  const calls = [];
  const mock = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/auth/v1/user')) return Response.json({ id: 'principal-id' });
    if (String(url).includes('/rest/v1/profiles?id=eq.principal-id')) {
      return Response.json([{
        id: 'principal-id', name: 'مدير المؤسسة', email: 'principal@example.test', phone: '0600000000',
        subject: 'رياضيات', grade_level: 'الثانوي', role: 'principal', status: 'active'
      }]);
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const result = await withFetch(mock, async () => json(await profileModule.onRequestPatch({
    request: request({
      id: 'someone-else', role: 'teacher', status: 'suspended', email: 'attacker@example.test',
      name: 'مدير المؤسسة', phone: '0600000000', subject: 'رياضيات', grade_level: 'الثانوي'
    }), env
  })));
  assert.equal(result.status, 200);
  assert.equal(result.body.profile.role, 'principal');
  assert.equal(result.body.profile.status, 'active');
  assert.equal(calls.length, 2);
  assert.ok(calls[1].url.endsWith('/rest/v1/profiles?id=eq.principal-id'));
  assert.equal(calls[0].options.headers.Authorization, 'Bearer signed-user-session');
  assert.equal(calls[1].options.headers.Authorization, `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`);
  const updated = JSON.parse(calls[1].options.body);
  assert.deepEqual(Object.keys(updated).sort(), ['grade_level', 'name', 'phone', 'subject', 'updated_at']);
  assert.equal(updated.role, undefined);
  assert.equal(updated.status, undefined);
  assert.equal(updated.email, undefined);
  assert.equal(JSON.stringify(result.body).includes(env.SUPABASE_SERVICE_ROLE_KEY), false);
});

test('profile update rejects invalid names without changing the database', async () => {
  let called = false;
  const result = await withFetch(async () => { called = true; }, async () => json(await profileModule.onRequestPatch({ request: request({ name: 'x' }), env })));
  assert.equal(result.status, 400);
  assert.equal(called, false);
});
