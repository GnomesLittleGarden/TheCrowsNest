'use strict';
// Seedspiracy grow journal server. No dependencies: just Node 18+.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const ROOT = __dirname, PUB = path.join(ROOT, 'public');
const DATA = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const UP = path.join(DATA, 'uploads');
const PORT = parseInt(process.env.PORT, 10) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const TRUST = process.env.TRUST_PROXY === '1';          // set when behind Caddy/nginx
const SECURE = process.env.COOKIE_SECURE === '1';
fs.mkdirSync(UP, { recursive: true });

let freshPassword = false;
function persisted(name, make) {
  const f = path.join(DATA, name);
  try { return fs.readFileSync(f, 'utf8').trim(); }
  catch (e) { const v = make(); fs.writeFileSync(f, v + '\n', { mode: 0o600 }); return v; }
}
const SECRET = persisted('.secret', () => crypto.randomBytes(32).toString('hex'));
const PASS = process.env.ADMIN_PASSWORD || persisted('.admin-password', () => { freshPassword = true; return crypto.randomBytes(9).toString('base64url'); });

// ---------- tiny JSON database ----------
const DBF = path.join(DATA, 'db.json');
let db = { plants: [], logs: [], notes: {}, site: {} };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(DBF, 'utf8'))); } catch (e) {}
function save() { const t = DBF + '.tmp'; fs.writeFileSync(t, JSON.stringify(db)); fs.renameSync(t, DBF); }

// ---------- auth ----------
const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
const H = s => crypto.createHash('sha256').update(String(s)).digest();
const makeToken = () => { const p = String(Date.now() + 30 * 864e5); return p + '.' + sign(p); };
function okToken(t) {
  if (!t) return false;
  const [p, s] = t.split('.'); if (!p || !s) return false;
  const a = Buffer.from(sign(p)), b = Buffer.from(s);
  return a.length === b.length && crypto.timingSafeEqual(a, b) && Number(p) > Date.now();
}
function cookies(req) {
  const o = {};
  (req.headers.cookie || '').split(';').forEach(c => { const i = c.indexOf('='); if (i > 0) { try { o[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim()); } catch (e) {} } });
  return o;
}
const isOwner = req => okToken(cookies(req).sid);
const clientIp = req => (TRUST && req.headers['x-forwarded-for']) ? req.headers['x-forwarded-for'].split(',')[0].trim() : req.socket.remoteAddress;
const fails = new Map();
const limited = ip => { const f = fails.get(ip); return !!f && f.n >= 8 && Date.now() - f.t < 15 * 6e4; };

// ---------- helpers ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };
const IMG_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
function send(res, code, data, type, extra) {
  res.writeHead(code, Object.assign({ 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, extra || {}));
  res.end(data);
}
const json = (res, code, o, extra) => send(res, code, JSON.stringify(o), null, extra);
function readBody(req, max) {
  return new Promise((ok, no) => {
    const c = []; let n = 0;
    req.on('data', d => { n += d.length; if (n > max) { no(Object.assign(new Error('Too big'), { status: 413 })); req.destroy(); } else c.push(d); });
    req.on('end', () => ok(Buffer.concat(c)));
    req.on('error', no);
  });
}
async function readJson(req) {
  const b = await readBody(req, 200 * 1024);
  try { const o = JSON.parse(b.toString('utf8') || '{}'); return (o && typeof o === 'object') ? o : {}; }
  catch (e) { throw Object.assign(new Error('Bad JSON'), { status: 400 }); }
}
const str = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';
const num = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
const httpsUrl = v => { v = str(v, 300); return /^https:\/\/[^\s<>"']+$/.test(v) ? v : ''; };
const uid = () => Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
const TYPES = ['water', 'feed', 'light', 'visual', 'reaction', 'note'];
const REACTS = ['Thriving', 'Fine', 'Droopy', 'Stressed', 'Recovering'];
const stages = v => Array.isArray(v) ? v.slice(0, 12).map(s => ({ n: str(s && s.n, 40), d: num(s && s.d, 0.1, 3650, 0) })).filter(s => s.n && s.d > 0) : [];

function serve(res, base, rel, cache, onlyImages) {
  let p; try { p = decodeURIComponent(rel); } catch (e) { return json(res, 400, { error: 'Bad path' }); }
  if (p.includes('\0')) return json(res, 400, { error: 'Bad path' });
  const f = path.normalize(path.join(base, p));
  if (f !== base && !f.startsWith(base + path.sep)) return json(res, 403, { error: 'Nope' });
  const ext = path.extname(f).toLowerCase();
  if (onlyImages && !['.jpg', '.png', '.webp', '.gif'].includes(ext)) return json(res, 404, { error: 'Not found' });
  fs.stat(f, (e, st) => {
    if (e || !st.isFile()) return json(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cache });
    fs.createReadStream(f).pipe(res);
  });
}

// ---------- API ----------
async function api(req, res, url) {
  const m = req.method, p = url.pathname;
  if (m !== 'GET' && req.headers['x-requested-with'] !== 'seedspiracy') return json(res, 403, { error: 'Missing request header' });

  if (m === 'GET' && p === '/api/public')
    return json(res, 200, { plants: db.plants, logs: db.logs.slice().sort((a, b) => b.ts - a.ts), site: db.site });
  if (m === 'GET' && p === '/api/me') return json(res, 200, { owner: isOwner(req) });

  if (m === 'POST' && p === '/api/login') {
    const ip = clientIp(req);
    if (limited(ip)) return json(res, 429, { error: 'Too many tries. Wait 15 minutes.' });
    const b = await readJson(req);
    if (crypto.timingSafeEqual(H(b.password || ''), H(PASS))) {
      fails.delete(ip);
      const flags = 'HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000' + ((SECURE || (TRUST && req.headers['x-forwarded-proto'] === 'https')) ? '; Secure' : '');
      return json(res, 200, { ok: true }, { 'Set-Cookie': 'sid=' + makeToken() + '; ' + flags });
    }
    const f = fails.get(ip), fresh = !f || Date.now() - f.t > 15 * 6e4;
    fails.set(ip, { n: fresh ? 1 : f.n + 1, t: Date.now() });
    return json(res, 401, { error: 'Wrong password' });
  }
  if (m === 'POST' && p === '/api/logout') return json(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' });

  if (!isOwner(req)) return json(res, 401, { error: 'Owner login required' });

  if (m === 'GET' && p === '/api/owner') return json(res, 200, { notes: db.notes });

  if (m === 'POST' && p === '/api/plants') {
    const b = await readJson(req), st = stages(b.stages), name = str(b.name, 60);
    if (!name || !st.length) return json(res, 400, { error: 'Name and valid stages are required' });
    db.plants.push({ id: 'p' + uid(), name, kind: str(b.kind, 60), start: num(b.start, 0, 4e12, Date.now()), water: num(b.water, 0, 365, 0), stages: st, ts: Date.now() });
    save(); return json(res, 200, { ok: true });
  }
  let mm = p.match(/^\/api\/plants\/([a-z0-9]+)$/);
  if (mm) {
    const pl = db.plants.find(x => x.id === mm[1]); if (!pl) return json(res, 404, { error: 'Not found' });
    if (m === 'PUT') {
      const b = await readJson(req);
      if ('name' in b && str(b.name, 60)) pl.name = str(b.name, 60);
      if ('kind' in b) pl.kind = str(b.kind, 60);
      if ('start' in b) pl.start = num(b.start, 0, 4e12, pl.start);
      if ('water' in b) pl.water = num(b.water, 0, 365, pl.water);
      if ('stages' in b) { const st = stages(b.stages); if (st.length) pl.stages = st; }
      save(); return json(res, 200, { ok: true });
    }
    if (m === 'DELETE') { db.plants = db.plants.filter(x => x !== pl); save(); return json(res, 200, { ok: true }); }
  }
  if (m === 'POST' && p === '/api/logs') {
    const b = await readJson(req);
    if (!db.plants.some(x => x.id === b.plant)) return json(res, 400, { error: 'Unknown plant' });
    if (!TYPES.includes(b.type)) return json(res, 400, { error: 'Unknown log type' });
    const at = num(b.at, 0, 4e12, Date.now()), id = 'l' + uid();
    db.logs.push({
      id, plant: b.plant, type: b.type, at, ts: at, stage: str(b.stage, 40), amt: str(b.amt, 80),
      react: REACTS.includes(b.react) ? b.react : '', note: str(b.note, 2000), video: httpsUrl(b.video),
      photo: /^\/uploads\/[a-z0-9]+\.(jpg|png|webp|gif)$/.test(b.photo || '') ? b.photo : ''
    });
    const priv = str(b.priv, 2000); if (priv) db.notes[id] = priv;
    save(); return json(res, 200, { ok: true });
  }
  mm = p.match(/^\/api\/logs\/([a-z0-9]+)$/);
  if (mm && m === 'DELETE') {
    const l = db.logs.find(x => x.id === mm[1]); if (!l) return json(res, 404, { error: 'Not found' });
    db.logs = db.logs.filter(x => x !== l); delete db.notes[l.id];
    if (l.photo) fs.unlink(path.join(UP, path.basename(l.photo)), () => {});
    save(); return json(res, 200, { ok: true });
  }
  if (m === 'PUT' && p === '/api/site') {
    const b = await readJson(req);
    db.site = { yt: httpsUrl(b.yt), tag: str(b.tag, 140), signup: httpsUrl(b.signup) };
    save(); return json(res, 200, { ok: true });
  }
  if (m === 'POST' && p === '/api/upload') {
    const ct = (req.headers['content-type'] || '').split(';')[0].trim(), ext = IMG_EXT[ct];
    if (!ext) return json(res, 415, { error: 'Images only (jpeg, png, webp, gif)' });
    const b = await readBody(req, 8 * 1024 * 1024);
    const magic = b.slice(0, 12), ok = (ext === 'jpg' && magic[0] === 0xff && magic[1] === 0xd8) || (ext === 'png' && magic.slice(1, 4).toString() === 'PNG') ||
      (ext === 'gif' && magic.slice(0, 3).toString() === 'GIF') || (ext === 'webp' && magic.slice(0, 4).toString() === 'RIFF' && magic.slice(8, 12).toString() === 'WEBP');
    if (!ok) return json(res, 400, { error: 'That file is not a real image' });
    const name = uid() + '.' + ext; fs.writeFileSync(path.join(UP, name), b);
    return json(res, 200, { url: '/uploads/' + name });
  }
  return json(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed' });
    if (url.pathname.startsWith('/uploads/')) return serve(res, UP, url.pathname.slice(9), 'public, max-age=31536000, immutable', true);
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    return serve(res, PUB, rel, rel === 'index.html' ? 'no-cache' : 'public, max-age=300');
  } catch (e) {
    if (!res.headersSent) json(res, e.status || 500, { error: e.status ? e.message : 'Server error' });
    if (!e.status) console.error(e);
  }
});
server.listen(PORT, HOST, () => {
  console.log('\n  Seedspiracy journal running at http://' + (HOST === '0.0.0.0' ? 'localhost' : HOST) + ':' + PORT);
  console.log(process.env.ADMIN_PASSWORD ? '  Admin password: from ADMIN_PASSWORD' : (freshPassword ? '  Admin password (first run): ' + PASS + '   (saved in data/.admin-password)' : '  Admin password: see data/.admin-password'));
  console.log('  Data folder: ' + DATA + '\n');
});
process.on('SIGTERM', () => server.close(() => process.exit(0)));
