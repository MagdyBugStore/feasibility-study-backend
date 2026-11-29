# Legacy cost-origin data (archived, do not run)

Old "cost origin" model (components: product / labor / energy / other), from before the
price-breakdown rebuild. Kept for reference only: `seed.js` and Bilal's batches (PR #1, 59 products).
These scripts write the old shape and would wipe data; they are not wired into package.json.

Products that were live in that shape were moved to the `products_legacy` collection by
`scripts/archive-legacy-products.js` (a mongodump backup is taken first). Nothing was deleted.
