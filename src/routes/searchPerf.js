const router = require('express').Router();
const { isAdmin } = require('../auth');
const { getSearchPerf } = require('../services/searchPerf');

// GET /api/stats/search?refresh=1 — dashboard only. Cached 6h; a manual refresh at most every 10 minutes.
let lastForced = 0;
router.get('/stats/search', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ message: 'محتاج تسجيل دخول لوحة التحكم' });
  let force = false;
  if (req.query.refresh && Date.now() - lastForced > 10 * 60_000) {
    force = true;
    lastForced = Date.now();
  }
  res.json(await getSearchPerf({ force }));
});

module.exports = router;
