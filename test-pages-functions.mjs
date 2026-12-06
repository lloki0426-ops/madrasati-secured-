import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname || new URL('.', import.meta.url).pathname);
async function loadFunction(relativePath) {
  const source = await readFile(resolve(root, relativePath), 'utf8');
  return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}

const configModule = await loadFunction('functions/api/config.js');
const inviteModule = await loadFunction('functions/api/admin/invite.js');
const profileModule = await loadFunction('functions/api/admin/profile.js');
const teachersModule = await loadFunction('functions/api/admin/teachers.js');
const env = {
  APP_ORIGIN: 'https://portal.example.test',
  APP_ORIGINS: 'https://portal.example.test,https://preview.example.test',
  SUPABASE_URL: 'https://project-ref.supabase.co',
  SUPABASE_ANON_KEY: 'test-anon-key-not-secret',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret-for-test-only'
};
const request = (path, { method = 'POST', origin = env.APP_ORIGIN, authorization = 'Bearer user-session', body = {} } = {}) => new Request(`https://portal.example.test${path}`, {
  method,
  headers: { Origin: origin, Authorization: authorization, 'Content-Type': 'application/json' },
  body: method === 'GET' || method === 'OPTIONS' ? undefined : JSON.stringify(body)
});

async function withFetch(mock, action) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try { return await action(); } finally { globalThis.fetch = original; }
}

const asJson = async response => ({ status: response.status, body: await response.json(), headers: response.headers });

test('Pages config returns public publishable settings only and disables caching', async () => {
  const { status, body, headers } = await asJson(await configModule.onRequestGet({ env }));
  assert.equal(status, 200);
  assert.equal(body.supabaseUrl, env.SUPABASE_URL);
  assert.equal(body.supabaseAnonKey, env.SUPABASE_ANON_KEY);
  assert.equal(JSON.stringify(body).includes(env.SUPABASE_SERVICE_ROLE_KEY), false);
  assert.equal(headers.get('cache-control'), 'no-store');
});

test('Pages config fails closed if public Supabase settings are missing or secret', async () => {
  const missing = await asJson(await configModule.onRequestGet({ env: {} }));
  assert.equal(missing.status, 503);
  const secret = await asJson(await configModule.onRequestGet({ env: { SUPABASE_URL: env.SUPABASE_URL, SUPABASE_ANON_KEY: 'sb_secret_accidentally-configured' } }));
  assert.equal(secret.status, 503);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const serviceJwt = `header.${encode({ role: 'service_role' })}.signature`;
  const decodedSecret = await asJson(await configModule.onRequestGet({ env: { SUPABASE_URL: env.SUPABASE_URL, SUPABASE_ANON_KEY: serviceJwt } }));
  assert.equal(decodedSecret.status, 503);
});

test('admin invite rejects foreign origins before contacting Supabase', async () => {
  let called = false;
  const result = await withFetch(async () => { called = true; }, async () => asJson(await inviteModule.onRequestPost({ request: request('/api/admin/invite', { origin: 'https://attacker.invalid' }), env })));
  assert.equal(result.status, 403);
  assert.equal(result.headers.get('access-control-allow-origin'), null);
  assert.equal(called, false);
});

test('admin invite allows only an explicitly configured preview origin', async () => {
  let called = false;
  const result = await withFetch(async () => { called = true; }, async () => asJson(await inviteModule.onRequestPost({ request: request('/api/admin/invite', { origin: 'https://preview.example.test', authorization: '' }), env })));
  assert.equal(result.status, 401);
  assert.equal(called, false);
  assert.equal(result.headers.get('access-control-allow-origin'), 'https://preview.example.test');
});

test('admin invite rejects missing bearer session', async () => {
  let called = false;
  const result = await withFetch(async () => { called = true; }, async () => asJson(await inviteModule.onRequestPost({ request: request('/api/admin/invite', { authorization: '' }), env })));
  assert.equal(result.status, 401);
  assert.equal(called, false);
});

test('admin invite rejects inactive or non-principal profile without using service role', async () => {
  const calls = [];
  const mock = async (url, options = {}) => {
    calls.push({ url: String(url), authorization: options.headers?.Authorization });
    if (String(url).endsWith('/auth/v1/user')) return Response.json({ id: 'user-1' });
    return Response.json({ role: 'teacher', status: 'active' });
  };
  const result = await withFetch(mock, async () => asJson(await inviteModule.onRequestPost({ request: request('/api/admin/invite', { body: { email: 'teacher@example.test', name: 'Teacher Name' } }), env })));
  assert.equal(result.status, 403);
  assert.equal(calls.length, 2);
  assert.equal(calls.some(call => call.authorization?.includes(env.SUPABASE_SERVICE_ROLE_KEY)), false);
});

test('admin invite calls Supabase admin API only after verified active principal', async () => {
  const calls = [];
  const mock = async (url, options = {}) => {
    const href = String(url);
    calls.push({ href, options });
    if (href.endsWith('/auth/v1/user')) return Response.json({ id: 'principal-1' });
    if (href.includes('/rest/v1/profiles?')) return Response.json({ role: 'principal', status: 'active' });
    if (href.includes('/auth/v1/invite?')) return Response.json({ id: 'invited-1' }, { status: 200 });
    throw new Error(`Unexpected request: ${href}`);
  };
  const result = await withFetch(mock, async () => asJson(await inviteModule.onRequestPost({ request: request('/api/admin/invite', { body: { email: 'new@example.test', name: 'New Teacher', subject: 'رياضيات' } }), env })));
  assert.equal(result.status, 201);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer user-session');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer user-session');
  assert.equal(calls[2].options.headers.Authorization, `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`);
  const inviteBody = JSON.parse(calls[2].options.body);
  assert.equal(inviteBody.data.role, undefined);
  assert.equal(inviteBody.data.status, undefined);
  assert.equal(inviteBody.data.name, 'New Teacher');
  assert.equal(JSON.stringify(result.body).includes(env.SUPABASE_SERVICE_ROLE_KEY), false);
});

test('teacher listing requires active principal and returns only approved fields', async () => {
  const calls = [];
  const mock = async (url, options = {}) => {
    const href = String(url);
    calls.push({ href, authorization: options.headers?.Authorization });
    if (href.endsWith('/auth/v1/user')) return Response.json({ id: 'principal-1' });
    if (href.includes('/rest/v1/profiles?id=eq.')) return Response.json({ role: 'principal', status: 'active' });
    return Response.json([{ id: 'teacher-1', name: 'Teacher', email: 'teacher@example.test', role: 'teacher', status: 'pending' }]);
  };
  const result = await withFetch(mock, async () => asJson(await teachersModule.onRequestGet({ request: request('/api/admin/teachers', { method: 'GET' }), env })));
  assert.equal(result.status, 200);
  assert.equal(result.body.teachers[0].role, 'teacher');
  assert.equal(calls.length, 3);
  assert.equal(calls[0].authorization, 'Bearer user-session');
  assert.equal(calls[1].authorization, 'Bearer user-session');
  assert.equal(calls[2].authorization, `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`);
  assert.equal(JSON.stringify(result.body).includes(env.SUPABASE_SERVICE_ROLE_KEY), false);
});

test('admin profile update rejects malformed UUID and never contacts provider', async () => {
  let called = false;
  const result = await withFetch(async () => { called = true; }, async () => asJson(await profileModule.onRequestPatch({ request: request('/api/admin/profile', { method: 'PATCH', body: { id: 'not-an-id', status: 'active' } }), env })));
  assert.equal(result.status, 400);
  assert.equal(called, false);
});

test('admin profile update requires active principal before using service role', async () => {
  const calls = [];
  const mock = async (url, options = {}) => {
    calls.push({ url: String(url), authorization: options.headers?.Authorization });
    if (String(url).endsWith('/auth/v1/user')) return Response.json({ id: 'user-1' });
    return Response.json({ role: 'principal', status: 'suspended' });
  };
  const result = await withFetch(mock, async () => asJson(await profileModule.onRequestPatch({ request: request('/api/admin/profile', { method: 'PATCH', body: { id: '01234567-89ab-4cde-8fab-0123456789ab', status: 'active' } }), env })));
  assert.equal(result.status, 403);
  assert.equal(calls.length, 2);
  assert.equal(calls.some(call => call.authorization?.includes(env.SUPABASE_SERVICE_ROLE_KEY)), false);
});
