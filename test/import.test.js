// Run: npm test   (uses mongodb-memory-server; no real database needed)
const { test, before, after, beforeEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer, MongoMemoryReplSet } = require('mongodb-memory-server');
const mongoose = require('mongoose');

process.env.ADMIN_TOKEN = 'admin-test-token';
process.env.IMPORT_API_TOKENS = 'bilal:bilal-test-token,agent1:agent-test-token';
process.env.IMPORT_RATE_LIMIT = '1000';

const app = require('../src/app');
const Category = require('../src/models/Category');
const Product = require('../src/models/Product');

let mongod, server, base;

const api = async (method, path, body, token = 'bilal-test-token') => {
  const headers = { 'content-type': 'application/json' };
  if (token) headers['x-api-token'] = token;
  const r = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};

const batch = (over = {}) => ({
  batchId: 'batch-test-1',
  categories: [{ name: 'زيوت وسكر', description: 'السكر والزيوت', order: 9 }],
  products: [
    // Refers to a product that comes LATER in the same batch.
    {
      name: '  سكر مكرر (بنجر)  ',
      category: 'زيوت وسكر',
      description: 'سكر أبيض من البنجر',
      assets: ['مصنع سكر'],
      sources: [{ url: 'https://www.egyin.com/article/149682/', title: 'إيجي إن', date: '2026-09-26' }],
      components: [
        { kind: 'product', ref: 'بنجر السكر', percent: 72, source: { url: 'https://almalnews.com/2108216/', date: '2026-04-14' } },
        { kind: 'energy', name: 'بخار ووقود المصنع', percent: 8, source: { note: 'تقديري', estimate: true } },
        { kind: 'labor', name: 'عمالة المصنع', percent: 20 },
      ],
    },
    {
      name: 'بنجر السكر',
      category: 'زيوت وسكر',
      components: [
        { kind: 'other', name: 'إيجار الأرض', percent: 60.5 },
        { kind: 'labor', name: 'عامل زراعة', percent: 39.5 },
      ],
    },
  ],
  ...over,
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

describe('import (standalone mongod, in-memory validation)', () => {
  before(() => setup(false));
  after(teardown);
  beforeEach(async () => {
    await mongoose.connection.db.dropDatabase();
    await Product.syncIndexes();
    await Category.syncIndexes();
  });

  test('rejects a missing or wrong token', async () => {
    assert.equal((await api('POST', '/api/products/import', batch(), null)).status, 401);
    assert.equal((await api('POST', '/api/products/import', batch(), 'nope')).status, 401);
  });

  test('valid batch with a same-batch ref (out of order) imports and links', async () => {
    const r = await api('POST', '/api/products/import', batch());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body, { batchId: 'batch-test-1', dryRun: false, created: 2, updated: 0, categoriesCreated: 1, errors: [] });

    const sugar = await Product.findOne({ name: 'سكر مكرر (بنجر)' }).lean();
    const beet = await Product.findOne({ name: 'بنجر السكر' }).lean();
    assert.ok(sugar && beet, 'names are trimmed');
    assert.equal(String(sugar.components[0].product), String(beet._id));
    assert.equal(sugar.components[1].source.estimate, true);
    assert.equal(sugar.sources[0].title, 'إيجي إن');
    assert.equal(sugar.importBatchId, 'batch-test-1');
    assert.ok(sugar.lastImportedAt instanceof Date);

    const s = await api('GET', '/api/products/import/batch-test-1');
    assert.equal(s.status, 200);
    assert.equal(s.body.productCount, 2);
    assert.equal(s.body.tokenName, 'bilal');
  });

  test('ADMIN_TOKEN also works (Bearer)', async () => {
    const r = await fetch(base + '/api/products/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer admin-test-token' },
      body: JSON.stringify(batch({ dryRun: true })),
    });
    assert.equal(r.status, 200);
  });

  test('batch summing to 99 is rejected and nothing is written', async () => {
    const b = batch();
    b.products[1].components[1].percent = 38.5; // 60.5 + 38.5 = 99
    const r = await api('POST', '/api/products/import', b);
    assert.equal(r.status, 400);
    assert.equal(r.body.errors.length, 1);
    assert.equal(r.body.errors[0].name, 'بنجر السكر');
    assert.match(r.body.errors[0].message, /99/);
    assert.equal(await Product.countDocuments(), 0);
    assert.equal(await Category.countDocuments(), 0);
  });

  test('missing ref is rejected and nothing is written', async () => {
    const b = batch();
    b.products[0].components[0].ref = 'منتج مش موجود';
    const r = await api('POST', '/api/products/import', b);
    assert.equal(r.status, 400);
    assert.match(r.body.errors[0].message, /منتج مش موجود/);
    assert.equal(await Product.countDocuments(), 0);
  });

  test('ref to a product already in the database resolves', async () => {
    assert.equal((await api('POST', '/api/products/import', batch())).status, 200);
    const r = await api('POST', '/api/products/import', {
      batchId: 'batch-test-2',
      products: [
        { name: 'حلويات', category: 'زيوت وسكر', components: [{ kind: 'product', ref: 'سكر مكرر (بنجر)', percent: 100 }] },
      ],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.created, 1);
  });

  test('re-import is idempotent', async () => {
    assert.equal((await api('POST', '/api/products/import', batch())).status, 200);
    const first = await Product.find().sort({ name: 1 }).lean();
    const r = await api('POST', '/api/products/import', batch());
    assert.equal(r.status, 200);
    assert.equal(r.body.created, 0);
    assert.equal(r.body.updated, 2);
    assert.equal(r.body.categoriesCreated, 0);
    const second = await Product.find().sort({ name: 1 }).lean();
    assert.equal(second.length, 2);
    assert.equal(await Category.countDocuments(), 1);
    for (let i = 0; i < first.length; i++) {
      assert.equal(String(first[i]._id), String(second[i]._id));
      assert.deepEqual(
        second[i].components.map((c) => [c.kind, c.name, c.percent, String(c.product || '')]),
        first[i].components.map((c) => [c.kind, c.name, c.percent, String(c.product || '')])
      );
    }
  });

  test('dryRun validates without writing', async () => {
    const r = await api('POST', '/api/products/import', batch({ dryRun: true }));
    assert.equal(r.status, 200);
    assert.equal(r.body.dryRun, true);
    assert.equal(r.body.created, 2);
    assert.equal(await Product.countDocuments(), 0);
    const bad = batch({ dryRun: true });
    bad.products[0].components[0].percent = 71;
    assert.equal((await api('POST', '/api/products/import', bad)).status, 400);
  });

  test('rejects non-http source urls, unknown category and duplicate names', async () => {
    const b = batch();
    b.products[0].sources[0].url = 'javascript:alert(1)';
    b.products[1].category = 'مش موجود';
    b.products.push({ ...b.products[1], category: 'زيوت وسكر' });
    const r = await api('POST', '/api/products/import', b);
    assert.equal(r.status, 400);
    const msgs = r.body.errors.map((e) => e.message).join('\n');
    assert.match(msgs, /http/);
    assert.match(msgs, /مش موجود/);
    assert.match(msgs, /مكرر/);
  });

  test('GET /api/products supports q, category name, updatedSince and includeSources', async () => {
    await api('POST', '/api/products/import', batch());
    const get = async (qs) => (await fetch(`${base}/api/products?${qs}`)).json();
    const byName = await get('q=' + encodeURIComponent('بنجر'));
    assert.equal(byName.length, 2);
    assert.equal(byName[0].sources, undefined);
    assert.equal(byName.find((p) => p.name.startsWith('سكر')).components[0].source, undefined);
    const withSrc = await get('includeSources=1&q=' + encodeURIComponent('سكر مكرر'));
    assert.equal(withSrc.length, 1);
    assert.equal(withSrc[0].sources.length, 1);
    assert.ok(withSrc[0].components[0].source.url);
    assert.equal((await get('category=' + encodeURIComponent('زيوت وسكر'))).length, 2);
    const cat = await Category.findOne().lean();
    assert.equal((await get('category=' + cat._id)).length, 2);
    assert.equal((await get('category=' + encodeURIComponent('غير موجود'))).length, 0);
    assert.equal((await get('updatedSince=' + new Date(Date.now() + 60000).toISOString())).length, 0);
    assert.equal((await get('updatedSince=2000-01-01')).length, 2);
    assert.equal((await fetch(`${base}/api/products?updatedSince=garbage`)).status, 400);
  });

  test('old-style products (no sources) still work through the cost tree', async () => {
    const cat = await Category.create({ name: 'قديم' });
    const p = await Product.create({ name: 'قديم', category: cat._id, components: [{ kind: 'labor', name: 'عامل', percent: 100 }] });
    const t = await (await fetch(`${base}/api/products/${p._id}/tree`)).json();
    assert.equal(t.stats.totals.labor, 100);
  });

  test('body over 1MB is rejected with 413', async () => {
    const b = batch();
    b.products[0].description = 'x'.repeat(1.1 * 1024 * 1024);
    assert.equal((await api('POST', '/api/products/import', b)).status, 413);
  });
});

describe('import (replica set, transaction)', () => {
  before(() => setup(true));
  after(teardown);

  test('valid batch imports inside a transaction', async () => {
    const r = await api('POST', '/api/products/import', batch());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.created, 2);
    const s = await api('GET', '/api/products/import/batch-test-1');
    assert.equal(s.status, 200);
    const ImportBatch = require('../src/models/ImportBatch');
    assert.equal((await ImportBatch.findOne({ batchId: 'batch-test-1' }).lean()).transaction, true);
    const again = await api('POST', '/api/products/import', batch());
    assert.equal(again.body.updated, 2);
  });
});
