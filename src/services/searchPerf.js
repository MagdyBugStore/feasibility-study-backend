// Search performance from Google Search Console and Bing Webmaster Tools, for the dashboard's «أداء البحث» page.
// Credentials live only in the server env:
//   GSC_SA_KEY_FILE  path to a Google service-account JSON key (the account is added as a user on the property)
//   GSC_SITE         Search Console property (default sc-domain:zad-shipping.com)
//   BING_API_KEY     Bing Webmaster API key
//   BING_SITE        site as registered in Bing (default https://zad-shipping.com/)
//   SEARCH_SITE_PREFIX  only pages under this prefix are counted (default https://feasibility.zad-shipping.com/)
// Results are cached (memory + a file) for SEARCH_CACHE_HOURS (default 6): both APIs have quotas and the data is daily.
// Errors never include a key or a token: only the HTTP status and the API's own message.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DAYS = 28;
const env = (k, d) => process.env[k] || d;
const SITE_PREFIX = () => env('SEARCH_SITE_PREFIX', 'https://feasibility.zad-shipping.com/');
const CACHE_FILE = () => env('SEARCH_CACHE_FILE', path.join(__dirname, '..', '..', 'data', '.search-perf-cache.json'));
const TTL = () => Number(env('SEARCH_CACHE_HOURS', 6)) * 3600_000;
const INDEX_TTL = 24 * 3600_000; // URL inspection is 1 call per page: once a day is plenty.

const ymd = (d) => d.toISOString().slice(0, 10);
const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const ctr = (clicks, imp) => (imp ? round((clicks / imp) * 100, 2) : 0);

class ApiError extends Error {}

async function fetchJson(url, opts = {}, what) {
  let res;
  try {
    res = await fetch(url, { ...opts, signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    throw new ApiError(`${what}: الاتصال فشل (${e.name})`);
  }
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = (data && (data.error?.message || data.error_description || data.Message || data.message)) || res.statusText;
    const err = new ApiError(`${what}: ${res.status} ${String(msg).slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- Google ----------

function readServiceAccount() {
  const file = process.env.GSC_SA_KEY_FILE;
  if (!file) return null;
  let sa;
  try {
    sa = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new ApiError('ملف مفتاح جوجل (GSC_SA_KEY_FILE) مش موجود أو مش JSON سليم');
  }
  if (!sa.client_email || !sa.private_key) throw new ApiError('ملف مفتاح جوجل ناقص client_email أو private_key');
  return sa;
}

let gToken = null; // { token, exp }
async function googleToken(sa) {
  if (gToken && gToken.email === sa.client_email && gToken.exp > Date.now() + 60_000) return gToken.token;
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/webmasters.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  })}`;
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key).toString('base64url');
  const data = await fetchJson(
    'https://oauth2.googleapis.com/token',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }),
    },
    'جوجل (تسجيل الدخول)'
  );
  gToken = { token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000, email: sa.client_email };
  return gToken.token;
}

async function fetchGoogle(prevIndex) {
  const sa = readServiceAccount();
  if (!sa) return { configured: false };
  const site = env('GSC_SITE', 'sc-domain:zad-shipping.com');
  const token = await googleToken(sa);
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const base = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}`;
  const end = new Date(Date.now() - 86400000);
  const start = new Date(end.getTime() - (DAYS - 1) * 86400000);
  const prefix = SITE_PREFIX();
  const filter = [{ filters: [{ dimension: 'page', operator: 'includingRegex', expression: `^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` }] }];
  const query = (dimensions, rowLimit = 1000) =>
    fetchJson(
      `${base}/searchAnalytics/query`,
      {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ startDate: ymd(start), endDate: ymd(end), dimensions, dimensionFilterGroups: filter, rowLimit, dataState: 'all' }),
      },
      'جوجل (Search Analytics)'
    ).then((d) => d.rows || []);

  const [total, pages, queries, daily, sm] = await Promise.all([
    query([]),
    query(['page']),
    query(['query']),
    query(['date']),
    fetchJson(`${base}/sitemaps`, { headers: auth }, 'جوجل (Sitemaps)'),
  ]);
  const row = (r) => ({ clicks: r.clicks, impressions: r.impressions, ctr: round(r.ctr * 100, 2), position: round(r.position) });
  const t = total[0] || { clicks: 0, impressions: 0, ctr: 0, position: 0 };

  // Indexed pages: URL Inspection per sitemap URL, at most once a day (quota 2000/day per property).
  let index = prevIndex && prevIndex.checkedAt && Date.now() - Date.parse(prevIndex.checkedAt) < INDEX_TTL ? prevIndex : null;
  if (!index) index = await inspectSitemapUrls(auth, site).catch((e) => ({ error: e.message }));

  return {
    configured: true,
    range: { start: ymd(start), end: ymd(end) },
    totals: row(t),
    pages: pages.map((r) => ({ url: r.keys[0], ...row(r) })),
    queries: queries.map((r) => ({ query: r.keys[0], ...row(r) })),
    daily: daily.map((r) => ({ day: r.keys[0], clicks: r.clicks, impressions: r.impressions })),
    sitemaps: (sm.sitemap || [])
      .filter((s) => s.path.startsWith(prefix))
      .map((s) => ({
        path: s.path,
        lastSubmitted: s.lastSubmitted || null,
        lastDownloaded: s.lastDownloaded || null,
        isPending: !!s.isPending,
        errors: Number(s.errors || 0),
        warnings: Number(s.warnings || 0),
        submitted: (s.contents || []).reduce((n, c) => n + Number(c.submitted || 0), 0),
      })),
    index,
  };
}

async function sitemapUrls() {
  const xml = await fetch(`${SITE_PREFIX()}sitemap.xml`, { signal: AbortSignal.timeout(15_000) }).then((r) => r.text());
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim()).slice(0, 200);
}

async function inspectSitemapUrls(auth, site) {
  const urls = await sitemapUrls();
  const pages = [];
  for (const url of urls) {
    try {
      const d = await fetchJson(
        'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect',
        { method: 'POST', headers: auth, body: JSON.stringify({ inspectionUrl: url, siteUrl: site }) },
        'جوجل (URL Inspection)'
      );
      const r = d.inspectionResult?.indexStatusResult || {};
      pages.push({ url, indexed: r.verdict === 'PASS', coverage: r.coverageState || '', lastCrawl: r.lastCrawlTime || null });
    } catch (e) {
      if (e.status === 429) break; // quota: keep what we have
      pages.push({ url, indexed: false, coverage: e.message, lastCrawl: null });
    }
  }
  return { checkedAt: new Date().toISOString(), total: urls.length, indexed: pages.filter((p) => p.indexed).length, pages };
}

// ---------- Bing ----------

const bingDate = (s) => {
  const m = /\/Date\((-?\d+)/.exec(String(s));
  return m ? new Date(Number(m[1])) : null;
};

async function fetchBing() {
  const key = process.env.BING_API_KEY;
  if (!key) return { configured: false };
  const site = env('BING_SITE', 'https://zad-shipping.com/');
  const call = (method) =>
    fetchJson(
      `https://ssl.bing.com/webmaster/api.svc/json/${method}?siteUrl=${encodeURIComponent(site)}&apikey=${encodeURIComponent(key)}`,
      {},
      `بينج (${method})`
    ).then((d) => (d && d.d) || []);
  const [q, p, crawl, feeds] = await Promise.all([
    call('GetQueryStats'),
    call('GetPageStats'),
    call('GetCrawlStats').catch(() => []),
    call('GetFeeds').catch(() => []),
  ]);
  const since = Date.now() - DAYS * 86400000;
  const prefix = SITE_PREFIX();
  // Bing returns one row per key per week; sum the last 28 days, position weighted by impressions.
  const agg = (rows, keep) => {
    const m = new Map();
    for (const r of rows) {
      const d = bingDate(r.Date);
      if (!d || d.getTime() < since || !keep(r.Query)) continue;
      const a = m.get(r.Query) || { key: r.Query, clicks: 0, impressions: 0, posSum: 0 };
      a.clicks += r.Clicks || 0;
      a.impressions += r.Impressions || 0;
      if (r.AvgImpressionPosition > 0) a.posSum += r.AvgImpressionPosition * (r.Impressions || 0);
      m.set(r.Query, a);
    }
    return [...m.values()]
      .map((a) => ({ key: a.key, clicks: a.clicks, impressions: a.impressions, ctr: ctr(a.clicks, a.impressions), position: a.impressions ? round(a.posSum / a.impressions) : 0 }))
      .sort((x, y) => y.clicks - x.clicks || y.impressions - x.impressions);
  };
  const pages = agg(p, (u) => String(u).startsWith(prefix)).map(({ key, ...r }) => ({ url: key, ...r }));
  const queries = agg(q, () => true).map(({ key, ...r }) => ({ query: key, ...r }));
  const sum = (k) => pages.reduce((n, r) => n + r[k], 0);
  const imp = sum('impressions');
  const latestCrawl = crawl.map((c) => ({ ...c, _d: bingDate(c.Date) })).filter((c) => c._d).sort((a, b) => b._d - a._d)[0];
  return {
    configured: true,
    totals: { clicks: sum('clicks'), impressions: imp, ctr: ctr(sum('clicks'), imp), position: imp ? round(pages.reduce((n, r) => n + r.position * r.impressions, 0) / imp) : 0 },
    pages,
    queries, // Bing can't filter queries by page: these are for the whole registered site.
    sitemaps: feeds
      .filter((f) => String(f.Url).startsWith(prefix))
      .map((f) => ({ path: f.Url, status: f.Status || '', submitted: bingDate(f.Submitted)?.toISOString() || null, lastCrawled: bingDate(f.LastCrawled)?.toISOString() || null, urls: f.UrlCount ?? null })),
    // GetCrawlStats.InIndex counts the whole registered site (all subdomains Bing groups under it).
    index: latestCrawl ? { inIndex: latestCrawl.InIndex ?? null, date: latestCrawl._d.toISOString().slice(0, 10) } : null,
  };
}

// ---------- cache ----------

let cache = null;
let inflight = null;

function loadFileCache() {
  try {
    return JSON.parse(fs.readFileSync(CACHE_FILE(), 'utf8'));
  } catch {
    return null;
  }
}
function saveFileCache(c) {
  try {
    fs.writeFileSync(CACHE_FILE(), JSON.stringify(c), { mode: 0o600 });
  } catch {
    /* cache only */
  }
}

const settle = (p) => p.then((v) => v, (e) => ({ configured: true, error: e instanceof ApiError ? e.message : 'خطأ غير متوقع' }));
// Which credentials are set now (the cache is dropped when that changes, e.g. right after adding a key).
const configKey = () => `${!!process.env.GSC_SA_KEY_FILE}|${!!process.env.BING_API_KEY}`;

async function refresh() {
  const prev = cache || loadFileCache();
  const [google, bing] = await Promise.all([settle(fetchGoogle(prev?.google?.index)), settle(fetchBing())]);
  // On a failed refresh keep the last good numbers, and show the error next to them.
  const keep = (now, old) => (now.error && old && !old.error && old.configured ? { ...old, error: now.error, stale: true } : now);
  cache = { fetchedAt: new Date().toISOString(), config: configKey(), google: keep(google, prev?.google), bing: keep(bing, prev?.bing) };
  saveFileCache(cache);
  return cache;
}

async function getSearchPerf({ force = false } = {}) {
  if (!cache) cache = loadFileCache();
  const fresh = cache && cache.config === configKey() && Date.now() - Date.parse(cache.fetchedAt) < TTL();
  if (fresh && !force) return cache;
  if (!inflight) inflight = refresh().finally(() => (inflight = null));
  return inflight;
}

module.exports = { getSearchPerf, _test: { fetchBing, fetchGoogle, reset: () => { cache = null; gToken = null; } } };
