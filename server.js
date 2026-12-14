'use strict';
const express = require('express');
const { Pool } = require('pg');
const crypto = require('crypto');
const path = require('path');
const nodemailer = require('nodemailer');

const PORT = process.env.PORT || 3000;
const TZ = process.env.APP_TZ || 'Europe/Madrid';
const COLS = ['events', 'tasks', 'contacts', 'warehouses', 'articles', 'stock', 'reservations', 'movements', 'notices', 'config'];
const MAX_FILE = Number(process.env.MAX_FILE_MB || 15) * 1024 * 1024;

if (!process.env.DATABASE_URL) {
  console.error('Falta la variable DATABASE_URL');
  process.exit(1);
}
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) console.warn('SESSION_SECRET no definit: les sessions es perdran en reiniciar.');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === '1' ? { rejectUnauthorized: false } : false,
});

const mailer = process.env.SMTP_HOST
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === '1',
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    })
  : null;

/* ---------- base de dades ---------- */
async function init() {
  await pool.query(`CREATE TABLE IF NOT EXISTS docs (col text NOT NULL, id text NOT NULL, data jsonb NOT NULL, updated timestamptz DEFAULT now(), PRIMARY KEY (col, id))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS users (email text PRIMARY KEY, name text NOT NULL, hash text NOT NULL, created timestamptz DEFAULT now())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS files (id text PRIMARY KEY, name text, type text, size int, data bytea, created timestamptz DEFAULT now())`);
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM users');
  if (rows[0].n === 0) {
    const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    const pass = process.env.ADMIN_PASSWORD || '';
    if (email && pass) {
      await pool.query('INSERT INTO users (email, name, hash) VALUES ($1, $2, $3)', [email, process.env.ADMIN_NAME || 'Administrador', hashPw(pass)]);
      console.log('Usuari administrador inicial creat:', email);
    } else {
      console.warn('No hi ha usuaris: defineix ADMIN_EMAIL i ADMIN_PASSWORD per crear el primer administrador.');
    }
  }
}
async function loadAll() {
  const S = {};
  COLS.forEach(c => (S[c] = {}));
  const { rows } = await pool.query('SELECT col, id, data FROM docs');
  rows.forEach(r => { if (S[r.col]) S[r.col][r.id] = { ...r.data, id: r.id }; });
  return S;
}
const putDoc = (col, id, data) => pool.query(
  'INSERT INTO docs (col, id, data, updated) VALUES ($1, $2, $3, now()) ON CONFLICT (col, id) DO UPDATE SET data = $3, updated = now()',
  [col, id, { ...data, id }]);

/* ---------- contrasenyes i sessions ---------- */
function hashPw(p) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(p, salt, 64).toString('hex');
}
function checkPw(p, stored) {
  const [salt, h] = String(stored).split(':');
  if (!salt || !h) return false;
  const a = crypto.scryptSync(p, salt, 64), b = Buffer.from(h, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
function makeToken(email) {
  const v = Buffer.from(JSON.stringify({ e: email, x: Date.now() + 30 * 864e5 })).toString('base64url');
  return v + '.' + sign(v);
}
function readToken(t) {
  if (!t || !t.includes('.')) return null;
  const [v, s] = t.split('.');
  const good = sign(v);
  if (s.length !== good.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(good))) return null;
  try { const o = JSON.parse(Buffer.from(v, 'base64url').toString()); return o.x > Date.now() ? o.e : null; } catch { return null; }
}
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=').map(decodeURIComponent)).filter(p => p[0]));
async function auth(req, res, next) {
  const email = readToken(cookies(req).sess);
  if (!email) return res.status(401).json({ error: 'Cal iniciar sessió' });
  const { rows } = await pool.query('SELECT email, name FROM users WHERE email = $1', [email]);
  if (!rows[0]) return res.status(401).json({ error: 'Cal iniciar sessió' });
  req.user = rows[0];
  next();
}
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => { console.error(e); res.status(500).json({ error: 'Error del servidor' }); });
const secureCookie = () => process.env.NODE_ENV === 'production' ? '; Secure' : '';

/* ---------- app ---------- */
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); res.set('Referrer-Policy', 'same-origin'); next(); });
app.get('/healthz', (req, res) => res.send('ok'));

app.post('/api/login', express.json(), wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
  await new Promise(r => setTimeout(r, 300));
  if (!rows[0] || !checkPw(String(req.body.password || ''), rows[0].hash)) return res.status(401).json({ error: 'Correu o contrasenya incorrectes' });
  res.set('Set-Cookie', `sess=${makeToken(email)}; HttpOnly; Path=/; Max-Age=${30 * 86400}; SameSite=Lax${secureCookie()}`);
  res.json({ ok: true });
}));
app.post('/api/logout', (req, res) => { res.set('Set-Cookie', `sess=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax${secureCookie()}`); res.json({ ok: true }); });
app.get('/api/me', wrap(auth), (req, res) => res.json({ ...req.user, mail: !!mailer }));

app.get('/api/data', wrap(auth), wrap(async (req, res) => res.json(await loadAll())));
app.put('/api/docs/:col/:id', wrap(auth), express.json({ limit: '2mb' }), wrap(async (req, res) => {
  const { col, id } = req.params;
  if (!COLS.includes(col) || !id || id.length > 200) return res.status(400).json({ error: 'Petició no vàlida' });
  if (typeof req.body !== 'object' || Array.isArray(req.body)) return res.status(400).json({ error: 'Dades no vàlides' });
  await putDoc(col, id, req.body);
  res.json({ ok: true });
  if (col === 'notices' && mailer) setImmediate(() => mailJob().catch(e => console.error('Correu:', e.message)));
}));
app.delete('/api/docs/:col/:id', wrap(auth), wrap(async (req, res) => {
  if (!COLS.includes(req.params.col)) return res.status(400).json({ error: 'Petició no vàlida' });
  await pool.query('DELETE FROM docs WHERE col = $1 AND id = $2', [req.params.col, req.params.id]);
  res.json({ ok: true });
}));

/* fitxers */
app.post('/api/files', wrap(auth), express.raw({ type: () => true, limit: MAX_FILE }), wrap(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Fitxer buit' });
  const id = crypto.randomUUID();
  let name = 'fitxer';
  try { name = decodeURIComponent(req.get('x-filename') || 'fitxer').slice(0, 250); } catch {}
  const type = (req.get('content-type') || 'application/octet-stream').slice(0, 120);
  await pool.query('INSERT INTO files (id, name, type, size, data) VALUES ($1, $2, $3, $4, $5)', [id, name, type, req.body.length, req.body]);
  res.json({ id, url: '/files/' + id, sizeBytes: req.body.length, contentType: type });
}));
app.get('/files/:id', wrap(auth), wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT name, type, data FROM files WHERE id = $1', [req.params.id]);
  if (!rows[0]) return res.status(404).send('No trobat');
  const f = rows[0];
  const inline = /^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/plain)$/.test(f.type);
  res.set('Content-Type', f.type);
  res.set('Content-Security-Policy', 'sandbox');
  res.set('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.send(f.data);
}));
app.delete('/api/files/:id', wrap(auth), wrap(async (req, res) => {
  await pool.query('DELETE FROM files WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));
app.use('/api/files', (err, req, res, next) => res.status(413).json({ error: `El fitxer supera el màxim de ${MAX_FILE / 1048576} MB` }));

/* usuaris administradors */
app.get('/api/users', wrap(auth), wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT email, name, created FROM users ORDER BY name');
  res.json(rows);
}));
app.post('/api/users', wrap(auth), express.json(), wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), name = String(req.body.name || '').trim(), pass = String(req.body.password || '');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name || pass.length < 8) return res.status(400).json({ error: 'Cal nom, correu vàlid i contrasenya de 8 caràcters o més' });
  await pool.query('INSERT INTO users (email, name, hash) VALUES ($1, $2, $3) ON CONFLICT (email) DO UPDATE SET name = $2, hash = $3', [email, name, hashPw(pass)]);
  res.json({ ok: true });
}));
app.delete('/api/users/:email', wrap(auth), wrap(async (req, res) => {
  if (req.params.email === req.user.email) return res.status(400).json({ error: 'No et pots esborrar a tu mateix' });
  await pool.query('DELETE FROM users WHERE email = $1', [req.params.email]);
  res.json({ ok: true });
}));

app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: 0 }));

/* ---------- correus automàtics ---------- */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const pd = s => { const [a, b, c] = s.split('-').map(Number); return Date.UTC(a, b - 1, c); };
const diff = (a, b) => Math.round((pd(a) - pd(b)) / 864e5);
const MES = ['gener', 'febrer', 'març', 'abril', 'maig', 'juny', 'juliol', 'agost', 'setembre', 'octubre', 'novembre', 'desembre'];
const fd = s => { if (!s) return ''; const [y, m, d] = s.split('-').map(Number); return `${d} ${MES[m - 1]} ${y}`; };

function stockAlerts(S) {
  const res = Object.values(S.reservations).filter(r => !r.closed && S.events[r.eventId] && S.events[r.eventId].status !== 'cancel·lat');
  const phys = (a, w) => Number((S.stock[a + '_' + w] || {}).qty || 0);
  const resv = (a, w) => res.filter(r => r.article === a && r.wh === w).reduce((s, r) => s + Number(r.qty || 0), 0);
  const out = [];
  Object.values(S.articles).forEach(a => {
    let p = 0, r = 0;
    Object.values(S.warehouses).forEach(w => {
      const rv = resv(a.id, w.id), ph = phys(a.id, w.id);
      p += ph; r += rv;
      if (rv > ph) out.push(`${a.name}: la reserva a ${w.name} (${rv}) supera l'estoc físic (${ph}). Falten ${rv - ph} unitats.`);
    });
    if (Number(a.safety || 0) > 0 && p - r < Number(a.safety)) out.push(`${a.name}: el disponible total (${p - r}) és per sota de l'estoc de seguretat (${a.safety}).`);
  });
  return out.sort();
}

let running = false;
async function mailJob() {
  if (!mailer || running) return;
  running = true;
  try {
    const S = await loadAll();
    const c = Object.assign({ X: 7, Y: 3, overdue: true, sender: '', admins: '' }, S.config.main || {});
    const from = c.sender || process.env.SMTP_FROM || process.env.SMTP_USER;
    const send = (to, subject, text) => mailer.sendMail({ from, to, subject, text });
    for (const n of Object.values(S.notices)) {
      if (n.sent || !n.to) continue;
      await send(n.to, n.subject, n.body);
      await putDoc('notices', n.id, { ...n, sent: true, auto: true });
    }
    const t0 = today();
    for (const t of Object.values(S.tasks)) {
      const e = S.events[t.eventId], ct = S.contacts[t.owner];
      if (t.status === 'feta' || !e || !t.due || !ct || !ct.email) continue;
      const n = diff(t.due, t0);
      const body = `Hola ${ct.name},\n\nRecordatori de la tasca «${t.title}» de l'esdeveniment «${e.name}».\nData límit: ${fd(t.due)}\nEstat: ${t.status}\n`;
      if (n >= 0 && n <= Number(c.Y) && !t.sentDue) {
        await send(ct.email, `Recordatori: ${t.title}`, body);
        await putDoc('tasks', t.id, { ...t, sentDue: true });
      } else if (n < 0 && c.overdue && !t.sentOver) {
        await send(ct.email, `Tasca vençuda: ${t.title}`, body);
        await putDoc('tasks', t.id, { ...t, sentOver: true });
      }
    }
    const al = stockAlerts(S);
    const key = crypto.createHash('sha1').update(al.join('\n')).digest('hex');
    const prev = S.config.alerts || {};
    if (al.length && c.admins && prev.key !== key) {
      await send(c.admins, "Alertes d'estoc de marxandatge", al.map(x => '- ' + x).join('\n'));
    }
    if (prev.key !== key) await putDoc('config', 'alerts', { key, at: new Date().toISOString() });
  } finally {
    running = false;
  }
}

init()
  .then(() => {
    app.listen(PORT, () => console.log('Gestor d\'esdeveniments escoltant al port', PORT, mailer ? '(correu actiu)' : '(sense correu)'));
    if (mailer) {
      setTimeout(() => mailJob().catch(e => console.error('Correu:', e.message)), 5000);
      setInterval(() => mailJob().catch(e => console.error('Correu:', e.message)), 15 * 60 * 1000);
    }
  })
  .catch(e => { console.error('No s\'ha pogut iniciar:', e); process.exit(1); });
