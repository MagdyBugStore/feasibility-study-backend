const mongoose = require('mongoose');
const { END_REASONS } = require('../services/endReasons');

// Price breakdown model: the product's consumer price is 100%, split into stages
// (level 1), groups (level 2) and exact items (level 3+). Depth is open.
// Percentages only: there is deliberately no price / currency field anywhere.

const sourceSchema = new mongoose.Schema(
  {
    url: { type: String, trim: true },
    title: { type: String, trim: true },
    date: { type: String, trim: true },
    note: { type: String, trim: true },
  },
  { _id: false }
);

const nodeSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  // Exact type / specification, e.g. "19% بروتين". Required on nodes flagged leaf.
  spec: { type: String, trim: true },
  // Share of the DIRECT parent (0-100). Share of the whole product is computed.
  percent: { type: Number, required: true, min: 0, max: 100 },
  // Physical quantity per one product unit (not money), e.g. 0.45 كجم per لتر.
  quantity: { type: Number, min: 0 },
  quantityUnit: { type: String, trim: true },
  // إهلاك (rent) leaves only: useful life in years the owned asset's cost is spread over.
  // Missing on a rent leaf = priced at its rental value (e.g. land, which doesn't depreciate).
  lifeYears: { type: Number, min: 0, max: 100 },
  // leaf: true = an exact detailed item; must carry a spec and cannot have children.
  leaf: { type: Boolean },
  estimate: { type: Boolean },
  // Leaves only: why the branch stops here. Missing on a leaf = 'pending'.
  endReason: { type: String, enum: END_REASONS },
  source: { type: sourceSchema, default: undefined },
  // Optional link to another product's own breakdown. Browsing only: never affects math.
  linkedProduct: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
  order: { type: Number, default: 0 },
});
nodeSchema.add({ children: { type: [nodeSchema], default: undefined } });

// «اقتراحات» shown at the end of the product page: related topics for the visitor. Written first,
// researched later; once a topic has its own product page, linkedProduct points to it.
const suggestionSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    note: { type: String, trim: true },
    linkedProduct: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
  },
  { _id: false }
);

const productSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, unique: true },
    // Arabic URL slug (/منتج/<slug>), set once by services/slug.js and kept when the name changes.
    slug: { type: String, trim: true, unique: true, sparse: true },
    category: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', required: true },
    description: { type: String, default: '' },
    // Search phrases people use for this product (SEO): meta keywords, JSON-LD, «عمليات بحث مرتبطة».
    keywords: { type: [String], default: undefined },
    // Product photo: an http(s) URL, or /api/uploads/<file> for one uploaded from the dashboard.
    image: { type: String, trim: true },
    // Who made the photo and under which license (needed for CC BY / BY-SA), shown under it.
    imageCredit: {
      type: new mongoose.Schema(
        { author: { type: String, trim: true }, license: { type: String, trim: true }, source: { type: String, trim: true } },
        { _id: false }
      ),
      default: undefined,
    },
    unit: { type: String, required: true, trim: true },
    status: { type: String, enum: ['draft', 'published'], default: 'draft' },
    // Published even though some node does not sum to 100%: the web shows it as "غير مكتمل".
    incomplete: { type: Boolean, default: false },
    breakdownDate: { type: String, trim: true },
    // Product-level default for nodes that do not set estimate themselves.
    estimate: { type: Boolean, default: false },
    sources: { type: [sourceSchema], default: undefined },
    suggestions: { type: [suggestionSchema], default: undefined },
    breakdown: { type: [nodeSchema], default: [] },
    // Visitor submissions through the public import: draft + pending until the owner publishes them.
    reviewStatus: { type: String, enum: ['pending', 'approved'] },
    submittedBy: { type: String, trim: true },
    lastImportedAt: { type: Date },
    importBatchId: { type: String, trim: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Product', productSchema);
