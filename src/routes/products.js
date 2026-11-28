const router = require('express').Router();
const Product = require('../models/Product');
const { buildTree } = require('../services/costTree');

const validate = (body) => {
  const comps = body.components || [];
  for (const c of comps) {
    if (c.kind === 'product' && !c.product) return 'مكوّن من نوع منتج لازم يتربط بمنتج';
    if (c.kind !== 'product' && !c.name) return 'كل مكوّن لازم يكون له اسم';
  }
  const sum = comps.reduce((s, c) => s + Number(c.percent || 0), 0);
  if (comps.length && Math.abs(sum - 100) > 0.01)
    return `مجموع النسب لازم يساوي 100% (الحالي ${Math.round(sum * 100) / 100}%)`;
  return null;
};

router.get('/', async (req, res) => {
  const q = {};
  if (req.query.category) q.category = req.query.category;
  res.json(await Product.find(q).populate('category', 'name').sort({ name: 1 }).lean());
});

router.get('/:id', async (req, res) => {
  const p = await Product.findById(req.params.id).lean();
  if (!p) return res.status(404).json({ message: 'المنتج غير موجود' });
  res.json(p);
});

router.get('/:id/tree', async (req, res) => {
  const data = await buildTree(req.params.id);
  if (!data) return res.status(404).json({ message: 'المنتج غير موجود' });
  res.json(data);
});

router.post('/', async (req, res) => {
  const err = validate(req.body);
  if (err) return res.status(400).json({ message: err });
  res.status(201).json(await Product.create(req.body));
});

router.put('/:id', async (req, res) => {
  const err = validate(req.body);
  if (err) return res.status(400).json({ message: err });
  const p = await Product.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true });
  if (!p) return res.status(404).json({ message: 'المنتج غير موجود' });
  res.json(p);
});

router.delete('/:id', async (req, res) => {
  const usedBy = await Product.find({ 'components.product': req.params.id }, 'name').lean();
  if (usedBy.length)
    return res.status(409).json({ message: `المنتج مستخدم في: ${usedBy.map((u) => u.name).join('، ')}` });
  await Product.findByIdAndDelete(req.params.id);
  res.status(204).end();
});

module.exports = router;
