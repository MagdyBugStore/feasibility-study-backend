// Write routes require header: Authorization: Bearer <ADMIN_TOKEN>
module.exports = function requireAdmin(req, res, next) {
  if (req.method === 'GET') return next();
  const token = process.env.ADMIN_TOKEN;
  if (!token) return res.status(500).json({ message: 'ADMIN_TOKEN غير مضبوط على السيرفر' });
  if (req.headers.authorization !== `Bearer ${token}`) return res.status(401).json({ message: 'كلمة سر لوحة التحكم غير صحيحة' });
  next();
};
