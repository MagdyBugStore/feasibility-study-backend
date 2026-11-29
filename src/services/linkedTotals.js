// Completeness and end totals that follow `linkedProduct` recursively: a linked leaf's share
// is split the way the linked product's own price is split. Cycles and missing links stay "linked".
const Product = require('../models/Product');
const { VALID_ENDS, scatterThreshold, leafReason } = require('./endReasons');

const KEYS = ['labor', 'energy', 'rent', 'profit', 'scattered', 'linked', 'pending'];
const MAX_DEPTH = 12;
const empty = () => Object.fromEntries(KEYS.map((k) => [k, 0]));
const round = (n) => Math.round(n * 100) / 100;

async function totalsFor(id, ctx = { cache: new Map(), stack: new Set(), threshold: scatterThreshold() }, doc) {
  const key = String(id);
  if (ctx.cache.has(key)) return ctx.cache.get(key);
  if (ctx.stack.has(key) || ctx.stack.size >= MAX_DEPTH) return null; // cycle or too deep
  const p = doc || (await Product.findById(key, 'breakdown').lean());
  if (!p) return null;
  ctx.stack.add(key);
  const totals = empty();
  const walk = async (nodes, parentTotal) => {
    for (const n of nodes || []) {
      const share = (parentTotal * n.percent) / 100;
      if (n.children && n.children.length) {
        await walk(n.children, share);
        continue;
      }
      const reason = leafReason(n, ctx.threshold);
      if (reason === 'linked') {
        const sub = await totalsFor(n.linkedProduct, ctx);
        if (!sub) totals.linked += share;
        else for (const k of KEYS) totals[k] += (share * sub.endTotals[k]) / 100;
      } else totals[reason] += share;
    }
  };
  await walk(p.breakdown, 100);
  ctx.stack.delete(key);
  const out = {
    endTotals: totals,
    completeness: VALID_ENDS.reduce((s, k) => s + totals[k], 0),
  };
  ctx.cache.set(key, out);
  return out;
}

// Rounded result for the API.
async function linkedTotals(product) {
  const t = await totalsFor(product._id, undefined, product);
  if (!t) return null;
  return {
    completeness: round(t.completeness),
    endTotals: Object.fromEntries(KEYS.map((k) => [k, round(t.endTotals[k])])),
  };
}

module.exports = { linkedTotals, totalsFor };
