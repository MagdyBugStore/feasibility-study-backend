const router = require('express').Router();
const { recordBeacon, visitStats } = require('../services/visits');
const { rateLimit } = require('../importAuth');

// POST /api/visit — the page's beacon: { path, ref }. Public, small, rate-limited.
router.post('/visit', rateLimit({ windowMs: 60_000, max: 120 }), async (req, res) => {
  const body = typeof req.body === 'string' ? safeJson(req.body) : req.body || {};
  await recordBeacon({ path: body.path, ref: body.ref, ua: req.headers['user-agent'], ip: req.ip }).catch(() => {});
  res.status(204).end();
});

// GET /api/stats/visits?days=30 — dashboard only (admin token, also for GET).
router.get('/stats/visits', async (req, res) => {
  const token = process.env.ADMIN_TOKEN;
  if (!token || req.headers.authorization !== `Bearer ${token}`) return res.status(401).json({ message: 'محتاج تسجيل دخول لوحة التحكم' });
  const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
  res.json(await visitStats(days));
});

function safeJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}

module.exports = router;
