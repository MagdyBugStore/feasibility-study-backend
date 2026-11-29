// Moves old-shape products (components, no breakdown) into `products_legacy`.
// Copy first, verify, then remove from `products`. Back up with mongodump before running.
// Usage: node scripts/archive-legacy-products.js [--dry-run]
require('dotenv').config();
const mongoose = require('mongoose');

async function run() {
  const dry = process.argv.includes('--dry-run');
  await mongoose.connect(process.env.MONGO_URI);
  const db = mongoose.connection.db;
  const filter = { $or: [{ breakdown: { $exists: false } }, { breakdown: { $size: 0 } }] };
  const docs = await db.collection('products').find(filter).toArray();
  console.log(`legacy products found: ${docs.length}${dry ? ' (dry run)' : ''}`);
  if (!docs.length || dry) return mongoose.disconnect();

  const archivedAt = new Date();
  const legacy = db.collection('products_legacy');
  for (const d of docs) await legacy.replaceOne({ _id: d._id }, { ...d, legacy: true, archivedAt }, { upsert: true });
  const ids = docs.map((d) => d._id);
  const copied = await legacy.countDocuments({ _id: { $in: ids } });
  if (copied !== docs.length) throw new Error(`copy mismatch: ${copied}/${docs.length}, nothing removed`);
  const { deletedCount } = await db.collection('products').deleteMany({ _id: { $in: ids } });
  console.log(`archived ${copied}, removed from products ${deletedCount}`);
  await mongoose.disconnect();
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
