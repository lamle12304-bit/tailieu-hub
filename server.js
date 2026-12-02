const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

const express = require('express');
const session = require('express-session');
const pgSession = require('connect-pg-simple')(session);
const multer = require('multer');
const {
  USE_PG,
  initDb,
  getPgPool,
  queryAll,
  queryOne,
  run,
  hashPassword,
  verifyPassword
} = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const UPLOADS_DIR = path.join(__dirname, 'uploads');

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const SUPABASE_BUCKET = process.env.SUPABASE_BUCKET || 'documents';
const USE_SUPABASE_STORAGE = Boolean(SUPABASE_URL && SUPABASE_KEY);

if (!USE_SUPABASE_STORAGE && !fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const ALLOWED_DOC_TYPES = ['Giáo trình', 'Slide', 'Đề thi', 'Link tham khảo'];
const ALLOWED_EXTENSIONS = new Set([
  '.pdf', '.ppt', '.pptx', '.doc', '.docx', '.txt', '.md', '.png', '.jpg', '.jpeg', '.zip'
]);

const storage = USE_SUPABASE_STORAGE
  ? multer.memoryStorage()
  : multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
      filename: (_req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        const safeName = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
        cb(null, safeName);
      }
    });

const upload = multer({
  storage,
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return cb(new Error('Định dạng file không được hỗ trợ. Chỉ nhận PDF, Slide, Word, Ảnh, TXT, ZIP.'));
    }
    cb(null, true);
  }
});

app.set('trust proxy', 1);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function createRateLimit({ windowMs, max, message }) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || 'unknown';
    const record = hits.get(key);
    if (!record || now > record.resetAt) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (record.count >= max) {
      return res.status(429).json({ error: message });
    }
    record.count += 1;
    if (hits.size > 5000) {
      for (const [k, v] of hits) {
        if (now > v.resetAt) hits.delete(k);
      }
    }
    next();
  };
}

const authLimiter = createRateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.'
});

const submitLimiter = createRateLimit({
  windowMs: 10 * 60 * 1000,
  max: 15,
  message: 'Bạn gửi tài liệu quá nhanh, vui lòng thử lại sau ít phút.'
});

function requireAuth(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({ error: 'Bạn cần đăng nhập để thực hiện thao tác này.' });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.session.user || req.session.user.role !== 'admin') {
    return res.status(403).json({ error: 'Chỉ quản trị viên (Admin) mới có quyền này.' });
  }
  next();
}

function isValidHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function slugify(text) {
  return String(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

function resolveUploadPath(filePath) {
  if (!filePath || filePath.startsWith('sb:')) return null;
  const fullPath = path.resolve(UPLOADS_DIR, path.basename(filePath));
  if (!fullPath.startsWith(UPLOADS_DIR + path.sep)) return null;
  return fullPath;
}

async function uploadToSupabase(objectKey, buffer, contentType) {
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${SUPABASE_BUCKET}/${objectKey}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${SUPABASE_KEY}`,
      apikey: SUPABASE_KEY,
      'Content-Type': contentType || 'application/octet-stream'
    },
    body: buffer
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Supabase Storage upload failed (${res.status}): ${errText}`);
  }
}

async function fetchFromSupabase(objectKey) {
  return fetch(`${SUPABASE_URL}/storage/v1/object/${SUPABASE_BUCKET}/${objectKey}`, {
    headers: {
      Authorization: `Bearer ${SUPABASE_KEY}`,
      apikey: SUPABASE_KEY
    }
  });
}

async function deleteFromSupabase(objectKey) {
  await fetch(`${SUPABASE_URL}/storage/v1/object/${SUPABASE_BUCKET}/${objectKey}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${SUPABASE_KEY}`,
      apikey: SUPABASE_KEY
    }
  }).catch(() => {});
}

function setupRoutes() {
  // --- AUTH ROUTES ---

  app.post(
    '/api/auth/register',
    authLimiter,
    asyncHandler(async (req, res) => {
      const username = String(req.body.username || '').trim();
      const password = String(req.body.password || '');

      if (username.length < 3 || username.length > 30 || !/^[a-zA-Z0-9_]+$/.test(username)) {
        return res.status(400).json({ error: 'Tên đăng nhập từ 3-30 ký tự, chỉ gồm chữ, số và dấu gạch dưới.' });
      }
      if (password.length < 6) {
        return res.status(400).json({ error: 'Mật khẩu phải có ít nhất 6 ký tự.' });
      }

      const existing = await queryOne('SELECT id FROM users WHERE username = ?', [username]);
      if (existing) {
        return res.status(409).json({ error: 'Tên đăng nhập đã tồn tại.' });
      }

      const userId = await run(
        'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)',
        [username, hashPassword(password), 'user']
      );

      const user = { id: userId, username, role: 'user' };
      req.session.user = user;
      res.status(201).json({ user });
    })
  );

  app.post(
    '/api/auth/login',
    authLimiter,
    asyncHandler(async (req, res) => {
      const username = String(req.body.username || '').trim();
      const password = String(req.body.password || '');

      const userRow = await queryOne('SELECT * FROM users WHERE username = ?', [username]);
      if (!userRow || !verifyPassword(password, userRow.password_hash)) {
        return res.status(401).json({ error: 'Sai tên đăng nhập hoặc mật khẩu.' });
      }

      const user = { id: userRow.id, username: userRow.username, role: userRow.role };
      req.session.user = user;
      res.json({ user });
    })
  );

  app.post('/api/auth/logout', (req, res) => {
    req.session.destroy(() => {
      res.json({ ok: true });
    });
  });

  app.get('/api/auth/me', (req, res) => {
    res.json({ user: req.session.user || null });
  });

  app.post(
    '/api/auth/change-password',
    requireAuth,
    asyncHandler(async (req, res) => {
      const currentPassword = String(req.body.currentPassword || '');
      const newPassword = String(req.body.newPassword || '');

      if (newPassword.length < 6) {
        return res.status(400).json({ error: 'Mật khẩu mới phải có ít nhất 6 ký tự.' });
      }

      const userRow = await queryOne('SELECT id, password_hash FROM users WHERE id = ?', [req.session.user.id]);
      if (!userRow || !verifyPassword(currentPassword, userRow.password_hash)) {
        return res.status(401).json({ error: 'Mật khẩu hiện tại không đúng.' });
      }

      await run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(newPassword), userRow.id]);
      res.json({ ok: true, message: 'Đổi mật khẩu thành công!' });
    })
  );

  // --- PUBLIC ROUTES ---

  app.get(
    '/api/categories',
    asyncHandler(async (_req, res) => {
      const categories = await queryAll('SELECT id, name, slug FROM categories ORDER BY id ASC');
      res.json({ categories });
    })
  );

  app.get(
    '/api/documents',
    asyncHandler(async (req, res) => {
      const q = String(req.query.q || '').trim().toLowerCase();
      const category = String(req.query.category || '').trim();
      const docType = String(req.query.type || '').trim();
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 12));

      let whereClause = " WHERE d.status = 'approved'";
      const params = [];

      if (q) {
        whereClause += ' AND (LOWER(d.title) LIKE ? OR LOWER(d.description) LIKE ?)';
        params.push(`%${q}%`, `%${q}%`);
      }
      if (category) {
        whereClause += ' AND c.slug = ?';
        params.push(category);
      }
      if (docType) {
        whereClause += ' AND d.doc_type = ?';
        params.push(docType);
      }

      const countRow = await queryOne(
        `SELECT COUNT(*) AS total
         FROM documents d
         JOIN categories c ON d.category_id = c.id${whereClause}`,
        params
      );
      const total = countRow ? Number(countRow.total) : 0;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const safePage = Math.min(page, totalPages);
      const offset = (safePage - 1) * limit;

      const documents = await queryAll(
        `SELECT d.id, d.title, d.description, d.doc_type, d.source_type,
                d.file_name, d.file_size, d.external_url, d.views, d.downloads, d.created_at,
                c.id AS category_id, c.name AS category_name, c.slug AS category_slug,
                u.username AS author_name
         FROM documents d
         JOIN categories c ON d.category_id = c.id
         JOIN users u ON d.author_id = u.id${whereClause}
         ORDER BY d.created_at DESC, d.id DESC
         LIMIT ? OFFSET ?`,
        [...params, limit, offset]
      );
      res.json({ documents, total, page: safePage, totalPages });
    })
  );

  app.get(
    '/api/documents/:id',
    asyncHandler(async (req, res) => {
      const doc = await queryOne(
        `SELECT d.*, c.name AS category_name, u.username AS author_name
         FROM documents d
         JOIN categories c ON d.category_id = c.id
         JOIN users u ON d.author_id = u.id
         WHERE d.id = ?`,
        [req.params.id]
      );

      if (!doc) return res.status(404).json({ error: 'Không tìm thấy tài liệu.' });
      const isOwnerOrAdmin =
        req.session.user &&
        (req.session.user.role === 'admin' || req.session.user.id === doc.author_id);

      if (doc.status !== 'approved' && !isOwnerOrAdmin) {
        return res.status(403).json({ error: 'Tài liệu này chưa được duyệt.' });
      }

      if (doc.status === 'approved') {
        await run('UPDATE documents SET views = views + 1 WHERE id = ?', [doc.id]);
        doc.views += 1;
      }

      res.json({ document: doc });
    })
  );

  app.get(
    '/api/documents/:id/preview',
    asyncHandler(async (req, res) => {
      const doc = await queryOne('SELECT * FROM documents WHERE id = ?', [req.params.id]);
      if (!doc || doc.source_type !== 'file') {
        return res.status(404).json({ error: 'Không có file xem trước.' });
      }
      const isOwnerOrAdmin =
        req.session.user &&
        (req.session.user.role === 'admin' || req.session.user.id === doc.author_id);
      if (doc.status !== 'approved' && !isOwnerOrAdmin) {
        return res.status(403).json({ error: 'Tài liệu chưa được duyệt.' });
      }

      if (doc.file_path && doc.file_path.startsWith('sb:')) {
        const sbRes = await fetchFromSupabase(doc.file_path.slice(3));
        if (!sbRes.ok) return res.status(404).json({ error: 'File không còn tồn tại trên kho lưu trữ.' });
        res.setHeader('Content-Type', sbRes.headers.get('content-type') || 'application/octet-stream');
        const buf = Buffer.from(await sbRes.arrayBuffer());
        return res.send(buf);
      }

      const fullPath = resolveUploadPath(doc.file_path);
      if (!fullPath || !fs.existsSync(fullPath)) {
        return res.status(404).json({ error: 'File không còn tồn tại trên máy chủ.' });
      }

      res.sendFile(fullPath);
    })
  );

  app.get(
    '/api/documents/:id/download',
    asyncHandler(async (req, res) => {
      const doc = await queryOne('SELECT * FROM documents WHERE id = ?', [req.params.id]);
      if (!doc) return res.status(404).json({ error: 'Không tìm thấy tài liệu.' });
      if (doc.status !== 'approved') {
        return res.status(403).json({ error: 'Tài liệu chưa được duyệt.' });
      }

      await run('UPDATE documents SET downloads = downloads + 1 WHERE id = ?', [doc.id]);

      if (doc.source_type === 'link') {
        return res.redirect(doc.external_url);
      }

      if (doc.file_path && doc.file_path.startsWith('sb:')) {
        const sbRes = await fetchFromSupabase(doc.file_path.slice(3));
        if (!sbRes.ok) return res.status(404).json({ error: 'File không còn tồn tại trên kho lưu trữ.' });
        const encodedName = encodeURIComponent(doc.file_name || 'tailieu');
        res.setHeader('Content-Type', sbRes.headers.get('content-type') || 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodedName}`);
        const buf = Buffer.from(await sbRes.arrayBuffer());
        return res.send(buf);
      }

      const fullPath = resolveUploadPath(doc.file_path);
      if (!fullPath || !fs.existsSync(fullPath)) {
        return res.status(404).json({ error: 'File không còn tồn tại trên máy chủ.' });
      }

      res.download(fullPath, doc.file_name || path.basename(fullPath));
    })
  );

  // --- AUTHENTICATED USER ROUTES ---

  app.post('/api/documents', requireAuth, submitLimiter, (req, res, next) => {
    upload.single('file')(req, res, async (err) => {
      if (err) {
        return res.status(400).json({ error: err.message || 'Lỗi tải file lên.' });
      }

      try {
        const title = String(req.body.title || '').trim();
        const description = String(req.body.description || '').trim();
        const categoryId = Number(req.body.category_id);
        const docType = String(req.body.doc_type || '').trim();
        const sourceType = req.body.source_type === 'file' ? 'file' : 'link';
        const externalUrl = String(req.body.external_url || '').trim();

        const cleanupLocal = () => {
          if (req.file && req.file.path && fs.existsSync(req.file.path)) {
            fs.unlinkSync(req.file.path);
          }
        };

        if (title.length < 3 || title.length > 150) {
          cleanupLocal();
          return res.status(400).json({ error: 'Tiêu đề tài liệu phải từ 3 đến 150 ký tự.' });
        }
        if (!ALLOWED_DOC_TYPES.includes(docType)) {
          cleanupLocal();
          return res.status(400).json({ error: 'Loại tài liệu không hợp lệ.' });
        }
        const cat = await queryOne('SELECT id FROM categories WHERE id = ?', [categoryId]);
        if (!cat) {
          cleanupLocal();
          return res.status(400).json({ error: 'Môn học / chủ đề không tồn tại.' });
        }

        if (sourceType === 'file' && !req.file) {
          return res.status(400).json({ error: 'Vui lòng chọn file tài liệu để tải lên.' });
        }
        if (sourceType === 'link') {
          cleanupLocal();
          if (!isValidHttpUrl(externalUrl)) {
            return res.status(400).json({ error: 'Đường dẫn (URL) không hợp lệ. Phải bắt đầu bằng http:// hoặc https://' });
          }
        }

        const initialStatus = req.session.user.role === 'admin' ? 'approved' : 'pending';
        const fileName = req.file ? Buffer.from(req.file.originalname, 'latin1').toString('utf8') : null;

        let storedPath = null;
        if (sourceType === 'file' && req.file) {
          if (USE_SUPABASE_STORAGE) {
            const ext = path.extname(req.file.originalname).toLowerCase();
            const objectKey = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
            await uploadToSupabase(objectKey, req.file.buffer, req.file.mimetype);
            storedPath = `sb:${objectKey}`;
          } else {
            storedPath = req.file.filename;
          }
        }

        const id = await run(
          `INSERT INTO documents
            (title, description, category_id, doc_type, source_type, file_path, file_name, file_size, external_url, status, author_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            title,
            description,
            categoryId,
            docType,
            sourceType,
            storedPath,
            fileName,
            req.file ? req.file.size : 0,
            sourceType === 'link' ? externalUrl : null,
            initialStatus,
            req.session.user.id
          ]
        );

        res.status(201).json({
          id,
          status: initialStatus,
          message:
            initialStatus === 'approved'
              ? 'Đã đăng tài liệu thành công!'
              : 'Đã gửi tài liệu! Tài liệu đang chờ Admin duyệt.'
        });
      } catch (innerErr) {
        next(innerErr);
      }
    });
  });

  app.get(
    '/api/my-documents',
    requireAuth,
    asyncHandler(async (req, res) => {
      const documents = await queryAll(
        `SELECT d.*, c.name AS category_name
         FROM documents d
         JOIN categories c ON d.category_id = c.id
         WHERE d.author_id = ?
         ORDER BY d.created_at DESC, d.id DESC`,
        [req.session.user.id]
      );
      res.json({ documents });
    })
  );

  // --- ADMIN ROUTES ---

  app.get(
    '/api/admin/documents',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const status = String(req.query.status || 'pending');
      let sql = `
        SELECT d.*, c.name AS category_name, u.username AS author_name
        FROM documents d
        JOIN categories c ON d.category_id = c.id
        JOIN users u ON d.author_id = u.id
      `;
      const params = [];
      if (status !== 'all') {
        sql += ' WHERE d.status = ?';
        params.push(status);
      }
      sql += ' ORDER BY d.created_at DESC, d.id DESC';
      res.json({ documents: await queryAll(sql, params) });
    })
  );

  app.patch(
    '/api/admin/documents/:id/status',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const status = req.body.status;
      const rejectReason = String(req.body.reject_reason || '').trim();
      if (!['approved', 'rejected', 'pending'].includes(status)) {
        return res.status(400).json({ error: 'Trạng thái không hợp lệ.' });
      }

      const doc = await queryOne('SELECT id FROM documents WHERE id = ?', [req.params.id]);
      if (!doc) return res.status(404).json({ error: 'Không tìm thấy tài liệu.' });

      await run(
        'UPDATE documents SET status = ?, reject_reason = ? WHERE id = ?',
        [status, status === 'rejected' ? rejectReason : '', req.params.id]
      );
      res.json({ ok: true });
    })
  );

  app.delete(
    '/api/admin/documents/:id',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const doc = await queryOne('SELECT id, file_path FROM documents WHERE id = ?', [req.params.id]);
      if (!doc) return res.status(404).json({ error: 'Không tìm thấy tài liệu.' });

      if (doc.file_path && doc.file_path.startsWith('sb:')) {
        await deleteFromSupabase(doc.file_path.slice(3));
      } else if (doc.file_path) {
        const fullPath = resolveUploadPath(doc.file_path);
        if (fullPath && fs.existsSync(fullPath)) {
          fs.unlinkSync(fullPath);
        }
      }

      await run('DELETE FROM documents WHERE id = ?', [req.params.id]);
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/admin/categories',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const name = String(req.body.name || '').trim();
      if (name.length < 2 || name.length > 50) {
        return res.status(400).json({ error: 'Tên môn học/chủ đề phải từ 2 đến 50 ký tự.' });
      }
      const slug = slugify(name);
      if (!slug) {
        return res.status(400).json({ error: 'Tên không hợp lệ.' });
      }
      const existing = await queryOne('SELECT id FROM categories WHERE slug = ? OR name = ?', [slug, name]);
      if (existing) {
        return res.status(409).json({ error: 'Môn học/chủ đề này đã tồn tại.' });
      }

      const id = await run('INSERT INTO categories (name, slug) VALUES (?, ?)', [name, slug]);
      res.status(201).json({ category: { id, name, slug } });
    })
  );

  app.delete(
    '/api/admin/categories/:id',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const used = await queryOne('SELECT COUNT(*) AS count FROM documents WHERE category_id = ?', [req.params.id]);
      if (used && Number(used.count) > 0) {
        return res.status(400).json({ error: 'Không thể xóa môn học đang có tài liệu.' });
      }
      await run('DELETE FROM categories WHERE id = ?', [req.params.id]);
      res.json({ ok: true });
    })
  );

  app.use((err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: 'Lỗi máy chủ nội bộ.' });
  });
}

initDb()
  .then(() => {
    const sessionConfig = {
      secret: process.env.SESSION_SECRET || 'tailieu-hub-local-secret-key',
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        maxAge: 7 * 24 * 60 * 60 * 1000
      }
    };

    if (USE_PG) {
      sessionConfig.store = new pgSession({
        pool: getPgPool(),
        createTableIfMissing: true
      });
    }

    app.use(session(sessionConfig));
    app.use(express.static(path.join(__dirname, 'public')));
    setupRoutes();

    app.listen(PORT, () => {
      console.log(`Kho Tai Lieu dang chay tai: http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Khong the khoi dong database:', err);
    process.exit(1);
  });
