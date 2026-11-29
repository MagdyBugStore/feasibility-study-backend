# Bulk import API: product price breakdown

`POST /api/products/import` adds or updates many products in one batch. Each product is its
**consumer price = 100%**, split into stages, then groups, then exact items. **Percentages only:
no prices or currency anywhere** (fields named `price`, `cost`, `amount`, `egp` or `currency` are rejected).

This API is the only way product data goes in (no seed scripts, no direct DB writes).

## Auth: public, or with a token

The import is **open to anyone**. Two ways to send:

- **Without a token (public / visitors):** anyone can add products. A public submission:
  - can only **add new** products (a name that already exists is rejected), and never changes an existing category;
  - is **published right away** (same rules as everyone: a published product must balance), and is marked
    `reviewStatus: "pending"`. The page shows «مضاف من زائر، لسه ما اتراجعش», and the owner reviews it later in the
    dashboard («للمراجعة»): «نشر» approves it, «حذف المنتج» removes it;
  - gets its `batchId` prefixed with `public:`; max 50 products a batch and 10 requests a minute per IP
    (`IMPORT_PUBLIC_RATE_LIMIT`). The response includes `"review": "pending"`.
- **With a token** (`X-API-Token: <token>` or `Authorization: Bearer <token>`): imports as before (create or update,
  published). Tokens:
  - `IMPORT_API_TOKENS="bilal:<tok>,shahab:<tok>"`: one named token per client. Logs and batches store the name only.
  - `IMPORT_API_TOKEN=<tok>` (named `import`), `ADMIN_TOKEN` (named `admin`).
  - A token that is sent but wrong is rejected (401), never treated as public.

Agents on the Zad VPS read their token from `/root/secrets/feasibility-import.env` (`FEASIBILITY_IMPORT_TOKEN`). Never print it.
Reading a batch summary (`GET /api/products/import/:batchId`) needs a token.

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
    "image": "https://…/milk.jpg",           // optional product photo (http/https), "" clears it
    "imageCredit": { "author": "…", "license": "CC BY-SA 4.0", "source": "https://commons.wikimedia.org/wiki/File:…" },
    "keywords": ["تكلفة لتر اللبن", "سعر لتر اللبن في مصر"], // optional search phrases (max 20, ≤80 chars each)
    "sources": [{ "url": "https://…", "title": "…", "date": "2026-11-01", "note": "…" }],
    "breakdown": [ /* nodes, see below */ ],
    "suggestions": [                          // optional «اقتراحات تشوفها» at the end of the page
      { "title": "استصلاح أرض زراعية", "note": "تكلفة تجهيز فدان جديد" },
      { "title": "علف مركز 19% بروتين", "note": "أكبر بند", "link": "علف مركز 19% بروتين" }
    ]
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
| `endReason` | leaves only | `labor`, `energy` or `rent` (see below; `profit` = `labor`). Rejected on a node that has `children` |
| `lifeYears` | إهلاك leaves only | useful life in years the owned asset's cost is spread over («الإهلاك على 10 سنين»). Omit for something priced at its rental value, like land, which doesn't depreciate. Rejected on any other end type |
| `source` | optional | `{ url, title, date, note }`, url must be http/https |
| `link` | optional | name of another product (in the batch or DB) that has its own breakdown. Browsing only: it never changes this product's math |
| `children` | optional | sub-nodes; array order is the display order |

### `endReason` (leaves only): where a branch may END

A branch may end for only 4 reasons. Every other leaf is **not an end**: the site shows it as
«لسه محتاج تفصيل» with a dashed outline, until it is broken down further.

| value | label | how it is set |
|---|---|---|
| `labor` | أجر عمالة | stored: direct human work (عامل حلب، سواق، عمالة المصنع), **and profit**: «ربح المصنع / الموزع / البائع» is the owner's return for their work, so it is `labor` with spec «عائد صاحب العمل» |
| `energy` | طاقة | stored: electricity, diesel, gas, fuel |
| `rent` | إهلاك | stored: the use of ANY equipment or place (land, farm, barn, factory, shop, warehouse, machine, tank, vehicle, fridge…), rented or owned (owned = depreciation). Never broken down further |
| `scattered` | مشتّت | **derived, never sent**: the item is under `SCATTER_THRESHOLD` (default 1) % of its direct parent. Wins over any other reason |
| `linked` | له تفصيل منفصل | **derived**: the leaf has `link`; it continues in that product's tree (not an end) |
| `pending` | لسه محتاج تفصيل | **derived**: any other leaf (no reason or a non-end item such as feed, medicines, packaging) |

The import API accepts `endReason` only as `labor`, `energy` or `rent`; anything else is rejected.
For backward compatibility `profit` is still accepted and stored as `labor`. There is no profit segment in `endTotals`.

The breakdown endpoint also returns `completeness`: the share of the product (%) whose branches reach a
valid end (labor, energy, rent, scattered). The site shows it as «72% مكتمل التفصيل».
It follows `link` **recursively**: a linked leaf's share is split the way the linked product's own price
is split, so the parts of a linked product that reach a valid end count toward the parent. Cycles are
guarded (the looping share stays `linked`). `directCompleteness` / `directEndTotals` give the figures
without following links.

Shared inputs (feed, fertilizer, packaging, chemicals, medicines…) should be **their own products**, linked
with `link`, so other products can reuse them. Imported inputs get a stage «استيراد وجمارك» (shipping →
vessel/container use, fuel, crew; port → yards, clearance labor, unloading fuel; customs fees; importer profit).
Customs fees and taxes don't fit the five ends and stay pending.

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

The full payload is in [`data/milk-import.json`](../data/milk-import.json): milk plus 19 linked input products
(feed, fertilizer, packaging, chemicals, medicines), generated by [`data/build-milk-catalog.py`](../data/build-milk-catalog.py). Short form:

```json
{
  "batchId": "milk-supply-chain-2026-11-29",
  "dryRun": true,
  "categories": [{ "name": "ألبان" }],
  "products": [{
    "name": "حليب بقري مبستر", "category": "ألبان", "unit": "لتر", "status": "published",
    "breakdownDate": "2026-11", "estimate": true,
    "breakdown": [
      { "name": "حليب خام", "percent": 55, "children": [
        { "name": "الأعلاف", "percent": 60, "children": [
          { "name": "علف مركز", "spec": "19% بروتين", "leaf": true, "percent": 45, "quantity": 0.45, "quantityUnit": "كجم", "link": "علف مركز 19% بروتين" },
          { "name": "سيلاج ذرة", "percent": 25, "quantity": 1.2, "quantityUnit": "كجم", "estimate": true },
          { "name": "دريس برسيم", "percent": 20, "quantity": 0.3, "quantityUnit": "كجم", "estimate": true },
          { "name": "بريمكس أملاح وفيتامينات", "spec": "للأبقار الحلابة", "leaf": true, "percent": 10, "estimate": true }
        ]},
        "… العمالة 15، الرعاية البيطرية 8، إهلاك المزرعة 10، إهلاك المعدات 7"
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
- `GET /api/products/:id/export` (public): the product **and every product it links to**, in exactly this import
  shape (`?linked=0` for the product alone). Edit it and send it back to import. The site shows it under «المصادر».
- `GET /api/products/:id/ends/:reason` (`labor|energy|rent|scattered|linked|pending`): every item of that end type
  the price reaches, through linked products, merged by name + spec, with the places each one comes from.
- `GET /api/products/import/:batchId` (same tokens): summary of the latest run of that batch, including `tokenName`.
- `GET /api/products?category=<id|name>&q=&status=published&updatedSince=<ISO>&full=1`.
  Without `full=1` the tree and sources are left out.

## Slug (URL) and keywords

- **slug:** every product's page is `/منتج/<slug>`. The slug is made automatically from the Arabic name the
  first time the product is imported or created («حليب بقري مبستر» → `حليب-بقري-مبستر`), and it never changes
  when the name changes. Don't send it. Any `/api/products/:id` route also accepts the slug, and the API returns
  `slug` on products, linked products and suggestions. Old URLs `/products/<id>` and `/products/<id>.html` answer
  301 to the slug URL.
- **keywords:** up to 20 real search phrases (from Google autocomplete, Egypt). They go into `<meta name="keywords">`,
  the JSON-LD Dataset and the «عمليات بحث مرتبطة» line on the page. Sending `keywords` replaces the list.

## Product image

`image` is optional: an http(s) URL, or a photo uploaded from the dashboard (stored on the server and served at
`/api/uploads/<file>`). Upload: `POST /api/products/:id/image` (admin token) with the raw image as the body and
`Content-Type: image/jpeg|png|webp`, max 3MB; the dashboard shrinks photos to WebP ≤1600px first because nginx
accepts at most 1MB per request.
`imageCredit` (`author`, `license`, `source` page URL) is shown under the photo; it is required for CC BY / BY-SA images.

## Suggestions («اقتراحات تشوفها»)

Every product page ends with related topics for the visitor (`suggestions`, max 30): `title` (required), a short
`note`, and an optional `link` to a product that already has a page. Write them when the product is finished;
those without `link` show as «قريبًا» until they are researched and imported as their own products, then add
the `link`. A `link` to a missing product is rejected. Sending `suggestions` replaces the whole list.

## Sources after research

When real research is done, put each number's reference in its node's `source` (`url`, `title`, `date`, `note`)
and the general references in the product's `sources`, set `estimate: false` on the researched numbers, and
re-import. The product page lists every source (its own and its linked products') at the bottom, under «المصادر»,
next to the JSON.

## Legacy data

Products from the old cost-origin model (labor/energy/scattered) were moved to the `products_legacy`
collection by `npm run archive:legacy` after a mongodump backup. Nothing was deleted. Old seed scripts are in `legacy/`.
