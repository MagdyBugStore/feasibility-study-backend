// بلال: إضافة منتجات جديدة بدون مسح البيانات الحالية (على عكس seed.js).
// تشغيل: npm run seed:more   (آمن للتكرار: يعمل upsert بالاسم)
// النسب تقديرية، ومصادرها وسبب كل رقم موثّقة في docs/PRODUCTS-RESEARCH.md
require('dotenv').config();
const mongoose = require('mongoose');
const Category = require('./models/Category');
const Product = require('./models/Product');

const L = (name, percent) => ({ kind: 'labor', name, percent });
const E = (name, percent) => ({ kind: 'energy', name, percent });
const O = (name, percent) => ({ kind: 'other', name, percent });
const P = (name, percent) => ({ kind: 'product', ref: name, percent });

const BASE_CATEGORIES = [
  { name: 'حبوب', description: 'الذرة والقمح والأرز', order: 2 },
  { name: 'أعلاف', description: 'خلطات تغذية الماشية والدواجن', order: 4 },
  { name: 'دواجن وبيض', description: 'الفراخ اللاحمة والبيض', order: 6 },
  { name: 'مخبوزات ومطاحن', description: 'الدقيق والخبز', order: 7 },
];

// الترتيب مهم: كل منتج بعد المنتجات اللي بيعتمد عليها
const BASE_PRODUCTS = [
  {
    name: 'قمح', category: 'حبوب',
    description: 'قمح مصري (موسم 2025/2026). تكلفة الفدان 32-37 ألف جنيه تقريبا، وإنتاجية 18-20 أردب. النسب محسوبة من منتصف نطاق كل بند: إيجار 13.5 ألف، تقاوي 2.75، أسمدة 5.5، مبيدات 1.5، حرث وتسوية 3، ري وسولار وعمالة 4.5، حصاد ودراس ونقل 3.75 (الإجمالي 34.5 ألف).',
    assets: ['أرض زراعية', 'جرار', 'حصادة', 'شبكة ري'],
    components: [
      O('إيجار الأرض', 39.2), P('أسمدة', 15.9), O('تقاوي قمح معتمدة', 8), P('مبيدات', 4.3),
      L('عمالة زراعة وري وتسوية', 9.7), L('عمالة حصاد ودراس', 5),
      E('سولار (حرث وري وحصاد)', 17.9),
    ],
  },
  {
    name: 'دقيق بلدي (استخراج 82%)', category: 'مخبوزات ومطاحن',
    description: 'دقيق من مطحنة، القمح هو البند الأكبر. تقدير: لا يوجد مصدر منشور بنسب التكلفة التفصيلية للمطاحن، فالأرقام تقديرية وتحتاج مراجعة.',
    assets: ['مطحنة', 'صوامع قمح', 'شاحنات نقل'],
    components: [P('قمح', 85), E('كهرباء المطحنة', 6), L('عامل مطحنة', 3), L('سائق نقل', 3), O('أجولة وتعبئة', 2), O('صيانة وقطع غيار', 1)],
  },
  {
    name: 'علف دواجن', category: 'أعلاف',
    description: 'خلطة علف دواجن. الذرة وفول الصويا حوالي 70% من مكونات العلف (الاتحاد العام لمنتجي الدواجن، إيجي إن 24/10/2026). باقي النسب تقدير.',
    assets: ['مصنع علف', 'مطحنة', 'خلاط', 'صوامع'],
    components: [P('ذرة', 50), P('فول صويا', 20), O('مركزات وفيتامينات وحجر جيري وزيوت', 22), L('عامل مصنع علف', 3), E('كهرباء', 3), L('سائق نقل', 2)],
  },
  {
    name: 'دجاج لاحم', category: 'دواجن وبيض',
    description: 'فراخ بيضاء لاحمة (عنبر 500 م2، حوالي 5000 طائر في الدورة، 5-6 دورات في السنة، حسب دراسة FAO 2022 للمنوفية والقليوبية). العلف حوالي 70% من التكلفة (اتحاد منتجي الدواجن 2026)، وعلميا 55-75%. باقي البنود تقدير.',
    assets: ['عنبر دواجن', 'مراوح وتدفئة', 'مواسير مياه وعلافات'],
    components: [P('علف دواجن', 70), O('كتاكيت عمر يوم', 12), O('أدوية وتحصينات', 4), L('عامل عنبر', 4), E('كهرباء وغاز تدفئة', 5), O('إيجار العنبر', 3), L('سائق نقل', 2)],
  },
  {
    name: 'بيض مائدة', category: 'دواجن وبيض',
    description: 'بيض من مزارع دجاج بياض. العلف حوالي 70% من تكلفة الإنتاج (اتحاد منتجي الدواجن 2026)، ودراسات دولية تعطي 55-85%. باقي البنود تقدير.',
    assets: ['عنابر بطاريات', 'خطوط علف', 'فارزة بيض', 'ثلاجة'],
    components: [P('علف دواجن', 70), O('دجاجات بياضة (تربية)', 10), L('عامل مزرعة', 6), E('كهرباء وتهوية', 4), O('أدوية وتحصينات', 3), O('كرتون وتعبئة', 4), L('سائق نقل', 3)],
  },
  {
    name: 'خبز بلدي مدعم', category: 'مخبوزات ومطاحن',
    description: 'رغيف عيش بلدي مدعم. تكلفة الرغيف 1.68 جنيه والمواطن يدفع 20 قرش (وزير التموين، الأهرام 21/10/2026). جوال دقيق 100 كجم ينتج حوالي 1450 رغيف، وأجرة التصنيع 4 جنيه للجوال (شعبة المخابز، الوفد 2024). تقدير: توزيع باقي البنود تقديري.',
    assets: ['مخبز', 'فرن', 'ماكينة عجن', 'سيارة توزيع'],
    components: [P('دقيق بلدي (استخراج 82%)', 60), L('خراط وفران وعامل عجن', 20), E('سولار وغاز للفرن', 8), O('خميرة وملح', 4), L('نقل من المطحنة للمخبز', 3), O('ضرائب ودمغة وفوارغ', 5)],
  },
];

// الدفعة التانية (سكر، زيوت، أسمنت، حديد، غزل، أرز، مكرونة، ألبان) + التالتة (قصب، تسمين، طوب، سيراميك)
const batch2 = require('./seed-batch2');
const batch3 = require('./seed-batch3');
const batch4 = require('./seed-batch4');
const batch5 = require('./seed-batch5');
const batch6 = require('./seed-batch6');
const batch7 = require('./seed-batch7');
const batch8 = require('./seed-batch8');
const batch9 = require('./seed-batch9');
const batch10 = require('./seed-batch10');
const batch11 = require('./seed-batch11');
const batch12 = require('./seed-batch12');
const CATEGORIES = BASE_CATEGORIES.concat(batch2.CATEGORIES, batch3.CATEGORIES, batch4.CATEGORIES, batch5.CATEGORIES, batch6.CATEGORIES, batch7.CATEGORIES, batch8.CATEGORIES, batch9.CATEGORIES, batch10.CATEGORIES, batch11.CATEGORIES, batch12.CATEGORIES);
const PRODUCTS = BASE_PRODUCTS.concat(batch2.PRODUCTS, batch3.PRODUCTS, batch4.PRODUCTS, batch5.PRODUCTS, batch6.PRODUCTS, batch7.PRODUCTS, batch8.PRODUCTS, batch9.PRODUCTS, batch10.PRODUCTS, batch11.PRODUCTS, batch12.PRODUCTS);

async function run() {
  await mongoose.connect(process.env.MONGO_URI);
  const cats = {};
  for (const c of CATEGORIES) {
    let cat = await Category.findOneAndUpdate(
      { name: c.name },
      { $setOnInsert: c },
      { upsert: true, new: true, returnDocument: 'after' }
    );
    if (!cat) cat = await Category.findOne({ name: c.name });
    if (!cat) throw new Error(`تعذر إنشاء التصنيف ${c.name}`);
    cats[c.name] = cat;
  }
  for (const p of PRODUCTS) {
    // التصنيف ممكن يكون موجود من seed.js الأصلي ومش في قايمة CATEGORIES هنا
    if (!cats[p.category]) {
      let cat = await Category.findOne({ name: p.category });
      if (!cat) cat = await Category.create({ name: p.category, description: '' });
      cats[p.category] = cat;
    }
    const components = [];
    for (const c of p.components) {
      if (c.kind === 'product') {
        const ref = await Product.findOne({ name: c.ref });
        if (!ref) throw new Error(`المنتج ${c.ref} غير موجود (مطلوب لـ ${p.name}). شغّل seed.js الأول.`);
        components.push({ kind: 'product', product: ref._id, percent: c.percent });
      } else components.push(c);
    }
    const sum = components.reduce((s, c) => s + c.percent, 0);
    if (Math.abs(sum - 100) > 0.01) throw new Error(`${p.name}: مجموع النسب ${sum} مش 100`);
    const saved = await Product.findOneAndUpdate(
      { name: p.name },
      { name: p.name, category: cats[p.category]._id, description: p.description, assets: p.assets, components },
      { upsert: true, new: true, runValidators: true, returnDocument: 'after' }
    );
    if (!saved) throw new Error(`تعذر حفظ المنتج ${p.name}`);
    console.log('OK', p.name);
  }
  await mongoose.disconnect();
}

run().catch((e) => { console.error(e); process.exit(1); });
