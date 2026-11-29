// Arabic URL slugs: «حليب بقري مبستر» -> «حليب-بقري-مبستر». Set once when a product is created
// (or first seen without one) and never changed when the name changes, so links stay stable.
const Product = require('../models/Product');

function slugify(name) {
  return String(name || '')
    .normalize('NFKC')
    .replace(/[ً-ٰٟـ]/g, '') // tashkeel and tatweel
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 80)
    .replace(/-+$/g, '');
}

// Gives the product a unique slug if it has none. Returns the slug.
async function ensureSlug(doc, opts = {}) {
  if (doc.slug) return doc.slug;
  const base = slugify(doc.name) || String(doc._id);
  let slug = base;
  for (let i = 2; await Product.exists({ slug, _id: { $ne: doc._id } }).session(opts.session || null); i += 1) slug = `${base}-${i}`;
  await Product.updateOne({ _id: doc._id, slug: { $exists: false } }, { $set: { slug } }, opts);
  return slug;
}

module.exports = { slugify, ensureSlug };
