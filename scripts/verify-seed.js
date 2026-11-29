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
    console.log(`\nعدد المنتجات: ${products.length}`);
    console.log(`منتجات فيها مشكلة: ${bad}`);
    console.log(bad === 0 ? 'الفحص نجح: كل المنتجات مجموعها 100 وكل المراجع موجودة.' : 'الفحص فشل.');
    await mongoose.disconnect();
    process.exitCode = bad === 0 ? 0 : 1;
  } finally {
    await mongod.stop();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
