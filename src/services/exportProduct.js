// A product (and, recursively, every product it links to) in the exact shape
// POST /api/products/import takes, so it can be read, edited and re-imported.
const Product = require('../models/Product');

const MAX_PRODUCTS = 200;

function exportNode(n, names) {
  const out = { name: n.name };
  if (n.spec) out.spec = n.spec;
  out.percent = n.percent;
  if (n.quantity != null) {
    out.quantity = n.quantity;
    out.quantityUnit = n.quantityUnit;
  }
  if (n.leaf) out.leaf = true;
  if (n.estimate != null) out.estimate = n.estimate;
  if (n.endReason) out.endReason = n.endReason;
  if (n.lifeYears != null) out.lifeYears = n.lifeYears;
  if (n.source && Object.keys(n.source).length) out.source = n.source;
  if (n.linkedProduct && names.get(String(n.linkedProduct))) out.link = names.get(String(n.linkedProduct));
  if (n.children && n.children.length)
    out.children = [...n.children].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((c) => exportNode(c, names));
  return out;
}

function links(nodes, out = []) {
  for (const n of nodes || []) {
    if (n.linkedProduct) out.push(String(n.linkedProduct));
    if (n.children) links(n.children, out);
  }
  return out;
}

async function exportProduct(id, { withLinked = true } = {}) {
  const docs = new Map();
  const queue = [String(id)];
  while (queue.length && docs.size < MAX_PRODUCTS) {
    const key = queue.shift();
    if (docs.has(key)) continue;
    const p = await Product.findById(key).populate('category', 'name').lean();
    if (!p) continue;
    docs.set(key, p);
    if (withLinked) queue.push(...links(p.breakdown).filter((l) => !docs.has(l)));
  }
  const root = docs.get(String(id));
  if (!root) return null;
  // Names of every linked product (even ones not exported), so `link` always resolves.
  const linkIds = [
    ...new Set([...docs.values()].flatMap((p) => [...links(p.breakdown), ...(p.suggestions || []).map((s) => s.linkedProduct).filter(Boolean).map(String)])),
  ];
  const names = new Map(
    (await Product.find({ _id: { $in: linkIds } }, 'name').lean()).map((p) => [String(p._id), p.name])
  );
  const products = [...docs.values()].map((p) => {
    const out = {
      name: p.name,
      category: p.category?.name,
      unit: p.unit,
      status: p.status,
      breakdownDate: p.breakdownDate,
      estimate: p.estimate,
      description: p.description || undefined,
      image: p.image || undefined,
      keywords: p.keywords?.length ? p.keywords : undefined,
      imageCredit: p.imageCredit || undefined,
    };
    if (p.incomplete) out.incomplete = true;
    if (p.sources && p.sources.length) out.sources = p.sources;
    if (p.suggestions && p.suggestions.length)
      out.suggestions = p.suggestions.map((s) => {
        const o = { title: s.title };
        if (s.note) o.note = s.note;
        if (s.linkedProduct && names.get(String(s.linkedProduct))) o.link = names.get(String(s.linkedProduct));
        return o;
      });
    out.breakdown = [...(p.breakdown || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((n) => exportNode(n, names));
    return out;
  });
  return {
    batchId: `export-${root.name}-${new Date().toISOString().slice(0, 10)}`,
    dryRun: true,
    categories: [...new Set(products.map((p) => p.category).filter(Boolean))].map((name) => ({ name })),
    products,
  };
}

module.exports = { exportProduct };
