
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createClient } from '@libsql/client';
import { randomBytes } from 'node:crypto';
import { modules, questions } from './seed.mjs';

// Koneksi database Turso
const db = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN
});

const execute = (sql, args = []) => db.execute({ sql, args });

// Membuat tabel database
const tables = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS modules (
    id INTEGER PRIMARY KEY,
    content TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS questions (
    id INTEGER PRIMARY KEY,
    content TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS module_progress (
    user_id INTEGER REFERENCES users(id),
    module_id INTEGER REFERENCES modules(id),
    PRIMARY KEY(user_id, module_id)
  )`,
  `CREATE TABLE IF NOT EXISTS quiz_results (
    id INTEGER PRIMARY KEY,
    user_id INTEGER REFERENCES users(id),
    score INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS quiz_answers (
    result_id INTEGER REFERENCES quiz_results(id),
    question_id INTEGER REFERENCES questions(id),
    answer INTEGER,
    PRIMARY KEY(result_id, question_id)
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  )`
];

for (const sql of tables) {
  await execute(sql);
}

// Mengisi data awal modul dan kuis
for (const [table, items] of [
  ['modules', modules],
  ['questions', questions]
]) {
  await db.batch(
    items.map((item, i) => ({
      sql: table === 'modules' ? 'INSERT INTO modules (id, content) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET content = excluded.content' : `INSERT OR IGNORE INTO ${table} VALUES (?, ?)`,
      args: [i, JSON.stringify(item)]
    })),
    'write'
  );
}

// Konfigurasi JWT
await execute(
  'INSERT OR IGNORE INTO settings VALUES (?, ?)',
  ['jwt', randomBytes(48).toString('hex')]
);

const secret =
  process.env.JWT_SECRET ||
  (await execute(
    'SELECT value FROM settings WHERE key = ?',
    ['jwt']
  )).rows[0].value;

const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

// Mengambil seluruh data
const all = async (table) => {
  const result = await execute(
    `SELECT content FROM ${table} ORDER BY id`
  );

  return result.rows.map(
    row => JSON.parse(row.content)
  );
};

// Middleware autentikasi
const auth = async (req, res, next) => {
  try {
    const token =
      req.headers.authorization?.split(' ')[1];

    req.uid = Number(
      jwt.verify(token, secret, {
        algorithms: ['HS256']
      }).sub
    );

    const result = await execute(
      'SELECT id FROM users WHERE id = ?',
      [req.uid]
    );

    if (!result.rows.length) {
      throw new Error();
    }

    next();
  } catch {
    res.status(401).json({
      error: 'Silakan masuk kembali.'
    });
  }
};

// Membuat sesi pengguna
const session = (res, user) => {
  res.json({
    token: jwt.sign({}, secret, {
      subject: String(user.id),
      expiresIn: '8h',
      algorithm: 'HS256'
    }),
    user: {
      name: user.name,
      email: user.email
    }
  });
};

// Health check
app.get('/api/health', async (req, res) => {
  await execute('SELECT 1');
  res.json({
    ok: true,
    database: 'Turso connected'
  });
});

// Registrasi
app.post('/api/register', async (req, res) => {
  const { name, email, password } = req.body || {};

  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 100 ||
    typeof email !== 'string' ||
    !/^\S+@\S+\.\S+$/.test(email) ||
    email.length > 200 ||
    typeof password !== 'string' ||
    password.length < 8 ||
    Buffer.byteLength(password) > 72
  ) {
    return res.status(400).json({
      error: 'Isi nama, email valid dan password 8-72 byte.'
    });
  }

  const e = email.trim().toLowerCase();

  const existing = await execute(
    'SELECT id FROM users WHERE email = ?',
    [e]
  );

  if (existing.rows.length) {
    return res.status(409).json({
      error: 'Email sudah terdaftar.'
    });
  }

  const hash = await bcrypt.hash(password, 12);

  try {
    const result = await execute(
      'INSERT INTO users(name,email,password) VALUES (?,?,?)',
      [name.trim(), e, hash]
    );

    session(res, {
      id: result.lastInsertRowid,
      name: name.trim(),
      email: e
    });
  } catch (err) {
    if (String(err.code).includes('CONSTRAINT')) {
      return res.status(409).json({
        error: 'Email sudah terdaftar.'
      });
    }

    throw err;
  }
});

// Login
app.post('/api/login', async (req, res) => {
  const { email, password } = req.body || {};

  if (
    typeof email !== 'string' ||
    typeof password !== 'string' ||
    Buffer.byteLength(password) > 72
  ) {
    return res.status(400).json({
      error: 'Data tidak valid.'
    });
  }

  const result = await execute(
    'SELECT * FROM users WHERE email = ?',
    [email.trim().toLowerCase()]
  );

  const user = result.rows[0];

  if (!user || !(await bcrypt.compare(password, user.password))) {
    return res.status(401).json({
      error: 'Email atau password salah.'
    });
  }

  session(res, user);
});

// Modul edukasi
app.get('/api/modules', async (req, res) => {
  res.json(await all('modules'));
});

// Pertanyaan kuis
app.get('/api/questions', async (req, res) => {
  const data = await all('questions');

  res.json(
    data.map(x => [x[0], x[1]])
  );
});

// Mengambil progres pengguna
app.get('/api/progress', auth, async (req, res) => {
  const result = await execute(
    `SELECT module_id FROM module_progress
     WHERE user_id = ? ORDER BY module_id`,
    [req.uid]
  );

  res.json(result.rows.map(x => x.module_id));
});

// Memperbarui progres modul
app.put('/api/progress/:id', auth, async (req, res) => {
  const id = Number(req.params.id);

  if (
    !Number.isInteger(id) ||
    typeof req.body?.done !== 'boolean'
  ) {
    return res.status(400).json({
      error: 'Modul tidak valid.'
    });
  }

  const result = await execute(
    'SELECT id FROM modules WHERE id = ?',
    [id]
  );

  if (!result.rows.length) {
    return res.status(400).json({
      error: 'Modul tidak valid.'
    });
  }

  if (req.body.done) {
    await execute(
      'INSERT OR IGNORE INTO module_progress VALUES (?,?)',
      [req.uid, id]
    );
  } else {
    await execute(
      `DELETE FROM module_progress
       WHERE user_id = ? AND module_id = ?`,
      [req.uid, id]
    );
  }

  res.json({ ok: true });
});

// Memeriksa jawaban kuis
app.post('/api/quiz/check', auth, async (req, res) => {
  const { id, answer } = req.body || {};
  const data = await all('questions');
  const x = data[id];

  if (
    !Number.isInteger(id) ||
    !x ||
    !Number.isInteger(answer) ||
    answer < 0 ||
    answer >= x[1].length
  ) {
    return res.status(400).json({
      error: 'Jawaban tidak valid.'
    });
  }

  res.json({
    correct: x[2],
    explanation: x[3],
    module: x[4]
  });
});

// Menyimpan hasil kuis
app.post('/api/quiz/submit', auth, async (req, res) => {
  const answers = req.body?.answers;
  const qs = await all('questions');

  if (
    !answers ||
    Object.keys(answers).length !== qs.length ||
    !qs.every((x, i) =>
      Number.isInteger(answers[i]) &&
      answers[i] >= 0 &&
      answers[i] < x[1].length
    )
  ) {
    return res.status(400).json({
      error: 'Jawab semua soal.'
    });
  }

  const score = qs.filter(
    (x, i) => answers[i] === x[2]
  ).length;

  const tx = await db.transaction('write');

  try {
    const result = await tx.execute({
      sql: 'INSERT INTO quiz_results(user_id,score) VALUES (?,?)',
      args: [req.uid, score]
    });

    const id = result.lastInsertRowid;

    for (let i = 0; i < qs.length; i++) {
      await tx.execute({
        sql: 'INSERT INTO quiz_answers VALUES (?,?,?)',
        args: [id, i, answers[i]]
      });
    }

    await tx.commit();

    res.json({ score });
  } catch (err) {
    await tx.rollback();
    throw err;
  } finally {
    tx.close();
  }
});

// Riwayat hasil kuis
app.get('/api/quiz/history', auth, async (req, res) => {
  const result = await execute(
    `SELECT id, score, created_at FROM quiz_results
     WHERE user_id = ? ORDER BY id DESC`,
    [req.uid]
  );

  res.json(result.rows);
});

// Error handler
app.use((err, req, res, next) => {
  console.error(err.message);

  res.status(500).json({
    error: 'Terjadi kesalahan server.'
  });
});

// Menjalankan server
const PORT = Number(process.env.PORT || 3001);

if (!process.env.VERCEL) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log('Database Turso berhasil terhubung!');
    console.log(`KampusAI API http://localhost:${PORT}`);
  });
}

export default app;
