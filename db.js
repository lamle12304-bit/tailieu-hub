const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');
const { Pool } = require('pg');

const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'tailieu.db');
const USE_PG = Boolean(process.env.DATABASE_URL);

let db = null;
let pool = null;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  const [salt, key] = String(storedHash || '').split(':');
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function toPgSql(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

function saveDb() {
  if (USE_PG || !db) return;
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

async function queryAll(sql, params = []) {
  if (USE_PG) {
    const res = await pool.query(toPgSql(sql), params);
    return res.rows;
  }
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

async function queryOne(sql, params = []) {
  const rows = await queryAll(sql, params);
  return rows[0] || null;
}

async function run(sql, params = [], persist = true) {
  if (USE_PG) {
    let pgSql = toPgSql(sql);
    const isInsert = /^\s*INSERT\s+INTO/i.test(pgSql) && !/\bRETURNING\b/i.test(pgSql);
    if (isInsert) pgSql += ' RETURNING id';
    const res = await pool.query(pgSql, params);
    return isInsert ? (res.rows[0]?.id ?? null) : null;
  }
  db.run(sql, params);
  const lastIdRow = await queryOne('SELECT last_insert_rowid() AS id');
  if (persist) saveDb();
  return lastIdRow ? lastIdRow.id : null;
}

function getPgPool() {
  return pool;
}

async function initDb() {
  if (USE_PG) {
    if (pool) return pool;
    const isLocalPg = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL);
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: isLocalPg ? false : { rejectUnauthorized: false }
    });

    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS categories (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        slug TEXT NOT NULL UNIQUE
      );

      CREATE TABLE IF NOT EXISTS documents (
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT DEFAULT '',
        category_id INTEGER NOT NULL REFERENCES categories(id),
        doc_type TEXT NOT NULL,
        source_type TEXT NOT NULL,
        file_path TEXT,
        file_name TEXT,
        file_size INTEGER DEFAULT 0,
        external_url TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        reject_reason TEXT DEFAULT '',
        views INTEGER NOT NULL DEFAULT 0,
        downloads INTEGER NOT NULL DEFAULT 0,
        author_id INTEGER NOT NULL REFERENCES users(id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await seedInitialData();
    return pool;
  }

  if (db) return db;

  const SQL = await initSqlJs();
  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  db.run(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL UNIQUE
    );

    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      category_id INTEGER NOT NULL,
      doc_type TEXT NOT NULL,
      source_type TEXT NOT NULL,
      file_path TEXT,
      file_name TEXT,
      file_size INTEGER DEFAULT 0,
      external_url TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      reject_reason TEXT DEFAULT '',
      views INTEGER NOT NULL DEFAULT 0,
      downloads INTEGER NOT NULL DEFAULT 0,
      author_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (category_id) REFERENCES categories(id),
      FOREIGN KEY (author_id) REFERENCES users(id)
    );
  `);

  await seedInitialData();
  saveDb();
  return db;
}

async function seedInitialData() {
  const existingAdmin = await queryOne('SELECT id FROM users WHERE role = ?', ['admin']);
  let adminId = existingAdmin ? existingAdmin.id : null;

  if (!adminId) {
    const initialPass = process.env.ADMIN_PASSWORD || 'admin123';
    adminId = await run(
      'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)',
      ['admin', hashPassword(initialPass), 'admin'],
      false
    );
  }

  const catCount = await queryOne('SELECT COUNT(*) AS count FROM categories');
  if (!catCount || Number(catCount.count) === 0) {
    const defaults = [
      ['Lập trình & CNTT', 'lap-trinh'],
      ['Toán học', 'toan-hoc'],
      ['Tiếng Anh', 'tieng-anh'],
      ['Kinh tế', 'kinh-te'],
      ['Kỹ năng mềm', 'ky-nang-mem'],
      ['Khác', 'khac']
    ];
    for (const [name, slug] of defaults) {
      await run('INSERT INTO categories (name, slug) VALUES (?, ?)', [name, slug], false);
    }
  }

  const docCount = await queryOne('SELECT COUNT(*) AS count FROM documents');
  if (!docCount || Number(docCount.count) === 0) {
    const itCat = await queryOne('SELECT id FROM categories WHERE slug = ?', ['lap-trinh']);
    const engCat = await queryOne('SELECT id FROM categories WHERE slug = ?', ['tieng-anh']);
    const mathCat = await queryOne('SELECT id FROM categories WHERE slug = ?', ['toan-hoc']);

    const samples = [
      [
        'Lộ trình học Web từ con số 0 (MDN Web Docs)',
        'Tài liệu chính thống từ Mozilla giúp người mới nắm vững HTML, CSS và JavaScript cơ bản.',
        itCat.id,
        'Link tham khảo',
        'link',
        'https://developer.mozilla.org/vi/docs/Learn_web_development',
        'approved'
      ],
      [
        'Tổng hợp công thức Giải tích 1 & Đại số tuyến tính',
        'Tóm tắt công thức đạo hàm, tích phân, ma trận phục vụ ôn thi giữa kỳ và cuối kỳ.',
        mathCat.id,
        'Giáo trình',
        'link',
        'https://ocw.mit.edu/courses/18-01sc-single-variable-calculus-fall-2010/',
        'approved'
      ],
      [
        'Bộ từ vựng TOEIC 600 từ thông dụng theo chủ đề',
        'Danh sách từ vựng kèm ví dụ thực tế giúp ôn luyện nhanh cho người mất gốc.',
        engCat.id,
        'Slide',
        'link',
        'https://dictionary.cambridge.org/',
        'approved'
      ]
    ];

    for (const [title, desc, catId, docType, sourceType, url, status] of samples) {
      await run(
        `INSERT INTO documents
          (title, description, category_id, doc_type, source_type, external_url, status, author_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [title, desc, catId, docType, sourceType, url, status, adminId],
        false
      );
    }
  }
}

module.exports = {
  USE_PG,
  initDb,
  getPgPool,
  queryAll,
  queryOne,
  run,
  saveDb,
  hashPassword,
  verifyPassword
};
