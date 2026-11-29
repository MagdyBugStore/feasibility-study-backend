# Bulk import API: product price breakdown

`POST /api/products/import` adds or updates many products in one batch. Each product is its
**consumer price = 100%**, split into stages, then groups, then exact items. **Percentages only:
no prices or currency anywhere** (fields named `price`, `cost`, `amount`, `egp` or `currency` are rejected).

This API is the only way product data goes in (no seed scripts, no direct DB writes).

## Auth

Header `X-API-Token: <token>` (or `Authorization: Bearer <token>`). Accepted tokens:

- `IMPORT_API_TOKENS="bilal:<tok>,shahab:<tok>"`: one named token per client. Logs and batches store the name only.
- `IMPORT_API_TOKEN=<tok>`: a single token, logged as `import`.
- `ADMIN_TOKEN`: logged as `admin`.

Agents on the Zad VPS read their token from `/root/secrets/feasibility-import.env` (`FEASIBILITY_IMPORT_TOKEN`). Never print it.

Limits: 1MB body, 60 requests a minute per IP (`IMPORT_RATE_LIMIT`).

## Shape

```jsonc
{
  "batchId": "milk-breakdown-2026-11-29",   // required; re-sending the same batch is idempotent
  "dryRun": true,                            // validate only, write nothing
  "categories": [{ "name": "ألبان", "description": "…", "order": 1 }],   // optional, upserted by name
  "products": [{
    "name": "حليب بقري مبستر",               // unique; upserted by name
    "category": "ألبان",                      // in this batch or already in the DB
    "unit": "لتر",                            // required: لتر، كيلو، رغيف…
    "status": "published",                    // published (default) | draft
    "incomplete": false,                      // true = publish even if some level does not sum to 100 (shown as «غير مكتمل»)
    "breakdownDate": "2026-11",               // date of the percentages
    "estimate": true,                         // default for nodes that don't set estimate
    "description": "…",
    "sources": [{ "url": "https://…", "title": "…", "date": "2026-11-01", "note": "…" }],
    "breakdown": [ /* nodes, see below */ ]
  }]
}
```

### Node (stage, group or exact item; any depth up to 8)

| field | | |
|---|---|---|
| `name` | required | exact name, e.g. «علف مركز», «سولار» |
| `spec` | required when `leaf: true` | type/specification, e.g. «19% بروتين», «يود 0.5%», «2 عمال» |
| `percent` | required | share of the **direct parent**, 0..100 |
| `quantity` + `quantityUnit` | optional | physical amount per one product unit, e.g. `0.45` `كجم` per لتر |
| `leaf` | optional | `true` = exact detailed item: must have `spec`, cannot have `children` |
| `estimate` | optional | `true` = estimated number (inherits the product's `estimate` if omitted). Shown on the site only inside the source popover |
| `endReason` | leaves only | why the branch stops here (see below). Missing on a leaf = `pending`. Rejected on a node that has `children` |
| `source` | optional | `{ url, title, date, note }`, url must be http/https |
| `link` | optional | name of another product (in the batch or DB) that has its own breakdown. Browsing only: it never changes this product's math |
| `children` | optional | sub-nodes; array order is the display order |

### `endReason` (leaves only)

The site shows one badge per leaf with its own colour and icon, explaining why that branch ends there.

| value | label | use for |
|---|---|---|
| `labor` | أجر عمالة | human work: عامل حلب، سواق، عمالة المصنع |
| `energy` | طاقة / وقود | electricity, diesel, gas |
| `rent` | إيجار | land, equipment, vehicle |
| `raw` | خامة أولية | a raw input bought as-is: علف، بريمكس، مادة كيماوية، دواء |
| `packaging` | مستلزم تعبئة | bags, cartons |
| `service` | خدمة خارجية | vet visit, lab tests, printing, marketing agency |
| `profit` | هامش ربح | factory / distributor / retailer profit |
| `linked` | له تفصيل منفصل | the item has its own product tree; set `link` too, the badge links to it |
| `pending` | لسه محتاج تفصيل | not broken down yet (shown dashed, as unfinished) |

Level 1 = stages (حليب خام، تصنيع، نقل وتوزيع، تعبئة وتغليف، دعاية وتسويق، هامش ربح).
Level 2 = groups (الأعلاف، العمالة…). Level 3+ = exact items. Keep generic words («أعلاف», «أدوية», «وقود»)
as **groups**, and put the exact types under them as leaves with a `spec`.

## Rules

- **Balance:** the children of every node (and the stages of the product) must sum to 100 ±0.01.
  A `published` product that is not balanced is rejected unless `incomplete: true`; `draft` is always accepted.
  Errors name the node and the gap, e.g. «حليب خام» مجموعه 97% (باقي 3%).
- `leaf: true` without `spec` is rejected (generic names are not allowed for exact items).
- The old `components` shape is rejected.
- All or nothing: any error means nothing is written (a transaction on a replica set; otherwise the
  full batch is validated before the first write).
- Every product written gets `importBatchId` and `lastImportedAt`. Re-importing replaces the product's whole tree.
  There is no delete through the API.

## Example: milk

The full payload is in [`data/milk-import.json`](../data/milk-import.json). Short form:

```json
{
  "batchId": "milk-breakdown-2026-11-29",
  "dryRun": true,
  "categories": [{ "name": "ألبان" }],
  "products": [{
    "name": "حليب بقري مبستر", "category": "ألبان", "unit": "لتر", "status": "published",
    "breakdownDate": "2026-11", "estimate": true,
    "breakdown": [
      { "name": "حليب خام", "percent": 55, "children": [
        { "name": "الأعلاف", "percent": 60, "children": [
          { "name": "علف مركز", "spec": "19% بروتين", "leaf": true, "percent": 45, "quantity": 0.45, "quantityUnit": "كجم", "estimate": true, "endReason": "raw" },
          { "name": "سيلاج ذرة", "percent": 25, "quantity": 1.2, "quantityUnit": "كجم", "estimate": true, "endReason": "raw" },
          { "name": "دريس برسيم", "percent": 20, "quantity": 0.3, "quantityUnit": "كجم", "estimate": true, "endReason": "raw" },
          { "name": "بريمكس أملاح وفيتامينات", "spec": "للأبقار الحلابة", "leaf": true, "percent": 10, "estimate": true, "endReason": "raw" }
        ]},
        "… العمالة 15، الرعاية البيطرية 8، إيجار المزرعة 10، إيجار المعدات 7"
      ]},
      "… تصنيع 12، نقل وتوزيع 10، تعبئة وتغليف 8، دعاية وتسويق 5، هامش ربح 10"
    ]
  }]
}
```

```bash
source /root/secrets/feasibility-import.env   # sets FEASIBILITY_IMPORT_TOKEN
# 1) dry run
curl -sS https://feasibility.zad-shipping.com/api/products/import \
  -H "X-API-Token: $FEASIBILITY_IMPORT_TOKEN" -H 'Content-Type: application/json' \
  --data-binary @data/milk-import.json
# 2) real import: same file with "dryRun": false
jq '.dryRun=false' data/milk-import.json | curl -sS https://feasibility.zad-shipping.com/api/products/import \
  -H "X-API-Token: $FEASIBILITY_IMPORT_TOKEN" -H 'Content-Type: application/json' --data-binary @-
```

Response: `{ "batchId", "dryRun", "created", "updated", "categoriesCreated", "errors": [{ "name", "message" }] }`.
Status 200 on success, 400 on a validation error, 401 on a bad token.

## Reading

- `GET /api/products/:id/breakdown`: the tree with, on every node, `percentOfParent`, `percentOfTotal`
  (the product of percents up to the root), and for nodes with children `childrenSum`, `gap` (negative = missing,
  positive = over) and `balanced`. Top level adds `balanced`, `imbalances[]` and `genericItems[]` (items with no spec).
- `GET /api/products/import/:batchId` (same tokens): summary of the latest run of that batch, including `tokenName`.
- `GET /api/products?category=<id|name>&q=&status=published&updatedSince=<ISO>&full=1`.
  Without `full=1` the tree and sources are left out.

## Legacy data

Products from the old cost-origin model (labor/energy/scattered) were moved to the `products_legacy`
collection by `npm run archive:legacy` after a mongodump backup. Nothing was deleted. Old seed scripts are in `legacy/`.
