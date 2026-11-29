// بلال: فحص تشغيل الـ seed فعليا على قاعدة بيانات مؤقتة (MongoMemoryServer).
// التشغيل: npm run verify:seed   — بيشغل seed.js بعدين seed-more.js ويتأكد إن كل منتج مجموعه 100 وكل مرجع موجود.
const { MongoMemoryServer } = require('mongodb-memory-server');
const { execFileSync } = require('child_process');
const path = require('path');
const mongoose = require('mongoose');

(async () => {
  const mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri('feasibility_verify');
  const env = { ...process.env, MONGO_URI: uri };
  const cwd = path.join(__dirname, '..');
  const run = (file) => {
    const out = execFileSync(process.execPath, [path.join(cwd, 'src', file)], { cwd, env, encoding: 'utf8' });
    process.stdout.write(out);
  };
  try {
    run('seed.js');
    run('seed-more.js');
    await mongoose.connect(uri);
    const Product = require('../src/models/Product');
    require('../src/models/Category');
    const products = await Product.find({}).populate('components.product', 'name');
    let bad = 0;
    const names = new Set(products.map((p) => p.name));
    for (const p of products) {
      const sum = p.components.reduce((s, c) => s + c.percent, 0);
      const missing = p.components.filter((c) => c.kind === 'product' && !c.product).map((c) => c.name || '?');
      if (Math.abs(sum - 100) > 0.01 || missing.length) {
        bad++;
        console.log('FAIL', p.name, 'sum=', sum, 'missing refs=', missing.join(','));
      }
    }
    // فحص شجرة التكلفة نفسها لكل منتج (نفس الخدمة اللي الـ API بيستخدمها)
    const { buildTree } = require('../src/services/costTree');
    let treeBad = 0;
    const open = [];
    for (const p of products) {
      const t = await buildTree(p._id);
      const sum = t.stats.totals.labor + t.stats.totals.energy + t.stats.totals.scattered + t.stats.totals.unresolved;
      if (Math.abs(sum - 100) > 0.05) {
        treeBad++;
        console.log('TREE FAIL', p.name, 'sum=', Math.round(sum * 100) / 100);
      }
      // «unresolved» هنا معناه بنود kind=other لسه متقسمتش، مش خطأ. بنقيس نسبتها بس.
      const openShare = t.stats.totals.unresolved + t.stats.totals.scattered;
      open.push({ name: p.name, share: openShare });
    }
    const milk = products.find((p) => p.name === 'حليب');
    if (milk) {
      const t = await buildTree(milk._id);
      console.log('\nأكبر 5 بنود في شجرة «حليب»:');
      for (const i of t.stats.items.slice(0, 5)) console.log(` - ${i.name} (${i.type}) ${Math.round(i.share * 100) / 100}%`);
    }
    console.log(`\nعدد المنتجات: ${products.length}`);
    console.log(`منتجات فيها مشكلة: ${bad}`);
    console.log(`شجرات فيها مشكلة: ${treeBad}`);
    open.sort((a, b) => b.share - a.share);
    const avg = open.reduce((s, o) => s + o.share, 0) / open.length;
    console.log(`\nمتوسط نسبة البنود «other» اللي لسه متقسمتش: ${Math.round(avg * 10) / 10}%`);
    console.log('أعلى 5 منتجات فيها بنود مفتوحة:');
    for (const o of open.slice(0, 5)) console.log(` - ${o.name}: ${Math.round(o.share * 10) / 10}%`);
    console.log(bad === 0 && treeBad === 0 ? 'الفحص نجح: كل المنتجات مجموعها 100، كل المراجع موجودة، وكل شجرة تكلفة مجموعها 100.' : 'الفحص فشل.');
    await mongoose.disconnect();
    process.exitCode = bad === 0 && treeBad === 0 ? 0 : 1;
  } finally {
    await mongod.stop();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
