// Run: npm test   (uses mongodb-memory-server; no real database needed)
const { test, before, after, beforeEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer, MongoMemoryReplSet } = require('mongodb-memory-server');
const mongoose = require('mongoose');

process.env.ADMIN_TOKEN = 'admin-test-token';
process.env.IMPORT_API_TOKENS = 'bilal:bilal-test-token,shahab:shahab-test-token';
process.env.IMPORT_RATE_LIMIT = '1000';

const app = require('../src/app');
const Category = require('../src/models/Category');
const Product = require('../src/models/Product');
const ImportBatch = require('../src/models/ImportBatch');
const milk = require('../data/milk-import.json');

let mongod, server, base;

const api = async (method, path, body, token = 'shahab-test-token') => {
  const headers = { 'content-type': 'application/json' };
  if (token) headers['x-api-token'] = token;
  const r = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: r.status === 204 ? null : await r.json() };
};
const clone = (o) => JSON.parse(JSON.stringify(o));
const milkBatch = (over = {}) => ({ ...clone(milk), dryRun: false, ...over });

// Small feed product + milk that links one of its items to it.
const linkedBatch = () => ({
  batchId: 'link-1',
  categories: [{ name: 'أعلاف' }, { name: 'ألبان' }],
  products: [
    {
      name: 'لبن',
      category: 'ألبان',
      unit: 'لتر',
      breakdown: [
        {
          name: 'خام',
          percent: 100,
          children: [{ name: 'علف مركز', spec: '19% بروتين', leaf: true, percent: 100, link: 'علف مركز 19%' }],
        },
      ],
    },
    {
      name: 'علف مركز 19%',
      category: 'أعلاف',
      unit: 'كيلو',
      breakdown: [
        { name: 'ذرة صفراء', spec: 'مجروشة', leaf: true, percent: 60 },
        { name: 'كسب فول صويا', spec: '44% بروتين', leaf: true, percent: 40 },
      ],
    },
  ],
});

async function setup(replSet) {
  mongod = replSet
    ? await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } })
    : await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri('feasibility_test'));
  await Product.syncIndexes();
  await Category.syncIndexes();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
}
async function teardown() {
  server.close();
  await mongoose.disconnect();
  await mongod.stop();
}
async function reset() {
  await mongoose.connection.db.dropDatabase();
  await Product.syncIndexes();
  await Category.syncIndexes();
}

describe('price breakdown (standalone mongod)', () => {
  before(() => setup(false));
  after(teardown);
  beforeEach(reset);

  test('a wrong token is rejected (never silently treated as public)', async () => {
    assert.equal((await api('POST', '/api/products/import', milkBatch(), 'nope')).status, 401);
  });

  test('public import: no token, new products only, published right away, marked for review', async () => {
    // A visitor adds the whole milk catalog: all new, so it goes in and is live straight away.
    const r = await api('POST', '/api/products/import', milkBatch(), null);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.batchId, `public:${milk.batchId}`);
    assert.equal(r.body.review, 'pending');
    const p = await Product.findOne({ name: 'حليب بقري مبستر' }).lean();
    assert.deepEqual([p.status, p.reviewStatus, p.submittedBy], ['published', 'pending', 'public']);
    assert.equal((await ImportBatch.findOne({ batchId: `public:${milk.batchId}` })).tokenName, 'public');
    // On the site now, and also in the owner's review list.
    assert.equal((await api('GET', '/api/products?status=published')).body.length, milk.products.length);
    assert.equal((await api('GET', `/api/products/${p._id}/breakdown`)).body.product.reviewStatus, 'pending');
    assert.equal((await api('GET', '/api/products?review=pending')).body.length, milk.products.length);

    // A second visitor batch can't overwrite what exists.
    const again = await api('POST', '/api/products/import', { ...milkBatch(), batchId: 'other' }, null);
    assert.equal(again.status, 400);
    assert.match(again.body.errors[0].message, /الزوار يقدروا يضيفوا منتجات جديدة بس/);

    // Reading a batch still needs a token.
    assert.equal((await api('GET', `/api/products/import/${encodeURIComponent(`public:${milk.batchId}`)}`, null, null)).status, 401);

    // The owner publishes it from the dashboard: approved.
    const body = { ...p, category: String(p.category), status: 'published' };
    const put = await fetch(`${base}/api/products/${p._id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: 'Bearer admin-test-token' },
      body: JSON.stringify(body),
    });
    assert.equal(put.status, 200);
    assert.equal((await Product.findById(p._id).lean()).reviewStatus, 'approved');
  });

  test('dryRun validates the milk tree without writing', async () => {
    const r = await api('POST', '/api/products/import', milkBatch({ dryRun: true }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.dryRun, r.body.created, r.body.errors.length], [true, milk.products.length, 0]);
    assert.equal(await Product.countDocuments(), 0);
  });

  test('milk imports and every percentOfTotal is the product of parent percents', async () => {
    const r = await api('POST', '/api/products/import', milkBatch());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.created, milk.products.length);
    assert.equal((await ImportBatch.findOne({ batchId: milk.batchId })).tokenName, 'shahab');

    const p = await Product.findOne({ name: 'حليب بقري مبستر' }).lean();
    const b = (await api('GET', `/api/products/${p._id}/breakdown`)).body;
    assert.equal(b.balanced, true);
    assert.equal(b.product.unit, 'لتر');
    const raw = b.children.find((n) => n.name === 'حليب خام');
    const feed = raw.children.find((n) => n.name === 'الأعلاف');
    const conc = feed.children.find((n) => n.name === 'علف مركز');
    assert.equal(raw.percentOfTotal, 55);
    assert.equal(feed.percentOfTotal, 33);
    assert.equal(conc.percentOfTotal, 14.85);
    assert.equal(conc.percentOfParent, 45);
    assert.deepEqual([conc.spec, conc.quantity, conc.quantityUnit, conc.estimate], ['19% بروتين', 0.45, 'كجم', true]);
    assert.equal(conc.endReason, 'linked'); // continues in «علف مركز 19% بروتين»
    assert.equal(conc.linkedProduct.name, 'علف مركز 19% بروتين');
    assert.ok(conc.linkedProduct.completeness > 50);
    assert.equal(b.children.find((n) => n.name === 'دعاية وتسويق').endReason, undefined); // now broken down
    const milker = raw.children.find((n) => n.name === 'العمالة').children[0];
    assert.equal(milker.endReason, 'labor');
    // Following the links recursively completes far more than the direct ends alone.
    assert.ok(b.completeness > 85 && b.completeness > b.directCompleteness, `${b.completeness} / ${b.directCompleteness}`);
    const totals = b.endTotals;
    assert.ok(Math.abs(Object.values(totals).reduce((s, x) => s + x, 0) - 100) < 0.05, JSON.stringify(totals));
    assert.ok(Math.abs(totals.labor + totals.energy + totals.rent + totals.scattered - b.completeness) < 0.05);
    assert.equal(raw.endReason, undefined); // only leaves carry a reason
    const seller = b.children.find((n) => n.name === 'البائع النهائي').children[0];
    assert.deepEqual([seller.name, seller.spec, seller.endReason], ['ربح البائع النهائي', 'عائد صاحب العمل', 'labor']);
    assert.equal(totals.profit, undefined); // profit is not an end type any more
    // «اقتراحات»: planned topics, plus links to pages that already exist.
    assert.ok(b.suggestions.length >= 5);
    assert.equal(b.suggestions[0].title, 'شاهد إنتاج ماكينة حلب');
    assert.equal(b.suggestions.find((x) => x.title === 'علف مركز 19% بروتين')?.linkedProduct.name, 'علف مركز 19% بروتين');
    assert.equal(b.suggestions[0].linkedProduct?.name, 'ماكينة حلب 4 وحدات'); // researched topic, own page
    // Leaves add back up to 100% of the product.
    const leaves = [];
    const walk = (ns) => ns.forEach((n) => (n.children ? walk(n.children) : leaves.push(n.percentOfTotal)));
    walk(b.children);
    assert.ok(Math.abs(leaves.reduce((s, x) => s + x, 0) - 100) < 0.01); // each leaf is rounded to 4 decimals
    // No money anywhere in the response.
    assert.doesNotMatch(JSON.stringify(b), /price|cost|egp|جنيه/i);
  });

  test('re-import is idempotent', async () => {
    await api('POST', '/api/products/import', milkBatch());
    const r = await api('POST', '/api/products/import', milkBatch());
    assert.deepEqual([r.body.created, r.body.updated], [0, milk.products.length]);
    assert.equal(await Product.countDocuments(), milk.products.length);
  });

  test('imbalance is rejected for published, nothing written; draft is accepted', async () => {
    const bad = milkBatch();
    bad.products[0].breakdown[0].children[0].percent = 57; // الأعلاف 60 -> 57: حليب خام sums to 97
    const r = await api('POST', '/api/products/import', bad);
    assert.equal(r.status, 400);
    assert.match(r.body.errors[0].message, /حليب خام.*باقي 3%/);
    assert.equal(await Product.countDocuments(), 0);

    bad.products[0].status = 'draft';
    assert.equal((await api('POST', '/api/products/import', bad)).status, 200);
    const p = await Product.findOne().lean();
    const b = (await api('GET', `/api/products/${p._id}/breakdown`)).body;
    assert.equal(b.balanced, false);
    assert.deepEqual(b.imbalances, [{ path: 'حليب خام', sum: 97, gap: -3 }]);
    assert.equal(b.children[0].gap, -3);
  });

  test('a leaf with a generic name and no spec is rejected', async () => {
    const bad = milkBatch();
    bad.products[0].breakdown[0].children[0].children[0] = { name: 'أعلاف', leaf: true, percent: 45 };
    const r = await api('POST', '/api/products/import', bad);
    assert.equal(r.status, 400);
    assert.match(r.body.errors.map((e) => e.message).join('\n'), /أعلاف: بند دقيق \(leaf\) من غير مواصفة/);
  });

  test('endReason: only labor/energy/rent stored (profit -> labor), leaves only, missing means pending', async () => {
    const bad = milkBatch();
    bad.products[0].breakdown[0].children[0].children[0].endReason = 'raw';
    bad.products[0].breakdown[1].endReason = 'labor'; // تصنيع has children
    const msgs = (await api('POST', '/api/products/import', bad)).body.errors.map((e) => e.message).join('\n');
    assert.match(msgs, /endReason لازم يكون واحد من/);
    assert.match(msgs, /تصنيع: endReason للبنود الأخيرة بس/);

    assert.equal((await api('POST', '/api/products/import', linkedBatch())).status, 200);
    const feed = await Product.findOne({ name: 'علف مركز 19%' }).lean();
    const b = (await api('GET', `/api/products/${feed._id}/breakdown`)).body;
    assert.deepEqual(b.children.map((n) => n.endReason), ['pending', 'pending']);
    assert.equal(b.completeness, 0);
  });

  test('scattered is derived from < 1% of the parent and wins over a stored reason', async () => {
    const batch = {
      batchId: 'scatter-1',
      categories: [{ name: 'تجربة' }],
      products: [{
        name: 'منتج تجربة', category: 'تجربة', unit: 'كيلو',
        breakdown: [
          { name: 'مرحلة', percent: 100, children: [
            { name: 'عامل', spec: 'واحد', percent: 99.5, endReason: 'labor' },
            { name: 'مسامير', spec: 'صلب 3 مم', percent: 0.5, endReason: 'energy' },
          ] },
        ],
      }],
    };
    assert.equal((await api('POST', '/api/products/import', { ...batch, products: [{ ...batch.products[0], breakdown: [{ ...batch.products[0].breakdown[0], children: [batch.products[0].breakdown[0].children[0], { ...batch.products[0].breakdown[0].children[1], endReason: 'scattered' }] }] }] })).status, 400);
    batch.products[0].breakdown[0].children[0].endReason = 'profit'; // old value, converted to labor
    assert.equal((await api('POST', '/api/products/import', batch)).status, 200);
    const p = await Product.findOne({ name: 'منتج تجربة' }).lean();
    assert.equal(p.breakdown[0].children[0].endReason, 'labor');
    // lifeYears only on إهلاك (rent) leaves.
    const bad = JSON.parse(JSON.stringify(batch));
    bad.products[0].breakdown[0].children[0].lifeYears = 10; // a labor leaf
    const r = await api('POST', '/api/products/import', bad);
    assert.equal(r.status, 400);
    assert.match(r.body.errors[0].message, /lifeYears \(مدة الإهلاك\) لبنود الإهلاك بس/);
    const b = (await api('GET', `/api/products/${p._id}/breakdown`)).body;
    assert.deepEqual(b.children[0].children.map((n) => n.endReason), ['labor', 'scattered']);
    assert.equal(b.completeness, 100);
    assert.equal(b.scatterThreshold, 1);
  });

  test('money fields and the old components shape are rejected', async () => {
    const bad = milkBatch();
    bad.products[0].breakdown[0].price = 12;
    bad.products[0].components = [];
    const msgs = (await api('POST', '/api/products/import', bad)).body.errors.map((e) => e.message).join('\n');
    assert.match(msgs, /"price" مرفوض/);
    assert.match(msgs, /components\) اتلغى/);
  });

  test('linked product resolves by name and does not change the math', async () => {
    const r = await api('POST', '/api/products/import', linkedBatch());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const milkP = await Product.findOne({ name: 'لبن' }).lean();
    const b = (await api('GET', `/api/products/${milkP._id}/breakdown`)).body;
    const item = b.children[0].children[0];
    assert.equal(item.linkedProduct.name, 'علف مركز 19%');
    assert.equal(item.endReason, 'linked');
    assert.equal(item.percentOfTotal, 100);
    assert.equal(item.children, undefined);

    const missing = linkedBatch();
    missing.products.pop();
    missing.products[0].breakdown[0].children[0].link = 'منتج مش موجود';
    const m = await api('POST', '/api/products/import', missing);
    assert.equal(m.status, 400);
    assert.match(m.body.errors[0].message, /المنتج المربوط "منتج مش موجود" مش موجود/);

    // A linked product cannot be deleted while it is referenced.
    const feed = await Product.findOne({ name: 'علف مركز 19%' }).lean();
    const del = await fetch(`${base}/api/products/${feed._id}`, { method: 'DELETE', headers: { authorization: 'Bearer admin-test-token' } });
    assert.equal(del.status, 409);
  });

  test('completeness follows linked products recursively and survives cycles', async () => {
    const b = linkedBatch();
    b.products[1].breakdown[0].endReason = 'labor'; // ذرة 60% labor, كسب 40% pending
    assert.equal((await api('POST', '/api/products/import', b)).status, 200);
    const milkP = await Product.findOne({ name: 'لبن' }).lean();
    const r = (await api('GET', `/api/products/${milkP._id}/breakdown`)).body;
    assert.equal(r.directCompleteness, 0);
    assert.equal(r.directEndTotals.linked, 100);
    assert.equal(r.completeness, 60);
    assert.deepEqual([r.endTotals.labor, r.endTotals.pending, r.endTotals.linked], [60, 40, 0]);
    assert.equal(r.children[0].children[0].linkedProduct.completeness, 60);

    // Cycle: the feed links back to milk. Must terminate; the looping share stays "linked".
    const cyc = linkedBatch();
    cyc.batchId = 'cycle-1';
    cyc.products[1].breakdown[1] = { name: 'لبن راجع', spec: 'تجربة دوران', leaf: true, percent: 40, link: 'لبن' };
    assert.equal((await api('POST', '/api/products/import', cyc)).status, 200);
    const r2 = (await api('GET', `/api/products/${milkP._id}/breakdown`)).body;
    assert.ok(Math.abs(Object.values(r2.endTotals).reduce((s, x) => s + x, 0) - 100) < 0.05);
    assert.ok(r2.endTotals.linked > 0);
  });

  test('ends/:reason lists every item of that type through linked products, merged', async () => {
    await api('POST', '/api/products/import', milkBatch());
    const p = await Product.findOne({ name: 'حليب بقري مبستر' }).lean();
    const b = (await api('GET', `/api/products/${p._id}/breakdown`)).body;
    for (const r of ['labor', 'energy', 'rent', 'pending']) {
      const e = (await api('GET', `/api/products/${p._id}/ends/${r}`)).body;
      assert.ok(Math.abs(e.total - b.endTotals[r]) < 0.05, `${r}: ${e.total} vs ${b.endTotals[r]}`);
    }
    const energy = (await api('GET', `/api/products/${p._id}/ends/energy`)).body;
    const diesel = energy.items.find((i) => i.name === 'سولار' && i.spec === 'وقود العربية');
    assert.ok(diesel.places.length > 3); // milk itself plus many linked products
    assert.ok(diesel.places.some((pl) => pl.path.includes('علف مركز 19% بروتين')));
    assert.equal((await api('GET', `/api/products/${p._id}/ends/profit`)).status, 400);
    const all = (await api('GET', `/api/products/${p._id}/ends`)).body;
    for (const r of ['labor', 'energy', 'rent', 'pending']) assert.ok(Math.abs(all.types[r].total - b.endTotals[r]) < 0.05, r);
    const b2 = (await api('GET', `/api/products/${p._id}/breakdown`)).body;
    const machine = b2.children[0].children.find((n) => n.name === 'إهلاك المعدات').children[0];
    assert.deepEqual([machine.name, machine.endReason, machine.lifeYears], ['ماكينة حلب', 'rent', 10]);
  });

  test('export returns the import shape and round-trips through the import API', async () => {
    await api('POST', '/api/products/import', milkBatch());
    const p = await Product.findOne({ name: 'حليب بقري مبستر' }).lean();
    const ex = (await api('GET', `/api/products/${p._id}/export`)).body;
    // milk + every product its tree links to (suggestion-only pages aren't part of the price)
    assert.ok(ex.products.length >= 20 && ex.products.length < milk.products.length, String(ex.products.length));
    assert.equal(ex.products[0].name, 'حليب بقري مبستر');
    const conc = ex.products[0].breakdown[0].children[0].children[0];
    assert.equal(conc.link, 'علف مركز 19% بروتين');
    const only = (await api('GET', `/api/products/${p._id}/export?linked=0`)).body;
    assert.equal(only.products.length, 1);
    const r = await api('POST', '/api/products/import', { ...ex, dryRun: false });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.created, r.body.updated], [0, ex.products.length]);
  });

  test('a suggestion linking to a missing product is rejected', async () => {
    const bad = milkBatch();
    bad.products[0].suggestions = [{ title: 'موضوع', link: 'منتج مش موجود' }];
    const r = await api('POST', '/api/products/import', bad);
    assert.equal(r.status, 400);
    assert.match(r.body.errors[0].message, /اقتراح «موضوع»: المنتج المربوط "منتج مش موجود" مش موجود/);
  });

  test('product image: URL through import, upload from the dashboard, served back', async () => {
    const b = milkBatch();
    b.products[0].image = 'ftp://bad';
    assert.equal((await api('POST', '/api/products/import', b)).status, 400);
    b.products[0].image = 'https://example.com/milk.jpg';
    b.products[0].imageCredit = { author: 'X', license: 'CC BY-SA 4.0', source: 'javascript:alert(1)' };
    assert.equal((await api('POST', '/api/products/import', b)).status, 400);
    b.products[0].imageCredit = { author: 'X', license: 'CC BY-SA 4.0', source: 'https://commons.wikimedia.org/wiki/File:Milk.jpg' };
    assert.equal((await api('POST', '/api/products/import', b)).status, 200);
    const p = await Product.findOne({ name: 'حليب بقري مبستر' }).lean();
    const head = (await api('GET', `/api/products/${p._id}/breakdown`)).body.product;
    assert.equal(head.image, 'https://example.com/milk.jpg');
    assert.equal(head.imageCredit.license, 'CC BY-SA 4.0');

    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    const up = (headers) => fetch(`${base}/api/products/${p._id}/image`, { method: 'POST', headers, body: png });
    assert.equal((await up({ 'content-type': 'image/png' })).status, 401); // admin only
    assert.equal((await up({ 'content-type': 'text/plain', authorization: 'Bearer admin-test-token' })).status, 400);
    const r = await up({ 'content-type': 'image/png', authorization: 'Bearer admin-test-token' });
    assert.equal(r.status, 201);
    const { image } = await r.json();
    assert.match(image, /^\/api\/uploads\/[0-9a-f]{24}-\d+\.png$/);
    const served = await fetch(base + image);
    assert.equal(served.status, 200);
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), png);
    assert.equal((await Product.findById(p._id).lean()).image, image);
  });

  test('Arabic slugs: set once on import, lookup by slug, old URL redirect', async () => {
    await api('POST', '/api/products/import', milkBatch());
    const p = await Product.findOne({ name: 'حليب بقري مبستر' }).lean();
    assert.equal(p.slug, 'حليب-بقري-مبستر');
    assert.ok(p.keywords.includes('تكلفة لتر اللبن'));
    assert.equal((await Product.findOne({ name: 'سماد يوريا 46.5% نيتروجين' }).lean()).slug, 'سماد-يوريا-46-5-نيتروجين');
    // By slug, encoded like a browser sends it.
    const b = (await api('GET', `/api/products/${encodeURIComponent('حليب-بقري-مبستر')}/breakdown`)).body;
    assert.equal(b.product.name, 'حليب بقري مبستر');
    assert.equal(b.product.slug, 'حليب-بقري-مبستر');
    assert.equal(b.children[0].children[0].children[0].linkedProduct.slug, 'علف-مركز-19-بروتين');
    // Renaming keeps the slug.
    await Product.updateOne({ _id: p._id }, { $set: { name: 'حليب بقري مبستر كامل الدسم' } });
    await api('POST', '/api/products/import', milkBatch({ batchId: 'again' }));
    assert.equal((await Product.findById(p._id).lean()).slug, 'حليب-بقري-مبستر');
    // Old URLs redirect.
    for (const old of [String(p._id), `${p._id}.html`]) {
      const r = await fetch(`${base}/api/redirect/product/${old}`, { redirect: 'manual' });
      assert.equal(r.status, 301);
      assert.equal(decodeURI(r.headers.get('location')), '/منتج/حليب-بقري-مبستر');
    }
    assert.equal((await api('GET', `/api/products/${encodeURIComponent('مش-موجود')}/breakdown`)).status, 404);
  });

  test('admin PUT saves an unbalanced draft but refuses to publish it', async () => {
    await api('POST', '/api/products/import', milkBatch());
    const p = await Product.findOne().lean();
    const body = { ...p, category: String(p.category), status: 'published' };
    body.breakdown[0].percent = 50;
    const put = (b) =>
      fetch(`${base}/api/products/${p._id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: 'Bearer admin-test-token' },
        body: JSON.stringify(b),
      });
    const r1 = await put(body);
    assert.equal(r1.status, 400);
    assert.match((await r1.json()).message, /زيادة|باقي 5%/);
    assert.equal((await put({ ...body, status: 'draft' })).status, 200);
    assert.equal((await put({ ...body, incomplete: true })).status, 200);
  });

  test('list hides the tree and filters by status', async () => {
    await api('POST', '/api/products/import', milkBatch());
    const all = (await api('GET', '/api/products?status=published')).body;
    assert.equal(all.length, milk.products.length);
    assert.equal(all[0].breakdown, undefined);
    assert.equal((await api('GET', '/api/products?status=draft')).body.length, 0);
  });

  test('body over 1MB is rejected with 413', async () => {
    const big = milkBatch({ pad: 'x'.repeat(1_100_000) });
    assert.equal((await api('POST', '/api/products/import', big)).status, 413);
  });
});

describe('price breakdown (replica set, transaction)', () => {
  before(() => setup(true));
  after(teardown);

  test('milk imports inside a transaction', async () => {
    const r = await api('POST', '/api/products/import', milkBatch());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await ImportBatch.findOne({ batchId: milk.batchId })).transaction, true);
  });
});
