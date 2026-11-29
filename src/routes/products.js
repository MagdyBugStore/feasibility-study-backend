const router = require('express').Router();
const mongoose = require('mongoose');
const Product = require('../models/Product');
const Category = require('../models/Category');
const path = require('path');
const fs = require('fs/promises');
const express = require('express');
const { cleanTree, cleanSource, publishError, computeBreakdown, linkedIds, cleanSuggestions, cleanImage, cleanImageCredit, cleanKeywords } = require('../services/breakdown');
const { linkedTotals } = require('../services/linkedTotals');
const { ensureSlug } = require('../services/slug');
const { endItems, allEndItems } = require('../services/endItems');
const { exportProduct } = require('../services/exportProduct');
const { scheduleRegenerate } = require('../services/regenerate');

// Any write here changes what the public pages show: rebuild them shortly after.
router.use((req, res, next) => {
  if (req.method !== 'GET') res.on('finish', () => res.statusCode < 400 && scheduleRegenerate());
  next();
});

const END_TYPES = ['labor', 'energy', 'rent', 'scattered', 'linked', 'pending'];

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const truthy = (v) => ['1', 'true', 'yes'].includes(String(v || '').toLowerCase());
const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
const isId = (v) => mongoose.isValidObjectId(v) && /^[0-9a-f]{24}$/i.test(String(v));

// Paths where a linkedProduct can live, one per depth.
const LINK_PATHS = [
  ...Array.from({ length: 8 }, (_, i) => ['breakdown', ...Array(i).fill('children'), 'linkedProduct'].join('.')),
  'suggestions.linkedProduct',
];

function rawLinks(nodes, out = []) {
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (n && n.linkedProduct) out.push(str(n.linkedProduct));
    if (n && Array.isArray(n.children)) rawLinks(n.children, out);
  }
  return out;
}

// Validates an admin create/update body. Returns { errors, doc }.
async function validateBody(body, selfId) {
  const errors = [];
  const label = str(body && body.name) || 'المنتج';
  if (!body || typeof body !== 'object') return { errors: [{ name: '', message: 'جسم الطلب لازم يكون JSON object' }] };
  if (!str(body.name)) errors.push({ name: label, message: 'اسم المنتج مطلوب' });
  if (!str(body.unit)) errors.push({ name: label, message: 'وحدة المنتج مطلوبة (لتر، كيلو، رغيف…)' });
  if (!isId(body.category)) errors.push({ name: label, message: 'التصنيف مطلوب' });
  if (body.status != null && !['draft', 'published'].includes(body.status))
    errors.push({ name: label, message: 'status لازم يكون draft أو published' });

  const ids = [...rawLinks(body.breakdown), ...(Array.isArray(body.suggestions) ? body.suggestions.map((s) => str(s && s.linkedProduct)) : [])].filter(isId);
  const found = new Set(
    (await Product.find({ _id: { $in: ids } }, '_id').lean()).map((p) => String(p._id)).filter((id) => id !== String(selfId))
  );
  const breakdown = cleanTree(body.breakdown || [], {
    label,
    errors,
    linkKey: 'linkedProduct',
    checkLink: (v) => found.has(v),
  });
  const doc = {
    name: str(body.name),
    category: body.category,
    description: str(body.description),
    image: cleanImage(body.image, label, errors),
    keywords: cleanKeywords(body.keywords, label, errors),
    imageCredit: cleanImageCredit(body.imageCredit, label, errors) || undefined,
    unit: str(body.unit),
    status: body.status || 'draft',
    incomplete: Boolean(body.incomplete),
    breakdownDate: str(body.breakdownDate) || undefined,
    estimate: Boolean(body.estimate),
    sources: Array.isArray(body.sources) ? body.sources.map((s) => cleanSource(s, label, errors)).filter(Boolean) : undefined,
    breakdown,
    suggestions: cleanSuggestions(body.suggestions, { label, errors, linkKey: 'linkedProduct', checkLink: (v) => found.has(v) }),
  };
  // Publishing from the dashboard is the owner's review of a visitor submission.
  if (doc.status === 'published') doc.reviewStatus = 'approved';
  const pub = publishError(doc);
  if (pub) errors.push({ name: label, message: pub });
  return { errors, doc };
}

// GET /api/products?category=<id|name>&q=&status=published&updatedSince=<ISO>&full=1
router.get('/', async (req, res) => {
  const q = {};
  const { category, updatedSince, status } = req.query;
  if (category) {
    const c = String(category);
    if (isId(c)) q.category = c;
    else {
      const cat = await Category.findOne({ name: c.trim() }, '_id').lean();
      if (!cat) return res.json([]);
      q.category = cat._id;
    }
  }
  if (status) q.status = String(status);
  if (req.query.review) q.reviewStatus = String(req.query.review);
  if (req.query.q) q.name = { $regex: escapeRegex(String(req.query.q).trim()), $options: 'i' };
  if (updatedSince) {
    const d = new Date(String(updatedSince));
    if (Number.isNaN(d.getTime())) return res.status(400).json({ message: 'updatedSince لازم يكون تاريخ ISO' });
    q.updatedAt = { $gt: d };
  }
  let find = Product.find(q).populate('category', 'name').sort({ name: 1 });
  if (!truthy(req.query.full)) find = find.select('-breakdown -sources');
  res.json(await find.lean());
});

// Every :id route also accepts the product's slug (/api/products/حليب-بقري-مبستر/breakdown).
router.param('id', async (req, res, next, value) => {
  if (isId(value)) return next();
  const p = await Product.findOne({ slug: String(value).normalize('NFKC') }, '_id').lean();
  if (!p) return res.status(404).json({ message: 'المنتج غير موجود' });
  req.params.id = String(p._id);
  next();
});

router.get('/:id', async (req, res) => {
  const p = await Product.findById(req.params.id).lean();
  if (!p) return res.status(404).json({ message: 'المنتج غير موجود' });
  res.json(p);
});

// Full tree with share of parent, share of the whole product, and any sum gap per node.
router.get('/:id/breakdown', async (req, res) => {
  const p = await Product.findById(req.params.id).populate('category', 'name').lean();
  if (!p) return res.status(404).json({ message: 'المنتج غير موجود' });
  const ids = [...linkedIds(p.breakdown)];
  const linked = new Map(
    (await Product.find({ _id: { $in: ids } }, 'name unit slug').lean()).map((l) => [String(l._id), l])
  );
  const out = computeBreakdown(p, linked);
  // Direct figures count a linked leaf as "linked"; the recursive ones follow it into that product.
  out.directCompleteness = out.completeness;
  out.directEndTotals = out.endTotals;
  const t = await linkedTotals(p);
  if (t) Object.assign(out, t);
  // Each linked node also gets that product's own completeness, for the badge.
  const subs = new Map();
  for (const id of ids) {
    const l = linked.get(id);
    if (l) subs.set(id, (await linkedTotals({ _id: l._id, breakdown: (await Product.findById(id, 'breakdown').lean())?.breakdown }))?.completeness);
  }
  const mark = (nodes) => nodes.forEach((n) => {
    if (n.linkedProduct && subs.has(n.linkedProduct.id)) n.linkedProduct.completeness = subs.get(n.linkedProduct.id);
    if (n.children) mark(n.children);
  });
  mark(out.children);
  // Suggestions with the linked product's name, if it has a page already.
  const sugIds = (p.suggestions || []).map((s) => s.linkedProduct).filter(Boolean);
  const sugNames = new Map((await Product.find({ _id: { $in: sugIds } }, 'name slug').lean()).map((l) => [String(l._id), l]));
  out.suggestions = (p.suggestions || []).map((s) => ({
    title: s.title,
    note: s.note,
    linkedProduct: s.linkedProduct && sugNames.has(String(s.linkedProduct))
      ? { id: String(s.linkedProduct), name: sugNames.get(String(s.linkedProduct)).name, slug: sugNames.get(String(s.linkedProduct)).slug }
      : undefined,
  }));
  res.json(out);
});

// The product (plus every product it links to, unless ?linked=0) in the import API's shape.
router.get('/:id/export', async (req, res) => {
  const out = await exportProduct(req.params.id, { withLinked: req.query.linked !== '0' });
  if (!out) return res.status(404).json({ message: 'المنتج غير موجود' });
  res.json(out);
});

// All end types at once, each with its merged items (for the side panel and the top bar).
router.get('/:id/ends', async (req, res) => {
  const out = await allEndItems(req.params.id);
  if (!out) return res.status(404).json({ message: 'المنتج غير موجود' });
  res.json(out);
});

// Every item of one end type the product's price reaches, through linked products too.
router.get('/:id/ends/:reason', async (req, res) => {
  if (!END_TYPES.includes(req.params.reason))
    return res.status(400).json({ message: `النوع لازم يكون واحد من ${END_TYPES.join(', ')}` });
  const out = await endItems(req.params.id, req.params.reason);
  if (!out) return res.status(404).json({ message: 'المنتج غير موجود' });
  res.json(out);
});

// Upload a product photo from the dashboard (admin): raw image body, max 3MB.
// Saved under UPLOAD_DIR and served at /api/uploads/<file>; the product's image points to it.
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '..', '..', 'uploads');
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
router.post(
  '/:id/image',
  express.raw({ type: Object.keys(IMAGE_TYPES), limit: '3mb' }),
  async (req, res) => {
    const ext = IMAGE_TYPES[(req.headers['content-type'] || '').split(';')[0].trim()];
    if (!ext || !Buffer.isBuffer(req.body) || !req.body.length)
      return res.status(400).json({ message: 'ابعت صورة jpg أو png أو webp (أقصى حجم 3MB)' });
    const p = await Product.findById(req.params.id, '_id').lean();
    if (!p) return res.status(404).json({ message: 'المنتج غير موجود' });
    await fs.mkdir(UPLOAD_DIR, { recursive: true });
    const file = `${p._id}-${Date.now()}.${ext}`;
    await fs.writeFile(path.join(UPLOAD_DIR, file), req.body);
    const image = `/api/uploads/${file}`;
    await Product.updateOne({ _id: p._id }, { $set: { image } });
    res.status(201).json({ image });
  }
);

router.post('/', async (req, res) => {
  const { errors, doc } = await validateBody(req.body);
  if (errors.length) return res.status(400).json({ message: errors[0].message, errors });
  const created = await Product.create(doc);
  created.slug = await ensureSlug(created);
  res.status(201).json(created);
});

router.put('/:id', async (req, res) => {
  const { errors, doc } = await validateBody(req.body, req.params.id);
  if (errors.length) return res.status(400).json({ message: errors[0].message, errors });
  const p = await Product.findByIdAndUpdate(req.params.id, doc, { returnDocument: 'after', runValidators: true });
  if (!p) return res.status(404).json({ message: 'المنتج غير موجود' });
  res.json(p);
});

router.delete('/:id', async (req, res) => {
  const id = new mongoose.Types.ObjectId(String(req.params.id));
  const usedBy = await Product.find({ $or: LINK_PATHS.map((path) => ({ [path]: id })) }, 'name').lean();
  if (usedBy.length)
    return res.status(409).json({ message: `المنتج مربوط من: ${usedBy.map((u) => u.name).join('، ')}` });
  await Product.findByIdAndDelete(req.params.id);
  res.status(204).end();
});

module.exports = router;
