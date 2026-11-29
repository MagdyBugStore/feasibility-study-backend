// Issue #2: adds a unique index on products.name.
// Reports duplicate names (after trimming) and stops without changing anything if any exist.
// It never deletes or renames anything: fix duplicates by hand, then run it again.
// Usage: node scripts/migrate-unique-product-name.js
require('dotenv').config();
const mongoose = require('mongoose');

(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const col = mongoose.connection.db.collection('products');
  const dups = await col
    .aggregate([
      { $group: { _id: { $trim: { input: '$name' } }, n: { $sum: 1 }, ids: { $push: '$_id' } } },
      { $match: { n: { $gt: 1 } } },
    ])
    .toArray();
  if (dups.length) {
    console.error(`Found ${dups.length} duplicate product name(s). Nothing was changed:`);
    for (const d of dups) console.error(`  "${d._id}" x${d.n}: ${d.ids.join(', ')}`);
    await mongoose.disconnect();
    process.exit(1);
  }
  const existing = await col.indexes();
  const idx = existing.find((i) => i.key && i.key.name === 1 && Object.keys(i.key).length === 1);
  if (idx && idx.unique) console.log(`Unique index already exists (${idx.name}).`);
  else {
    if (idx) {
      console.error(`A non-unique index on name exists (${idx.name}). Drop it by hand, then rerun.`);
      await mongoose.disconnect();
      process.exit(1);
    }
    await col.createIndex({ name: 1 }, { unique: true, name: 'name_1' });
    console.log('Created unique index name_1 on products.name.');
  }
  await mongoose.disconnect();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
