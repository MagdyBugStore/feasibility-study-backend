const router = require('express').Router();
const ImportBatch = require('../models/ImportBatch');
const { runImport } = require('../services/importer');
const { scheduleRegenerate } = require('../services/regenerate');
const { requireImportToken, optionalImportToken, rateLimit } = require('../importAuth');

// Mounted at /api/products/import (before the products router).
// POST is public: with a token (X-API-Token or Bearer) it imports as before; without one it is a visitor
// submission that lands as a draft «للمراجعة» and can only add new products. Reading a batch needs a token.
router.use(rateLimit({ windowMs: 60_000, max: Number(process.env.IMPORT_RATE_LIMIT || 60) }));
const publicLimit = rateLimit({ windowMs: 60_000, max: Number(process.env.IMPORT_PUBLIC_RATE_LIMIT || 10) });

router.post('/', optionalImportToken, (req, res, next) => (req.isPublic ? publicLimit(req, res, next) : next()), async (req, res) => {
  const result = await runImport(req.body, { tokenName: req.tokenName, isPublic: req.isPublic });
  const b = result.body;
  console.log(
    `[import] batch=${JSON.stringify(b.batchId)} token=${req.tokenName} dryRun=${b.dryRun} ` +
      `products=${Array.isArray(req.body && req.body.products) ? req.body.products.length : 0} ` +
      `created=${b.created} updated=${b.updated} categoriesCreated=${b.categoriesCreated} errors=${b.errors.length}`
  );
  if (result.status === 200 && !b.dryRun) scheduleRegenerate();
  res.status(result.status).json(b);
});

router.get('/:batchId', requireImportToken, async (req, res) => {
  const b = await ImportBatch.findOne({ batchId: req.params.batchId }).lean();
  if (!b) return res.status(404).json({ message: 'الدفعة غير موجودة' });
  res.json({
    batchId: b.batchId,
    tokenName: b.tokenName,
    importedAt: b.importedAt,
    created: b.created,
    updated: b.updated,
    categoriesCreated: b.categoriesCreated,
    productCount: b.created + b.updated,
    products: [...(b.createdNames || []), ...(b.updatedNames || [])],
    createdNames: b.createdNames || [],
    updatedNames: b.updatedNames || [],
    categoryNames: b.categoryNames || [],
  });
});

module.exports = router;
