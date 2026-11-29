const mongoose = require('mongoose');
const Category = require('../models/Category');
const Product = require('../models/Product');
const ImportBatch = require('../models/ImportBatch');
const { ensureSlug } = require('./slug');

// Bulk import (issue #2, price-breakdown shape since the rebuild). Everything is validated in memory against the batch plus
// the current database before the first write, so a batch either fully applies or
// changes nothing. On a replica set the writes also run inside a transaction.

const { cleanTree, cleanSource, publishError, cleanSuggestions, cleanImage, cleanImageCredit, cleanKeywords } = require('./breakdown');

const MAX_PRODUCTS = 2000;
const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());

// Collects every `link` (product name) in a raw tree.
function rawLinks(nodes, out = []) {
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (n && typeof n === 'object') {
      if (str(n.link)) out.push(str(n.link));
      if (Array.isArray(n.children)) rawLinks(n.children, out);
    }
  }
  return out;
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

  // First pass: names only, so links can point anywhere in the batch
  const batchNames = new Set();
  rawProducts.forEach((p) => {
    const name = str(p && p.name);
    if (!name) return;
    if (batchNames.has(name)) errors.push({ name, message: 'المنتج مكرر داخل الدفعة' });
    batchNames.add(name);
  });

  const linkNames = new Set();
  const productCatNames = new Set();
  for (const p of rawProducts) {
    if (p && typeof p === 'object') {
      rawLinks(p.breakdown).forEach((l) => linkNames.add(l));
      if (Array.isArray(p.suggestions)) p.suggestions.forEach((s) => s && str(s.link) && linkNames.add(str(s.link)));
      if (str(p.category)) productCatNames.add(str(p.category));
    }
  }

  const [dbCats, dbProducts] = await Promise.all([
    Category.find({ name: { $in: [...new Set([...catNames, ...productCatNames])] } }, 'name').lean(),
    Product.find({ name: { $in: [...new Set([...batchNames, ...linkNames])] } }, 'name').lean(),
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

    const unit = str(p.unit);
    if (!unit) errors.push({ name: label, message: 'unit مطلوب (لتر، كيلو، رغيف…)' });
    const status = p.status == null ? 'published' : str(p.status);
    if (!['draft', 'published'].includes(status))
      errors.push({ name: label, message: 'status لازم يكون draft أو published' });

    if (p.components != null)
      errors.push({ name: label, message: 'الشكل القديم (components) اتلغى. ابعت شجرة breakdown: مراحل ← مجموعات ← بنود دقيقة' });
    if (p.sources != null && !Array.isArray(p.sources)) errors.push({ name: label, message: 'sources لازم تكون array' });
    if (!Array.isArray(p.breakdown) || !p.breakdown.length) {
      errors.push({ name: label, message: 'breakdown مطلوبة: مراحل المنتج ونسبها' });
      return;
    }

    const breakdown = cleanTree(p.breakdown, {
      label,
      errors,
      linkKey: 'link',
      selfName: name,
      checkLink: (v) => batchNames.has(v) || dbProductNames.has(v),
    });

    const doc = {
      name,
      category,
      unit,
      status,
      incomplete: p.incomplete === true || p.incomplete === 'true',
      breakdownDate: str(p.breakdownDate) || undefined,
      estimate: p.estimate === true || p.estimate === 'true',
      description: p.description == null ? undefined : str(p.description),
      image: cleanImage(p.image, label, errors),
      keywords: cleanKeywords(p.keywords, label, errors),
      imageCredit: cleanImageCredit(p.imageCredit, label, errors),
      sources: Array.isArray(p.sources)
        ? p.sources.map((s) => cleanSource(s, label, errors)).filter(Boolean)
        : undefined,
      breakdown,
      suggestions: cleanSuggestions(p.suggestions, {
        label,
        errors,
        linkKey: 'link',
        selfName: name,
        checkLink: (v) => batchNames.has(v) || dbProductNames.has(v),
      }),
    };
    const pub = publishError(doc);
    if (pub) errors.push({ name: label, message: pub });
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

// Visitors may only ADD products: never change an existing product or category. What they send goes
// live as sent (published by default), marked reviewStatus 'pending' so the owner can review it later.
function applyPublicRules(plan, errors) {
  if (plan.products.length > MAX_PUBLIC_PRODUCTS)
    errors.push({ name: 'products', message: `أقصى عدد للزوار ${MAX_PUBLIC_PRODUCTS} منتج في الدفعة` });
  for (const p of plan.products) {
    if (plan.existingProducts.has(p.name))
      errors.push({ name: p.name, message: 'فيه منتج بالاسم ده بالفعل. الزوار يقدروا يضيفوا منتجات جديدة بس، فابعته باسم تاني' });
    p.reviewStatus = 'pending';
    p.submittedBy = 'public';
  }
  plan.categories = plan.categories.map((c) => (plan.existingCategories.has(c.name) ? { name: c.name } : c));
}

function linkNames(nodes, out = []) {
  for (const n of nodes) {
    if (n.link) out.push(n.link);
    if (n.children) linkNames(n.children, out);
  }
  return out;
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

  // Pass 1: upsert every product without its tree so all ids exist.
  const ids = {};
  const createdNames = [];
  const updatedNames = [];
  for (const p of plan.products) {
    const set = {
      category: catIds[p.category],
      unit: p.unit,
      status: p.status,
      incomplete: p.incomplete,
      estimate: p.estimate,
      importBatchId: plan.batchId,
      lastImportedAt: now,
    };
    if (p.breakdownDate !== undefined) set.breakdownDate = p.breakdownDate;
    if (p.reviewStatus) {
      set.reviewStatus = p.reviewStatus;
      set.submittedBy = p.submittedBy;
    }
    if (p.description !== undefined) set.description = p.description;
    if (p.image !== undefined) set.image = p.image;
    if (p.keywords !== undefined) set.keywords = p.keywords;
    if (p.imageCredit !== undefined) set.imageCredit = p.imageCredit || undefined;
    if (p.sources !== undefined) set.sources = p.sources;
    const doc = await Product.findOneAndUpdate(
      { name: p.name },
      { $set: set, $setOnInsert: { name: p.name, breakdown: [] } },
      { upsert: true, returnDocument: 'after', runValidators: true, ...opts }
    );
    ids[p.name] = doc._id;
    await ensureSlug(doc, opts);
    (plan.existingProducts.has(p.name) ? updatedNames : createdNames).push(p.name);
  }

  // Pass 2: resolve links (batch first, then the database) and write each tree.
  const outside = [
    ...new Set(plan.products.flatMap((p) => [...linkNames(p.breakdown), ...(p.suggestions || []).map((s) => s.link).filter(Boolean)])),
  ].filter((n) => !ids[n]);
  if (outside.length) {
    const found = await Product.find({ name: { $in: outside } }, 'name', opts).lean();
    for (const f of found) ids[f.name] = f._id;
  }
  const resolve = (nodes) =>
    nodes.map(({ link, children, ...n }) => {
      const out = { ...n };
      if (link) {
        if (!ids[link]) throw new Error(`المنتج المربوط "${link}" اختفى أثناء الاستيراد`);
        out.linkedProduct = ids[link];
      }
      if (children) out.children = resolve(children);
      return out;
    });
  for (const p of plan.products) {
    await Product.updateOne(
      { _id: ids[p.name] },
      {
        $set: {
          breakdown: resolve(p.breakdown),
          ...(p.suggestions !== undefined && {
            suggestions: p.suggestions.map(({ link, ...s }) => (link ? { ...s, linkedProduct: ids[link] } : s)),
          }),
        },
      },
      { runValidators: true, ...opts }
    );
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

const MAX_PUBLIC_PRODUCTS = 50;

async function runImport(body, { tokenName = 'unknown', isPublic = false } = {}) {
  const dryRun = body && (body.dryRun === true || body.dryRun === 'true');
  // Visitor batches get their own namespace so they can never overwrite a team batch summary.
  if (isPublic && body && typeof body === 'object' && !Array.isArray(body) && typeof body.batchId === 'string' && body.batchId.trim())
    body = { ...body, batchId: `public:${body.batchId.trim()}` };
  const batchId = body && typeof body.batchId === 'string' ? body.batchId.trim() : null;
  const { errors, plan } = await validateBatch(body);
  if (isPublic && plan) applyPublicRules(plan, errors);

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
  return { status: 200, body: { batchId, dryRun: false, ...counts, ...(isPublic && { review: 'pending' }), errors: [] } };
}

module.exports = { runImport, validateBatch };
