const router = require('express').Router();
const Category = require('../models/Category');
const Product = require('../models/Product');

router.get('/', async (req, res) => {
  const cats = await Category.find().sort({ order: 1, name: 1 }).lean();
  const counts = await Product.aggregate([{ $group: { _id: '$category', n: { $sum: 1 } } }]);
  const map = Object.fromEntries(counts.map((c) => [String(c._id), c.n]));
  res.json(cats.map((c) => ({ ...c, productCount: map[String(c._id)] || 0 })));
});

router.post('/', async (req, res) => {
  res.status(201).json(await Category.create(req.body));
});

router.put('/:id', async (req, res) => {
  const cat = await Category.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true });
  if (!cat) return res.status(404).json({ message: 'التصنيف غير موجود' });
  res.json(cat);
});

router.delete('/:id', async (req, res) => {
  const n = await Product.countDocuments({ category: req.params.id });
  if (n) return res.status(409).json({ message: `لا يمكن الحذف: التصنيف فيه ${n} منتج` });
  await Category.findByIdAndDelete(req.params.id);
  res.status(204).end();
});

module.exports = router;
