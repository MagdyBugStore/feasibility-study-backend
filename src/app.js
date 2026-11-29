const path = require('path');
const express = require('express');
const cors = require('cors');

const app = express();
// Behind nginx on the same host: trust X-Forwarded-For from loopback so req.ip is the client.
app.set('trust proxy', 'loopback');
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use('/api/visit', express.text({ type: 'text/plain', limit: '4kb' })); // sendBeacon sends text/plain

const requireAdmin = require('./auth');
app.post('/api/auth/check', requireAdmin, (req, res) => res.json({ ok: true }));
// Dashboard login: { password } -> { token, expiresAt }. 10 tries per 15 minutes per IP.
app.post(
  '/api/auth/login',
  require('./importAuth').rateLimit({ windowMs: 15 * 60_000, max: Number(process.env.LOGIN_RATE_LIMIT || 10) }),
  (req, res) => {
    const { checkDashboardPassword, issueSession } = requireAdmin;
    if (!process.env.ADMIN_TOKEN) return res.status(500).json({ message: 'ADMIN_TOKEN غير مضبوط على السيرفر' });
    if (!checkDashboardPassword(req.body && req.body.password)) return res.status(401).json({ message: 'كلمة السر غلط' });
    res.json(issueSession());
  }
);
app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api/categories', requireAdmin, require('./routes/categories'));
// Bulk import has its own tokens (IMPORT_API_TOKENS / IMPORT_API_TOKEN / ADMIN_TOKEN).
app.use('/api', require('./routes/visits'));
app.use('/api', require('./routes/searchPerf')); // Google Search Console + Bing Webmaster (dashboard only)
app.use('/api/products/import', require('./routes/import'));
// Old product URLs (/products/<id> and .html): nginx sends them here, we answer 301 to /منتج/<slug>.
app.get('/api/redirect/product/:id', async (req, res) => {
  const Product = require('./models/Product');
  const { ensureSlug } = require('./services/slug');
  const id = String(req.params.id).replace(/\.html$/, '');
  const p = /^[0-9a-f]{24}$/i.test(id) ? await Product.findById(id, 'name slug status').lean() : null;
  if (!p || p.status !== 'published') return res.redirect(301, '/');
  res.set('Cache-Control', 'public, max-age=3600');
  res.redirect(301, encodeURI(`/منتج/${p.slug || (await ensureSlug(p))}`));
});
// Uploaded product photos (public, long cache: every upload gets a new file name).
app.use(
  '/api/uploads',
  express.static(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads'), { maxAge: '30d', immutable: true, index: false })
);
app.use('/api/products', requireAdmin, require('./routes/products'));

// Optional: serve built frontends in production (WEB_DIST / DASHBOARD_DIST)
const serve = (mount, dir) => {
  if (!dir) return;
  app.use(mount, express.static(dir));
  app.get(new RegExp(`^${mount === '/' ? '' : mount}/(?!api).*`), (req, res) => res.sendFile(path.join(dir, 'index.html')));
};
serve('/dashboard', process.env.DASHBOARD_DIST);
serve('/', process.env.WEB_DIST);

app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') return res.status(413).json({ message: 'حجم الطلب أكبر من المسموح' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ message: 'JSON غير صالح' });
  console.error(err);
  if (err.name === 'CastError') return res.status(400).json({ message: 'معرّف غير صالح' });
  if (err.name === 'ValidationError') return res.status(400).json({ message: err.message });
  if (err.code === 11000) return res.status(409).json({ message: 'الاسم موجود بالفعل' });
  res.status(500).json({ message: 'خطأ في السيرفر' });
});

module.exports = app;
