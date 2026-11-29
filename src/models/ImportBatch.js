const mongoose = require('mongoose');

// Summary of the latest run of each import batchId (GET /api/products/import/:batchId).
const importBatchSchema = new mongoose.Schema(
  {
    batchId: { type: String, required: true, trim: true, unique: true },
    tokenName: { type: String },
    created: { type: Number, default: 0 },
    updated: { type: Number, default: 0 },
    categoriesCreated: { type: Number, default: 0 },
    createdNames: [String],
    updatedNames: [String],
    categoryNames: [String],
    transaction: { type: Boolean, default: false },
    importedAt: { type: Date },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ImportBatch', importBatchSchema);
