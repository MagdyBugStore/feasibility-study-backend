// Run: npm test
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');

process.env.ADMIN_TOKEN = 'admin-test-token';
const app = require('../src/app');
const Visit = require('../src/models/Visit');
const { classify, pagePath, parseLogLine, ingestLog } = require('../src/services/visits');

const CHROME = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
let mongod, server, base;

describe('visits', () => {
  before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri('visits_test'));
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    server.close();
    await mongoose.disconnect();
    await mongod.stop();
  });

  test('classifies people, AI bots, search engines and other bots', () => {
    assert.equal(classify(CHROME).kind, 'human');
    assert.equal(classify('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)').agent, 'GPTBot (OpenAI)');
    assert.equal(classify('Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)').kind, 'ai');
    assert.equal(classify('Mozilla/5.0 (compatible; PerplexityBot/1.0)').kind, 'ai');
    assert.equal(classify('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)').kind, 'search');
    assert.equal(classify('Mozilla/5.0 (compatible; bingbot/2.0)').kind, 'search');
    assert.equal(classify('curl/8.5.0').kind, 'bot');
    assert.equal(classify('').kind, 'bot');
  });

  test('only real pages count', () => {
    assert.equal(pagePath('/%D9%85%D9%86%D8%AA%D8%AC/%D8%AD%D9%84%D9%8A%D8%A8'), '/منتج/حليب');
    assert.equal(pagePath('/'), '/');
    assert.equal(pagePath('/llms.txt'), '/llms.txt');
    assert.equal(pagePath('/assets/index-abc.js'), null);
    assert.equal(pagePath('/img/x-500.webp'), null);
    assert.equal(pagePath('/api/products'), null);
  });

  test('parses an nginx combined log line', () => {
    const v = parseLogLine('1.2.3.4 - - [29/Nov/2026:07:52:30 +0200] "GET /llms.txt HTTP/2.0" 200 123 "-" "Mozilla/5.0 (compatible; ClaudeBot/1.0)"');
    assert.equal(v.kind, 'ai');
    assert.equal(v.ts.toISOString(), '2026-11-29T05:52:30.000Z');
    assert.equal(parseLogLine('1.2.3.4 - - [29/Nov/2026:07:52:30 +0000] "GET /x.js HTTP/2.0" 200 1 "-" "curl/8"'), null);
  });

  test('beacon stores people only, never the IP', async () => {
    const send = (ua, body) =>
      fetch(`${base}/api/visit`, { method: 'POST', headers: { 'content-type': 'text/plain', 'user-agent': ua }, body: JSON.stringify(body) });
    assert.equal((await send(CHROME, { path: '/منتج/حليب', ref: 'https://www.google.com/' })).status, 204);
    assert.equal((await send('Mozilla/5.0 (compatible; GPTBot/1.2)', { path: '/' })).status, 204);
    const all = await Visit.find().lean();
    assert.equal(all.length, 1);
    assert.deepEqual([all[0].kind, all[0].path, all[0].ref, all[0].src], ['human', '/منتج/حليب', 'google.com', 'beacon']);
    assert.equal(all[0].vid.length, 16);
    assert.doesNotMatch(JSON.stringify(all[0]), /127\.0\.0\.1/);
  });

  test('log ingest is incremental and keeps bots only', async () => {
    const f = path.join(os.tmpdir(), `feas-log-${process.pid}.log`);
    const line = (ip, p, ua) => `${ip} - - [29/Nov/2026:08:00:00 +0000] "GET ${p} HTTP/2.0" 200 10 "-" "${ua}"\n`;
    fs.writeFileSync(f, line('5.5.5.5', '/llms.txt', 'GPTBot/1.2') + line('6.6.6.6', '/', CHROME) + line('7.7.7.7', '/sitemap.xml', 'Googlebot/2.1'));
    assert.equal(await ingestLog(f), 2);
    assert.equal(await ingestLog(f), 0); // nothing new
    fs.appendFileSync(f, line('8.8.8.8', '/robots.txt', 'ClaudeBot/1.0'));
    assert.equal(await ingestLog(f), 1);
    fs.unlinkSync(f);
  });

  test('stats need the admin token and split by kind', async () => {
    assert.equal((await fetch(`${base}/api/stats/visits`)).status, 401);
    const r = await fetch(`${base}/api/stats/visits?days=3650`, { headers: { authorization: 'Bearer admin-test-token' } });
    const s = await r.json();
    assert.equal(s.days, 365);
    assert.equal(s.totals.human, 1);
    assert.equal(s.uniqueHumans, 1);
    assert.ok(s.agents.some((a) => a.agent === 'GPTBot (OpenAI)' && a.kind === 'ai'));
    assert.equal(s.referrers[0].host, 'google.com');
  });
});
