// Price breakdown: validation of a node tree and the computed view
// (share of parent, share of the whole product, children sum and gap).
// Percentages only; nothing here knows about money.

const { END_REASONS, ALIASES, VALID_ENDS, scatterThreshold, leafReason } = require('./endReasons');

const MAX_DEPTH = 8;
const MAX_NODES = 1000;
const TOLERANCE = 0.01;

const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
const round = (n, d = 4) => Math.round(n * 10 ** d) / 10 ** d;
const toNum = (v) => (typeof v === 'string' && v.trim() ? Number(v) : v);
const bool = (v) => v === true || v === 'true';

function cleanSource(src, where, errors) {
  if (src == null || src === '') return undefined;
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
  return Object.keys(out).length ? out : undefined;
}

// Validates and cleans a breakdown array.
//   linkKey:   'link' (import: product name) or 'linkedProduct' (admin: id)
//   checkLink: (value) => boolean, whether the linked product exists
// Pushes { name, message } into errors. Returns the cleaned array.
function cleanTree(nodes, { label, errors, linkKey = 'linkedProduct', checkLink = () => true, selfName }) {
  let count = 0;
  const walk = (list, path, depth) => {
    if (!Array.isArray(list)) {
      errors.push({ name: label, message: `${path || 'breakdown'}: لازم تكون array` });
      return [];
    }
    if (depth > MAX_DEPTH) {
      errors.push({ name: label, message: `${path}: أقصى عمق للشجرة ${MAX_DEPTH} مستويات` });
      return [];
    }
    return list.map((n, i) => {
      count += 1;
      const at = path ? `${path} › ${str(n && n.name) || i + 1}` : str(n && n.name) || String(i + 1);
      if (!n || typeof n !== 'object' || Array.isArray(n)) {
        errors.push({ name: label, message: `${at}: البند لازم يكون object` });
        return null;
      }
      const out = { name: str(n.name), order: i };
      if (!out.name) errors.push({ name: label, message: `${at}: اسم البند مطلوب` });
      for (const k of ['price', 'cost', 'amount', 'egp', 'currency'])
        if (n[k] != null) errors.push({ name: label, message: `${at}: الحقل "${k}" مرفوض، النسب بس من غير أسعار` });

      const percent = toNum(n.percent);
      if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100)
        errors.push({ name: label, message: `${at}: percent لازم يكون رقم بين 0 و100` });
      else out.percent = percent;

      const spec = str(n.spec);
      if (spec) out.spec = spec.slice(0, 300);

      if (n.quantity != null && n.quantity !== '') {
        const q = toNum(n.quantity);
        if (typeof q !== 'number' || !Number.isFinite(q) || q < 0)
          errors.push({ name: label, message: `${at}: quantity لازم يكون رقم موجب` });
        else out.quantity = q;
      }
      const qu = str(n.quantityUnit);
      if (qu) out.quantityUnit = qu;
      if (out.quantity != null && !qu)
        errors.push({ name: label, message: `${at}: quantityUnit مطلوب مع quantity` });

      if (n.estimate != null) out.estimate = bool(n.estimate);
      else if (n.source && n.source.estimate != null) out.estimate = bool(n.source.estimate);
      const source = cleanSource(n.source, label, errors);
      if (source) out.source = source;

      const link = n[linkKey];
      if (link != null && link !== '') {
        const v = str(link);
        if (selfName && v === selfName) errors.push({ name: label, message: `${at}: البند ما ينفعش يتربط بنفس المنتج` });
        else if (!checkLink(v)) errors.push({ name: label, message: `${at}: المنتج المربوط "${v}" مش موجود` });
        out[linkKey] = v;
      }

      const kids = n.children;
      const hasKids = Array.isArray(kids) && kids.length > 0;
      if (n.leaf != null) out.leaf = bool(n.leaf);
      if (out.leaf) {
        if (!spec)
          errors.push({
            name: label,
            message: `${at}: بند دقيق (leaf) من غير مواصفة. اكتب النوع بالظبط في spec، مثلًا «19% بروتين»`,
          });
        if (hasKids) errors.push({ name: label, message: `${at}: البند الدقيق (leaf) ما ينفعش يكون تحته بنود` });
      }
      const given = str(n.endReason);
      const reason = ALIASES[given] || given; // backward compatibility: profit -> labor
      if (reason) {
        if (!END_REASONS.includes(reason))
          errors.push({
            name: label,
            message: `${at}: endReason لازم يكون واحد من ${END_REASONS.join(', ')} (مشتّت ولسه محتاج تفصيل بيتحسبوا لوحدهم)`,
          });
        else if (hasKids)
          errors.push({ name: label, message: `${at}: endReason للبنود الأخيرة بس (اللي ملهاش بنود تحتها)` });
        else out.endReason = reason;
      }
      if (n.lifeYears != null && n.lifeYears !== '') {
        const y = toNum(n.lifeYears);
        if (typeof y !== 'number' || !Number.isFinite(y) || y <= 0 || y > 100)
          errors.push({ name: label, message: `${at}: lifeYears لازم يكون عدد سنين بين 0 و100` });
        else if (out.endReason !== 'rent')
          errors.push({ name: label, message: `${at}: lifeYears (مدة الإهلاك) لبنود الإهلاك بس (endReason: rent)` });
        else out.lifeYears = y;
      }
      if (kids != null && !Array.isArray(kids)) errors.push({ name: label, message: `${at}: children لازم تكون array` });
      if (hasKids) out.children = walk(kids, at, depth + 1).filter(Boolean);
      return out;
    });
  };
  const cleaned = walk(nodes, '', 1).filter(Boolean);
  if (count > MAX_NODES) errors.push({ name: label, message: `أقصى عدد بنود في المنتج ${MAX_NODES}` });
  return cleaned;
}

// Product image: http(s) URL or a file uploaded here (/api/uploads/...). '' clears it.
function cleanImage(v, label, errors) {
  if (v == null) return undefined;
  const s = str(v);
  if (!s) return '';
  if (/^\/api\/uploads\/[\w.-]+$/.test(s)) return s;
  let ok = false;
  try {
    ok = ['http:', 'https:'].includes(new URL(s).protocol);
  } catch (_) {}
  if (!ok) errors.push({ name: label, message: `image لازم تكون رابط http أو https: ${s.slice(0, 100)}` });
  return s.slice(0, 2000);
}

// Image credit: { author, license, source (http/https page of the photo) }. null/{} clears it.
function cleanImageCredit(v, label, errors) {
  if (v == null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) {
    errors.push({ name: label, message: 'imageCredit لازم يكون object فيه author و license و source' });
    return undefined;
  }
  const out = {};
  for (const k of ['author', 'license', 'source']) {
    const s = str(v[k]);
    if (s) out[k] = s.slice(0, k === 'source' ? 2000 : 200);
  }
  if (out.source) {
    let ok = false;
    try {
      ok = ['http:', 'https:'].includes(new URL(out.source).protocol);
    } catch (_) {}
    if (!ok) errors.push({ name: label, message: 'imageCredit.source لازم يكون رابط http أو https' });
  }
  return Object.keys(out).length ? out : null;
}

// Search keywords: up to 20 short phrases, trimmed, no duplicates.
function cleanKeywords(v, label, errors) {
  if (v == null) return undefined;
  if (!Array.isArray(v)) {
    errors.push({ name: label, message: 'keywords لازم تكون array من نصوص' });
    return undefined;
  }
  const out = [...new Set(v.map((k) => str(k).slice(0, 80)).filter(Boolean))];
  if (out.length > 20) errors.push({ name: label, message: 'أقصى عدد keywords هو 20' });
  return out.slice(0, 20);
}

// Cleans the «اقتراحات» list. linkKey: 'link' (import: product name) or 'linkedProduct' (admin: id).
const MAX_SUGGESTIONS = 30;
function cleanSuggestions(list, { label, errors, linkKey = 'linkedProduct', checkLink = () => true, selfName }) {
  if (list == null) return undefined;
  if (!Array.isArray(list)) {
    errors.push({ name: label, message: 'suggestions لازم تكون array' });
    return undefined;
  }
  if (list.length > MAX_SUGGESTIONS) errors.push({ name: label, message: `أقصى عدد اقتراحات ${MAX_SUGGESTIONS}` });
  return list.slice(0, MAX_SUGGESTIONS).map((s, i) => {
    const item = typeof s === 'string' ? { title: s } : s || {};
    const out = { title: str(item.title).slice(0, 200) };
    if (!out.title) errors.push({ name: label, message: `اقتراح ${i + 1}: title مطلوب` });
    const note = str(item.note);
    if (note) out.note = note.slice(0, 500);
    const link = str(item[linkKey]);
    if (link) {
      if (selfName && link === selfName) errors.push({ name: label, message: `اقتراح «${out.title}»: ما ينفعش يشاور على نفس المنتج` });
      else if (!checkLink(link)) errors.push({ name: label, message: `اقتراح «${out.title}»: المنتج المربوط "${link}" مش موجود` });
      out[linkKey] = link;
    }
    return out;
  });
}

// Every node with children whose percents do not add up to 100 (plus the root).
function findImbalances(nodes) {
  const out = [];
  const visit = (list, path) => {
    const sum = list.reduce((s, n) => s + (Number(n.percent) || 0), 0);
    if (list.length && Math.abs(sum - 100) > TOLERANCE) out.push({ path: path || 'المنتج', sum: round(sum, 2), gap: round(sum - 100, 2) });
    for (const n of list) if (n.children && n.children.length) visit(n.children, path ? `${path} › ${n.name}` : n.name);
  };
  visit(nodes || [], '');
  if (!nodes || !nodes.length) out.push({ path: 'المنتج', sum: 0, gap: -100 });
  return out;
}

// Validation message for publishing, or null.
function publishError(doc) {
  if (doc.status !== 'published' || doc.incomplete) return null;
  const bad = findImbalances(doc.breakdown);
  if (!bad.length) return null;
  const b = bad[0];
  return `مش متزن: «${b.path}» مجموعه ${b.sum}% (${b.gap < 0 ? `باقي ${-b.gap}%` : `زيادة ${b.gap}%`}). احفظه مسودة أو علّمه «غير مكتمل»`;
}

// Computed view of a product's tree. linked: Map(idString -> { _id, name, unit }).
function computeBreakdown(product, linked = new Map()) {
  const generic = [];
  const imbalances = [];
  const threshold = scatterThreshold();
  let completeness = 0;
  // Share of the product per effective end type of its leaves.
  const endTotals = { labor: 0, energy: 0, rent: 0, scattered: 0, linked: 0, pending: 0 };
  const build = (list, parentTotal, path, inheritedEstimate) =>
    [...list]
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((n) => {
        const at = path ? `${path} › ${n.name}` : n.name;
        const percentOfTotal = (parentTotal * n.percent) / 100;
        const estimate = n.estimate != null ? n.estimate : inheritedEstimate;
        const kids = n.children && n.children.length ? n.children : null;
        const node = {
          id: n._id ? String(n._id) : undefined,
          name: n.name,
          spec: n.spec || undefined,
          leaf: Boolean(n.leaf) || !kids,
          percentOfParent: round(n.percent),
          percentOfTotal: round(percentOfTotal),
          quantity: n.quantity,
          quantityUnit: n.quantityUnit,
          lifeYears: n.lifeYears,
          estimate: Boolean(estimate),
          source: n.source,
        };
        if (n.linkedProduct) {
          const l = linked.get(String(n.linkedProduct));
          if (l) node.linkedProduct = { id: String(l._id), name: l.name, unit: l.unit, slug: l.slug };
        }
        if (kids) {
          const sum = kids.reduce((s, c) => s + c.percent, 0);
          node.childrenSum = round(sum, 2);
          node.gap = round(sum - 100, 2);
          node.balanced = Math.abs(sum - 100) <= TOLERANCE;
          if (!node.balanced) imbalances.push({ path: at, sum: node.childrenSum, gap: node.gap });
          node.children = build(kids, percentOfTotal, at, estimate);
        } else {
          node.endReason = leafReason(n, threshold);
          if (VALID_ENDS.includes(node.endReason)) completeness += percentOfTotal;
          endTotals[node.endReason] += percentOfTotal;
          if (!n.spec) generic.push(at);
        }
        return node;
      });

  const list = product.breakdown || [];
  const children = build(list, 100, '', product.estimate);
  const rootSum = round(list.reduce((s, n) => s + n.percent, 0), 2);
  if (Math.abs(rootSum - 100) > TOLERANCE) imbalances.unshift({ path: 'المنتج', sum: rootSum, gap: round(rootSum - 100, 2) });
  return {
    product: {
      id: String(product._id),
      name: product.name,
      slug: product.slug,
      unit: product.unit,
      category: product.category,
      description: product.description,
      image: product.image || undefined,
      keywords: product.keywords?.length ? product.keywords : undefined,
      imageCredit: product.imageCredit || undefined,
      status: product.status,
      reviewStatus: product.reviewStatus,
      incomplete: product.incomplete,
      breakdownDate: product.breakdownDate,
      estimate: product.estimate,
      sources: product.sources,
      updatedAt: product.updatedAt,
    },
    childrenSum: rootSum,
    gap: round(rootSum - 100, 2),
    balanced: imbalances.length === 0,
    // Share of the product (%) whose branches reach a valid end (labor, energy, profit, scattered).
    completeness: round(completeness, 2),
    endTotals: Object.fromEntries(Object.entries(endTotals).map(([k, v]) => [k, round(v, 2)])),
    scatterThreshold: threshold,
    imbalances,
    genericItems: generic,
    children,
  };
}

// All linked product ids in a tree.
function linkedIds(nodes, out = new Set()) {
  for (const n of nodes || []) {
    if (n.linkedProduct) out.add(String(n.linkedProduct));
    if (n.children) linkedIds(n.children, out);
  }
  return out;
}

module.exports = { cleanKeywords, cleanImage, cleanImageCredit, cleanSuggestions, cleanTree, cleanSource, findImbalances, publishError, computeBreakdown, linkedIds, TOLERANCE };
