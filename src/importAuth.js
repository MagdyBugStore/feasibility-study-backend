const crypto = require('crypto');

// Tokens accepted on the import routes, as [{ name, token }]:
//   IMPORT_API_TOKENS="bilal:<tok>,agent1:<tok>"  (one named token per client)
//   IMPORT_API_TOKEN=<tok>                         (named "import")
//   ADMIN_TOKEN=<tok>                              (named "admin")
// Only the name is ever logged or stored, never the token value.
function loadTokens(env = process.env) {
  const list = [];
  for (const part of String(env.IMPORT_API_TOKENS || '').split(',')) {
    const i = part.indexOf(':');
    if (i <= 0) continue;
    const name = part.slice(0, i).trim();
    const token = part.slice(i + 1).trim();
    if (name && token) list.push({ name, token });
  }
  if (env.IMPORT_API_TOKEN) list.push({ name: 'import', token: env.IMPORT_API_TOKEN });
  if (env.ADMIN_TOKEN) list.push({ name: 'admin', token: env.ADMIN_TOKEN });
  return list;
}

const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();

// Constant-time match: every configured token is compared, with no early exit.
function matchToken(given, tokens) {
  if (!given) return null;
  const g = digest(given);
  let found = null;
  for (const t of tokens) {
    if (crypto.timingSafeEqual(g, digest(t.token)) && !found) found = t.name;
  }
  return found;
}

function requireImportToken(req, res, next) {
  const tokens = loadTokens();
  if (!tokens.length) return res.status(500).json({ message: 'لا يوجد توكن استيراد مضبوط على السيرفر' });
  const auth = req.headers.authorization || '';
  const given = req.headers['x-api-token'] || (auth.startsWith('Bearer ') ? auth.slice(7) : '');
  const name = matchToken(given, tokens);
  if (!name) return res.status(401).json({ message: 'توكن الاستيراد غير صحيح' });
  req.tokenName = name;
  next();
}

// The import is public: no token = a visitor submission (req.isPublic), reviewed later by the owner.
// A token that is sent but wrong is still rejected, so a typo never silently becomes a public submission.
function optionalImportToken(req, res, next) {
  const auth = req.headers.authorization || '';
  const given = req.headers['x-api-token'] || (auth.startsWith('Bearer ') ? auth.slice(7) : '');
  if (!given) {
    req.tokenName = 'public';
    req.isPublic = true;
    return next();
  }
  return requireImportToken(req, res, next);
}

// Small in-memory fixed-window limiter (per client IP), enough for a single pm2 process.
function rateLimit({ windowMs = 60_000, max = 60 } = {}) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip;
    let h = hits.get(key);
    if (!h || now - h.start >= windowMs) {
      h = { start: now, n: 0 };
      hits.set(key, h);
      if (hits.size > 10_000) for (const [k, v] of hits) if (now - v.start >= windowMs) hits.delete(k);
    }
    h.n += 1;
    if (h.n > max) {
      res.set('Retry-After', String(Math.ceil((h.start + windowMs - now) / 1000)));
      return res.status(429).json({ message: 'طلبات كثيرة، حاول بعد قليل' });
    }
    next();
  };
}

module.exports = { loadTokens, matchToken, requireImportToken, optionalImportToken, rateLimit };
