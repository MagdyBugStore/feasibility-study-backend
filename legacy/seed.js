// Demo data: milk + its supply chain (feed, corn, soybean, fertilizer, pesticide, seeds).
// Percentages are illustrative estimates, each product's direct inputs sum to 100%.
require('dotenv').config();
const mongoose = require('mongoose');
const Category = require('./models/Category');
const Product = require('./models/Product');

const L = (name, percent) => ({ kind: 'labor', name, percent });
const E = (name, percent) => ({ kind: 'energy', name, percent });
const O = (name, percent) => ({ kind: 'other', name, percent });
const P = (product, percent) => ({ kind: 'product', product, percent });

async function run() {
  await mongoose.connect(process.env.MONGO_URI);
  await Promise.all([Category.deleteMany({}), Product.deleteMany({})]);

  const [dairy, grains, legumes, feed, agri] = await Category.create([
    { name: 'ألبان', description: 'الحليب ومنتجاته', order: 1 },
    { name: 'حبوب', description: 'الذرة والقمح والأرز', order: 2 },
    { name: 'بقوليات', description: 'فول الصويا والفول والعدس', order: 3 },
    { name: 'أعلاف', description: 'خلطات تغذية الماشية', order: 4 },
    { name: 'مستلزمات زراعية', description: 'تقاوي وأسمدة ومبيدات', order: 5 },
  ]);

  const mk = (doc) => Product.create(doc);

  const fertilizer = await mk({
    name: 'أسمدة', category: agri._id,
    description: 'أسمدة نيتروجينية (يوريا) تُصنَّع من الغاز الطبيعي.',
    assets: ['مصنع أسمدة', 'خطوط إنتاج', 'شاحنات نقل'],
    components: [E('غاز طبيعي', 55), E('كهرباء', 15), L('مهندس كيميائي', 10), L('عامل مصنع', 15), L('سائق نقل', 4.5), O('مواد تعبئة', 0.5)],
  });

  const pesticide = await mk({
    name: 'مبيدات', category: agri._id,
    description: 'مبيدات حشرية وفطرية لحماية المحاصيل.',
    assets: ['معمل تركيب', 'خزانات كيماويات'],
    components: [E('غاز طبيعي', 45), L('مهندس كيميائي', 30), L('عامل مصنع', 24.5), O('عبوات', 0.5)],
  });

  const cornSeeds = await mk({
    name: 'تقاوي ذرة', category: agri._id,
    description: 'بذور ذرة منتقاة ومعالجة للزراعة.',
    assets: ['محطة غربلة', 'مخزن مبرد'],
    components: [L('عامل انتخاب وغربلة', 40), L('مهندس زراعي', 30), E('كهرباء', 25.2), E('سولار', 4), O('مطهرات بذور', 0.8)],
  });

  const corn = await mk({
    name: 'ذرة', category: grains._id,
    description: 'ذرة صفراء تُزرع للعلف والصناعة.',
    assets: ['أرض زراعية', 'جرار', 'حصادة', 'شبكة ري', 'مخزن حبوب'],
    components: [
      P(cornSeeds._id, 10), P(fertilizer._id, 18), P(pesticide._id, 2),
      L('عامل زراعة', 20), L('عامل حصاد', 8), L('مهندس زراعي', 5),
      E('سولار', 21.3), E('كهرباء', 15), O('أجولة خيش', 0.7),
    ],
  });

  const soy = await mk({
    name: 'فول صويا', category: legumes._id,
    description: 'فول صويا مصدر البروتين الأساسي في العلف.',
    assets: ['أرض زراعية', 'جرار', 'حصادة', 'شبكة ري'],
    components: [
      P(fertilizer._id, 15), P(pesticide._id, 3),
      L('عامل زراعة', 25), L('عامل حصاد', 10), L('مهندس زراعي', 6),
      E('سولار', 18), E('كهرباء', 22.4), O('عبوات', 0.6),
    ],
  });

  const fodder = await mk({
    name: 'علف ماشية', category: feed._id,
    description: 'خلطة علف مركز لأبقار الحليب.',
    assets: ['مصنع علف', 'مطحنة', 'خلاط', 'صوامع'],
    components: [
      P(corn._id, 60), P(soy._id, 30), L('عامل خلط', 4), E('كهرباء', 4),
      O('فيتامينات ومعادن', 0.9), O('ملح', 0.6), E('سولار', 0.5),
    ],
  });

  await mk({
    name: 'حليب', category: dairy._id,
    description: 'حليب بقري خام من مزرعة ألبان.',
    assets: ['بقرة حلوب', 'مزرعة / حظيرة', 'ماكينة حلب', 'خزان تبريد', 'سيارة نقل مبردة'],
    components: [
      P(fodder._id, 55), L('عامل حلب', 12), L('طبيب بيطري', 6), L('مهندس مزرعة', 4),
      E('كهرباء', 9), E('سولار', 6), L('سائق نقل', 4), L('عامل نظافة', 2.5),
      O('أدوية بيطرية', 0.8), O('مواد تعقيم', 0.7),
    ],
  });

  console.log('Seeded.');
  await mongoose.disconnect();
}

run().catch((e) => { console.error(e); process.exit(1); });
