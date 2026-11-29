// Why a branch may END at a leaf.
//   Stored (set by hand / import): labor, energy, rent. Profit is the owner's return for their
//   work, so it counts as labor (an incoming 'profit' is converted to 'labor').
//   Derived (never stored): scattered (< SCATTER_THRESHOLD % of the direct parent, wins over
//   everything), linked (continues in another product's tree), pending (not an end yet).
const END_REASONS = ['labor', 'energy', 'rent'];
const ALIASES = { profit: 'labor' };
const VALID_ENDS = ['labor', 'energy', 'rent', 'scattered'];

const scatterThreshold = () => {
  const t = Number(process.env.SCATTER_THRESHOLD);
  return Number.isFinite(t) && t >= 0 ? t : 1;
};

// Effective reason shown for a leaf.
function leafReason(n, threshold = scatterThreshold()) {
  if (Number(n.percent) < threshold) return 'scattered';
  if (n.linkedProduct) return 'linked';
  const r = ALIASES[n.endReason] || n.endReason;
  if (END_REASONS.includes(r)) return r;
  return 'pending';
}

module.exports = { END_REASONS, ALIASES, VALID_ENDS, scatterThreshold, leafReason };
