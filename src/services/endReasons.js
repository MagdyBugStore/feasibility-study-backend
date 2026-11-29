// Why a branch may END at a leaf.
//   Stored (set by hand / import): labor, energy, profit, rent.
//   Derived (never stored): scattered (< SCATTER_THRESHOLD % of the direct parent, wins over
//   everything), linked (continues in another product's tree), pending (not an end yet).
const END_REASONS = ['labor', 'energy', 'profit', 'rent'];
const VALID_ENDS = ['labor', 'energy', 'profit', 'rent', 'scattered'];

const scatterThreshold = () => {
  const t = Number(process.env.SCATTER_THRESHOLD);
  return Number.isFinite(t) && t >= 0 ? t : 1;
};

// Effective reason shown for a leaf.
function leafReason(n, threshold = scatterThreshold()) {
  if (Number(n.percent) < threshold) return 'scattered';
  if (n.linkedProduct) return 'linked';
  if (END_REASONS.includes(n.endReason)) return n.endReason;
  return 'pending';
}

module.exports = { END_REASONS, VALID_ENDS, scatterThreshold, leafReason };
