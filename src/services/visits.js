// Visit tracking: classify a User-Agent, record beacons from real browsers, and read bot hits from
// the site's nginx access log (bots don't run JavaScript, so they never send the beacon).
const fs = require('fs');
const crypto = require('crypto');
const mongoose = require('mongoose');
const Visit = require('../models/Visit');

// [pattern, name, kind]. First match wins; order matters (specific before generic).
const BOTS = [
  [/GPTBot/i, 'GPTBot (OpenAI)', 'ai'],
  [/OAI-SearchBot/i, 'OAI-SearchBot (ChatGPT بحث)', 'ai'],
  [/ChatGPT-User/i, 'ChatGPT-User', 'ai'],
  [/ClaudeBot/i, 'ClaudeBot (Anthropic)', 'ai'],
  [/Claude-SearchBot/i, 'Claude-SearchBot', 'ai'],
  [/Claude-User/i, 'Claude-User', 'ai'],
  [/anthropic-ai/i, 'anthropic-ai', 'ai'],
  [/PerplexityBot/i, 'PerplexityBot', 'ai'],
  [/Perplexity-User/i, 'Perplexity-User', 'ai'],
  [/Google-Extended|Google-CloudVertexBot|GoogleOther/i, 'Google AI', 'ai'],
  [/Applebot-Extended/i, 'Applebot-Extended', 'ai'],
  [/meta-externalagent|meta-externalfetcher|FacebookBot/i, 'Meta AI', 'ai'],
  [/Bytespider/i, 'Bytespider (ByteDance)', 'ai'],
  [/CCBot/i, 'CCBot (Common Crawl)', 'ai'],
  [/Amazonbot/i, 'Amazonbot', 'ai'],
  [/cohere-ai|cohere-training/i, 'Cohere', 'ai'],
  [/DuckAssistBot/i, 'DuckAssistBot', 'ai'],
  [/MistralAI-User/i, 'MistralAI-User', 'ai'],
  [/YouBot/i, 'YouBot', 'ai'],
  [/Googlebot|Google-InspectionTool|Storebot-Google|AdsBot-Google/i, 'Googlebot', 'search'],
  [/bingbot|BingPreview|msnbot/i, 'Bingbot', 'search'],
  [/YandexBot|YandexImages/i, 'YandexBot', 'search'],
  [/DuckDuckBot/i, 'DuckDuckBot', 'search'],
  [/Baiduspider/i, 'Baiduspider', 'search'],
  [/Applebot/i, 'Applebot', 'search'],
  [/Yeti\//i, 'Naver', 'search'],
  [/SeznamBot/i, 'SeznamBot', 'search'],
  [/facebookexternalhit|Twitterbot|LinkedInBot|Slackbot|TelegramBot|WhatsApp|Discordbot/i, 'معاينة روابط (سوشيال)', 'bot'],
  [/AhrefsBot|SemrushBot|MJ12bot|DotBot|PetalBot|DataForSeoBot|serpstatbot|BLEXBot/i, 'بوت SEO', 'bot'],
  [/Lighthouse|Chrome-Lighthouse|PageSpeed/i, 'Lighthouse', 'bot'],
  [/HeadlessChrome|PhantomJS|Puppeteer|Playwright/i, 'متصفح آلي', 'bot'],
  [/curl|wget|python-requests|python-urllib|Go-http-client|node-fetch|axios|okhttp|Java\/|libwww|httpx|aiohttp/i, 'سكريبت', 'bot'],
  [/bot|crawler|spider|crawl|slurp|fetcher|scrap/i, 'بوت تاني', 'bot'],
];

function classify(ua) {
  const s = String(ua || '');
  if (!s || s === '-') return { kind: 'bot', agent: 'من غير User-Agent' };
  for (const [re, agent, kind] of BOTS) if (re.test(s)) return { kind, agent };
  const browser = /Edg\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /SamsungBrowser/.test(s) ? 'Samsung'
    : /Firefox\//.test(s) ? 'Firefox' : /Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : 'متصفح تاني';
  const device = /Mobi|Android|iPhone|iPad/.test(s) ? 'موبايل' : 'كمبيوتر';
  return { kind: 'human', agent: `${browser} · ${device}` };
}

const SALT = process.env.VISIT_SALT || process.env.ADMIN_TOKEN || 'visits';
const dayOf = (d) => d.toISOString().slice(0, 10);
// Daily, salted, truncated hash: counts unique visitors per day without keeping any IP.
const visitorId = (ip, ua, day) => crypto.createHash('sha256').update(`${SALT}|${day}|${ip}|${ua}`).digest('hex').slice(0, 16);
const refHost = (r) => {
  try {
    const h = new URL(r).hostname.replace(/^www\./, '');
    return h && h !== 'feasibility.zad-shipping.com' ? h : undefined;
  } catch {
    return undefined;
  }
};

// Pages worth counting (not assets, images or API calls).
function pagePath(raw) {
  let p;
  try {
    p = decodeURIComponent(String(raw || '').split('?')[0].split('#')[0]);
  } catch {
    return null;
  }
  if (p.length > 300) return null;
  if (p === '/' || p === '/index.html') return '/';
  if (/^\/منتج\/[^/]+$/.test(p)) return p.replace(/\.html$/, '');
  if (/^\/products\/[0-9a-f]{24}(\.html)?\/?$/.test(p)) return p;
  if (['/llms.txt', '/llms-full.txt', '/sitemap.xml', '/robots.txt'].includes(p)) return p;
  return null;
}

async function recordBeacon({ path, ref, ua, ip }) {
  const { kind, agent } = classify(ua);
  if (kind !== 'human') return false; // bots are counted from the log
  const p = pagePath(path);
  if (!p) return false;
  const now = new Date();
  const day = dayOf(now);
  await Visit.create({ ts: now, day, path: p, kind, agent, vid: visitorId(ip, ua, day), ref: refHost(ref), src: 'beacon' });
  return true;
}

// ---------- nginx log ----------
// combined: ip - user [29/Nov/2026:07:52:30 +0000] "GET /path HTTP/2.0" 200 123 "ref" "ua"
const LINE = /^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+)[^"]*" (\d{3}) \S+ "([^"]*)" "([^"]*)"/;
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
function parseTime(t) {
  const m = /^(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{4})$/.exec(t);
  if (!m) return null;
  const off = (Number(m[7].slice(0, 3)) * 60 + Math.sign(Number(m[7].slice(0, 3)) || 1) * Number(m[7].slice(3))) * 60000;
  return new Date(Date.UTC(+m[3], MONTHS[m[2]], +m[1], +m[4], +m[5], +m[6]) - off);
}

function parseLogLine(line) {
  const m = LINE.exec(line);
  if (!m) return null;
  const [, ip, time, method, url, status, ref, ua] = m;
  if (method !== 'GET' && method !== 'HEAD') return null;
  const st = Number(status);
  if (st >= 400) return null;
  const path = pagePath(url);
  if (!path) return null;
  const ts = parseTime(time);
  if (!ts) return null;
  const { kind, agent } = classify(ua);
  return { ip, ts, path, kind, agent, ua, ref };
}

const LOG_FILE = process.env.VISITS_LOG || '/var/log/nginx/feasibility.access.log';
const Meta = () => mongoose.connection.db.collection('meta');

// Reads the log from where it stopped last time; only bot hits are stored (humans come from the beacon).
async function ingestLog(file = LOG_FILE) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return 0;
  }
  const meta = (await Meta().findOne({ _id: 'visits-log' })) || {};
  let pos = meta.ino === st.ino && meta.pos <= st.size ? meta.pos : 0; // rotated or truncated: start over
  if (pos === st.size) return 0;
  const end = Math.min(st.size, pos + 20 * 1024 * 1024);
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(end - pos);
  fs.readSync(fd, buf, 0, buf.length, pos);
  fs.closeSync(fd);
  const text = buf.toString('utf8');
  const lastNl = text.lastIndexOf('\n');
  if (lastNl < 0) return 0;
  const docs = [];
  for (const line of text.slice(0, lastNl).split('\n')) {
    const v = parseLogLine(line);
    if (!v || v.kind === 'human') continue;
    const day = dayOf(v.ts);
    docs.push({ ts: v.ts, day, path: v.path, kind: v.kind, agent: v.agent, vid: visitorId(v.ip, v.ua, day), ref: refHost(v.ref), src: 'log' });
  }
  if (docs.length) await Visit.insertMany(docs, { ordered: false });
  pos += Buffer.byteLength(text.slice(0, lastNl + 1), 'utf8');
  await Meta().updateOne({ _id: 'visits-log' }, { $set: { ino: st.ino, pos } }, { upsert: true });
  return docs.length;
}

let timer = null;
function startLogIngest(everyMs = 60000) {
  if (timer || process.env.NODE_ENV === 'test') return;
  const tick = () => ingestLog().catch((e) => console.error('[visits] log ingest:', e.message));
  timer = setInterval(tick, everyMs);
  timer.unref?.();
  setTimeout(tick, 5000).unref?.();
}

// ---------- stats ----------
async function visitStats(days = 30) {
  const since = new Date(Date.now() - days * 86400000);
  const sinceDay = dayOf(since);
  const match = { $match: { day: { $gte: sinceDay } } };
  const [byDay, totals, unique, pages, agents, refs] = await Promise.all([
    Visit.aggregate([match, { $group: { _id: { day: '$day', kind: '$kind' }, n: { $sum: 1 } } }]),
    Visit.aggregate([match, { $group: { _id: '$kind', n: { $sum: 1 } } }]),
    Visit.aggregate([match, { $match: { kind: 'human' } }, { $group: { _id: '$vid' } }, { $count: 'n' }]),
    Visit.aggregate([match, { $group: { _id: { path: '$path', kind: '$kind' }, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 200 }]),
    Visit.aggregate([match, { $match: { kind: { $ne: 'human' } } }, { $group: { _id: { agent: '$agent', kind: '$kind' }, n: { $sum: 1 }, last: { $max: '$ts' } } }, { $sort: { n: -1 } }, { $limit: 30 }]),
    Visit.aggregate([match, { $match: { kind: 'human', ref: { $exists: true, $ne: null } } }, { $group: { _id: '$ref', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 15 }]),
  ]);
  const kinds = ['human', 'ai', 'search', 'bot'];
  const series = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = dayOf(new Date(Date.now() - i * 86400000));
    const row = { day: d };
    for (const k of kinds) row[k] = byDay.find((x) => x._id.day === d && x._id.kind === k)?.n || 0;
    series.push(row);
  }
  const pageMap = new Map();
  for (const p of pages) {
    const r = pageMap.get(p._id.path) || { path: p._id.path, human: 0, ai: 0, search: 0, bot: 0, total: 0 };
    r[p._id.kind] += p.n;
    r.total += p.n;
    pageMap.set(p._id.path, r);
  }
  return {
    days,
    totals: Object.fromEntries(kinds.map((k) => [k, totals.find((t) => t._id === k)?.n || 0])),
    uniqueHumans: unique[0]?.n || 0,
    series,
    pages: [...pageMap.values()].sort((a, b) => b.total - a.total).slice(0, 25),
    agents: agents.map((a) => ({ agent: a._id.agent, kind: a._id.kind, n: a.n, last: a.last })),
    referrers: refs.map((r) => ({ host: r._id, n: r.n })),
  };
}

module.exports = { classify, pagePath, parseLogLine, recordBeacon, ingestLog, startLogIngest, visitStats };
