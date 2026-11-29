// Run: npm test
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');

process.env.ADMIN_TOKEN = 'a-very-long-admin-token-for-tests';
process.env.DASHBOARD_PASSWORD = 'Pass@123';
process.env.LOGIN_RATE_LIMIT = '5';
const app = require('../src/app');

let mongod, server, base;
const login = (password) =>
  fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
const check = (token) => fetch(`${base}/api/auth/check`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });

describe('dashboard login', () => {
  before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri('auth_test'));
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    server.close();
    await mongoose.disconnect();
    await mongod.stop();
  });

  test('password gives a session; the password itself is not a bearer; ADMIN_TOKEN still works', async () => {
    assert.equal((await login('wrong')).status, 401);
    const r = await login('Pass＠123'); // full-width @ is accepted too (NFKC)
    assert.equal(r.status, 200);
    const { token, expiresAt } = await r.json();
    assert.match(token, /^s1\.\d{13}\.[0-9a-f]{64}$/);
    assert.ok(new Date(expiresAt) > new Date());
    assert.equal((await check(token)).status, 200);
    assert.equal((await check('Pass@123')).status, 401);
    assert.equal((await check(token.slice(0, -1) + (token.endsWith('0') ? '1' : '0'))).status, 401); // tampered
    assert.equal((await check('a-very-long-admin-token-for-tests')).status, 200);
  });

  test('login is rate limited', async () => {
    let last;
    for (let i = 0; i < 6; i += 1) last = await login('wrong');
    assert.equal(last.status, 429);
  });
});
