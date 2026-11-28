require('dotenv').config();
const path = require('path');
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());

const requireAdmin = require('./auth');
app.post('/api/auth/check', requireAdmin, (req, res) => res.json({ ok: true }));
app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api/categories', requireAdmin, require('./routes/categories'));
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
  console.error(err);
  if (err.name === 'CastError') return res.status(400).json({ message: 'معرّف غير صالح' });
  if (err.name === 'ValidationError') return res.status(400).json({ message: err.message });
  if (err.code === 11000) return res.status(409).json({ message: 'الاسم موجود بالفعل' });
  res.status(500).json({ message: 'خطأ في السيرفر' });
});

const PORT = process.env.PORT || 5000;
mongoose.connect(process.env.MONGO_URI).then(() => {
  app.listen(PORT, () => console.log(`API on http://localhost:${PORT}`));
});
