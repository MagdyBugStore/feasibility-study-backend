const mongoose = require('mongoose');
const Category = require('../models/Category');
const Product = require('../models/Product');
const ImportBatch = require('../models/ImportBatch');

// Bulk import (issue #2). Everything is validated in memory against the batch plus
// the current database before the first write, so a batch either fully applies or
// changes nothing. On a replica set the writes also run inside a transaction.

const KINDS = ['product', 'labor', 'energy', 'other'];
const MAX_PRODUCTS = 2000;
const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
const round2 = (n) => Math.round(n * 100) / 100;

function cleanSource(src, where, errors, { estimate = false } = {}) {
  if (src == null) return undefined;
  if (typeof src !== 'object' || Array.isArray(src)) {
    errors.push({ name: where, message: 'المصدر لازم يكون object' });
    return undefined;
  }
  const out = {};
  for (const k of ['url', 'title', 'date', 'note']) {
    const v = str(src[k]);
    if (v) out[k] = v.slice(0, 2000);
  }
  if (out.url) {
    let ok = false;
    try {
      ok = ['http:', 'https:'].includes(new URL(out.url).protocol);
    } catch (_) {}
    if (!ok) errors.push({ name: where, message: `رابط المصدر لازم يكون http أو https: ${out.url}` });
  }
  if (estimate && src.estimate != null) out.estimate = src.estimate === true || src.estimate === 'true';
  return Object.keys(out).length ? out : undefined;
}

// Validates the whole batch. Returns { errors, plan } where plan is ready to write.
async function validateBatch(body) {
  const errors = [];
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return { errors: [{ name: '', message: 'جسم الطلب لازم يكون JSON object' }] };

  const batchId = str(body.batchId);
  if (!batchId) errors.push({ name: 'batchId', message: 'batchId مطلوب' });
  else if (batchId.length > 200) errors.push({ name: 'batchId', message: 'batchId طويل جدا' });

  const rawCats = body.categories == null ? [] : body.categories;
  const rawProducts = body.products;
  if (!Array.isArray(rawCats)) errors.push({ name: 'categories', message: 'categories لازم تكون array' });
  if (!Array.isArray(rawProducts) || !rawProducts.length)
    errors.push({ name: 'products', message: 'products لازم تكون array فيها منتج واحد على الأقل' });
  else if (rawProducts.length > MAX_PRODUCTS)
    errors.push({ name: 'products', message: `أقصى عدد في الدفعة ${MAX_PRODUCTS} منتج` });
  if (errors.length) return { errors };

  // Categories in the batch
  const categories = [];
  const catNames = new Set();
  rawCats.forEach((c, i) => {
    const name = str(c && c.name);
    if (!name) return errors.push({ name: `categories[${i}]`, message: 'اسم التصنيف مطلوب' });
    if (catNames.has(name)) return errors.push({ name, message: 'التصنيف مكرر داخل الدفعة' });
    catNames.add(name);
    const doc = { name };
    if (c.description != null) doc.description = str(c.description);
    if (c.order != null) {
      if (!Number.isFinite(Number(c.order))) errors.push({ name, message: 'order لازم يكون رقم' });
      else doc.order = Number(c.order);
    }
    categories.push(doc);
  });

  // Products in the batch (first pass: names only, so refs can point anywhere in the batch)
  const batchNames = new Set();
  rawProducts.forEach((p, i) => {
    const name = str(p && p.name);
    if (!name) return;
    if (batchNames.has(name)) errors.push({ name, message: 'المنتج مكرر داخل الدفعة' });
    batchNames.add(name);
  });

  const refNames = new Set();
  const productCatNames = new Set();
  for (const p of rawProducts) {
    if (p && Array.isArray(p.components))
      for (const c of p.components) if (c && c.kind === 'product' && str(c.ref)) refNames.add(str(c.ref));
    if (p && str(p.category)) productCatNames.add(str(p.category));
  }

  const [dbCats, dbProducts] = await Promise.all([
    Category.find({ name: { $in: [...new Set([...catNames, ...productCatNames])] } }, 'name').lean(),
    Product.find({ name: { $in: [...new Set([...batchNames, ...refNames])] } }, 'name').lean(),
  ]);
  const dbCatNames = new Set(dbCats.map((c) => c.name));
  const dbProductNames = new Set(dbProducts.map((p) => p.name));

  // Second pass: full validation of each product
  const products = [];
  rawProducts.forEach((p, i) => {
    if (!p || typeof p !== 'object') return errors.push({ name: `products[${i}]`, message: 'المنتج لازم يكون object' });
    const name = str(p.name);
    const label = name || `products[${i}]`;
    if (!name) errors.push({ name: label, message: 'اسم المنتج مطلوب' });

    const category = str(p.category);
    if (!category) errors.push({ name: label, message: 'التصنيف مطلوب' });
    else if (!catNames.has(category) && !dbCatNames.has(category))
      errors.push({ name: label, message: `التصنيف "${category}" مش موجود في الدفعة ولا في القاعدة` });

    if (p.assets != null && !Array.isArray(p.assets)) errors.push({ name: label, message: 'assets لازم تكون array' });
    if (p.sources != null && !Array.isArray(p.sources)) errors.push({ name: label, message: 'sources لازم تكون array' });

    const comps = Array.isArray(p.components) ? p.components : null;
    if (!comps || !comps.length) {
      errors.push({ name: label, message: 'components مطلوبة ومجموع نسبها 100' });
      return;
    }

    const components = [];
    let sum = 0;
    comps.forEach((c, j) => {
      const where = `${label} › مكوّن ${j + 1}`;
      if (!c || typeof c !== 'object') return errors.push({ name: label, message: `${where}: لازم يكون object` });
      if (!KINDS.includes(c.kind))
        errors.push({ name: label, message: `${where}: kind لازم يكون واحد من ${KINDS.join(', ')}` });
      const percent = typeof c.percent === 'string' && c.percent.trim() ? Number(c.percent) : c.percent;
      if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100)
        errors.push({ name: label, message: `${where}: percent لازم يكون رقم بين 0 و100` });
      else sum += percent;

      const comp = { kind: c.kind, percent };
      if (c.kind === 'product') {
        const ref = str(c.ref);
        if (!ref) errors.push({ name: label, message: `${where}: مكوّن من نوع product لازم يكون له ref` });
        else if (!batchNames.has(ref) && !dbProductNames.has(ref))
          errors.push({ name: label, message: `${where}: المرجع "${ref}" مش موجود في القاعدة ولا في الدفعة` });
        else if (ref === name) errors.push({ name: label, message: `${where}: المنتج ما ينفعش يشاور على نفسه` });
        comp.ref = ref;
      } else {
        const cname = str(c.name);
        if (!cname) errors.push({ name: label, message: `${where}: اسم المكوّن مطلوب` });
        comp.name = cname;
      }
      const source = cleanSource(c.source, label, errors, { estimate: true });
      if (source) comp.source = source;
      components.push(comp);
    });

    if (Math.abs(sum - 100) > 0.01)
      errors.push({ name: label, message: `مجموع النسب لازم يساوي 100 (الحالي ${round2(sum)})` });

    const doc = {
      name,
      category,
      description: p.description == null ? undefined : str(p.description),
      assets: Array.isArray(p.assets) ? p.assets.map(str).filter(Boolean) : undefined,
      sources: Array.isArray(p.sources)
        ? p.sources.map((s) => cleanSource(s, label, errors)).filter(Boolean)
        : undefined,
      components,
    };
    products.push(doc);
  });

  return {
    errors,
    plan: {
      batchId,
      categories,
      products,
      existingProducts: dbProductNames,
      existingCategories: dbCatNames,
    },
  };
}

async function supportsTransactions() {
  try {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    return Boolean(hello.setName || hello.msg === 'isdbgrid');
  } catch (_) {
    return false;
  }
}

async function applyPlan(plan, { tokenName, session }) {
  const now = new Date();
  const opts = session ? { session } : {};
  const catIds = {};

  let categoriesCreated = 0;
  for (const c of plan.categories) {
    const { name, ...fields } = c;
    const doc = await Category.findOneAndUpdate(
      { name },
      Object.keys(fields).length ? { $set: fields, $setOnInsert: { name } } : { $setOnInsert: { name } },
      { upsert: true, returnDocument: 'after', runValidators: true, ...opts }
    );
    catIds[name] = doc._id;
    if (!plan.existingCategories.has(name)) categoriesCreated += 1;
  }
  const missingCats = [...new Set(plan.products.map((p) => p.category))].filter((n) => !catIds[n]);
  if (missingCats.length) {
    const found = await Category.find({ name: { $in: missingCats } }, 'name', opts).lean();
    for (const c of found) catIds[c.name] = c._id;
  }

  // Pass 1: upsert every product without components so all ids exist.
  const ids = {};
  const createdNames = [];
  const updatedNames = [];
  for (const p of plan.products) {
    const set = { category: catIds[p.category], importBatchId: plan.batchId, lastImportedAt: now };
    if (p.description !== undefined) set.description = p.description;
    if (p.assets !== undefined) set.assets = p.assets;
    if (p.sources !== undefined) set.sources = p.sources;
    const doc = await Product.findOneAndUpdate(
      { name: p.name },
      { $set: set, $setOnInsert: { name: p.name, components: [] } },
      { upsert: true, returnDocument: 'after', runValidators: true, ...opts }
    );
    ids[p.name] = doc._id;
    (plan.existingProducts.has(p.name) ? updatedNames : createdNames).push(p.name);
  }

  // Pass 2: resolve refs (batch first, then the database) and write components.
  const outside = [
    ...new Set(plan.products.flatMap((p) => p.components.filter((c) => c.ref && !ids[c.ref]).map((c) => c.ref))),
  ];
  if (outside.length) {
    const found = await Product.find({ name: { $in: outside } }, 'name', opts).lean();
    for (const f of found) ids[f.name] = f._id;
  }
  for (const p of plan.products) {
    const components = p.components.map(({ ref, ...c }) => {
      if (c.kind !== 'product') return c;
      if (!ids[ref]) throw new Error(`المرجع "${ref}" اختفى أثناء الاستيراد`);
      return { ...c, product: ids[ref] };
    });
    await Product.updateOne({ _id: ids[p.name] }, { $set: { components } }, { runValidators: true, ...opts });
  }

  await ImportBatch.findOneAndUpdate(
    { batchId: plan.batchId },
    {
      $set: {
        tokenName,
        created: createdNames.length,
        updated: updatedNames.length,
        categoriesCreated,
        createdNames,
        updatedNames,
        categoryNames: plan.categories.map((c) => c.name),
        transaction: Boolean(session),
        importedAt: now,
      },
    },
    { upsert: true, ...opts }
  );

  return { created: createdNames.length, updated: updatedNames.length, categoriesCreated };
}

async function runImport(body, { tokenName = 'unknown' } = {}) {
  const dryRun = body && (body.dryRun === true || body.dryRun === 'true');
  const batchId = body && typeof body.batchId === 'string' ? body.batchId.trim() : null;
  const { errors, plan } = await validateBatch(body);

  if (errors.length) {
    return { status: 400, body: { batchId, dryRun, created: 0, updated: 0, categoriesCreated: 0, errors } };
  }

  if (dryRun) {
    const created = plan.products.filter((p) => !plan.existingProducts.has(p.name)).length;
    return {
      status: 200,
      body: {
        batchId,
        dryRun: true,
        created,
        updated: plan.products.length - created,
        categoriesCreated: plan.categories.filter((c) => !plan.existingCategories.has(c.name)).length,
        errors: [],
      },
    };
  }

  let counts;
  if (await supportsTransactions()) {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        counts = await applyPlan(plan, { tokenName, session });
      });
    } finally {
      await session.endSession();
    }
  } else {
    counts = await applyPlan(plan, { tokenName });
  }
  return { status: 200, body: { batchId, dryRun: false, ...counts, errors: [] } };
}

module.exports = { runImport, validateBatch };
