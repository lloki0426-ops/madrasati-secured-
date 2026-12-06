// db.js - إدارة قاعدة بيانات منصة مدرستي الرقمية باستخدام SQLite المدمج
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const crypto = require('node:crypto');

const dbPath = process.env.DB_PATH || path.join(__dirname, 'madrasati.db');
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA foreign_keys = ON');

const PASSWORD_ITERATIONS = 210000;
const PASSWORD_HASH_BYTES = 64;
const LEGACY_ITERATIONS = 1000;
const HEX_32 = /^[a-f0-9]{32}$/i;
const HEX_128 = /^[a-f0-9]{128}$/i;

// New hashes are versioned so parameters can be upgraded safely over time.
function hashPassword(password) {
  if (typeof password !== 'string') throw new TypeError('Password must be a string');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, PASSWORD_ITERATIONS, PASSWORD_HASH_BYTES, 'sha512').toString('hex');
  return `pbkdf2$sha512$${PASSWORD_ITERATIONS}$${salt}$${hash}`;
}

function safeHexEqual(left, right) {
  if (!HEX_128.test(left) || !HEX_128.test(right)) return false;
  return crypto.timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

function verifyPassword(password, storedPassword) {
  if (typeof password !== 'string' || typeof storedPassword !== 'string') return false;

  const parts = storedPassword.split('$');
  if (parts.length === 5 && parts[0] === 'pbkdf2' && parts[1] === 'sha512') {
    const iterations = Number(parts[2]);
    const [, , , salt, originalHash] = parts;
    if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > 1_000_000 || !HEX_32.test(salt) || !HEX_128.test(originalHash)) return false;
    const candidate = crypto.pbkdf2Sync(password, salt, iterations, PASSWORD_HASH_BYTES, 'sha512').toString('hex');
    return safeHexEqual(candidate, originalHash);
  }

  // Temporary compatibility for the old salted format only. Plaintext fallback is removed.
  const legacy = storedPassword.split(':');
  if (legacy.length === 2 && HEX_32.test(legacy[0]) && HEX_128.test(legacy[1])) {
    const candidate = crypto.pbkdf2Sync(password, legacy[0], LEGACY_ITERATIONS, PASSWORD_HASH_BYTES, 'sha512').toString('hex');
    return safeHexEqual(candidate, legacy[1]);
  }
  return false;
}

function passwordNeedsRehash(storedPassword) {
  const parts = typeof storedPassword === 'string' ? storedPassword.split('$') : [];
  return parts.length !== 5 || parts[0] !== 'pbkdf2' || parts[1] !== 'sha512' || Number(parts[2]) < PASSWORD_ITERATIONS;
}

// تهيئة الجداول
function initDB() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      phone TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'teacher', -- 'principal' (مدير المؤسسة) أو 'teacher' (أستاذ)
      subject TEXT DEFAULT 'عام',
      grade_level TEXT DEFAULT 'الكل',
      status TEXT NOT NULL DEFAULT 'active', -- 'active', 'pending', 'suspended'
      avatar TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT,
      category TEXT NOT NULL, -- 'جذاذات ودروس', 'فروض وامتحانات', 'مذكرات إدارية', 'استمارات ونماذج', 'كتب ومراجع'
      subject TEXT NOT NULL,
      grade_level TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      file_size TEXT,
      file_type TEXT,
      downloads_count INTEGER DEFAULT 0,
      user_id INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      description TEXT,
      category TEXT NOT NULL, -- 'منصات وزارية', 'أدوات رقمية', 'بنك الأسئلة', 'فيديوهات وشروحات', 'أخرى'
      user_id INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'announcement', -- 'official' (مذكرة رسمية من المدير), 'discussion' (نقاش تربوي), 'urgent' (تنبيه عاجل)
      is_pinned INTEGER DEFAULT 0,
      user_id INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      reset_code TEXT NOT NULL,
      status TEXT DEFAULT 'pending', -- 'pending', 'completed', 'expired'
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  // Expire outstanding secrets from the disabled legacy recovery flow.
  db.prepare("UPDATE password_resets SET status = 'expired' WHERE status = 'pending'").run();
  // Seed demo accounts only in explicitly opted-in local/test environments.
  if (process.env.APP_SEED_DEMO === 'true' && process.env.NODE_ENV !== 'production') seedInitialData();
}

// إضافة بيانات تجريبية واقعية إذا كانت القاعدة فارغة
function seedInitialData() {
  const usersCount = db.prepare('SELECT COUNT(*) as count FROM users').get().count;

  if (usersCount === 0) {
    console.log('جاري تهيئة البيانات الأولية لمنصة مدرستي...');

    // 1. حساب مدير المؤسسة
    const adminPass = hashPassword('admin123');
    const insertUser = db.prepare(`
      INSERT INTO users (name, email, phone, password, role, subject, grade_level, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertUser.run(
      'الأستاذ عبد الرحمن المنصوري',
      'admin@madrasati.edu',
      '0600000001',
      adminPass,
      'principal',
      'إدارة المؤسسة',
      'الإدارة العامة',
      'active'
    );

    // 2. أساتذة المؤسسة
    const teacherPass = hashPassword('teacher123');
    insertUser.run(
      'ذ. محمد الهاشمي',
      'm.hashemi@madrasati.edu',
      '0611223344',
      teacherPass,
      'teacher',
      'الرياضيات',
      'الثانوي التأهيلي',
      'active'
    );

    insertUser.run(
      'ذ. فاطمة الزهراء العمراني',
      'f.omrani@madrasati.edu',
      '0622334455',
      teacherPass,
      'teacher',
      'اللغة العربية',
      'الإعدادي',
      'active'
    );

    insertUser.run(
      'ذ. كمال بلقاسم',
      'k.belkacem@madrasati.edu',
      '0633445566',
      teacherPass,
      'teacher',
      'الفيزياء والكيمياء',
      'الثانوي التأهيلي',
      'active'
    );

    insertUser.run(
      'ذة. نادية التازي',
      'n.tazi@madrasati.edu',
      '0644556677',
      teacherPass,
      'teacher',
      'علوم الحياة والأرض',
      'الإعدادي',
      'active'
    );

    insertUser.run(
      'ذ. طارق السعدي',
      't.saadi@madrasati.edu',
      '0655667788',
      teacherPass,
      'teacher',
      'اللغة الإنجليزية',
      'المشترك',
      'active'
    );

    // 3. إضافة رسائل وتوجيهات إدارية ومناقشات
    const insertMsg = db.prepare(`
      INSERT INTO messages (title, content, type, is_pinned, user_id, created_at)
      VALUES (?, ?, ?, ?, ?, datetime('now', ?))
    `);

    insertMsg.run(
      'مذكرة إدارية رقم 14: انطلاق فروض المراقبة المستمرة للفصل الأول',
      'تحية تربوية لجميع السادة الأساتذة، ننهي إلى علمكم أن رزنامة الفروض المحروسة تنطلق ابتداءً من يوم الاثنين القادم. يُرجى التفضل بإيداع نسخ الاختبارات وسلم التنقيط بإدارة المؤسسة أو عبر هذه المنصة قبل نهاية الأسبوع.',
      'official',
      1,
      1,
      '-2 days'
    );

    insertMsg.run(
      'تذكير عاجل: مواعيد مجالس الأقسام التعليمية',
      'تُعقد مجالس التنسيق التربوي يوم الخميس المقبل بقاعة الاجتماعات ابتداءً من الساعة الثالثة بعد الزوال لتدارس المخرجات التقييمية ومقترحات الدعم التربوي.',
      'urgent',
      1,
      1,
      '-1 days'
    );

    insertMsg.run(
      'تبادل مقترحات: أنشطة الأسبوع الثقافي والعلمي للمؤسسة',
      'مرحباً بالزملاء الكرام، نفتح هذا الفضاء لتجميع أفكاركم ومقترحات نواديكم المدرسية للمشاركة في فعاليات الأسبوع الثقافي. لا تترددوا في إدراج أفكار الورشات والمسابقات.',
      'discussion',
      0,
      2,
      '-5 hours'
    );

    // 4. إضافة روابط مفيدة
    const insertLink = db.prepare(`
      INSERT INTO links (title, url, description, category, user_id, created_at)
      VALUES (?, ?, ?, ?, ?, datetime('now', ?))
    `);

    insertLink.run(
      'البوابة الرسمية لوزارة التربية والتعليم',
      'https://www.men.gov.ma',
      'المدخل الرسمي للمذكرات الوزارية، البرامج الدراسية، والمقررات الرسمية للموسم الدراسي.',
      'منصات وزارية',
      1,
      '-3 days'
    );

    insertLink.run(
      'منظومة مسار للتدبير المدرسي (Massar)',
      'https://massarservice.men.gov.ma',
      'منصة إدارة النقط، الغياب، ومسك فروض المراقبة المستمرة.',
      'منصات وزارية',
      1,
      '-2 days'
    );

    insertLink.run(
      'بنك الموارد الرقمية التفاعلية PhET للتجارب العلمية',
      'https://phet.colorado.edu/ar_SA/',
      'محاكاة تفاعلية ثلاثية الأبعاد لمفاهيم الفيزياء، الكيمياء، والرياضيات لجميع المستويات.',
      'أدوات رقمية',
      4,
      '-1 days'
    );

    insertLink.run(
      'المنصة التعليمية للوثائق والامتحانات الوطنية السابقة',
      'https://www.moutamadris.ma',
      'مستودع شامل لنماذج الامتحانات مع التصحيح وعناصر الإجابة الرسمية.',
      'بنك الأسئلة',
      3,
      '-6 hours'
    );

    // 5. إضافة وثائق أولية نموذجية
    const insertDoc = db.prepare(`
      INSERT INTO documents (title, description, category, subject, grade_level, file_name, file_path, file_size, file_type, downloads_count, user_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', ?))
    `);

    insertDoc.run(
      'جذاذة نموذجية: الدالات العددية والدراسة التحليلية',
      'تخطيط تربوي شامل لوحدة الدوال العددية متضمن للكفايات المستهدفة وأنشطة التعلم والتقويم التشخيصي.',
      'جذاذات ودروس',
      'الرياضيات',
      'الثانوي التأهيلي',
      'fiche_pedagogique_math_fonctions.pdf',
      'sample_docs/fiche_pedagogique_math_fonctions.pdf',
      '1.4 MB',
      'application/pdf',
      28,
      2,
      '-4 days'
    );

    insertDoc.run(
      'الفرض المحروس رقم 1 - الدورة الأولى مع عناصر الإجابة',
      'موضوع الفرض المحروس الأول في مادة اللغة العربية مع شبكة التنقيط وسلم توزيع الدرجات.',
      'فروض وامتحانات',
      'اللغة العربية',
      'الإعدادي',
      'controle_arabe_semestre1.pdf',
      'sample_docs/controle_arabe_semestre1.pdf',
      '850 KB',
      'application/pdf',
      42,
      3,
      '-3 days'
    );

    insertDoc.run(
      'دليل المساطر الإدارية والتربوية للمؤسسات التعليمية',
      'الدليل المرجعي الصادر عن الوزارة المنظم لاختصاصات الأطر التعليمية ومجالس المؤسسة وهيئة التدريس.',
      'مذكرات إدارية',
      'عام',
      'الكل',
      'guide_procedures_scolaires.pdf',
      'sample_docs/guide_procedures_scolaires.pdf',
      '3.2 MB',
      'application/pdf',
      65,
      1,
      '-5 days'
    );

    insertDoc.run(
      'دفتر التحضير اليومي وشبكة تتبع الغياب والمواظبة (Word + Excel)',
      'نموذج قابل للتعديل لتتبع وتقويم مستوى التلاميذ اليومي والمواظبة على الأنشطة الصفية.',
      'استمارات ونماذج',
      'عام',
      'الكل',
      'cahier_journal_suivi_eleves.docx',
      'sample_docs/cahier_journal_suivi_eleves.docx',
      '620 KB',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      31,
      1,
      '-2 days'
    );

    insertDoc.run(
      'سلسلة تمارين وتجارب مختبرية في الميكانيك والكهرباء',
      'أنشطة وتجارب تطبيقية للمختبر العلمي مع رسوم بيانية توضيحية للمفاهيم الفيزيائية.',
      'كتب ومراجع',
      'الفيزياء والكيمياء',
      'الثانوي التأهيلي',
      'tp_physique_chimie_mecanique.pdf',
      'sample_docs/tp_physique_chimie_mecanique.pdf',
      '2.1 MB',
      'application/pdf',
      19,
      4,
      '-1 days'
    );

    console.log('تمت تهيئة البيانات الأولية بنجاح!');
  }
}

// تصدير واجهات التعامل مع البيانات
module.exports = {
  db,
  initDB,
  hashPassword,
  verifyPassword,
  passwordNeedsRehash,
  
  // دوال المستخدمين
  users: {
    findByEmailOrPhone(identifier) {
      return db.prepare('SELECT * FROM users WHERE email = ? OR phone = ?').get(identifier, identifier);
    },
    findById(id) {
      return db.prepare('SELECT id, name, email, phone, role, subject, grade_level, status, avatar, created_at FROM users WHERE id = ?').get(id);
    },
    findFullById(id) {
      return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    },
    getAll() {
      return db.prepare('SELECT id, name, email, phone, role, subject, grade_level, status, avatar, created_at FROM users ORDER BY role DESC, created_at DESC').all();
    },
    create({ name, email, phone, password, role = 'teacher', subject = 'عام', grade_level = 'الكل', status = 'active' }) {
      const hashed = hashPassword(password);
      const res = db.prepare(`
        INSERT INTO users (name, email, phone, password, role, subject, grade_level, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(name, email, phone, hashed, role, subject, grade_level, status);
      return res.lastInsertRowid;
    },
    update(id, { name, email, phone, subject, grade_level, status, role }) {
      return db.prepare(`
        UPDATE users
        SET name = COALESCE(?, name),
            email = COALESCE(?, email),
            phone = COALESCE(?, phone),
            subject = COALESCE(?, subject),
            grade_level = COALESCE(?, grade_level),
            status = COALESCE(?, status),
            role = COALESCE(?, role)
        WHERE id = ?
      `).run(name, email, phone, subject, grade_level, status, role, id);
    },
    updatePassword(id, newPassword) {
      const hashed = hashPassword(newPassword);
      return db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hashed, id);
    },
    delete(id) {
      return db.prepare('DELETE FROM users WHERE id = ?').run(id);
    }
  },

  // دوال الوثائق
  documents: {
    getAll(filters = {}) {
      let query = `
        SELECT d.*, u.name as author_name, u.role as author_role, u.subject as author_subject
        FROM documents d
        JOIN users u ON d.user_id = u.id
        WHERE 1=1
      `;
      const params = [];

      if (filters.category && filters.category !== 'الكل') {
        query += ' AND d.category = ?';
        params.push(filters.category);
      }
      if (filters.subject && filters.subject !== 'الكل') {
        query += ' AND d.subject = ?';
        params.push(filters.subject);
      }
      if (filters.grade && filters.grade !== 'الكل') {
        query += ' AND d.grade_level = ?';
        params.push(filters.grade);
      }
      if (filters.search) {
        query += ' AND (d.title LIKE ? OR d.description LIKE ?)';
        params.push(`%${filters.search}%`, `%${filters.search}%`);
      }

      query += ' ORDER BY d.created_at DESC';
      return db.prepare(query).all(...params);
    },
    getById(id) {
      return db.prepare(`
        SELECT d.*, u.name as author_name
        FROM documents d
        JOIN users u ON d.user_id = u.id
        WHERE d.id = ?
      `).get(id);
    },
    create({ title, description, category, subject, grade_level, file_name, file_path, file_size, file_type, user_id }) {
      const res = db.prepare(`
        INSERT INTO documents (title, description, category, subject, grade_level, file_name, file_path, file_size, file_type, user_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(title, description, category, subject, grade_level, file_name, file_path, file_size, file_type, user_id);
      return res.lastInsertRowid;
    },
    incrementDownloads(id) {
      return db.prepare('UPDATE documents SET downloads_count = downloads_count + 1 WHERE id = ?').run(id);
    },
    delete(id, userId, isPrincipal = false) {
      if (isPrincipal) {
        return db.prepare('DELETE FROM documents WHERE id = ?').run(id);
      }
      return db.prepare('DELETE FROM documents WHERE id = ? AND user_id = ?').run(id, userId);
    }
  },

  // دوال الروابط
  links: {
    getAll(category) {
      let query = `
        SELECT l.*, u.name as author_name
        FROM links l
        JOIN users u ON l.user_id = u.id
      `;
      const params = [];
      if (category && category !== 'الكل') {
        query += ' WHERE l.category = ?';
        params.push(category);
      }
      query += ' ORDER BY l.created_at DESC';
      return db.prepare(query).all(...params);
    },
    create({ title, url, description, category, user_id }) {
      const res = db.prepare(`
        INSERT INTO links (title, url, description, category, user_id)
        VALUES (?, ?, ?, ?, ?)
      `).run(title, url, description, category, user_id);
      return res.lastInsertRowid;
    },
    delete(id, userId, isPrincipal = false) {
      if (isPrincipal) {
        return db.prepare('DELETE FROM links WHERE id = ?').run(id);
      }
      return db.prepare('DELETE FROM links WHERE id = ? AND user_id = ?').run(id, userId);
    }
  },

  // دوال الرسائل والمذكرات
  messages: {
    getAll() {
      return db.prepare(`
        SELECT m.*, u.name as author_name, u.role as author_role
        FROM messages m
        JOIN users u ON m.user_id = u.id
        ORDER BY m.is_pinned DESC, m.created_at DESC
      `).all();
    },
    create({ title, content, type = 'discussion', is_pinned = 0, user_id }) {
      const res = db.prepare(`
        INSERT INTO messages (title, content, type, is_pinned, user_id)
        VALUES (?, ?, ?, ?, ?)
      `).run(title, content, type, is_pinned, user_id);
      return res.lastInsertRowid;
    },
    delete(id, userId, isPrincipal = false) {
      if (isPrincipal) {
        return db.prepare('DELETE FROM messages WHERE id = ?').run(id);
      }
      return db.prepare('DELETE FROM messages WHERE id = ? AND user_id = ?').run(id, userId);
    }
  },

  // الإحصائيات العامة للمدير
  getStats() {
    const totalTeachers = db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'teacher'").get().count;
    const activeTeachers = db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'teacher' AND status = 'active'").get().count;
    const totalDocs = db.prepare('SELECT COUNT(*) as count FROM documents').get().count;
    const totalDownloads = db.prepare('SELECT SUM(downloads_count) as count FROM documents').get().count || 0;
    const totalLinks = db.prepare('SELECT COUNT(*) as count FROM links').get().count;
    const totalMessages = db.prepare('SELECT COUNT(*) as count FROM messages').get().count;

    return {
      totalTeachers,
      activeTeachers,
      totalDocs,
      totalDownloads,
      totalLinks,
      totalMessages
    };
  }
};
