// Admin access: the strong ADMIN_TOKEN (API, scripts), or a dashboard session from POST /api/auth/login.
// The dashboard password (DASHBOARD_PASSWORD) is separate from ADMIN_TOKEN and is never used as a bearer
// itself: logging in returns a signed session token (HMAC with ADMIN_TOKEN, 30 days).
const crypto = require('crypto');

const SESSION_DAYS = 30;
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));
const hmac = (s) => crypto.createHmac('sha256', String(process.env.ADMIN_TOKEN)).update(s).digest('hex');

function issueSession() {
  const exp = Date.now() + SESSION_DAYS * 86400000;
  return { token: `s1.${exp}.${hmac(`s1.${exp}`)}`, expiresAt: new Date(exp).toISOString() };
}

function validSession(tok) {
  const m = /^s1\.(\d{13})\.([0-9a-f]{64})$/.exec(String(tok || ''));
  if (!m || Number(m[1]) < Date.now()) return false;
  return same(m[2], hmac(`s1.${m[1]}`));
}

function isAdmin(req) {
  const token = process.env.ADMIN_TOKEN;
  if (!token) return false;
  const auth = req.headers.authorization || '';
  const given = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  return Boolean(given) && (same(given, token) || validSession(given));
}

// NFKC: «＠» typed as the full-width form matches «@».
const norm = (s) => String(s || '').normalize('NFKC');
function checkDashboardPassword(given) {
  const pw = process.env.DASHBOARD_PASSWORD;
  // Until DASHBOARD_PASSWORD is set, the old behaviour stays: the admin token is the password.
  const expected = pw ? norm(pw) : process.env.ADMIN_TOKEN;
  if (!expected || !given) return false;
  return same(norm(given), expected);
}

// Write routes (GET is public).
function requireAdmin(req, res, next) {
  if (req.method === 'GET') return next();
  if (!process.env.ADMIN_TOKEN) return res.status(500).json({ message: 'ADMIN_TOKEN غير مضبوط على السيرفر' });
  if (!isAdmin(req)) return res.status(401).json({ message: 'لازم تسجّل دخول لوحة التحكم' });
  next();
}

module.exports = requireAdmin;
module.exports.requireAdmin = requireAdmin;
module.exports.isAdmin = isAdmin;
module.exports.issueSession = issueSession;
module.exports.checkDashboardPassword = checkDashboardPassword;
