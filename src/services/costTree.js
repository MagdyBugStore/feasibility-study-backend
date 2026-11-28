const Product = require('../models/Product');

const THRESHOLD = Number(process.env.SCATTER_THRESHOLD || 1);
const MAX_DEPTH = 12;
const round = (n) => Math.round(n * 1000) / 1000;

// Rules agreed with client:
// - A component whose share of its DIRECT parent is < THRESHOLD% stops there => "scattered".
// - Otherwise products keep expanding; labor / energy are terminals.
// - Every terminal adds its CUMULATIVE share of the final product to the statistics
//   (pesticide 2% of corn, corn 33% of milk => 0.66% of milk).
async function buildTree(rootId) {
  const cache = new Map();
  const load = async (id) => {
    const key = String(id);
    if (!cache.has(key)) cache.set(key, await Product.findById(id).populate('category', 'name').lean());
    return cache.get(key);
  };

  const root = await load(rootId);
  if (!root) return null;

  const leaves = [];

  const expand = async (product, cumulative, path, depth) => {
    const children = [];
    for (const c of product.components || []) {
      const share = cumulative * (c.percent / 100);
      const ref = c.kind === 'product' && c.product ? await load(c.product) : null;
      const node = {
        id: String(c._id),
        name: ref ? ref.name : c.name || 'بدون اسم',
        kind: c.kind,
        productId: ref ? String(ref._id) : null,
        percent: c.percent,
        cumulative: round(share),
      };

      let terminal = null;
      if (c.percent < THRESHOLD) terminal = 'scattered';
      else if (c.kind === 'labor') terminal = 'labor';
      else if (c.kind === 'energy') terminal = 'energy';
      else if (!ref) terminal = 'unresolved';
      else if (path.includes(String(ref._id)) || depth >= MAX_DEPTH) terminal = 'unresolved';

      if (terminal) {
        node.terminal = terminal;
        leaves.push({ name: node.name, type: terminal, share });
      } else {
        node.children = await expand(ref, share, [...path, String(ref._id)], depth + 1);
      }
      children.push(node);
    }
    return children;
  };

  const children = await expand(root, 100, [String(root._id)], 0);

  const totals = { labor: 0, energy: 0, scattered: 0, unresolved: 0 };
  const byItem = {};
  for (const l of leaves) {
    totals[l.type] += l.share;
    const k = l.type + '::' + l.name;
    byItem[k] = byItem[k] || { name: l.name, type: l.type, share: 0, occurrences: 0 };
    byItem[k].share += l.share;
    byItem[k].occurrences += 1;
  }
  Object.keys(totals).forEach((k) => (totals[k] = round(totals[k])));
  const items = Object.values(byItem)
    .map((i) => ({ ...i, share: round(i.share) }))
    .sort((a, b) => b.share - a.share);

  return {
    product: {
      id: String(root._id),
      name: root.name,
      description: root.description,
      category: root.category,
      assets: root.assets || [],
    },
    threshold: THRESHOLD,
    tree: { name: root.name, kind: 'product', percent: 100, cumulative: 100, children },
    stats: { totals, items },
  };
}

module.exports = { buildTree };
