// server.js - خادم منصة مدرستي الرقمية باللغة العربية
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const url = require('node:url');
const crypto = require('node:crypto');
const db = require('./db.js');

// تهيئة قاعدة البيانات والملفات
db.initDB();

const PORT = process.env.PORT || 4000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const SAMPLE_DOCS_DIR = path.join(__dirname, 'sample_docs');
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_JSON_BYTES = 28 * 1024 * 1024;
const allowedOrigins = new Set((process.env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean));

// Per-process protection only; use a shared rate limiter at the edge for multi-instance deployments.
const requestBuckets = new Map();
function isRateLimited(key, limit, windowMs) {
  const now = Date.now();
  let bucket = requestBuckets.get(key);
  if (!bucket || now - bucket.startedAt >= windowMs) {
    bucket = { startedAt: now, count: 0 };
    requestBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (requestBuckets.size > 5000) {
    for (const [bucketKey, item] of requestBuckets) if (now - item.startedAt >= windowMs) requestBuckets.delete(bucketKey);
  }
  return bucket.count > limit;
}

// جدول الجلسات والمصادقة (Tokens)
const activeSessions = new Map();

function generateToken(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  activeSessions.set(token, {
    userId,
    createdAt: Date.now(),
    expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000 // صالح لمدة أسبوع
  });
  return token;
}

function getAuthUser(req) {
  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.substring(7).trim();
  const session = activeSessions.get(token);
  if (!session) return null;

  if (Date.now() > session.expiresAt) {
    activeSessions.delete(token);
    return null;
  }

  const user = db.users.findById(session.userId);
  if (!user || user.status !== 'active') {
    activeSessions.delete(token);
    return null;
  }
  return user;
}

// دالة مساعدة لقراءة جسم الطلب (JSON) مع حد فعلي للبايتات
function readJSONBody(req) {
  return new Promise((resolve, reject) => {
    const contentLength = Number(req.headers['content-length'] || 0);
    if (contentLength > MAX_JSON_BYTES) {
      const error = new Error('Request body too large');
      error.statusCode = 413;
      reject(error);
      req.resume?.();
      return;
    }
    const chunks = [];
    let size = 0;
    let rejected = false;
    req.on('data', chunk => {
      if (rejected) return;
      size += chunk.length;
      if (size > MAX_JSON_BYTES) {
        rejected = true;
        const error = new Error('Request body too large');
        error.statusCode = 413;
        reject(error);
        req.resume?.();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (rejected) return;
      try {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve(body ? JSON.parse(body) : {});
      } catch {
        const error = new Error('Invalid JSON');
        error.statusCode = 400;
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function responseHeaders(req) {
  const origin = req.headers.origin;
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Vary': 'Origin'
  };
  if (origin && allowedOrigins.has(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

// إرسال استجابة JSON
function sendJSON(res, statusCode, data, req) {
  res.writeHead(statusCode, {
    ...responseHeaders(req || res.request || { headers: {} }),
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(data));
}

function isWithin(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function validUpload(fileName, fileType, fileData) {
  if (typeof fileName !== 'string' || fileName.length > 180 || /[\\/\0]/.test(fileName)) return null;
  if (typeof fileData !== 'string' || fileData.length > Math.ceil(MAX_UPLOAD_BYTES * 4 / 3) + 256) return null;
  const match = fileData.match(/^data:([\w.+-]+\/[\w.+-]+);base64,([A-Za-z0-9+/]+=*)$/);
  if (!match) return null;
  const mime = match[1].toLowerCase();
  const base64 = match[2];
  const ext = path.extname(fileName).toLowerCase();
  const allowed = {
    '.pdf': 'application/pdf',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg'
  };
  if (!allowed[ext] || allowed[ext] !== mime || (fileType && fileType.toLowerCase() !== mime)) return null;
  const buffer = Buffer.from(base64, 'base64');
  if (!buffer.length || buffer.length > MAX_UPLOAD_BYTES || buffer.toString('base64') !== base64) return null;
  const signatures = {
    '.pdf': buffer.subarray(0, 5).toString() === '%PDF-',
    '.png': buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    '.jpg': buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff,
    '.jpeg': buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff,
    '.docx': buffer[0] === 0x50 && buffer[1] === 0x4b,
    '.xlsx': buffer[0] === 0x50 && buffer[1] === 0x4b
  };
  if (!signatures[ext]) return null;
  return { buffer, mime, ext };
}

// أنواع MIME للملفات الثابتة
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};

const server = http.createServer(async (req, res) => {
  res.request = req;
  const parsedUrl = new URL(req.url, 'http://localhost');
  const pathname = parsedUrl.pathname;
  const method = req.method;

  // التعامل مع طلبات CORS Preflight
  if (method === 'OPTIONS') {
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.has(origin)) {
      res.writeHead(403, responseHeaders(req));
      return res.end();
    }
    res.writeHead(204, responseHeaders(req));
    return res.end();
  }

  try {
    // ==========================================
    // مسارات الـ API (REST Endpoints)
    // ==========================================

    // 1. تسجيل الدخول (بالبريد الإلكتروني أو رقم الهاتف)
    if (pathname === '/api/auth/login' && method === 'POST') {
      const clientKey = req.socket?.remoteAddress || 'unknown';
      if (isRateLimited(`login:${clientKey}`, 10, 15 * 60 * 1000)) {
        return sendJSON(res, 429, { success: false, message: 'محاولات كثيرة، حاول لاحقًا' });
      }
      const { identifier, password } = await readJSONBody(req);
      if (typeof identifier !== 'string' || typeof password !== 'string' || !identifier.trim() || !password || password.length > 256) {
        return sendJSON(res, 400, { success: false, message: 'يرجى إدخال البريد الإلكتروني أو رقم الهاتف وكلمة المرور' });
      }

      const user = db.users.findByEmailOrPhone(identifier.trim());
      if (!user) {
        return sendJSON(res, 401, { success: false, message: 'بيانات الدخول غير صحيحة' });
      }

      if (user.status !== 'active') {
        return sendJSON(res, 403, { success: false, message: 'الحساب غير نشط. يرجى التواصل مع إدارة المؤسسة' });
      }

      if (!db.verifyPassword(password, user.password)) {
        return sendJSON(res, 401, { success: false, message: 'بيانات الدخول غير صحيحة' });
      }

      if (db.passwordNeedsRehash(user.password)) db.users.updatePassword(user.id, password);
      const token = generateToken(user.id);
      const safeUser = {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        subject: user.subject,
        grade_level: user.grade_level,
        status: user.status
      };

      return sendJSON(res, 200, {
        success: true,
        message: 'تم تسجيل الدخول بنجاح',
        token,
        user: safeUser
      });
    }

    // 2. تسجيل حساب أستاذ جديد (محصور بمدير المؤسسة فقط)
    if (pathname === '/api/auth/register' && method === 'POST') {
      const authUser = getAuthUser(req);
      if (!authUser || authUser.role !== 'principal') {
        return sendJSON(res, 403, {
          success: false,
          message: 'إدارة وإنشاء حسابات التطبيق محصورة حصرياً بمدير المؤسسة.'
        });
      }

      const { name, email, phone, password, subject, grade_level } = await readJSONBody(req);

      if (typeof name !== 'string' || typeof email !== 'string' || typeof phone !== 'string' || typeof password !== 'string' || name.trim().length < 2 || name.length > 120 || email.length > 254 || phone.length > 32 || password.length < 12 || password.length > 256) {
        return sendJSON(res, 400, { success: false, message: 'الاسم والبريد والهاتف مطلوبة، وكلمة المرور يجب أن تكون 12 محرفًا على الأقل' });
      }

      // التحقق من تكرار البريد أو الهاتف
      const existing = db.users.findByEmailOrPhone(email.trim()) || db.users.findByEmailOrPhone(phone.trim());
      if (existing) {
        return sendJSON(res, 409, { success: false, message: 'البريد الإلكتروني أو رقم الهاتف مسجل مسبقاً في المنصة' });
      }

      const userId = db.users.create({
        name: name.trim(),
        email: email.trim(),
        phone: phone.trim(),
        password,
        role: 'teacher',
        subject: subject || 'عام',
        grade_level: grade_level || 'الكل',
        status: 'active'
      });

      const token = generateToken(userId);
      const safeUser = db.users.findById(userId);

      return sendJSON(res, 201, {
        success: true,
        message: 'تم إنشاء حساب الأستاذ بنجاح',
        token,
        user: safeUser
      });
    }

    // Password recovery is intentionally disabled until a real verified email/SMS provider
    // or Supabase Auth recovery flow is configured. Never return a reset secret in API JSON.
    if ((pathname === '/api/auth/request-reset' || pathname === '/api/auth/reset-password') && method === 'POST') {
      return sendJSON(res, 503, { success: false, message: 'استعادة كلمة المرور غير مفعلة حاليًا. يرجى التواصل مع إدارة المؤسسة.' });
    }

    // Explicitly revoke the current in-memory bearer session.
    if (pathname === '/api/auth/logout' && method === 'POST') {
      const token = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7).trim() : '';
      if (token) activeSessions.delete(token);
      return sendJSON(res, 200, { success: true, message: 'تم تسجيل الخروج' });
    }

    // 5. فحص بيانات المستخدم الحالي
    if (pathname === '/api/auth/me' && method === 'GET') {
      const user = getAuthUser(req);
      if (!user) {
        return sendJSON(res, 401, { success: false, message: 'غير مصرح بالدخول' });
      }
      return sendJSON(res, 200, { success: true, user });
    }

    // 6. إدارة الأساتذة (للمدير)
    if (pathname === '/api/admin/teachers') {
      const user = getAuthUser(req);
      if (!user || user.role !== 'principal') {
        return sendJSON(res, 403, { success: false, message: 'صلاحية خاصة بمدير المؤسسة فقط' });
      }

      if (method === 'GET') {
        const teachers = db.users.getAll();
        return sendJSON(res, 200, { success: true, teachers });
      }

      if (method === 'POST') {
        const { name, email, phone, password, subject, grade_level, status } = await readJSONBody(req);
        if (typeof name !== 'string' || typeof email !== 'string' || typeof phone !== 'string' || typeof password !== 'string' || name.trim().length < 2 || name.length > 120 || email.length > 254 || phone.length > 32 || password.length < 12 || password.length > 256 || (status && !['active', 'pending', 'suspended'].includes(status))) {
          return sendJSON(res, 400, { success: false, message: 'جميع البيانات الأساسية مطلوبة' });
        }

        const existing = db.users.findByEmailOrPhone(email.trim()) || db.users.findByEmailOrPhone(phone.trim());
        if (existing) {
          return sendJSON(res, 409, { success: false, message: 'البريد أو الهاتف مسجل بالفعل' });
        }

        const newId = db.users.create({
          name: name.trim(),
          email: email.trim(),
          phone: phone.trim(),
          password,
          role: 'teacher',
          subject: subject || 'عام',
          grade_level: grade_level || 'الكل',
          status: status || 'active'
        });

        const created = db.users.findById(newId);
        return sendJSON(res, 201, { success: true, message: 'تمت إضافة الأستاذ بنجاح', teacher: created });
      }
    }

    // 7. تجديد كلمة المرور للأستاذ مباشرة من قبل المدير
    const resetTeacherPassMatch = pathname.match(/^\/api\/admin\/teachers\/(\d+)\/reset-password$/);
    if (resetTeacherPassMatch && method === 'POST') {
      const user = getAuthUser(req);
      if (!user || user.role !== 'principal') {
        return sendJSON(res, 403, { success: false, message: 'صلاحية خاصة بمدير المؤسسة فقط' });
      }

      const targetId = parseInt(resetTeacherPassMatch[1], 10);
      const { newPassword } = await readJSONBody(req);

      if (typeof newPassword !== 'string' || newPassword.length < 12 || newPassword.length > 256) {
        return sendJSON(res, 400, { success: false, message: 'يرجى إدخال كلمة مرور لا تقل عن 12 محرفًا ولا تتجاوز 256 محرفًا' });
      }

      const targetTeacher = db.users.findById(targetId);
      if (!targetTeacher || targetTeacher.role !== 'teacher') {
        return sendJSON(res, 404, { success: false, message: 'الأستاذ غير موجود' });
      }

      db.users.updatePassword(targetId, newPassword);
      for (const [token, session] of activeSessions) {
        if (session.userId === targetId) activeSessions.delete(token);
      }

      return sendJSON(res, 200, {
        success: true,
        message: `تم تجديد كلمة المرور بنجاح للأستاذ (${targetTeacher.name})`
      });
    }

    // 8. تعديل أو حذف أستاذ من طرف المدير
    const teacherIdMatch = pathname.match(/^\/api\/admin\/teachers\/(\d+)$/);
    if (teacherIdMatch) {
      const user = getAuthUser(req);
      if (!user || user.role !== 'principal') {
        return sendJSON(res, 403, { success: false, message: 'صلاحية خاصة بمدير المؤسسة فقط' });
      }

      const targetId = parseInt(teacherIdMatch[1], 10);

      if (method === 'PUT') {
        const updateData = await readJSONBody(req);
        if (targetId === user.id) {
          return sendJSON(res, 400, { success: false, message: 'لا يمكن تعديل حالة أو صلاحيات حساب المدير الحالي من هذه الواجهة' });
        }
        const targetProfile = db.users.findById(targetId);
        if (!targetProfile || targetProfile.role !== 'teacher') {
          return sendJSON(res, 404, { success: false, message: 'الأستاذ غير موجود' });
        }
        if (!updateData || typeof updateData !== 'object' || Array.isArray(updateData) || Object.keys(updateData).some(key => !['name', 'email', 'phone', 'subject', 'grade_level', 'status'].includes(key)) || (updateData.status && !['active', 'pending', 'suspended'].includes(updateData.status))) {
          return sendJSON(res, 400, { success: false, message: 'حقول التحديث غير صالحة' });
        }
        db.users.update(targetId, updateData);
        const updated = db.users.findById(targetId);
        return sendJSON(res, 200, { success: true, message: 'تم تحديث بيانات الأستاذ بنجاح', teacher: updated });
      }

      if (method === 'DELETE') {
        const targetUser = db.users.findById(targetId);
        if (!targetUser || targetUser.role !== 'teacher') {
          return sendJSON(res, 404, { success: false, message: 'الأستاذ غير موجود' });
        }
        if (targetId === user.id) {
          return sendJSON(res, 400, { success: false, message: 'لا يمكن حذف حساب المدير الرئيسي' });
        }
        db.users.delete(targetId);
        return sendJSON(res, 200, { success: true, message: 'تم حذف حساب الأستاذ بنجاح' });
      }
    }

    // 9. الوثائق والمستندات المدرسية
    if (pathname === '/api/documents') {
      const user = getAuthUser(req);
      if (!user) {
        return sendJSON(res, 401, { success: false, message: 'يرجى تسجيل الدخول للوصول إلى الوثائق' });
      }

      if (method === 'GET') {
        const filters = {
          category: parsedUrl.searchParams.get('category'),
          subject: parsedUrl.searchParams.get('subject'),
          grade: parsedUrl.searchParams.get('grade'),
          search: parsedUrl.searchParams.get('search')
        };
        const docs = db.documents.getAll(filters);
        return sendJSON(res, 200, { success: true, documents: docs });
      }

      if (method === 'POST') {
        const body = await readJSONBody(req);
        const { title, description, category, subject, grade_level, fileName, fileData, fileSize, fileType } = body;
        const allowedCategories = ['جذاذات ودروس', 'فروض وامتحانات', 'مذكرات إدارية', 'استمارات ونماذج', 'كتب ومراجع'];
        if (typeof title !== 'string' || title.trim().length < 2 || title.length > 200 || !allowedCategories.includes(category) || typeof fileName !== 'string' || !fileData) {
          return sendJSON(res, 400, { success: false, message: 'العنوان والتصنيف والملف الصحيح حقول مطلوبة' });
        }
        const uploaded = validUpload(fileName, fileType, fileData);
        if (!uploaded) return sendJSON(res, 400, { success: false, message: 'نوع الملف أو حجمه غير مسموح' });
        fs.mkdirSync(UPLOADS_DIR, { recursive: true });
        const uniqueName = `doc_${crypto.randomBytes(16).toString('hex')}${uploaded.ext}`;
        const diskPath = path.resolve(UPLOADS_DIR, uniqueName);
        if (!isWithin(path.resolve(UPLOADS_DIR), diskPath)) return sendJSON(res, 400, { success: false, message: 'مسار الملف غير صالح' });
        fs.writeFileSync(diskPath, uploaded.buffer, { flag: 'wx', mode: 0o600 });
        const savedFilePath = `uploads/${uniqueName}`;

        let docId;
        try {
          const result = db.documents.create({
            title: title.trim(),
            description: typeof description === 'string' ? description.slice(0, 5000) : '',
            category,
            subject: typeof subject === 'string' ? subject.slice(0, 100) : (user.subject || 'عام'),
            grade_level: typeof grade_level === 'string' ? grade_level.slice(0, 100) : (user.grade_level || 'الكل'),
            file_name: fileName,
            file_path: savedFilePath,
            file_size: String(uploaded.buffer.length),
            file_type: uploaded.mime,
            user_id: user.id
          });
          docId = result;
        } catch (error) {
          fs.rmSync(diskPath, { force: true });
          throw error;
        }

        const createdDoc = db.documents.getById(docId);
        return sendJSON(res, 201, { success: true, message: 'تم نشر الوثيقة ومشاركتها بنجاح', document: createdDoc });
      }
    }

    // 10. تنزيل وثيقة
    const docDownloadMatch = pathname.match(/^\/api\/documents\/(\d+)\/download$/);
    if (docDownloadMatch && method === 'GET') {
      const downloadUser = getAuthUser(req);
      if (!downloadUser) return sendJSON(res, 401, { success: false, message: 'يجب تسجيل الدخول لتنزيل الوثيقة' });
      const docId = parseInt(docDownloadMatch[1], 10);
      const doc = db.documents.getById(docId);
      if (!doc) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('الوثيقة غير موجودة');
      }

      const fullPath = path.resolve(__dirname, doc.file_path);
      if (!isWithin(path.resolve(UPLOADS_DIR), fullPath) && !isWithin(path.resolve(SAMPLE_DOCS_DIR), fullPath)) {
        return sendJSON(res, 400, { success: false, message: 'مسار الملف غير صالح' });
      }
      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        return sendJSON(res, 404, { success: false, message: 'ملف الوثيقة غير متاح' });
      }
      db.documents.incrementDownloads(docId);
      const stat = fs.statSync(fullPath);
      const encodedFilename = encodeURIComponent(doc.file_name);

      res.writeHead(200, {
        ...responseHeaders(req),
        'X-Content-Type-Options': 'nosniff',
        'Content-Type': doc.file_type || 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${encodedFilename}"; filename*=UTF-8''${encodedFilename}`,
        'Content-Length': stat.size,
        'Cache-Control': 'private, no-store'
      });

      const stream = fs.createReadStream(fullPath);
      stream.on('error', error => {
        console.error('Document stream failed:', error);
        if (!res.headersSent) sendJSON(res, 500, { success: false, message: 'تعذر تنزيل الوثيقة' });
        else res.destroy(error);
      });
      return stream.pipe(res);
    }

    // 11. حذف وثيقة
    const docDeleteMatch = pathname.match(/^\/api\/documents\/(\d+)$/);
    if (docDeleteMatch && method === 'DELETE') {
      const user = getAuthUser(req);
      if (!user) return sendJSON(res, 401, { success: false, message: 'غير مصرح' });

      const docId = parseInt(docDeleteMatch[1], 10);
      const isPrincipal = user.role === 'principal';
      db.documents.delete(docId, user.id, isPrincipal);
      return sendJSON(res, 200, { success: true, message: 'تم حذف الوثيقة بنجاح' });
    }

    // 12. الروابط التعليمية والإدارية
    if (pathname === '/api/links') {
      const user = getAuthUser(req);
      if (!user) return sendJSON(res, 401, { success: false, message: 'غير مصرح' });

      if (method === 'GET') {
        const category = parsedUrl.searchParams.get('category');
        const linksList = db.links.getAll(category);
        return sendJSON(res, 200, { success: true, links: linksList });
      }

      if (method === 'POST') {
        const { title, url: linkUrl, description, category } = await readJSONBody(req);
        let parsedLink;
        try { parsedLink = new URL(linkUrl); } catch {}
        const allowedLinkCategories = ['منصات وزارية', 'أدوات رقمية', 'بنك الأسئلة', 'فيديوهات وشروحات', 'أخرى'];
        if (typeof title !== 'string' || title.trim().length < 2 || title.length > 200 || typeof linkUrl !== 'string' || linkUrl.length > 2048 || !parsedLink || !['https:', 'http:'].includes(parsedLink.protocol) || parsedLink.username || parsedLink.password || !allowedLinkCategories.includes(category || 'أخرى')) {
          return sendJSON(res, 400, { success: false, message: 'عنوان الرابط ورابط الويب حقول مطلوبة' });
        }

        const linkId = db.links.create({
          title: title.trim(),
          url: linkUrl.trim(),
          description: description || '',
          category: category || 'أخرى',
          user_id: user.id
        });

        return sendJSON(res, 201, { success: true, message: 'تمت إضافة الرابط بنجاح', linkId });
      }
    }

    // 13. حذف رابط
    const linkDeleteMatch = pathname.match(/^\/api\/links\/(\d+)$/);
    if (linkDeleteMatch && method === 'DELETE') {
      const user = getAuthUser(req);
      if (!user) return sendJSON(res, 401, { success: false, message: 'غير مصرح' });

      const linkId = parseInt(linkDeleteMatch[1], 10);
      const isPrincipal = user.role === 'principal';
      db.links.delete(linkId, user.id, isPrincipal);
      return sendJSON(res, 200, { success: true, message: 'تم حذف الرابط بنجاح' });
    }

    // 14. الرسائل والمذكرات المدرسية
    if (pathname === '/api/messages') {
      const user = getAuthUser(req);
      if (!user) return sendJSON(res, 401, { success: false, message: 'غير مصرح' });

      if (method === 'GET') {
        const messages = db.messages.getAll();
        return sendJSON(res, 200, { success: true, messages });
      }

      if (method === 'POST') {
        const { title, content, type, is_pinned } = await readJSONBody(req);
        if (typeof title !== 'string' || typeof content !== 'string' || title.trim().length < 2 || title.length > 200 || content.trim().length < 1 || content.length > 20000) {
          return sendJSON(res, 400, { success: false, message: 'العنوان (حتى 200 محرف) والمحتوى (حتى 20000 محرف) مطلوبان' });
        }

        // فقط المدير يستطيع نشر مذكرات رسمية أو تنبيهات عاجلة مثبتة
        let messageType = type || 'discussion';
        if (is_pinned !== undefined && typeof is_pinned !== 'boolean' && is_pinned !== 0 && is_pinned !== 1) {
          return sendJSON(res, 400, { success: false, message: 'قيمة التثبيت غير صالحة' });
        }
        let pinned = is_pinned === true || is_pinned === 1 ? 1 : 0;
        if (!['official', 'discussion', 'urgent'].includes(messageType)) {
          return sendJSON(res, 400, { success: false, message: 'نوع الرسالة غير صالح' });
        }
        if (user.role !== 'principal' && (messageType !== 'discussion' || pinned)) {
          return sendJSON(res, 403, { success: false, message: 'نشر المذكرات والتنبيهات المثبتة محصور بالإدارة' });
        }

        const msgId = db.messages.create({
          title: title.trim(),
          content: content.trim(),
          type: messageType,
          is_pinned: pinned,
          user_id: user.id
        });

        return sendJSON(res, 201, { success: true, message: 'تم نشر الرسالة في لوحة المؤسسة بنجاح', msgId });
      }
    }

    // 15. حذف رسالة
    const msgDeleteMatch = pathname.match(/^\/api\/messages\/(\d+)$/);
    if (msgDeleteMatch && method === 'DELETE') {
      const user = getAuthUser(req);
      if (!user) return sendJSON(res, 401, { success: false, message: 'غير مصرح' });

      const msgId = parseInt(msgDeleteMatch[1], 10);
      const isPrincipal = user.role === 'principal';
      db.messages.delete(msgId, user.id, isPrincipal);
      return sendJSON(res, 200, { success: true, message: 'تم حذف الرسالة بنجاح' });
    }

    // 16. إحصائيات عامة (مع حجب بيانات الحسابات عن غير المدير)
    if (pathname === '/api/stats' && method === 'GET') {
      const user = getAuthUser(req);
      if (!user) return sendJSON(res, 401, { success: false, message: 'غير مصرح' });

      const allStats = db.getStats();
      if (user.role === 'principal') {
        return sendJSON(res, 200, { success: true, stats: allStats });
      } else {
        // حجب بيانات الحسابات والأساتذة عن الأساتذة
        const teacherStats = {
          totalDocs: allStats.totalDocs,
          totalDownloads: allStats.totalDownloads,
          totalLinks: allStats.totalLinks,
          totalMessages: allStats.totalMessages
        };
        return sendJSON(res, 200, { success: true, stats: teacherStats });
      }
    }

    // ==========================================
    // تقديم الملفات الثابتة (Static Files & Frontend)
    // ==========================================
    let decodedPath;
    try { decodedPath = decodeURIComponent(pathname); } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', ...responseHeaders(req) });
      return res.end('مسار غير صالح');
    }
    let filePath = path.resolve(PUBLIC_DIR, decodedPath === '/' ? 'index.html' : `.${decodedPath}`);
    if (!isWithin(path.resolve(PUBLIC_DIR), filePath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...responseHeaders(req) });
      return res.end('غير موجود');
    }

    // إذا لم يكن المسار ينتهي بامتداد، يتم توجيهه إلى index.html
    if (!path.extname(filePath)) {
      filePath = path.join(PUBLIC_DIR, 'index.html');
    }

    fs.stat(filePath, (err, stats) => {
      if (err || !stats.isFile()) {
        const notFoundPath = path.join(PUBLIC_DIR, 'index.html');
        if (fs.existsSync(notFoundPath)) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return fs.createReadStream(notFoundPath).pipe(res);
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('الملف غير موجود');
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';

      res.writeHead(200, {
        ...responseHeaders(req),
        'Content-Type': contentType,
        'Cache-Control': 'no-cache',
        'Content-Security-Policy': "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline' https:; script-src 'self' https:; connect-src 'self' https://*.supabase.co; font-src 'self' https: data:"
      });
      fs.createReadStream(filePath).pipe(res);
    });

  } catch (error) {
    console.error('Server error:', error);
    const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
    sendJSON(res, statusCode, { success: false, message: statusCode === 413 ? 'حجم الطلب أكبر من المسموح' : statusCode === 400 ? 'صيغة الطلب غير صالحة' : 'حدث خطأ داخلي في الخادم' });
  }
});

if (require.main === module) {
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`\n======================================================`);
    console.log(`🏫 منصة مدرستي الرقمية تعمل بنجاح!`);
    console.log(`📡 العنوان المحلي: http://localhost:${PORT}`);
    console.log(`======================================================\n`);
  });
}

module.exports = { server };

