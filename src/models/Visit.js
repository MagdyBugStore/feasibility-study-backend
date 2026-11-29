const mongoose = require('mongoose');

// One page view. kind: human (from the page's beacon) | ai | search | bot (from the nginx log).
// No IPs are stored: vid is a salted daily hash used only to count unique visitors.
const visitSchema = new mongoose.Schema(
  {
    ts: { type: Date, required: true },
    day: { type: String, required: true }, // YYYY-MM-DD (UTC)
    path: { type: String, required: true },
    kind: { type: String, enum: ['human', 'ai', 'search', 'bot'], required: true },
    agent: { type: String }, // bot name (GPTBot, Googlebot…) or browser family
    vid: { type: String },
    ref: { type: String }, // referrer host
    src: { type: String, enum: ['beacon', 'log'] },
  },
  { versionKey: false }
);
visitSchema.index({ ts: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 400 }); // keep ~13 months
visitSchema.index({ day: 1, kind: 1 });

module.exports = mongoose.model('Visit', visitSchema);
