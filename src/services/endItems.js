// Every leaf of one end type that a product's price reaches, following linked products
// recursively, merged by name + spec. Each entry keeps the places it comes from.
const Product = require('../models/Product');
const { scatterThreshold, leafReason } = require('./endReasons');

const MAX_DEPTH = 12;
const round = (n, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

// Walks once and tags every reached leaf with its end type. reason = null collects all types.
async function collect(rootId, reason) {
  const threshold = scatterThreshold();
  const cache = new Map();
  const load = async (id) => {
    const key = String(id);
    if (!cache.has(key)) cache.set(key, await Product.findById(key, 'name unit breakdown').lean());
    return cache.get(key);
  };
  const found = [];
  const visit = async (id, factor, path, stack) => {
    const key = String(id);
    if (stack.has(key) || stack.size >= MAX_DEPTH) return; // cycle or too deep
    const p = await load(key);
    if (!p) return;
    const inner = new Set(stack).add(key);
    const walk = async (nodes, parentShare, trail) => {
      for (const n of nodes || []) {
        const share = (parentShare * n.percent) / 100;
        if (n.children && n.children.length) {
          await walk(n.children, share, [...trail, n.name]);
          continue;
        }
        const r = leafReason(n, threshold);
        if (r === 'linked') {
          const sub = await load(n.linkedProduct);
          if (sub && !inner.has(String(n.linkedProduct))) {
            await visit(n.linkedProduct, (factor * share) / 100, n.name === sub.name ? [...trail, n.name] : [...trail, n.name, sub.name], inner);
            continue;
          }
          if (!reason || reason === 'linked') found.push({ n, r: 'linked', share: (factor * share) / 100, path: [...trail] });
          continue;
        }
        if (!reason || r === reason) found.push({ n, r, share: (factor * share) / 100, path: [...trail] });
      }
    };
    await walk(p.breakdown, 100, path);
  };
  const root = await load(rootId);
  if (!root) return null;
  await visit(rootId, 100, [], new Set());
  return { root, found };
}

// Merge leaves by name + spec, biggest share first.
function merge(found) {
  const merged = new Map();
  for (const { n, share, path } of found) {
    const k = `${n.name}|${n.spec || ''}`;
    if (!merged.has(k)) merged.set(k, { name: n.name, spec: n.spec || undefined, share: 0, places: [] });
    const m = merged.get(k);
    m.share += share;
    m.places.push({ path, share: round(share) });
  }
  const items = [...merged.values()]
    .map((m) => ({ ...m, share: round(m.share), places: m.places.sort((a, b) => b.share - a.share) }))
    .sort((a, b) => b.share - a.share);
  return { total: round(items.reduce((s, i) => s + i.share, 0), 2), count: items.length, items };
}

async function endItems(rootId, reason) {
  const c = await collect(rootId, reason);
  if (!c) return null;
  return { product: { id: String(c.root._id), name: c.root.name, unit: c.root.unit }, reason, ...merge(c.found) };
}

// Every end type at once: { labor: { total, count, items }, energy: …, … }.
const TYPES = ['labor', 'energy', 'rent', 'scattered', 'linked', 'pending'];
async function allEndItems(rootId) {
  const c = await collect(rootId, null);
  if (!c) return null;
  const types = {};
  for (const t of TYPES) types[t] = merge(c.found.filter((f) => f.r === t));
  return { product: { id: String(c.root._id), name: c.root.name, unit: c.root.unit }, types };
}

module.exports = { endItems, allEndItems };
