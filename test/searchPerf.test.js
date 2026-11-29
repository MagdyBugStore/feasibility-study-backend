// Run: npm test — Search Console / Bing with fetch stubbed (no network, no real keys).
const { test, describe, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-'));
process.env.SEARCH_CACHE_FILE = path.join(tmp, 'cache.json');
const { getSearchPerf, _test } = require('../src/services/searchPerf');

const realFetch = global.fetch;
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const PRE = 'https://feasibility.zad-shipping.com/';
const now = Date.now();

function stub(handlers) {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    for (const [match, fn] of handlers) if (String(url).includes(match)) return fn(String(url), opts);
    throw new Error(`unexpected ${url}`);
  };
  return calls;
}

describe('search performance', () => {
  beforeEach(() => {
    delete process.env.GSC_SA_KEY_FILE;
    delete process.env.BING_API_KEY;
    fs.rmSync(process.env.SEARCH_CACHE_FILE, { force: true });
    _test.reset();
  });
  after(() => {
    global.fetch = realFetch;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('without any key: both sources say not configured, no network', async () => {
    const calls = stub([]);
    const r = await getSearchPerf();
    assert.equal(r.google.configured, false);
    assert.equal(r.bing.configured, false);
    assert.equal(calls.length, 0);
  });

  test('google: signs a JWT, filters to the subdomain, inspects sitemap URLs, caches', async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const keyFile = path.join(tmp, 'sa.json');
    fs.writeFileSync(keyFile, JSON.stringify({ client_email: 'x@p.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
    process.env.GSC_SA_KEY_FILE = keyFile;
    const bodies = [];
    const calls = stub([
      ['oauth2.googleapis.com/token', (u, o) => {
        const [h, p, s] = new URLSearchParams(o.body.toString()).get('assertion').split('.');
        assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, 'base64url')));
        return json({ access_token: 'tok', expires_in: 3600 });
      }],
      ['searchAnalytics/query', (u, o) => {
        const b = JSON.parse(o.body);
        bodies.push(b);
        const d = b.dimensions[0];
        if (!d) return json({ rows: [{ clicks: 3, impressions: 120, ctr: 0.025, position: 8.44 }] });
        if (d === 'page') return json({ rows: [{ keys: [`${PRE}منتج/لبن`], clicks: 3, impressions: 100, ctr: 0.03, position: 7.2 }] });
        if (d === 'query') return json({ rows: [{ keys: ['تكلفة لتر اللبن'], clicks: 2, impressions: 50, ctr: 0.04, position: 5 }] });
        return json({ rows: [{ keys: ['2026-11-20'], clicks: 1, impressions: 10 }] });
      }],
      ['/sitemaps', () => json({ sitemap: [{ path: `${PRE}sitemap.xml`, lastSubmitted: '2026-11-29T00:00:00Z', isPending: true, errors: '0', warnings: '0', contents: [{ type: 'web', submitted: '27' }] }, { path: 'https://zad-shipping.com/other.xml' }] })],
      [`${PRE}sitemap.xml`, () => new Response(`<urlset><url><loc>${PRE}</loc></url><url><loc>${PRE}a</loc></url></urlset>`)],
      ['urlInspection', (u, o) => json({ inspectionResult: { indexStatusResult: { verdict: JSON.parse(o.body).inspectionUrl === PRE ? 'PASS' : 'NEUTRAL', coverageState: 'x' } } })],
    ]);
    const r = await getSearchPerf();
    const g = r.google;
    assert.equal(g.error, undefined, g.error);
    assert.deepEqual(g.totals, { clicks: 3, impressions: 120, ctr: 2.5, position: 8.4 });
    assert.equal(g.pages[0].ctr, 3);
    assert.equal(g.queries[0].query, 'تكلفة لتر اللبن');
    assert.equal(g.sitemaps.length, 1);
    assert.equal(g.sitemaps[0].submitted, 27);
    assert.equal(g.index.total, 2);
    assert.equal(g.index.indexed, 1);
    assert.equal(bodies[0].dimensionFilterGroups[0].filters[0].expression, '^https://feasibility\\.zad-shipping\\.com/');
    const n = calls.length;
    await getSearchPerf(); // cached
    assert.equal(calls.length, n);
  });

  test('google API error: shown, and does not leak the token', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const keyFile = path.join(tmp, 'sa2.json');
    fs.writeFileSync(keyFile, JSON.stringify({ client_email: 'x@p', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
    process.env.GSC_SA_KEY_FILE = keyFile;
    stub([
      ['oauth2', () => json({ access_token: 'SECRET-TOKEN', expires_in: 3600 })],
      ['googleapis.com/webmasters', () => json({ error: { message: 'User does not have sufficient permission' } }, 403)],
      ['sitemap.xml', () => new Response('')],
    ]);
    const r = await getSearchPerf();
    assert.match(r.google.error, /403/);
    assert.doesNotMatch(JSON.stringify(r), /SECRET-TOKEN/);
  });

  test('bing: last 28 days only, subdomain pages only, weighted position, key not in output', async () => {
    process.env.BING_API_KEY = 'BINGKEY123';
    const d = (daysAgo) => `/Date(${now - daysAgo * 86400000})/`;
    stub([
      ['GetQueryStats', () => json({ d: [
        { Query: 'سعر اللبن', Date: d(3), Clicks: 1, Impressions: 10, AvgImpressionPosition: 4 },
        { Query: 'سعر اللبن', Date: d(10), Clicks: 1, Impressions: 30, AvgImpressionPosition: 8 },
        { Query: 'قديم', Date: d(60), Clicks: 9, Impressions: 90, AvgImpressionPosition: 1 },
      ] })],
      ['GetPageStats', () => json({ d: [
        { Query: `${PRE}منتج/لبن`, Date: d(3), Clicks: 2, Impressions: 40, AvgImpressionPosition: 6 },
        { Query: 'https://zad-shipping.com/', Date: d(3), Clicks: 5, Impressions: 50, AvgImpressionPosition: 2 },
      ] })],
      ['GetCrawlStats', () => json({ d: [{ Date: d(1), InIndex: 26 }, { Date: d(8), InIndex: 3 }] })],
      ['GetFeeds', () => json({ d: [{ Url: `${PRE}sitemap.xml`, Status: 'Processing', UrlCount: 27, Submitted: d(0) }] })],
    ]);
    const r = await getSearchPerf();
    const b = r.bing;
    assert.equal(b.error, undefined, b.error);
    assert.deepEqual(b.queries, [{ query: 'سعر اللبن', clicks: 2, impressions: 40, ctr: 5, position: 7 }]);
    assert.equal(b.pages.length, 1);
    assert.deepEqual(b.totals, { clicks: 2, impressions: 40, ctr: 5, position: 6 });
    assert.equal(b.index.inIndex, 26);
    assert.equal(b.sitemaps[0].status, 'Processing');
    assert.doesNotMatch(JSON.stringify(r), /BINGKEY123/);
  });

  test('bing error message never contains the key', async () => {
    process.env.BING_API_KEY = 'BINGKEY123';
    stub([['ssl.bing.com', () => json({ Message: 'Invalid API key' }, 400)]]);
    const r = await getSearchPerf();
    assert.match(r.bing.error, /400/);
    assert.doesNotMatch(r.bing.error, /BINGKEY123/);
  });
});
