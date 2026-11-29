# Bulk import API

`POST /api/products/import` adds or updates many products in one batch, with a source for every number.

## Auth

Header `X-API-Token: <token>` (or `Authorization: Bearer <token>`). Accepted tokens:

- `IMPORT_API_TOKENS="bilal:<tok>,agent1:<tok>"`: one named token per client. Logs show the name only.
- `IMPORT_API_TOKEN=<tok>`: a single token, logged as `import`.
- `ADMIN_TOKEN`: logged as `admin`.

Limits: 1MB body, 60 requests a minute per IP (`IMPORT_RATE_LIMIT`).

## Example

```bash
curl -sS https://feasibility.zad-shipping.com/api/products/import \
  -H "X-API-Token: $IMPORT_TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "dryRun": true,
    "batchId": "batch-12-2026-11-29",
    "categories": [{ "name": "زيوت وسكر", "description": "السكر والزيوت النباتية", "order": 9 }],
    "products": [{
      "name": "سكر مكرر (بنجر)",
      "category": "زيوت وسكر",
      "description": "سكر أبيض من البنجر",
      "assets": ["مصنع سكر"],
      "sources": [{ "url": "https://www.egyin.com/article/149682/", "title": "إيجي إن", "date": "2026-09-26" }],
      "components": [
        { "kind": "product", "ref": "بنجر السكر", "percent": 72,
          "source": { "url": "https://almalnews.com/2108216/", "date": "2026-04-14" } },
        { "kind": "energy", "name": "بخار ووقود المصنع", "percent": 8, "source": { "note": "تقديري", "estimate": true } },
        { "kind": "labor", "name": "عمالة المصنع", "percent": 20 }
      ]
    }]
  }'
```

Drop `"dryRun": true` to write. Response:
`{ "batchId", "dryRun", "created", "updated", "categoriesCreated", "errors": [{ "name", "message" }] }`.
Status 200 on success, 400 on a validation error, 401 on a bad token.

## Rules

- Products and categories are upserted by name (names are trimmed). Product names are unique.
- A product's `category` must be in the batch's `categories` or already in the database.
- Components with `kind: "product"` use `ref` (a product name) from the batch or the database. Order in the batch doesn't matter.
- Each product's percents must sum to 100 ±0.01; each percent is 0..100.
- Source URLs must be http or https. `estimate: true` marks an estimated number.
- All or nothing: any error means nothing is written (a transaction on a replica set; otherwise the full batch is validated before the first write).
- Every product written gets `importBatchId` and `lastImportedAt`. There is no delete through the API.

## Reading

- `GET /api/products/import/:batchId` (same tokens): summary of the latest run of that batch.
- `GET /api/products?category=<id|name>&q=<name search>&updatedSince=<ISO date>&includeSources=1`.
  Without `includeSources`, `sources` and `components[].source` are left out.

## Migration

Before deploying, run `npm run migrate:unique-name`. It reports duplicate product names and stops
without changing anything if it finds any; otherwise it creates the unique index on `products.name`.
