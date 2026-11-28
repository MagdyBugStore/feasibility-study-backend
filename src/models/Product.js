const mongoose = require('mongoose');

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
});

const productSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    category: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', required: true },
    description: { type: String, default: '' },
    assets: [{ type: String, trim: true }],
    components: [componentSchema],
  },
  { timestamps: true }
);

module.exports = mongoose.model('Product', productSchema);
