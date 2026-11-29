const mongoose = require('mongoose');

// Where a number came from. Every field is optional so older data stays valid.
// estimate: true marks a number that is an estimate rather than a published figure.
const sourceFields = {
  url: { type: String, trim: true },
  title: { type: String, trim: true },
  date: { type: String, trim: true },
  note: { type: String, trim: true },
};
const productSourceSchema = new mongoose.Schema(sourceFields, { _id: false });
const componentSourceSchema = new mongoose.Schema(
  { ...sourceFields, estimate: { type: Boolean } },
  { _id: false }
);

// One direct input of a product, with its share (%) of the parent's cost.
// kind:
//   product -> another product with its own tree (expanded recursively)
//   labor   -> terminal: human work (worker, vet, engineer...)
//   energy  -> terminal: energy (electricity, gas, diesel...)
//   other   -> terminal input not yet broken down (flagged if >= threshold)
const componentSchema = new mongoose.Schema({
  kind: { type: String, enum: ['product', 'labor', 'energy', 'other'], required: true },
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
  name: { type: String, trim: true },
  percent: { type: Number, required: true, min: 0, max: 100 },
  source: { type: componentSourceSchema, default: undefined },
});

const productSchema = new mongoose.Schema(
  {
    // Unique since issue #2. Run scripts/migrate-unique-product-name.js on existing data first.
    name: { type: String, required: true, trim: true, unique: true },
    category: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', required: true },
    description: { type: String, default: '' },
    assets: [{ type: String, trim: true }],
    components: [componentSchema],
    sources: { type: [productSourceSchema], default: undefined },
    lastImportedAt: { type: Date },
    importBatchId: { type: String, trim: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Product', productSchema);
