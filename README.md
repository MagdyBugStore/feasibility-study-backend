# feasibility-study-backend: «توزيع سعر المنتج»

الباك إند لموقع https://feasibility.zad-shipping.com: سعر كل منتج متوزّع بالنسب بس على مراحله وبنوده، من غير أي مبالغ.

- **[دليل الاستخدام](docs/USAGE-GUIDE.md):** ابدأ من هنا. فيه القواعد، وإزاي تضيف بيانات، والـ API، ولوحة التحكم.
- [شكل طلب الاستيراد بالتفصيل](docs/IMPORT-API.md)
- [البرومبت القديم وتاريخ القرارات](docs/PRICE-BREAKDOWN-PROMPT.md)

```bash
npm install
npm test        # mongodb-memory-server, no real database needed
npm start       # needs .env (see .env.example)
```
