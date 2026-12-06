// Isolated security/integration tests. Uses a temporary SQLite database and never touches a user DB.
const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'madrasati-test-'));
process.env.DB_PATH = path.join(tempDir, 'test.db');
process.env.APP_SEED_DEMO = 'false';
process.env.ALLOWED_ORIGINS = 'http://localhost:4000';

const db = require('./db.js');
const { server } = require('./server.js');
const handler = server.listeners('request')[0];
db.users.create({ name: 'Test Principal', email: 'principal@test.invalid', phone: '0600000001', password: 'Test-Principal-Password-2026', role: 'principal', status: 'active' });
db.users.create({ name: 'Test Teacher', email: 'teacher@test.invalid', phone: '0600000002', password: 'Test-Teacher-Password-2026', role: 'teacher', status: 'active' });

function simulateRequest({ method = 'GET', url = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
    req.socket = { remoteAddress: '127.0.0.1' };
    req.resume = () => {};

    const res = new EventEmitter();
    res.statusCode = 200;
    res.headersSent = false;
    res._headers = {};
    res.body = '';
    res.writeHead = function(statusCode, responseHeaders = {}) {
      res.statusCode = statusCode;
      res.headersSent = true;
      Object.assign(res._headers, responseHeaders);
      return res;
    };
    res.write = chunk => { res.body += chunk ? chunk.toString() : ''; };
    res.end = chunk => {
      if (chunk) res.body += chunk.toString();
      let json = null;
      try { json = JSON.parse(res.body); } catch {}
      resolve({ statusCode: res.statusCode, headers: res._headers, body: res.body, json });
    };
    res.destroy = reject;

    handler(req, res);
    if (body !== null) req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
    req.emit('end');
  });
}

async function login(identifier, password) {
  return simulateRequest({ method: 'POST', url: '/api/auth/login', body: { identifier, password } });
}

after(() => {
  try { db.db.close(); } finally { fs.rmSync(tempDir, { recursive: true, force: true }); }
});

test('password hashing uses versioned high-cost hashes and rejects plaintext legacy values', () => {
  const hash = db.hashPassword('A-strong-test-password-2026');
  assert.match(hash, /^pbkdf2\$sha512\$210000\$/);
  assert.equal(db.verifyPassword('A-strong-test-password-2026', hash), true);
  assert.equal(db.verifyPassword('wrong-password', hash), false);
  assert.equal(db.verifyPassword('plaintext', 'plaintext'), false);
});

test('login succeeds in isolated fixtures and never returns password fields', async () => {
  const response = await login('principal@test.invalid', 'Test-Principal-Password-2026');
  assert.equal(response.statusCode, 200);
  assert.equal(response.json.success, true);
  assert.ok(response.json.token);
  assert.equal(Object.hasOwn(response.json.user, 'password'), false);
});

test('pending users cannot log in', async () => {
  db.users.create({ name: 'Pending Teacher', email: 'pending@test.invalid', phone: '0600000003', password: 'Test-Pending-Password-2026', role: 'teacher', status: 'pending' });
  const response = await login('pending@test.invalid', 'Test-Pending-Password-2026');
  assert.equal(response.statusCode, 403);
  assert.equal(response.json.success, false);
});

test('static file handler rejects traversal paths', async () => {
  const response = await simulateRequest({ method: 'GET', url: '/..%2f..%2fpackage.json' });
  assert.ok([400, 404].includes(response.statusCode));
});

test('unauthenticated clients cannot reset passwords or retrieve documents', async () => {
  const reset = await simulateRequest({ method: 'POST', url: '/api/auth/request-reset', body: { identifier: 'admin@madrasati.edu' } });
  assert.equal(reset.statusCode, 503);
  assert.equal(Object.hasOwn(reset.json, 'resetCode'), false);

  const download = await simulateRequest({ method: 'GET', url: '/api/documents/1/download' });
  assert.equal(download.statusCode, 401);
});

test('principal cannot suspend their own account', async () => {
  const signedIn = await login('principal@test.invalid', 'Test-Principal-Password-2026');
  const response = await simulateRequest({
    method: 'PUT',
    url: '/api/admin/teachers/1',
    headers: { Authorization: `Bearer ${signedIn.json.token}` },
    body: { status: 'suspended' }
  });
  assert.equal(response.statusCode, 400);
});

test('principal API cannot promote a teacher by submitting a role field', async () => {
  const signedIn = await login('principal@test.invalid', 'Test-Principal-Password-2026');
  const response = await simulateRequest({
    method: 'PUT',
    url: '/api/admin/teachers/2',
    headers: { Authorization: `Bearer ${signedIn.json.token}` },
    body: { role: 'principal' }
  });
  assert.equal(response.statusCode, 400);
});

test('document uploads reject unsafe paths and malformed payloads', async () => {
  const signedIn = await login('teacher@test.invalid', 'Test-Teacher-Password-2026');
  const response = await simulateRequest({
    method: 'POST',
    url: '/api/documents',
    headers: { Authorization: `Bearer ${signedIn.json.token}` },
    body: { title: 'bad file', category: 'جذاذات ودروس', fileName: '../../evil.pdf', fileData: 'not-a-data-url', fileType: 'application/pdf' }
  });
  assert.equal(response.statusCode, 400);
});

test('teachers cannot access admin endpoints or publish official notices', async () => {
  const signedIn = await login('teacher@test.invalid', 'Test-Teacher-Password-2026');
  assert.equal(signedIn.statusCode, 200);
  const authorization = { Authorization: `Bearer ${signedIn.json.token}` };

  const adminList = await simulateRequest({ method: 'GET', url: '/api/admin/teachers', headers: authorization });
  assert.equal(adminList.statusCode, 403);

  const official = await simulateRequest({ method: 'POST', url: '/api/messages', headers: authorization, body: { title: 'Test', content: 'Test', type: 'official', is_pinned: true } });
  assert.equal(official.statusCode, 403);
});

test('link creation rejects unsafe javascript URLs', async () => {
  const signedIn = await login('teacher@test.invalid', 'Test-Teacher-Password-2026');
  assert.equal(signedIn.statusCode, 200);
  const response = await simulateRequest({ method: 'POST', url: '/api/links', headers: { Authorization: `Bearer ${signedIn.json.token}` }, body: { title: 'Unsafe', url: 'javascript:alert(1)' } });
  assert.equal(response.statusCode, 400);
});
