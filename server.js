// Wassalni local server. Run: node server.js  (Node 18+, no npm install needed)
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), os = require('os');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
const F = path.join(__dirname, 'data.json');
const UP = path.join(__dirname, 'uploads');
const TG_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '9232953163:AAGs2aYOaDwwilseA894jjuqzY00_xeIYcs';
const TG_BOT_USERNAME = process.env.TELEGRAM_BOT_USERNAME || 'wassalni2030_bot';

let db = {
  users: [],
  trips: [],
  pays: [],
  notes: [],
  subs: [],
  lines: [],
  sreqs: [],
  tokens: {},
  tgChats: {},
  cfg: {
    commission: 15, base: 12, perKm: 5.5, minBalance: -200, adminPin: 'admin123',
    googleKey: '', tomtomKey: '', support: '', radius: 20, maxRaise: 30, payHandle: '', payName: '',
    welcomePct: 10, welcomeCode: 'WELCOME10', welcomeTrips: 3, welcomeEnabled: true,
    driverRegBonus: 500, refPct: 15, refTrips: 3, refEnabled: true,
    discMax: 50, tiers: '20:2,50:4,100:6', bonusEnabled: true,
    drefPct: 1, drefTrips: 30, drefEnabled: true,
    lostWait: 15, promosEnabled: true, commDeducted: 0,
    // أسعار الخدمات الجديدة (قابلة للتعديل من لوحة الإدارة)
    delMul: 0.65, travelKm: 7.5, travelBase: 100, travelMin: 400, travelRound: 1.7, fixedRound: 1.9,
    triBase: 100, triKm: 8, vanBase: 250, vanKm: 12, qtrBase: 400, qtrKm: 15, jmbBase: 1200, jmbKm: 28, workerFee: 200,
    turnUrl: '', turnUser: '', turnPass: '',
    svcOn: { ride: true, delivery: true, travel: true, freight: true, fixed: true, school: true },
    schoolShare: 0.6, schoolWeekDisc: 5, schoolMonthDisc: 10,
    places: [
      { n: 'وسط البلد', k: 7 }, { n: 'مدينة نصر', k: 12 },
      { n: 'التجمع الخامس', k: 24 }, { n: 'مطار القاهرة', k: 19 }, { n: 'الجيزة', k: 11 }
    ]
  }
};

const NEON_DB_URL = 'postgresql://neondb_owner:npg_EdZPUO19BMnl@ep-cold-pine-bejpb2r9-pooler.c-9.us-east-2.aws.neon.tech/neondb?sslmode=require';
const dbUrl = process.env.DATABASE_URL || NEON_DB_URL;
const useSSL = Boolean(dbUrl && !dbUrl.includes('localhost') && !dbUrl.includes('127.0.0.1'));
const pool = new Pool({
  connectionString: dbUrl,
  ssl: useSSL ? { rejectUnauthorized: false } : false
});
const snap = new Map();
const docs = () => [
  ['cfg', 'main', db.cfg],
  ['tg', 'chats', db.tgChats || {}],
  ...db.users.map(u => ['user', u.id, u]),
  ...db.trips.map(t => ['trip', t.id, t]),
  ...db.pays.map(p => ['pay', p.id, p]),
  ...db.notes.map(n => ['note', n.id, n]),
  ...(db.subs || []).map(s => ['sub', s.id, s]),
  ...(db.lines || []).map(s => ['line', s.id, s]),
  ...(db.sreqs || []).map(s => ['sreq', s.id, s]),
  ...Object.entries(db.tokens).map(([k, v]) => ['token', k, { uid: v }])
];

let chain = Promise.resolve();
async function flush() {
  for (const [k, i, d] of docs()) {
    const j = JSON.stringify(d);
    if (snap.get(k + i) === j) continue;
    await pool.query(
      'insert into docs(kind,id,data) values($1,$2,$3) on conflict(kind,id) do update set data=excluded.data',
      [k, i, j]
    );
    snap.set(k + i, j);
  }
}
const save = () => { chain = chain.then(flush).catch(e => console.error('DB error:', e.message)); return chain; };

async function initDb() {
  await pool.query('create table if not exists docs(kind text, id text, data jsonb not null, primary key(kind,id))');
  await pool.query('create table if not exists blobs(id text primary key, kind text, owner text, mime text, data bytea, ts bigint)');
  const r = await pool.query('select kind,id,data from docs');
  if (!r.rows.length) {
    try { Object.assign(db, JSON.parse(fs.readFileSync(F, 'utf8'))); console.log('تم نقل data.json إلى PostgreSQL'); } catch {}
    await save();
    return;
  }
  db.users = []; db.trips = []; db.pays = []; db.notes = []; db.tokens = {}; db.tgChats = {}; db.subs = []; db.lines = []; db.sreqs = [];
  for (const { kind, id: i, data } of r.rows) {
    snap.set(kind + i, JSON.stringify(data));
    if (kind === 'cfg') Object.assign(db.cfg, data);
    else if (kind === 'tg' && i === 'chats') db.tgChats = data || {};
    else if (kind === 'user') db.users.push(data);
    else if (kind === 'trip') db.trips.push(data);
    else if (kind === 'pay') db.pays.push(data);
    else if (kind === 'note') db.notes.push(data);
    else if (kind === 'sub') db.subs.push(data);
    else if (kind === 'line') db.lines.push(data);
    else if (kind === 'sreq') db.sreqs.push(data);
    else if (kind === 'token') db.tokens[i] = data.uid;
  }
  db.trips.sort((a, b) => a.created - b.created);
  db.pays.sort((a, b) => a.ts - b.ts);
  db.notes.sort((a, b) => a.ts - b.ts);
}

const normPhone = p => {
  let d = String(p || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('20') && d.length === 12) d = d.slice(2);
  if (d.length === 10 && d.startsWith('1')) d = '0' + d;
  return d;
};
const samePhone = (a, b) => {
  const x = String(a || '').replace(/\D/g, ''), y = String(b || '').replace(/\D/g, '');
  return !!x && !!y && (x === y || normPhone(x) === normPhone(y));
};

const km_ = (a, b) => {
  const r = x => x * Math.PI / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return +(12742 * Math.asin(Math.sqrt(h)) * 1.3).toFixed(1);
};
const id = () => crypto.randomBytes(5).toString('hex');
const hash = (p, s) => crypto.createHash('sha256').update(s + p).digest('hex');
const T = [{ n: 'اقتصادي', m: 1, i: '🚗' }, { n: 'مريح', m: 1.4, i: '🚙' }, { n: 'سكوتر', m: .65, i: '🛵' }];
const ACT = ['open', 'accepted', 'arrived', 'started'];
// ===== الخدمات الجديدة والتسعير =====
const FV = { tri: { n: 'تروسيكل', kg: 500, i: '🛺' }, van: { n: 'ميني فان', kg: 700, i: '🚐' }, qtr: { n: 'ربع نقل', kg: 1300, i: '🛻' }, jmb: { n: 'جامبو (شاحنة كبيرة)', kg: 5000, i: '🚛' } };
const SVCN = { ride: 'مشوار', delivery: 'توصيل طرد', travel: 'سفر', freight: 'شحن ثقيل', fixed: 'رحلة ثابتة' };
const PKS = { s: 'صغير', m: 'متوسط', l: 'كبير' };
const LEAD = 30 * 60000;
// ===== تصنيف السواقين حسب المركبة وأنواع الرحلات اللي يستقبلها =====
const VEH = { car: { n: 'سيارة ملاكي', i: '🚗' }, scooter: { n: 'سكوتر / موتوسيكل', i: '🛵' }, tri: { n: 'تروسيكل', i: '🛺' }, van: { n: 'ميني فان', i: '🚐' }, qtr: { n: 'ربع نقل', i: '🛻' }, jmb: { n: 'جامبو (شاحنة كبيرة)', i: '🚛' } };
const SVC_OF = v => v === 'car' ? ['ride', 'travel', 'fixed', 'school'] : v === 'scooter' ? ['ride', 'delivery'] : ['freight'];
const dVeh = u => VEH[u && u.veh] ? u.veh : 'car';
const tripTi = t => Number.isInteger(t.ti) ? t.ti : (t.type === 'سكوتر' ? 2 : t.type === 'مريح' ? 1 : 0);
function canTake(u, t) {
  const v = dVeh(u), svc = t.svc || 'ride';
  if (!SVC_OF(v).includes(svc)) return false;
  if (Array.isArray(u.svcs) && !u.svcs.includes(svc)) return false;
  if (db.cfg.svcOn && db.cfg.svcOn[svc] === false) return false;
  if (svc === 'freight') return !!t.frt && t.frt.veh === v;
  if (svc === 'delivery') return v === 'scooter';
  const ti = tripTi(t);
  if (v === 'scooter') return ti === 2;
  if (ti === 2) return false;
  if (ti === 1) return u.comfort !== false;
  return true;
}
// ===== التحدث الآلي للأندرويد: صوت جاهز من السيرفر (الـ WebView مفيهوش محرك نطق) =====
const ttsCache = new Map();
async function ttsAudio(text, lang) {
  text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (!text) return null;
  const tl = lang === 'en' ? 'en' : 'ar', key = tl + '|' + text;
  if (ttsCache.has(key)) return ttsCache.get(key);
  const parts = [];
  let cur = '';
  for (const w of text.split(' ')) { if ((cur + ' ' + w).trim().length > 180) { if (cur) parts.push(cur); cur = w.slice(0, 180); } else cur = (cur + ' ' + w).trim(); }
  if (cur) parts.push(cur);
  const bufs = [];
  for (let i = 0; i < parts.length; i++) {
    const u = 'https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=' + tl + '&total=' + parts.length + '&idx=' + i + '&textlen=' + parts[i].length + '&q=' + encodeURIComponent(parts[i]);
    const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36', Referer: 'https://translate.google.com/' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('TTS ' + r.status);
    bufs.push(Buffer.from(await r.arrayBuffer()));
  }
  const out = Buffer.concat(bufs);
  ttsCache.set(key, out); if (ttsCache.size > 200) ttsCache.delete(ttsCache.keys().next().value);
  return out;
} // الرحلة المجدولة تتحول لطلب فوري قبل موعدها بنصف ساعة
const r5 = x => Math.max(5, Math.round(x / 5) * 5);
function quote(c, svc, km, min, o = {}) {
  const ty = T[o.ti] || T[0];
  const ride = c.base + (c.perKm > 0 ? km * c.perKm : (km * 4 + min * .75));
  if (svc === 'delivery') return r5(ride * (c.delMul ?? .65) + ({ s: 0, m: 10, l: 25 }[o.size] || 0) + Math.max(0, (+o.weight || 0) - 5) * 2);
  if (svc === 'travel') { const one = Math.max(c.travelMin ?? 400, (c.travelBase ?? 100) + km * (c.travelKm ?? 7.5)) * ty.m; return r5(o.round ? one * (c.travelRound ?? 1.7) : one); }
  if (svc === 'freight') { const v = FV[o.veh] ? o.veh : 'tri'; return r5((+c[v + 'Base'] || 0) + km * (+c[v + 'Km'] || 0) + Math.min(10, Math.max(0, Math.round(+o.workers || 0))) * (c.workerFee ?? 200)); }
  if (svc === 'fixed') { const one = ride * ty.m; return r5(o.dir === 'both' ? one * (c.fixedRound ?? 1.9) / 2 : one); }
  return r5(ride * ty.m);
}
// توقيت المنطقة (القاهرة افتراضيًا) لحساب مواعيد الرحلات الثابتة
const tzOff = (ts, tz) => { try { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ts)).map(x => [x.type, x.value])); return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ts / 1000) * 1000; } catch { return 2 * 36e5; } };
const zDay = (ts, tz) => { const d = new Date(ts + tzOff(ts, tz)); return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), wd: d.getUTCDay(), key: d.toISOString().slice(0, 10) }; };
const zTs = (y, m, d, hh, mm, tz) => { const g = Date.UTC(y, m, d, hh, mm); return g - tzOff(g - tzOff(g, tz), tz); };
const blobPut = async (kind, owner, mime, buf) => { const bid = id() + id(); await pool.query('insert into blobs(id,kind,owner,mime,data,ts) values($1,$2,$3,$4,$5,$6)', [bid, kind, owner, mime, buf, Date.now()]); return bid; };
// ===== البحث عن الأماكن (TomTom + Photon + OpenStreetMap) =====
const placeCache = new Map();
async function placeSearch(b) {
  const c = db.cfg;
  const q = String(b.q || '').trim().slice(0, 160);
  if (q.length < 2) return { results: [] };
  const lat = Number.isFinite(Number(b.lat)) && Number(b.lat) ? Number(b.lat) : 30.0444;
  const lon = Number.isFinite(Number(b.lon)) && Number(b.lon) ? Number(b.lon) : 31.2357;
  const ck = q.toLowerCase() + '|' + lat.toFixed(2) + '|' + lon.toFixed(2);
  const hit = placeCache.get(ck);
  if (hit && Date.now() - hit.ts < 10 * 60000) return hit.v;
  const UA = { 'User-Agent': 'WassalniApp/1.0 (place search)', 'Accept-Language': 'ar,en' };
  const tomtom = async () => {
    if (!c.tomtomKey) return [];
    const u = new URL('https://api.tomtom.com/search/2/search/' + encodeURIComponent(q) + '.json');
    u.search = new URLSearchParams({ key: c.tomtomKey, limit: '10', lat: String(lat), lon: String(lon), countrySet: 'EG', language: 'ar', typeahead: 'true' }).toString();
    const r = await fetch(u, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error('TomTom ' + r.status);
    const j = await r.json();
    return (j.results || []).map(x => ({
      lat: x.position && x.position.lat, lng: x.position && x.position.lon,
      name: (x.poi && x.poi.name) || (x.address && (x.address.streetName || x.address.municipalitySubdivision || x.address.municipality)) || (x.address && x.address.freeformAddress),
      addr: x.address && x.address.freeformAddress,
      cat: x.poi ? ((x.poi.categories || [])[0] || 'poi') : (x.entityType || x.type || '')
    }));
  };
  const photon = async () => {
    const u = new URL('https://photon.komoot.io/api/');
    u.search = new URLSearchParams({ q, lat: String(lat), lon: String(lon), limit: '12' }).toString();
    const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error('Photon ' + r.status);
    const j = await r.json();
    return (j.features || []).filter(f => !f.properties || !f.properties.countrycode || f.properties.countrycode === 'EG').map(f => {
      const p = f.properties || {}, g = (f.geometry && f.geometry.coordinates) || [];
      return { lat: g[1], lng: g[0], name: p.name || [p.street, p.housenumber].filter(Boolean).join(' '), addr: [p.street, p.district || p.locality, p.city || p.county, p.state].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join('، '), cat: p.osm_value || p.type || '' };
    });
  };
  const nominatim = async () => {
    const u = new URL('https://nominatim.openstreetmap.org/search');
    u.search = new URLSearchParams({ format: 'jsonv2', q, limit: '8', countrycodes: 'eg', 'accept-language': 'ar,en', viewbox: `${lon - 0.7},${lat + 0.7},${lon + 0.7},${lat - 0.7}`, bounded: '0' }).toString();
    const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('OSM ' + r.status);
    const j = await r.json();
    return (j || []).map(x => ({ lat: x.lat, lng: x.lon, name: x.name || String(x.display_name || '').split(',')[0], addr: x.display_name, cat: x.type || x.category || '' }));
  };
  const [a, b2] = await Promise.allSettled([tomtom(), photon()]);
  let rows = [...(a.status === 'fulfilled' ? a.value : []), ...(b2.status === 'fulfilled' ? b2.value : [])];
  if (!rows.length) { try { rows = await nominatim(); } catch (e) { console.warn('Place search failed:', e.message); } }
  const seen = new Set(), results = [];
  for (const x of rows) {
    const o = { lat: Number(x.lat), lng: Number(x.lng), name: String(x.name || '').trim().slice(0, 90), addr: String(x.addr || '').trim().slice(0, 140), cat: String(x.cat || '').toLowerCase().slice(0, 40) };
    if (!Number.isFinite(o.lat) || !Number.isFinite(o.lng) || !o.name) continue;
    const k = o.name + '|' + o.lat.toFixed(3) + '|' + o.lng.toFixed(3);
    if (seen.has(k)) continue; seen.add(k);
    if (o.addr === o.name) o.addr = '';
    results.push(o);
    if (results.length >= 10) break;
  }
  const v = results.length ? { results } : { results: [], error: rows.length ? '' : 'تعذر تحميل اقتراحات الأماكن' };
  if (results.length) { placeCache.set(ck, { ts: Date.now(), v }); if (placeCache.size > 500) placeCache.delete(placeCache.keys().next().value); }
  return v;
}
const E = (m, c = 400) => { const e = new Error(m); e.code = c; throw e; };

const isOpen = kind => {
  const c = db.cfg;
  if (c.promosEnabled === false) return false;
  if (kind === 'welcome') return c.welcomeEnabled !== false;
  if (kind === 'referral') return c.refEnabled !== false;
  if (kind === 'dref') return c.drefEnabled !== false;
  if (kind === 'bonus') return c.bonusEnabled !== false;
  return true;
};

const pub = u => ({
  id: u.id, name: u.name, phone: u.phone, role: u.role, car: u.car, plate: u.plate,
  wallet: u.wallet, docs: !!u.docs, docsOk: !!u.docsOk, docsRej: !!u.docsRej,
  approved: u.approved, blocked: u.blocked, online: u.online,
  balance: Number(u.balance) || 0, walletBalance: Number(u.walletBalance) || 0,
  rating: u.rc ? +(u.rs / u.rc).toFixed(1) : 5,
  veh: u.role === 'driver' ? dVeh(u) : undefined, schoolOk: u.role === 'driver' ? !!u.schoolOk : undefined, comfort: u.role === 'driver' ? u.comfort !== false : undefined,
  svcs: u.role === 'driver' ? (Array.isArray(u.svcs) ? u.svcs : SVC_OF(dVeh(u))) : undefined
});

const cfgPub = () => {
  const c = db.cfg;
  return {
    googleKey: c.googleKey, tomtomKey: c.tomtomKey || '', support: c.support, radius: c.radius, maxRaise: c.maxRaise,
    payHandle: c.payHandle, payName: c.payName,
    welcomePct: c.welcomePct, welcomeCode: c.welcomeCode, welcomeTrips: c.welcomeTrips,
    welcomeEnabled: c.welcomeEnabled !== false,
    refPct: c.refPct, refTrips: c.refTrips, refEnabled: c.refEnabled !== false,
    drefPct: c.drefPct, drefTrips: c.drefTrips, drefEnabled: c.drefEnabled !== false,
    bonusEnabled: c.bonusEnabled !== false,
    driverRegBonus: c.driverRegBonus, discMax: c.discMax, tiers: c.tiers,
    lostWait: c.lostWait, promosEnabled: c.promosEnabled !== false,
    tgBotUsername: TG_BOT_USERNAME,
    base: c.base, perKm: c.perKm, commission: c.commission, minBalance: c.minBalance,
    places: c.places, types: T,
    delMul: c.delMul, travelKm: c.travelKm, travelBase: c.travelBase, travelMin: c.travelMin, travelRound: c.travelRound, fixedRound: c.fixedRound,
    triBase: c.triBase, triKm: c.triKm, vanBase: c.vanBase, vanKm: c.vanKm, qtrBase: c.qtrBase, qtrKm: c.qtrKm, jmbBase: c.jmbBase, jmbKm: c.jmbKm, workerFee: c.workerFee,
    fv: FV, veh: VEH, svcOn: { ride: true, delivery: true, travel: true, freight: true, fixed: true, school: true, ...(c.svcOn || {}) },
    schoolShare: c.schoolShare ?? 0.6, schoolWeekDisc: c.schoolWeekDisc ?? 5, schoolMonthDisc: c.schoolMonthDisc ?? 10, svcOf: { car: SVC_OF('car'), scooter: SVC_OF('scooter'), tri: SVC_OF('tri'), van: SVC_OF('van'), qtr: SVC_OF('qtr'), jmb: SVC_OF('jmb') }, turnUrl: c.turnUrl || '', turnUser: c.turnUser || '', turnPass: c.turnPass || ''
  };
};

const active = u => db.trips.find(t => (t.pid === u.id || t.did === u.id) && ACT.includes(t.status));
const user = i => db.users.find(u => u.id === i) || E('مستخدم غير موجود', 404);
const token = uid => { const t = id() + id() + id(); db.tokens[t] = uid; save(); return t; };
const genCode = role => { let c; do { c = (role === 'driver' ? 'D' : 'P') + crypto.randomBytes(3).toString('hex').toUpperCase(); } while (db.users.some(u => u.code === c)); return c; };
const tiers = () => String(db.cfg.tiers || '').split(',').map(x => x.split(':').map(Number)).filter(a => a[0] > 0 && a[1] > 0).map(a => ({ n: a[0], p: a[1] })).sort((a, b) => a.n - b.n);
const monthStart = () => { const d = new Date(); d.setDate(1); d.setHours(0, 0, 0, 0); return d.getTime(); };

const promosOf = u => {
  if (u.role !== 'passenger' || db.cfg.promosEnabled === false) return [];
  const c = db.cfg, out = [], done = db.trips.filter(t => t.pid === u.id && t.status === 'completed').length;
  if (!u.welcomeBlocked && isOpen('welcome') && c.welcomePct > 0 && c.welcomeTrips > done) {
    out.push({ id: 'welcome', type: 'welcome', pct: c.welcomePct, left: c.welcomeTrips - done, note: 'هدية التسجيل · كود ' + (c.welcomeCode || 'WELCOME') });
  }
  (u.promos || []).forEach(p => {
    if (p.type !== 'welcome' && p.left > 0) {
      if (p.type === 'referral' && !isOpen('referral')) return;
      out.push({ ...p, pct: p.type === 'referral' ? c.refPct : p.pct });
    }
  });
  return out;
};

const driverBonus = u => {
  if (!isOpen('bonus')) {
    return { cnt: 0, pct: 0, next: null, total: 0, disabled: true };
  }
  const cnt = db.trips.filter(x => x.did === u.id && x.status === 'completed' && x.done >= monthStart()).length;
  const ts = tiers(), cur = ts.filter(x => cnt >= x.n).pop(), nx = ts.find(x => x.n > cnt);
  return {
    cnt, pct: cur ? cur.p : 0, next: nx || null,
    total: +db.trips.filter(x => x.did === u.id).reduce((s, x) => s + (x.bonus || 0), 0).toFixed(2),
    disabled: false
  };
};

const commAvail = () => {
  const resetAt = Number(db.cfg.companyResetAt) || 0;
  const grossComm = db.trips.filter(t => t.status === 'completed' && (t.done || t.created || 0) >= resetAt).reduce((s, t) => s + (Number(t.comm) || 0), 0);
  return +(grossComm - (Number(db.cfg.commDeducted) || 0)).toFixed(2);
};

function completeTrip(t, d) {
  const c = db.cfg, g = t.price || t.fare, pu = db.users.find(u => u.id === t.pid) || {};
  let disc = 0;
  const promoOpen = t.promo && isOpen(t.promo.type || 'admin');
  if (promoOpen) {
    const p = t.promo.type === 'welcome' ? { left: 1 } : (pu.promos || []).find(x => x.id === t.promo.id);
    if (p && p.left > 0) {
      disc = Math.min(c.discMax, Math.round(g * t.promo.pct / 100));
      if (t.promo.type !== 'welcome') p.left--;
    }
  }
  t.disc = disc; t.net = g - disc;
  t.comm = +(g * c.commission / 100).toFixed(2);
  t.rate = c.commission; t.done = Date.now();

  let bonusAmt = 0;
  if (isOpen('bonus')) {
    const cnt = db.trips.filter(x => x !== t && x.did === d.id && x.status === 'completed' && x.done >= monthStart()).length;
    const tr = tiers().filter(x => cnt >= x.n).pop();
    bonusAmt = tr ? +(g * tr.p / 100).toFixed(2) : 0;
  }
  t.bonus = bonusAmt;

  const wPaid = t.pay === 'wallet' ? (Number(t.walletPaid) || 0) : 0;
  d.balance = +((Number(d.balance) || 0) + (t.pay === 'wallet' ? (wPaid - t.comm + disc) : (-t.comm + disc)) + t.bonus).toFixed(2);

  if (isOpen('referral') && pu.refBy && !pu.refDone) {
    pu.refDone = true;
    const r = db.users.find(x => x.id === pu.refBy);
    if (r && c.refPct > 0 && c.refTrips > 0) {
      (r.promos = r.promos || []).push({ id: id(), type: 'referral', pct: c.refPct, left: c.refTrips, note: 'مكافأة دعوة ' + pu.name });
      push(r, '🎁 مكافأة دعوة: خصم ' + c.refPct + '٪ على ' + c.refTrips + ' رحلات بسبب ' + pu.name);
    }
  }
  if (isOpen('dref') && d.refBy) {
    const r = db.users.find(x => x.id === d.refBy);
    const n = db.trips.filter(x => x.did === d.id && x.status === 'completed').length;
    if (r && c.drefPct > 0 && n <= c.drefTrips) {
      const amt = +(g * c.drefPct / 100).toFixed(2);
      r.balance = +((Number(r.balance) || 0) + amt).toFixed(2);
      r.refEarn = +((r.refEarn || 0) + amt).toFixed(2);
      t.dref = amt;
    }
  }
}

const note = (type, text, detail) => {
  db.notes.push({ id: id(), ts: Date.now(), type, text, detail: detail || '', read: false });
  if (db.notes.length > 300) db.notes.shift();
};

const push = (u, text, kind) => {
  if (!u) return;
  if (/هدية التسجيل|مكافأة دعوة|خصم/.test(text) && !isOpen('welcome') && !isOpen('referral')) return;
  if (/مكافأة دعوة/.test(text) && !isOpen('referral')) return;
  if (/هدية التسجيل/.test(text) && !isOpen('welcome')) return;
  (u.inbox = u.inbox || []).push({ id: id(), ts: Date.now(), text, kind: kind || 'info', read: false });
  if (u.inbox.length > 30) u.inbox.shift();
};

async function tgApi(method, payload) {
  if (!TG_TOKEN || typeof fetch !== 'function') return null;
  const res = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {})
  });
  return res.json();
}

async function sendTelegramResetCode(phone, code) {
  const k = normPhone(phone);
  const chatId = (db.tgChats && (db.tgChats[k] || db.tgChats[phone])) || null;
  if (!chatId) return false;
  const r = await tgApi('sendMessage', {
    chat_id: chatId,
    text: `🔐 وصلني (Wassalni)\nكود استعادة كلمة السر المؤقت هو:\n*${code}*\nصالح لمدة 10 دقائق ولا تشاركه مع أحد.`,
    parse_mode: 'Markdown'
  });
  return !!(r && r.ok);
}

let tgOffset = 0, tgBusy = false;
async function pollTelegram() {
  if (!TG_TOKEN || typeof fetch !== 'function' || tgBusy) return;
  tgBusy = true;
  try {
    const data = await tgApi('getUpdates', { offset: tgOffset, timeout: 15, allowed_updates: ['message'] });
    if (data && data.ok && Array.isArray(data.result)) {
      for (const upd of data.result) {
        tgOffset = Math.max(tgOffset, (upd.update_id || 0) + 1);
        const msg = upd.message;
        if (!msg || !msg.chat) continue;
        const chatId = msg.chat.id;
        const txt = String(msg.text || '').trim();
        const digits = txt.replace(/\D/g, '');
        if (txt === '/start' || !digits) {
          await tgApi('sendMessage', {
            chat_id: chatId,
            text: 'أهلًا بك في بوت استعادة كلمة السر لتطبيق وصلني (Wassalni) 🚗\nأرسل رقم موبايلك المسجل في التطبيق (مثال: 01012345678) لربط حسابك واستلام أكواد استعادة كلمة السر.'
          });
          continue;
        }
        if (/^\d{8,15}$/.test(digits)) {
          const nk = normPhone(digits);
          db.tgChats = db.tgChats || {};
          db.tgChats[nk] = chatId;
          db.tgChats[digits] = chatId;
          await save();
          const u = db.users.find(x => !x.archived && samePhone(x.phone, digits));
          await tgApi('sendMessage', {
            chat_id: chatId,
            text: u
              ? `✅ تم ربط الرقم (${digits}) بحسابك (${u.name}) في وصلني بنجاح. يمكنك الآن طلب كود استعادة كلمة السر من التطبيق.`
              : `✅ تم تسجيل الرقم (${digits}) على البوت. تأكد من استخدام نفس الرقم في التطبيق لطلب كود الاستعادة.`
          });
        } else {
          await tgApi('sendMessage', {
            chat_id: chatId,
            text: 'من فضلك أرسل رقم موبايل صحيح مكون من 8 إلى 15 رقمًا.'
          });
        }
      }
    }
  } catch (e) {
    // تجاهل أخطاء الشبكة المؤقتة أثناء Polling
  } finally {
    tgBusy = false;
    setTimeout(pollTelegram, 1500);
  }
}

function checkLost() {
  const w = (db.cfg.lostWait || 15) * 60000;
  for (const t of db.trips) {
    if (!t.lost || t.lost.status !== 'open' || t.lost.escalated || Date.now() - t.lost.ts <= w || (t.msgs || []).some(m => m.f === 'd' && m.ts > t.lost.ts)) continue;
    t.lost.escalated = true;
    note('support', 'بلاغ فقدان بدون رد من السواق ' + (t.dname || '') + ': ' + t.pname + ' - ' + t.pphone + ' - رحلة إلى ' + t.to, (t.msgs || []).map(m => (m.f === 'p' ? 'الراكب: ' : 'السواق: ') + m.t).join('\n'));
    push(db.users.find(u => u.id === t.pid), '⚠️ السواق لم يرد على بلاغ الفقدان. تم تحويل بلاغك للدعم الفني.');
    save();
  }
}
setInterval(checkLost, 30000);

// ===== الحجوزات المجدولة والرحلات الثابتة =====
function refundWallet(t) {
  if (t.pay === 'wallet' && Number(t.walletPaid) > 0) {
    const pu = db.users.find(u => u.id === t.pid);
    if (pu) pu.walletBalance = +((Number(pu.walletBalance) || 0) + Number(t.walletPaid)).toFixed(2);
    t.walletPaid = 0; t.cashRemainder = 0;
  }
}
function genSubs(now) {
  let ch = false;
  for (const sb of db.subs || []) {
    if (!sb.active) continue;
    const pu = db.users.find(u => u.id === sb.pid);
    if (!pu || pu.archived || pu.blocked) continue;
    sb.made = sb.made || {};
    for (let k = 0; k < 2; k++) {
      const dd = zDay(now + k * 864e5, sb.tz);
      if (!sb.days.includes(dd.wd)) continue;
      const legs = sb.dir === 'go' ? [['go', sb.time]] : sb.dir === 'back' ? [['back', sb.ret]] : [['go', sb.time], ['back', sb.ret]];
      for (const [leg, tm] of legs) {
        const key = dd.key + ':' + leg;
        if (sb.made[key] || !tm) continue;
        const [hh, mm] = tm.split(':').map(Number), at = zTs(dd.y, dd.m, dd.d, hh, mm, sb.tz);
        if (at <= now + 5 * 60000 || at - now > 26 * 36e5) continue;
        sb.made[key] = 1;
        const back = leg === 'back';
        db.trips.push({
          id: id(), pid: sb.pid, pname: pu.name, pphone: pu.phone,
          to: back ? sb.fromName : sb.to, fromName: back ? sb.to : sb.fromName,
          from: back ? sb.dest : sb.from, dest: back ? sb.from : sb.dest,
          km: sb.km, routeMinutes: sb.minutes, type: '📅 رحلة ثابتة · ' + (T[sb.ti] || T[0]).n + ' · ' + (back ? 'عودة' : 'ذهاب'),
          svc: 'fixed', ti: sb.ti, sub: sb.id, leg, at, fare: sb.fare, sug: sb.sug, pay: sb.pay, promo: null,
          status: 'scheduled', offers: [], msgs: [], created: now
        });
        ch = true;
      }
    }
    const old = zDay(now - 3 * 864e5, sb.tz).key;
    for (const k of Object.keys(sb.made)) if (k.slice(0, 10) < old) delete sb.made[k];
  }
  return ch;
}
function tick() {
  const now = Date.now();
  let ch = genSubs(now);
  if (schoolTick(now)) ch = true;
  for (const t of db.trips) {
    if (t.status === 'scheduled') {
      const pu = db.users.find(u => u.id === t.pid);
      if (now - t.at > 2 * 36e5) { t.status = 'cancelled'; t.cby = 'x'; push(pu, '⌛ انتهى موعد رحلتك المجدولة إلى ' + t.to + ' بدون ما سواق يقبلها'); ch = true; }
      else if (t.at - now <= LEAD && pu && !active(pu)) { t.status = 'open'; t.created = now; push(pu, '⏰ قرب ميعاد رحلتك إلى ' + t.to + '، وطلبك ظاهر دلوقتي لكل السواقين القريبين'); ch = true; }
    } else if (t.status === 'booked' && t.at - now <= LEAD) {
      const pu = db.users.find(u => u.id === t.pid), d = db.users.find(u => u.id === t.did);
      if (pu && d && !active(pu) && !active(d)) {
        t.status = 'accepted'; t.acc = now;
        push(pu, '⏰ ميعاد رحلتك قرب، السواق ' + t.dname + ' في طريقه ليك');
        push(d, '⏰ ميعاد رحلتك المحجوزة مع ' + t.pname + ' قرب، اتحرك لمكان الالتقاء', 'urgent');
        ch = true;
      }
    }
  }
  if (ch) save();
}
const overlap = (d, t) => db.trips.some(x => x !== t && x.did === d.id && x.status === 'booked' && Math.abs((x.at || 0) - (t.at || 0)) < 90 * 60000);

// ===== خطوط المدارس =====
const svcOpen = k => !db.cfg.svcOn || db.cfg.svcOn[k] !== false;
const legsOf = dir => dir === 'both' ? 2 : 1;
const PLAN = { day: 864e5, week: 7 * 864e5, month: 30 * 864e5 };
const dayStart = (ts, tz) => { const d = zDay(ts, tz); return zTs(d.y, d.m, d.d, 0, 0, tz); };
function lineDays(ln, from, to) { let n = 0; for (let t = from + 6 * 36e5; t < to; t += 864e5) if (ln.days.includes(zDay(t, ln.tz).wd)) n++; return n; }
function memberPrice(c, ln, home) { const km = km_(home, ln.school); return r5(quote(c, 'ride', km, Math.max(1, Math.round(km * 2.5)), { ti: 0 }) * (c.schoolShare ?? 0.6)); }
function planDisc(c, plan) { return plan === 'month' ? (c.schoolMonthDisc ?? 10) : plan === 'week' ? (c.schoolWeekDisc ?? 5) : 0; }
function billAmount(c, m, days) { return Math.round(days * legsOf(m.dir) * m.price * (1 - planDisc(c, m.plan) / 100)); }
function lineDriver(ln) { return db.users.find(u => u.id === ln.did); }
function payBillWallet(ln, b) {
  const c = db.cfg, pu = db.users.find(u => u.id === b.pid), d = lineDriver(ln);
  if (!pu || !d) return false;
  if ((Number(pu.walletBalance) || 0) < b.amount) {
    if (!b.warned) { b.warned = 1; push(pu, '💳 رصيد محفظتك مش كفاية لدفع اشتراك المدرسة (' + b.amount + ' ج.م). اشحن المحفظة أو ادفع للسواق مباشرة'); }
    return false;
  }
  pu.walletBalance = +((Number(pu.walletBalance) || 0) - b.amount).toFixed(2);
  b.comm = +(b.amount * c.commission / 100).toFixed(2);
  d.balance = +((Number(d.balance) || 0) + b.amount - b.comm).toFixed(2);
  b.status = 'paid'; b.paidAt = Date.now(); b.method = 'wallet';
  push(pu, '✅ تم خصم ' + b.amount + ' ج.م من محفظتك لاشتراك المدرسة (' + b.days + ' يوم)');
  return true;
}
function schoolTick(now) {
  let ch = false;
  for (const ln of db.lines || []) {
    if (!ln.active) continue;
    for (const m of ln.members || []) {
      if (!m.active) continue;
      if (!m.paidUntil || m.paidUntil <= now) {
        const start = Math.max(m.paidUntil || 0, dayStart(now, ln.tz)), end = start + PLAN[m.plan];
        const days = lineDays(ln, start, end);
        m.paidUntil = end; ch = true;
        if (days > 0) {
          const b = { id: id(), mid: m.id, pid: m.pid, student: m.student, from: start, to: end, days, amount: billAmount(db.cfg, m, days), method: m.pay, status: 'due', ts: now };
          (ln.bills = ln.bills || []).push(b); if (ln.bills.length > 300) ln.bills.shift();
          if (m.pay !== 'wallet' || !payBillWallet(ln, b)) {
            push(db.users.find(u => u.id === m.pid), '🧾 اشتراك المدرسة لـ ' + m.student + ': مطلوب ' + b.amount + ' ج.م عن ' + days + ' يوم' + (m.pay === 'wallet' ? '' : '، ادفعهم للسواق ' + ln.dname + (m.pay === 'instapay' ? ' بإنستا باي' : ' كاش')));
          }
        }
      }
    }
    for (const b of ln.bills || []) if (b.status === 'due' && b.method === 'wallet' && payBillWallet(ln, b)) ch = true;
  }
  return ch;
}
function lineView(ln, me) {
  const mine = me.role === 'driver' || me.role === 'admin';
  const d = lineDriver(ln) || {};
  return {
    id: ln.id, did: ln.did, dname: ln.dname, dphone: ln.dphone, dwallet: d.wallet || '', car: ln.car, plate: ln.plate, rating: d.rc ? +(d.rs / d.rc).toFixed(1) : 5,
    school: ln.school, area: ln.area, radius: ln.radius, goTime: ln.goTime, retTime: ln.retTime, dir: ln.dir, days: ln.days, seats: ln.seats, active: ln.active,
    used: (ln.members || []).filter(m => m.active).length,
    members: (ln.members || []).filter(m => m.active && (mine || m.pid === me.id)),
    bills: (ln.bills || []).filter(b => mine || b.pid === me.id).slice(-40),
    runs: ln.runs || {}, abs: ln.abs || {}, tz: ln.tz
  };
}

// ===== مكالمات VoIP (WebRTC) =====
const calls = new Map();
const callOk = t => t && t.did && (['accepted', 'arrived', 'started', 'booked'].includes(t.status) || (t.lost && t.lost.status === 'open'));
const callLog = k => { const t = db.trips.find(x => x.id === k.tid); return t && (t.calls || []).find(x => x.id === k.id); };
function endCall(k, st) {
  if (['ended', 'missed', 'declined'].includes(k.status)) return;
  k.status = st; k.end = Date.now();
  const l = callLog(k);
  if (l) { l.status = st; l.dur = k.acc ? Math.round((k.end - k.acc) / 1000) : 0; }
  if (st === 'missed') push(db.users.find(u => u.id === k.callee), '📞 مكالمة فائتة من ' + k.cname);
  save();
  setTimeout(() => calls.delete(k.id), 120000);
}
function incomingCall(me) {
  for (const k of calls.values()) {
    if (k.callee !== me.id || k.status !== 'ringing') continue;
    if (Date.now() - k.ts > 45000) { endCall(k, 'missed'); continue; }
    return { cid: k.id, tid: k.tid, name: k.cname, sdp: k.offer };
  }
  return null;
}

async function route(P, b, me) {
  // البحث عن الأماكن (تم إصلاح خطأ استخدام c قبل تعريفه اللي كان بيوقف البحث تمامًا)
  if (P === 'places/search') return placeSearch(b);
  const c = db.cfg;

  if (P === 'register') {
    if (!b.name || !/^\d{8,15}$/.test(b.phone) || !/^\d{4,6}$/.test(b.pin)) E('الاسم، رقم الموبايل (أرقام)، والـ PIN (٤ إلى ٦ أرقام) مطلوبين');
    if (db.users.some(x => x.phone === b.phone && !x.archived)) E('الرقم مسجل قبل كده');
    const priorAccount = db.users.find(x => x.phone === b.phone && x.archived);
    const d = b.role === 'driver';
    if (d && (!b.car || !b.plate)) E('اكتب العربية ورقم اللوحة');
    if (d && !VEH[b.veh]) E('اختار نوع مركبتك');
    const u = {
      id: id(), name: String(b.name).slice(0, 40), phone: b.phone, ph: hash(b.pin, b.phone),
      role: d ? 'driver' : 'passenger', created: Date.now(),
      car: String(b.car || '').slice(0, 40), plate: String(b.plate || '').slice(0, 20),
      wallet: String(b.wallet || '').slice(0, 60), approved: !d, blocked: false, online: false,
      balance: 0, walletBalance: 0, rs: 0, rc: 0
    };
    if (d) { u.veh = b.veh; u.svcs = SVC_OF(b.veh); }
    u.welcomeBlocked = !!priorAccount;
    u.regPaid = !!priorAccount;
    u.code = genCode(u.role);
    const rf = !priorAccount && b.ref && db.users.find(x => !x.archived && x.code === String(b.ref).trim().toUpperCase() && x.role === u.role);
    if (rf) u.refBy = rf.id;
    db.users.push(u);
    if (d) note('driver', 'سواق جديد محتاج اعتماد: ' + u.name + ' - ' + u.phone + ' - ' + VEH[u.veh].n + ' - ' + u.car + ' ' + u.plate);
    if (!priorAccount && !d && isOpen('welcome') && c.welcomePct > 0 && c.welcomeTrips > 0) {
      push(u, '🎁 هدية التسجيل: كود ' + c.welcomeCode + ' خصم ' + c.welcomePct + '٪ على أول ' + c.welcomeTrips + ' رحلات. بيتطبق تلقائيًا على طلباتك');
    }
    if (!priorAccount && d && c.driverRegBonus > 0) {
      push(u, '🎁 مبروك! مكافأة التسجيل ' + c.driverRegBonus + ' ج.م هتتضاف لرصيدك أول ما الإدارة تعتمد حسابك، والعمولات القادمة بتتخصم منها');
    }
    if (rf && isOpen(d ? 'dref' : 'referral')) {
      push(rf, '🎉 ' + u.name + ' سجّل من رابطك. مكافأتك بتوصلك لما يكمل أول رحلة');
    }
    if (priorAccount) {
      push(u, 'تم إنشاء حساب جديد بعد إعادة التسجيل. سجل الحساب السابق محفوظ لدى الإدارة، ولا تتكرر مزايا التسجيل الأول.');
    }
    await save();
    return { token: token(u.id) };
  }

  if (P === 'password/request') {
    const phone = String(b.phone || '').replace(/\D/g, '').slice(0, 15);
    if (!/^\d{8,15}$/.test(phone)) E('اكتب رقم موبايل صحيح');
    const u = db.users.find(x => !x.archived && samePhone(x.phone, phone));
    if (!u) E('رقم الموبايل غير مسجل');
    const code = String(crypto.randomInt(100000, 1000000));
    u.resetCodeHash = hash(code, u.phone);
    u.resetCodeExpires = Date.now() + 10 * 60 * 1000;
    note('reset', 'طلب استعادة كلمة سر عبر التليجرام: ' + u.name + ' - ' + u.phone, 'تم إصدار كود مؤقت صالح لمدة 10 دقائق.');
    await save();
    const sent = await sendTelegramResetCode(u.phone, code);
    if (!sent) {
      E(`رقمك غير مربوط ببوت التليجرام بعد. افتح البوت @${TG_BOT_USERNAME} وأرسل رقمك (${u.phone}) ثم اضغط إرسال الكود مرة أخرى.`);
    }
    return { sent: true, message: `تم إرسال كود الاستعادة إلى حسابك على بوت التليجرام @${TG_BOT_USERNAME} (صالح لمدة 10 دقائق).` };
  }

  if (P === 'password/confirm') {
    const phone = String(b.phone || '').replace(/\D/g, '').slice(0, 15);
    const code = String(b.code || '').replace(/\D/g, '');
    const pin = String(b.pin || '');
    if (!/^\d{4,6}$/.test(pin)) E('كلمة السر الجديدة لازم تكون من 4 إلى 6 أرقام');
    const u = db.users.find(x => !x.archived && samePhone(x.phone, phone));
    if (!u || !u.resetCodeHash || u.resetCodeExpires < Date.now() || u.resetCodeHash !== hash(code, u.phone)) {
      E('الكود غير صحيح أو انتهت صلاحيته');
    }
    u.ph = hash(pin, u.phone);
    delete u.resetCodeHash;
    delete u.resetCodeExpires;
    for (const [tk, uid] of Object.entries(db.tokens)) if (uid === u.id) delete db.tokens[tk];
    note('account', 'تم تغيير كلمة السر بنجاح عبر التليجرام للحساب ' + u.name + ' - ' + u.phone);
    await save();
    return { ok: true };
  }

  if (P === 'login') {
    if (b.phone === 'admin' && b.pin === c.adminPin) return { token: token('admin') };
    const u = db.users.find(x => !x.archived && samePhone(x.phone, b.phone || '') && x.ph === hash(b.pin || '', x.phone));
    if (!u) E('الرقم أو الـ PIN غلط', 401);
    return { token: token(u.id) };
  }

  if (!me) E('سجّل دخولك', 401);

  if (P === 'me') {
    if (me.role !== 'admin') {
      if (!Number.isFinite(Number(me.balance))) me.balance = 0;
      if (!Number.isFinite(Number(me.walletBalance))) me.walletBalance = 0;
      if (!me.code) { me.code = genCode(me.role); save(); }
    }
    checkLost();
    let t = me.role === 'admin' ? null : active(me);
    if (!t && me.role === 'passenger') t = db.trips.find(x => x.pid === me.id && x.status === 'completed' && !x.rated);
    const d = t && t.did && db.users.find(u => u.id === t.did);
    return {
      user: me.role === 'admin' ? me : pub(me),
      cfg: cfgPub(),
      trip: t || null,
      inbox: me.role === 'admin' ? [] : (me.inbox || []).filter(m => !m.read).slice(-5),
      lostl: me.role === 'driver' ? db.trips.filter(x => x.did === me.id && x.lost && x.lost.status === 'open').slice(-3).map(x => ({ id: x.id, pname: x.pname, pphone: x.pphone, to: x.to, msgs: x.msgs, lost: x.lost })) : [],
      promos: promosOf(me),
      ref: me.role === 'admin' ? null : { code: me.code, count: db.users.filter(x => !x.archived && x.refBy === me.id).length, earn: me.refEarn || 0 },
      bonus: me.role === 'driver' ? driverBonus(me) : null,
      pays: me.role === 'driver' ? db.pays.filter(p => p.did === me.id).slice(-5).reverse() : [],
      dloc: d && d.lat ? { lat: d.lat, lng: d.lng, hd: d.hd || 0 } : null,
      books: me.role === 'admin' ? [] : db.trips.filter(x => (me.role === 'driver' ? x.did === me.id && x.status === 'booked' : x.pid === me.id && ['scheduled', 'booked'].includes(x.status))).sort((x, y) => x.at - y.at).slice(0, 20),
      subs: me.role === 'passenger' ? (db.subs || []).filter(x => x.pid === me.id && x.active) : [],
      call: incomingCall(me),
      lines: me.role === 'driver' ? (db.lines || []).filter(l => l.did === me.id && l.active).map(l => lineView(l, me))
        : me.role === 'passenger' ? (db.lines || []).filter(l => (l.members || []).some(m => m.pid === me.id && m.active)).map(l => lineView(l, me)) : [],
      sreqs: me.role === 'driver' && me.schoolOk ? (db.sreqs || []).filter(r => r.status === 'open' && (!me.lat || km_(me, r.home) <= 25)).slice(-30)
        : me.role === 'passenger' ? (db.sreqs || []).filter(r => r.pid === me.id && r.status === 'open') : [],
      wtops: me.role === 'passenger' ? db.pays.filter(p => p.kind === 'wallet' && p.uid === me.id).slice(-5).reverse() : undefined
    };
  }

  if (me.role === 'admin') {
    if (P === 'admin') {
      const resetAt = Number(c.companyResetAt) || 0;
      const companyTrips = db.trips.filter(t => (t.done || t.created || 0) >= resetAt);
      const done = companyTrips.filter(t => t.status === 'completed');
      const drivers = db.users.filter(u => !u.archived && u.role === 'driver').map(u => {
        const ts = db.trips.filter(t => t.did === u.id), ok = ts.filter(t => t.status === 'completed'), ps = db.pays.filter(p => p.did === u.id && p.status === 'approved');
        return {
          ...pub(u), rc: u.rc || 0, done: ok.length,
          cxd: ts.filter(t => t.status === 'cancelled' && t.cby === 'd').length,
          cxp: ts.filter(t => t.status === 'cancelled' && t.cby === 'p').length,
          debt: Math.max(0, -u.balance), paid: +ps.reduce((x, p) => x + p.amount, 0).toFixed(2),
          earned: ok.reduce((x, t) => x + (t.price || 0), 0), created: u.created || 0,
          busy: ts.some(t => ['accepted', 'arrived', 'started'].includes(t.status)),
          live: !!(u.online && Date.now() - (u.seen || 0) < 30000),
          gps: !!(u.lat && Date.now() - (u.lt || 0) < 60000),
          lat: u.lat, lng: u.lng, hd: u.hd || 0, seen: u.seen || 0,
          monthDone: ok.filter(t => t.done >= monthStart()).length,
          bonusTotal: +ok.reduce((x, t) => x + (t.bonus || 0), 0).toFixed(2),
          refCount: db.users.filter(x => !x.archived && x.refBy === u.id).length,
          refEarn: u.refEarn || 0, tags: Object.entries(u.tagc || {}).sort((x, y) => y[1] - x[1]).slice(0, 3)
        };
      });
      const passengers = db.users.filter(u => !u.archived && u.role === 'passenger').map(u => {
        const ts = db.trips.filter(t => t.pid === u.id), ok = ts.filter(t => t.status === 'completed'), acc = ts.filter(t => t.did);
        return {
          id: u.id, name: u.name, phone: u.phone, blocked: u.blocked,
          walletBalance: Number(u.walletBalance) || 0, created: u.created || 0, done: ok.length,
          cxp: acc.filter(t => t.status === 'cancelled' && t.cby === 'p').length,
          cxd: acc.filter(t => t.status === 'cancelled' && t.cby === 'd').length,
          cxo: ts.filter(t => t.status === 'cancelled' && !t.did).length,
          spent: ok.reduce((x, t) => x + (t.price || 0), 0),
          last: ts.length ? ts[ts.length - 1].created : 0,
          activeNow: ts.some(t => ACT.includes(t.status)), seen: u.seen || 0,
          seenNow: Date.now() - (u.seen || 0) < 30000, code: u.code,
          promoLeft: (u.promos || []).reduce((x, p) => x + p.left, 0),
          discTotal: ok.reduce((x, t) => x + (t.disc || 0), 0),
          refCount: db.users.filter(x => !x.archived && x.refBy === u.id).length
        };
      });
      return {
        cfg: cfgPub(),
        stats: {
          passengers: db.users.filter(u => !u.archived && u.role === 'passenger').length,
          drivers: db.users.filter(u => !u.archived && u.role === 'driver').length,
          pending: db.users.filter(u => !u.archived && u.role === 'driver' && !u.approved).length,
          trips: companyTrips.length, completed: done.length,
          gross: done.reduce((s, t) => s + (Number(t.price) || 0), 0),
          commission: commAvail(),
          grossCommission: +done.reduce((s, t) => s + (Number(t.comm) || 0), 0).toFixed(2),
          commDeducted: +(Number(c.commDeducted) || 0).toFixed(2),
          discounts: +done.reduce((s, t) => s + (Number(t.disc) || 0), 0).toFixed(2),
          walletTransfers: +companyTrips.reduce((s, t) => s + (Number(t.walletTransferDone) || 0), 0).toFixed(2),
          resetAt
        },
        users: db.users.filter(u => !u.archived).map(pub),
        drivers, passengers,
        trips: db.trips.slice(-50).reverse(),
        notes: db.notes.slice(-30).reverse(),
        pays: db.pays.slice(-30).reverse(),
        lines: (db.lines || []).slice(-60).reverse().map(l => lineView(l, me)),
        sreqs: (db.sreqs || []).filter(r => r.status === 'open').slice(-60).reverse()
      };
    }

    if (P === 'admin/promo') {
      const u = user(b.id); if (u.role !== 'passenger') E('للركاب فقط');
      const pct = +b.pct, left = Math.round(+b.left);
      if (!(pct > 0 && pct <= 100 && left > 0 && left <= 100)) E('قيمة غير صحيحة');
      (u.promos = u.promos || []).push({ id: id(), type: 'admin', pct, left, note: String(b.note || 'خصم من الإدارة').slice(0, 60) });
      if (isOpen('admin')) push(u, '🎁 الإدارة منحتك خصم ' + pct + '٪ على ' + left + ' رحلة');
      await save(); return {};
    }

    if (P === 'admin/docs') {
      const u = user(b.id); if (u.role !== 'driver') E('للسواقين فقط');
      u.docsOk = !!b.ok; u.docsRej = !b.ok;
      push(u, b.ok ? '✅ تم قبول مستنداتك من الإدارة' : '❌ تم رفض المستندات. من فضلك ارفعها من جديد بصور واضحة', b.ok ? 'info' : 'urgent');
      await save(); return {};
    }

    if (P === 'admin/line') {
      const ln = (db.lines || []).find(x => x.id === b.id) || E('الخط غير موجود');
      ln.active = !!b.active;
      for (const m of ln.members || []) if (m.active) push(db.users.find(u => u.id === m.pid), ln.active ? '🎒 خط المدرسة رجع يشتغل' : '⚠️ الإدارة أوقفت خط المدرسة إلى ' + ln.school.name + '. تواصل مع الدعم');
      await save(); return {};
    }

    if (P === 'admin/read') { db.notes.forEach(x => { x.read = true; }); await save(); return {}; }

    if (P === 'admin/pay') {
      const p = db.pays.find(x => x.id === b.id && x.status === 'pending') || E('الطلب غير موجود');
      if (p.kind === 'wallet') {
        const u = user(p.uid);
        if (b.ok) { u.walletBalance = +((Number(u.walletBalance) || 0) + Number(p.amount || 0)).toFixed(2); p.status = 'approved'; push(u, '✅ تم شحن محفظتك بـ ' + p.amount + ' ج.م. رصيدك الحالي ' + u.walletBalance + ' ج.م'); }
        else { p.status = 'rejected'; push(u, '❌ طلب شحن المحفظة بمبلغ ' + p.amount + ' ج.م اترفض. تأكد من التحويل ورقم العملية وحاول تاني', 'urgent'); }
      } else if (b.ok) { const d = user(p.did); d.balance = +((Number(d.balance) || 0) + Number(p.amount || 0)).toFixed(2); p.status = 'approved'; }
      else p.status = 'rejected';
      p.ts2 = Date.now(); await save(); return {};
    }

    if (P === 'admin/reset') {
      const u = db.users.find(x => x.id === String(b.id || '') || (b.phone && x.phone === String(b.phone))) || E('المستخدم غير موجود أو تم تحديث بياناته. حدّث صفحة الإدارة وحاول مرة أخرى', 404);
      if (u.archived) E('الحساب مؤرشف بالفعل');
      if (active(u)) E('لا يمكن إعادة تسجيل حساب لديه رحلة جارية. أنهِ الرحلة أولًا.');
      u.archived = true; u.archivedAt = Date.now(); u.online = false;
      for (const [tk, uid] of Object.entries(db.tokens)) if (uid === u.id) delete db.tokens[tk];
      note('account', 'تمت أرشفة حساب ' + (u.role === 'driver' ? 'سائق' : 'راكب') + ': ' + u.name + ' - ' + u.phone + ' بواسطة الإدارة');
      await save(); return { archived: true };
    }

    if (P === 'admin/wallet') {
      const u = user(b.id); if (u.role !== 'passenger') E('المحفظة متاحة للركاب فقط');
      const amount = Math.round(Number(b.amount) * 100) / 100;
      if (!(amount > 0 && amount <= 100000)) E('المبلغ غير صحيح');
      c.commDeducted = +((Number(c.commDeducted) || 0) + amount).toFixed(2);
      u.walletBalance = +((Number(u.walletBalance) || 0) + amount).toFixed(2);
      push(u, '💳 تم إضافة ' + amount + ' ج.م إلى محفظة وصلني. رصيدك الحالي ' + u.walletBalance + ' ج.م');
      note('wallet', 'شحن محفظة راكب: ' + u.name + ' - ' + u.phone + ' - ' + amount + ' ج.م');
      await save();
      return { walletBalance: u.walletBalance, commission: commAvail() };
    }

    if (P === 'admin/company-reset') {
      if (String(b.pin || '') !== String(c.adminPin || '')) E('كلمة سر الإدارة غير صحيحة', 403);
      c.companyResetAt = Date.now();
      c.commDeducted = 0;
      note('finance', 'تم تصفير مؤشرات حسابات الشركة من تاريخ ' + new Date(c.companyResetAt).toLocaleString('ar-EG') + '. لم يتم تعديل أرصدة الركاب أو السائقين أو سجل الرحلات.');
      await save();
      return { resetAt: c.companyResetAt };
    }

    if (P === 'admin/user') {
      const u = user(b.id);
      if (typeof b.approved === 'boolean') {
        if (b.approved && !u.approved) {
          push(u, '✅ تم اعتماد حسابك. تقدر تبدأ تستقبل الطلبات');
          if (u.role === 'driver' && !u.regPaid && c.driverRegBonus > 0) {
            u.balance = +((Number(u.balance) || 0) + c.driverRegBonus).toFixed(2);
            u.regPaid = true;
            push(u, '💰 تم إضافة مكافأة التسجيل ' + c.driverRegBonus + ' ج.م لرصيدك. العمولات القادمة بتتخصم منها');
          }
        }
        u.approved = b.approved;
      }
      if (typeof b.blocked === 'boolean') { u.blocked = b.blocked; if (b.blocked) u.online = false; }
      if (u.role === 'driver' && VEH[b.veh] && b.veh !== dVeh(u)) { u.veh = b.veh; u.svcs = SVC_OF(b.veh); push(u, '🚘 الإدارة غيّرت نوع مركبتك إلى ' + VEH[b.veh].n); }
      if (u.role === 'driver' && typeof b.comfort === 'boolean') u.comfort = b.comfort;
      if (u.role === 'driver' && typeof b.schoolOk === 'boolean') { u.schoolOk = b.schoolOk; push(u, b.schoolOk ? '🎒 تم اعتمادك لخطوط المدارس. تقدر تفتح خط جديد من صفحتك' : '🎒 تم إيقاف اعتمادك لخطوط المدارس'); }
      if (b.topup) {
        const amt = Math.round(Number(b.topup) * 100) / 100;
        if (!(amt > 0 && amt <= 100000)) E('المبلغ غير صحيح');
        c.commDeducted = +((Number(c.commDeducted) || 0) + amt).toFixed(2);
        u.balance = +((Number(u.balance) || 0) + amt).toFixed(2);
        push(u, '💰 الإدارة أضافت ' + amt + ' ج.م لرصيدك');
        note('wallet', 'تحويل من الإدارة إلى السائق: ' + u.name + ' - ' + u.phone + ' - ' + amt + ' ج.م');
      }
      await save(); return {};
    }

    if (P === 'admin/cfg') {
      const n = (v, lo, hi) => { v = +v; if (!(v >= lo && v <= hi)) E('قيمة غير صحيحة'); return v; };
      if (b.commission !== undefined) c.commission = n(b.commission, 0, 60);
      if (b.base !== undefined) c.base = n(b.base, 0, 500);
      if (b.perKm !== undefined) c.perKm = n(b.perKm, 0, 100);
      if (b.minBalance !== undefined) c.minBalance = n(b.minBalance, -100000, 0);
      if (b.adminPin) c.adminPin = String(b.adminPin).slice(0, 20);
      if (b.radius !== undefined) c.radius = n(b.radius, 1, 200);
      if (b.maxRaise !== undefined) c.maxRaise = n(b.maxRaise, 0, 300);
      if (b.welcomePct !== undefined) c.welcomePct = n(b.welcomePct, 0, 100);
      if (b.welcomeTrips !== undefined) c.welcomeTrips = Math.round(n(b.welcomeTrips, 0, 100));
      if (typeof b.welcomeEnabled === 'boolean') c.welcomeEnabled = b.welcomeEnabled;
      if (b.refPct !== undefined) c.refPct = n(b.refPct, 0, 100);
      if (b.refTrips !== undefined) c.refTrips = Math.round(n(b.refTrips, 0, 100));
      if (typeof b.refEnabled === 'boolean') c.refEnabled = b.refEnabled;
      if (b.drefPct !== undefined) c.drefPct = n(b.drefPct, 0, 50);
      if (b.drefTrips !== undefined) c.drefTrips = Math.round(n(b.drefTrips, 0, 1000));
      if (typeof b.drefEnabled === 'boolean') c.drefEnabled = b.drefEnabled;
      if (typeof b.bonusEnabled === 'boolean') c.bonusEnabled = b.bonusEnabled;
      if (b.discMax !== undefined) c.discMax = n(b.discMax, 0, 10000);
      if (b.lostWait !== undefined) c.lostWait = Math.round(n(b.lostWait, 1, 1440));
      if (b.driverRegBonus !== undefined) c.driverRegBonus = n(b.driverRegBonus, 0, 100000);
      if (b.welcomeCode !== undefined) { const wc = String(b.welcomeCode).toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20); if (wc) c.welcomeCode = wc; }
      if (b.tiers !== undefined) c.tiers = String(b.tiers).replace(/[^0-9:,]/g, '').slice(0, 100);
      if (b.payHandle !== undefined) c.payHandle = String(b.payHandle).trim().slice(0, 60);
      if (b.payName !== undefined) c.payName = String(b.payName).trim().slice(0, 60);
      if (b.googleKey !== undefined) c.googleKey = String(b.googleKey).trim().slice(0, 100);
      if (b.tomtomKey !== undefined) c.tomtomKey = String(b.tomtomKey).trim().slice(0, 200);
      if (b.support !== undefined) c.support = String(b.support).replace(/\D/g, '').slice(0, 15);
      if (typeof b.promosEnabled === 'boolean') c.promosEnabled = b.promosEnabled;
      for (const [k, lo, hi] of [['delMul', 0.1, 5], ['travelKm', 0, 100], ['travelBase', 0, 10000], ['travelMin', 0, 100000], ['travelRound', 1, 3], ['fixedRound', 1, 3], ['triBase', 0, 100000], ['triKm', 0, 1000], ['vanBase', 0, 100000], ['vanKm', 0, 1000], ['qtrBase', 0, 100000], ['qtrKm', 0, 1000], ['jmbBase', 0, 100000], ['jmbKm', 0, 1000], ['workerFee', 0, 10000]]) if (b[k] !== undefined && b[k] !== '') c[k] = n(b[k], lo, hi);
      if (b.svcOn && typeof b.svcOn === 'object') { c.svcOn = { ...(c.svcOn || {}) }; for (const k of Object.keys(SVCN).concat('school')) if (typeof b.svcOn[k] === 'boolean') c.svcOn[k] = b.svcOn[k]; }
      for (const [k, lo, hi] of [['schoolShare', 0.2, 1.5], ['schoolWeekDisc', 0, 50], ['schoolMonthDisc', 0, 50]]) if (b[k] !== undefined && b[k] !== '') c[k] = n(b[k], lo, hi);
      if (b.turnUrl !== undefined) c.turnUrl = String(b.turnUrl).trim().slice(0, 200);
      if (b.turnUser !== undefined) c.turnUser = String(b.turnUser).trim().slice(0, 100);
      if (b.turnPass !== undefined) c.turnPass = String(b.turnPass).trim().slice(0, 100);
      if (b.addPlace) c.places.push({ n: String(b.addPlace.n).slice(0, 40), k: n(b.addPlace.k, 1, 500) });
      if (typeof b.delPlace === 'number' && c.places.length > 1) c.places.splice(b.delPlace, 1);
      await save();
      return { cfg: cfgPub() };
    }
    E('غير موجود', 404);
  }

  if (P === 'trips') {
    if (me.role !== 'passenger') E('للركاب فقط', 403);
    const svc = SVCN[b.svc] && b.svc !== 'fixed' ? b.svc : 'ride', now = Date.now(), far = svc === 'travel' || svc === 'freight';
    if (!svcOpen(svc)) E('الخدمة دي متوقفة مؤقتًا من الإدارة');
    let at = 0;
    if (far) {
      at = Math.round(+b.at) || 0;
      if (!at || at < now - 5 * 60000 || at > now + 60 * 864e5) E(svc === 'travel' ? 'حدد موعد التحرك' : 'حدد وقت الاستلام');
    }
    const sched = !!at && at - now > LEAD;
    if (!sched && active(me)) E('عندك رحلة شغالة');
    const pt = p => p && Math.abs(+p.lat) <= 90 && Math.abs(+p.lng) <= 180 ? { lat: +p.lat, lng: +p.lng } : E('موقع غير صحيح');
    const from = pt(b.from), dest = pt(b.to), km = km_(from, dest), lim = far ? 1500 : 500;
    if (km < .3 || km > lim) E('المسافة غير مناسبة');
    const ti = svc === 'delivery' ? 2 : (T[b.type] ? +b.type : E('نوع غير صحيح'));
    const ty = T[ti];
    const routeKm = Number(b.routeKm);
    const billableKm = Number.isFinite(routeKm) && routeKm >= 0.3 && routeKm <= lim ? +routeKm.toFixed(2) : km;
    const routeMinutes = Number(b.routeMinutes);
    const estimateMinutes = Number.isFinite(routeMinutes) && routeMinutes > 0 && routeMinutes < 3000 ? Math.round(routeMinutes) : Math.max(1, Math.round(billableKm * 2.5));
    const extra = {}, o = { ti };
    let tyName = ty.n;
    if (svc === 'delivery') {
      const k = b.pkg || {};
      const name = String(k.name || '').trim().slice(0, 40), phone = String(k.phone || '').replace(/\D/g, '').slice(0, 15), desc = String(k.desc || '').trim().slice(0, 200);
      const size = PKS[k.size] ? k.size : 's', weight = Math.round((+k.weight || 0) * 10) / 10;
      if (!name || !/^\d{8,15}$/.test(phone)) E('اكتب اسم المستلم ورقم تليفونه صح');
      if (!desc) E('اكتب وصف الطرد');
      if (!(weight > 0 && weight <= 20)) E('وزن الطرد لازم يكون من 0.1 لحد 20 كجم (سكوتر)');
      extra.pkg = { mode: k.mode === 'get' ? 'get' : 'send', name, phone, desc, size, weight };
      Object.assign(o, { size, weight });
      tyName = '🛵 توصيل طرد';
    } else if (svc === 'travel') {
      extra.round = !!b.round;
      const ra = Math.round(+b.retAt) || 0;
      if (extra.round && ra && ra > at) extra.retAt = ra;
      o.round = extra.round;
      tyName = '🧳 سفر · ' + ty.n + ' · ' + (extra.round ? 'ذهاب وعودة' : 'ذهاب فقط');
    } else if (svc === 'freight') {
      const f = b.frt || {}, veh = FV[f.veh] ? f.veh : E('اختار نوع العربية المناسبة للشحنة');
      const desc = String(f.desc || '').trim().slice(0, 300), workers = Math.min(10, Math.max(0, Math.round(+f.workers || 0))), kg = Math.round(+f.kg || 0);
      if (!desc) E('اكتب وصف الشحنة');
      if (kg > FV[veh].kg) E('وزن الشحنة أكبر من حمولة ' + FV[veh].n + ' (' + FV[veh].kg + ' كجم)، اختار عربية أكبر');
      let photo = '';
      if (f.photo) {
        const buf = Buffer.from(String(f.photo).replace(/^data:image\/\w+;base64,/, ''), 'base64');
        if (buf.length > 100 && buf.length < 4e6) photo = await blobPut('photo', me.id, 'image/jpeg', buf);
      }
      extra.frt = { veh, desc, workers, kg, photo };
      Object.assign(o, { veh, workers });
      tyName = FV[veh].i + ' ' + FV[veh].n;
    }
    const s = quote(c, svc, billableKm, estimateMinutes, o);
    const bp = promosOf(me).sort((x, y) => y.pct - x.pct)[0];
    db.trips.push({
      id: id(), pid: me.id, pname: me.name, pphone: me.phone,
      to: String(b.to.name || 'الوجهة على الخريطة').slice(0, 80),
      fromName: String(b.from.name || 'موقع الراكب').slice(0, 80),
      from, dest, km: billableKm, routeMinutes: estimateMinutes, type: tyName, svc, ti, at: at || 0, ...extra,
      fare: Math.min(Math.max(Math.round(+b.fare) || s, Math.ceil(s * .5)), Math.round(s * (1 + c.maxRaise / 100))),
      sug: s, pay: ['instapay', 'wallet'].includes(b.pay) ? b.pay : 'cash',
      promo: bp ? { id: bp.id, pct: bp.pct, type: bp.type } : null,
      status: sched ? 'scheduled' : 'open', offers: [], msgs: [], created: now
    });
    await save(); return { scheduled: sched };
  }

  if (P === 'sub') {
    if (me.role !== 'passenger') E('للركاب فقط', 403);
    if (!svcOpen('fixed')) E('الخدمة دي متوقفة مؤقتًا من الإدارة');
    const pt = p => p && Math.abs(+p.lat) <= 90 && Math.abs(+p.lng) <= 180 ? { lat: +p.lat, lng: +p.lng } : E('موقع غير صحيح');
    const from = pt(b.from), dest = pt(b.to), km = km_(from, dest);
    if (km < .3 || km > 500) E('المسافة غير مناسبة');
    const tm = /^([01]\d|2[0-3]):[0-5]\d$/;
    const dir = ['go', 'back', 'both'].includes(b.dir) ? b.dir : 'go';
    if (dir !== 'back' && !tm.test(String(b.time || ''))) E('حدد ميعاد التحرك اليومي');
    if (dir !== 'go' && !tm.test(String(b.ret || ''))) E('حدد ميعاد العودة اليومي');
    const days = [...new Set((Array.isArray(b.days) ? b.days : []).map(Number).filter(x => x >= 0 && x <= 6))];
    if (!days.length) E('اختار أيام تكرار الرحلة');
    const ti = [0, 1].includes(+b.type) ? +b.type : 0;
    let tz = String(b.tz || 'Africa/Cairo').slice(0, 60); try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { tz = 'Africa/Cairo'; }
    const routeKm = Number(b.routeKm), billableKm = Number.isFinite(routeKm) && routeKm >= 0.3 && routeKm <= 500 ? +routeKm.toFixed(2) : km;
    const rm = Number(b.routeMinutes), minutes = Number.isFinite(rm) && rm > 0 && rm < 1000 ? Math.round(rm) : Math.max(1, Math.round(billableKm * 2.5));
    const s = quote(c, 'fixed', billableKm, minutes, { ti, dir });
    const sb = {
      id: id(), pid: me.id, pname: me.name, pphone: me.phone, from, dest,
      fromName: String(b.from.name || 'موقع الراكب').slice(0, 80), to: String(b.to.name || 'الوجهة على الخريطة').slice(0, 80),
      km: billableKm, minutes, time: dir !== 'back' ? b.time : '', ret: dir !== 'go' ? b.ret : '', days, dir, ti,
      fare: Math.min(Math.max(Math.round(+b.fare) || s, Math.ceil(s * .5)), Math.round(s * (1 + c.maxRaise / 100))), sug: s,
      pay: ['instapay', 'wallet'].includes(b.pay) ? b.pay : 'cash', tz, active: true, created: Date.now(), made: {}
    };
    (db.subs = db.subs || []).push(sb);
    genSubs(Date.now());
    await save(); return { id: sb.id };
  }

  if (P === 'subcancel') {
    const sb = (db.subs || []).find(x => x.id === b.id && x.pid === me.id) || E('الاشتراك غير موجود');
    sb.active = false;
    for (const t of db.trips) if (t.sub === sb.id && ['scheduled', 'booked'].includes(t.status)) {
      if (t.status === 'booked') push(db.users.find(u => u.id === t.did), '❌ الراكب ' + t.pname + ' أوقف الرحلة الثابتة، وتم إلغاء الحجز إلى ' + t.to);
      refundWallet(t); t.status = 'cancelled'; t.cby = 'p';
    }
    await save(); return {};
  }

  if (P === 'open') {
    if (me.role !== 'driver' || !me.approved || me.blocked || !me.online || me.balance < c.minBalance || active(me)) return { list: [], total: 0 };
    const op = db.trips.filter(t => t.status === 'open' || t.status === 'scheduled'), R = c.radius || 20, near = op.filter(t => (!me.lat || km_(me, t.from) <= R) && canTake(me, t));
    return { list: near.map(t => ({ ...t, msgs: undefined, calls: undefined, pkg: t.pkg ? { ...t.pkg, phone: '' } : undefined, away: me.lat ? km_(me, t.from) : null, mine: ((t.offers || []).find(o => o.did === me.id) || {}).price || 0 })), total: op.length };
  }

  if (P === 'online') {
    if (me.role !== 'driver') E('للسواقين فقط', 403);
    if (b.on && (!me.approved || me.blocked || me.balance < c.minBalance)) E('مش مسموح لك تشتغل دلوقتي');
    me.online = !!b.on; await save(); return {};
  }

  if (P === 'offer') {
    if (me.role !== 'driver' || !me.approved || me.blocked || !me.online || me.balance < c.minBalance) E('مش مسموح لك بتقديم عروض', 403);
    const t = db.trips.find(x => x.id === b.tid && ['open', 'scheduled'].includes(x.status)) || E('الطلب مش متاح');
    if (t.status === 'open' && active(me)) E('عندك رحلة شغالة');
    if (!canTake(me, t)) E('نوع الرحلة دي مش مناسب لمركبتك أو مقفول من إعداداتك');
    if (t.pay === 'instapay' && !me.wallet) E('الراكب اختار إنستا باي، سجّل رقم المحفظة في بياناتك الأول');
    t.offers = t.offers || [];
    const g0 = t.sug || t.fare, cap = Math.round(g0 * (1 + c.maxRaise / 100)), pr0 = Math.round(+b.price) || 0;
    if (pr0 < Math.ceil(g0 * .5) || pr0 > cap) E('السعر لازم يكون بين ' + Math.ceil(g0 * .5) + ' و ' + cap + ' ج.م');
    const o = t.offers.find(x => x.did === me.id), r = {
      did: me.id, name: me.name, car: me.car, plate: me.plate,
      rating: me.rc ? +(me.rs / me.rc).toFixed(1) : 5,
      price: Math.max(10, Math.round(+b.price) || 0),
      eta: o ? o.eta : 2 + Math.floor(Math.random() * 7)
    };
    if (o) Object.assign(o, r); else t.offers.push(r);
    await save(); return {};
  }

  if (P === 'loc') { if (+b.lat && +b.lng) { me.lat = +b.lat; me.lng = +b.lng; me.hd = +b.hd || 0; me.lt = Date.now(); } return {}; }

  if (P === 'nearby') {
    const o = { lat: +b.lat, lng: +b.lng }; if (!o.lat || !o.lng) return [];
    const want = b.svc ? { svc: String(b.svc), ti: Number.isInteger(+b.ti) ? +b.ti : 0, frt: { veh: String(b.veh || '') } } : null;
    return db.users.filter(u => !u.archived && u.role === 'driver' && u.online && u.approved && !u.blocked && u.lat && Date.now() - (u.lt || 0) < 60000 && !active(u) && km_(u, o) <= (c.radius || 20) && (!want || want.svc === 'fixed' || canTake(u, want)))
      .slice(0, 15).map(u => ({ lat: u.lat, lng: u.lng, hd: u.hd || 0, d: km_(u, o) }));
  }

  if (P === 'ticket') {
    note('support', 'طلب دعم بشري من ' + me.name + ' (' + (me.role === 'driver' ? 'سواق' : 'راكب') + ') - ' + me.phone, String(b.text || '').slice(0, 3000));
    await save(); return {};
  }

  if (P === 'pay') {
    if (me.role !== 'driver') E('للسواقين فقط', 403);
    const amt = Math.round(+b.amount * 100) / 100; if (!(amt > 0 && amt <= 100000)) E('المبلغ غير صحيح');
    if (db.pays.some(x => x.did === me.id && x.status === 'pending')) E('عندك طلب سداد تحت المراجعة بالفعل');
    const p = { id: id(), did: me.id, dname: me.name, dphone: me.phone, car: me.car, plate: me.plate, amount: amt, ref: String(b.ref || '').slice(0, 60), status: 'pending', ts: Date.now() };
    db.pays.push(p);
    note('debt', 'سداد مديونية: ' + me.name + ' - ' + me.phone + ' - ' + me.car + ' ' + me.plate + ' - ' + amt + ' ج.م - مرجع: ' + (p.ref || '-'));
    await save(); return {};
  }

  if (P === 'wtopup') {
    if (me.role !== 'passenger') E('للركاب فقط', 403);
    const amt = Math.round(+b.amount * 100) / 100; if (!(amt >= 10 && amt <= 50000)) E('المبلغ لازم يكون من 10 لحد 50000 ج.م');
    const ref = String(b.ref || '').trim().slice(0, 60); if (ref.length < 3) E('اكتب رقم العملية أو اسم/رقم المحوَّل منه');
    if (db.pays.some(x => x.kind === 'wallet' && x.uid === me.id && x.status === 'pending')) E('عندك طلب شحن تحت المراجعة بالفعل');
    const p = { id: id(), kind: 'wallet', uid: me.id, dname: me.name, dphone: me.phone, amount: amt, ref, method: b.method === 'cashwallet' ? 'cashwallet' : 'instapay', status: 'pending', ts: Date.now() };
    db.pays.push(p);
    note('wallet', 'طلب شحن محفظة راكب: ' + me.name + ' - ' + me.phone + ' - ' + amt + ' ج.م - ' + (p.method === 'instapay' ? 'إنستا باي' : 'محفظة كاش') + ' - مرجع: ' + ref);
    await save(); return {};
  }

  const ptOk = p => p && Math.abs(+p.lat) <= 90 && Math.abs(+p.lng) <= 180 && (+p.lat || +p.lng) ? { lat: +p.lat, lng: +p.lng, name: String(p.name || '').slice(0, 80) } : E('موقع غير صحيح');
  const tmOk = (v, need) => { v = String(v || ''); if (!v && !need) return ''; if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) E('اكتب المواعيد صح'); return v; };
  const daysOk = a => { const d = [...new Set((Array.isArray(a) ? a : []).map(Number).filter(x => x >= 0 && x <= 6))]; if (!d.length) E('اختار أيام الدراسة'); return d; };
  const tzOk = z => { z = String(z || 'Africa/Cairo').slice(0, 60); try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return z; } catch { return 'Africa/Cairo'; } };
  const mins = v => v ? (+v.slice(0, 2)) * 60 + (+v.slice(3)) : null;

  if (P === 'line') {
    if (me.role !== 'driver' || !me.approved || me.blocked) E('للسواقين المعتمدين فقط', 403);
    if (!svcOpen('school')) E('الخدمة دي متوقفة مؤقتًا من الإدارة');
    if (dVeh(me) !== 'car' || !me.schoolOk) E('لازم الإدارة تعتمدك لخطوط المدارس الأول');
    const dir = ['go', 'back', 'both'].includes(b.dir) ? b.dir : 'both';
    const ln = {
      id: id(), did: me.id, dname: me.name, dphone: me.phone, car: me.car, plate: me.plate,
      school: ptOk(b.school), area: ptOk(b.area), radius: Math.min(10, Math.max(1, +b.radius || 3)),
      goTime: tmOk(b.goTime, dir !== 'back'), retTime: tmOk(b.retTime, dir !== 'go'), dir, days: daysOk(b.days),
      seats: Math.min(7, Math.max(1, Math.round(+b.seats || 4))), tz: tzOk(b.tz), active: true, created: Date.now(), members: [], bills: [], runs: {}, abs: {}
    };
    if (!ln.school.name) E('اختار المدرسة');
    (db.lines = db.lines || []).push(ln);
    for (const r of db.sreqs || []) if (r.status === 'open' && km_(r.school, ln.school) <= 0.7 && km_(r.home, ln.area) <= ln.radius + 1)
      push(db.users.find(u => u.id === r.pid), '🎒 فيه خط مدرسة جديد لـ ' + ln.school.name + ' قريب منك مع السواق ' + me.name + '. ادخل على "مدارس" وانضم');
    note('school', 'خط مدرسة جديد: ' + me.name + ' - ' + ln.school.name);
    await save(); return { id: ln.id };
  }

  const LN = () => (db.lines || []).find(x => x.id === b.lid) || E('الخط غير موجود');

  if (P === 'linestop') {
    const ln = LN(); if (ln.did !== me.id) E('مينفعش', 403);
    ln.active = false;
    for (const m of ln.members || []) if (m.active) push(db.users.find(u => u.id === m.pid), '⚠️ السواق ' + ln.dname + ' قفل خط المدرسة إلى ' + ln.school.name + '. دوّر على خط تاني من "مدارس"', 'urgent');
    await save(); return {};
  }

  if (P === 'lines/find') {
    if (me.role !== 'passenger') E('للركاب فقط', 403);
    const home = ptOk(b.home), school = ptOk(b.school), days = (Array.isArray(b.days) ? b.days : []).map(Number);
    const dir = ['go', 'back', 'both'].includes(b.dir) ? b.dir : 'both', g = mins(b.goTime), r2 = mins(b.retTime);
    return (db.lines || []).filter(ln => ln.active && (ln.members || []).filter(m => m.active).length < ln.seats
      && km_(ln.school, school) <= 0.7 && km_(ln.area, home) <= ln.radius
      && (ln.dir === 'both' || ln.dir === dir)
      && (!days.length || days.some(d => ln.days.includes(d)))
      && (g == null || dir === 'back' || ln.dir === 'back' || Math.abs(mins(ln.goTime) - g) <= 45)
      && (r2 == null || dir === 'go' || ln.dir === 'go' || Math.abs(mins(ln.retTime) - r2) <= 45)
      && lineDriver(ln) && !lineDriver(ln).blocked)
      .slice(0, 10).map(ln => {
        const price = memberPrice(c, ln, home), lg = legsOf(dir === 'both' ? ln.dir : dir), now = Date.now(), st = dayStart(now, ln.tz);
        const est = p => Math.round(lineDays(ln, st, st + PLAN[p]) * lg * price * (1 - planDisc(c, p) / 100));
        return { ...lineView(ln, me), members: [], bills: [], price, legs: lg, est: { day: Math.round(lg * price), week: est('week'), month: est('month') } };
      });
  }

  if (P === 'linejoin') {
    if (me.role !== 'passenger') E('للركاب فقط', 403);
    if (!svcOpen('school')) E('الخدمة دي متوقفة مؤقتًا من الإدارة');
    const ln = LN(); if (!ln.active) E('الخط ده متوقف');
    if ((ln.members || []).filter(m => m.active).length >= ln.seats) E('الخط اكتمل، اختار خط تاني');
    const student = String(b.student || '').trim().slice(0, 40); if (!student) E('اكتب اسم الطالب');
    const home = ptOk(b.home); if (km_(ln.area, home) > ln.radius) E('البيت بره منطقة الخط');
    let dir = ['go', 'back', 'both'].includes(b.dir) ? b.dir : 'both'; if (ln.dir !== 'both') dir = ln.dir;
    const m = {
      id: id(), pid: me.id, pname: me.name, pphone: me.phone, student, grade: String(b.grade || '').slice(0, 30), home, dir,
      plan: PLAN[b.plan] ? b.plan : 'month', pay: ['cash', 'instapay', 'wallet'].includes(b.pay) ? b.pay : 'cash',
      price: memberPrice(c, ln, home), joined: Date.now(), active: true
    };
    // الفوترة تبدأ النهارده لو ميعاد الذهاب لسه ما جاش، وإلا من بكرة
    const st = dayStart(Date.now(), ln.tz), late = ln.goTime && (Date.now() - st) / 60000 > mins(ln.goTime);
    m.paidUntil = late ? st + 864e5 : st;
    (ln.members = ln.members || []).push(m);
    for (const r of db.sreqs || []) if (r.pid === me.id && r.status === 'open' && km_(r.school, ln.school) <= 0.7) r.status = 'done';
    push(lineDriver(ln), '🎒 ' + me.name + ' ضم الطالب ' + student + ' لخط ' + ln.school.name + ' (' + ({ day: 'يومي', week: 'أسبوعي', month: 'شهري' })[m.plan] + ')', 'urgent');
    schoolTick(Date.now());
    await save(); return { mid: m.id };
  }

  if (P === 'lineleave') {
    const ln = LN(), m = (ln.members || []).find(x => x.id === b.mid && x.active) || E('الاشتراك غير موجود');
    if (m.pid !== me.id && ln.did !== me.id) E('مينفعش', 403);
    m.active = false; m.left = Date.now();
    // استرجاع الأيام اللي ما اتنفذتش من آخر فاتورة اتدفعت بالمحفظة
    const now = Date.now(), pb = (ln.bills || []).filter(x => x.mid === m.id && x.status === 'paid' && x.method === 'wallet' && x.to > now).pop();
    if (pb) {
      const left = lineDays(ln, Math.max(dayStart(now, ln.tz) + 864e5, pb.from), pb.to), ref = pb.days ? Math.round(pb.amount * Math.min(left, pb.days) / pb.days) : 0;
      if (ref > 0) {
        const pu = db.users.find(u => u.id === m.pid), d = lineDriver(ln), cm = +(ref * db.cfg.commission / 100).toFixed(2);
        if (pu) pu.walletBalance = +((Number(pu.walletBalance) || 0) + ref).toFixed(2);
        if (d) d.balance = +((Number(d.balance) || 0) - ref + cm).toFixed(2);
        pb.refund = ref; push(pu, '💳 رجعنالك ' + ref + ' ج.م في المحفظة عن الأيام اللي ما اتنفذتش');
      }
    }
    for (const x of ln.bills || []) if (x.mid === m.id && x.status === 'due') x.status = 'void';
    push(me.id === ln.did ? db.users.find(u => u.id === m.pid) : lineDriver(ln), '🎒 تم إلغاء اشتراك الطالب ' + m.student + ' في خط ' + ln.school.name);
    await save(); return {};
  }

  if (P === 'labs') {
    const ln = LN(), m = (ln.members || []).find(x => x.id === b.mid && x.active && x.pid === me.id) || E('مينفعش');
    const day = /^\d{4}-\d{2}-\d{2}$/.test(b.day) ? b.day : zDay(Date.now(), ln.tz).key;
    ln.abs = ln.abs || {}; const a = ln.abs[day] = ln.abs[day] || [];
    const on = !a.includes(m.id); ln.abs[day] = on ? [...a, m.id] : a.filter(x => x !== m.id);
    push(lineDriver(ln), on ? '🙋 ' + m.student + ' غايب يوم ' + day + ' (خط ' + ln.school.name + ')' : '✅ ' + m.student + ' هيحضر يوم ' + day + ' (خط ' + ln.school.name + ')', 'urgent');
    for (const k of Object.keys(ln.abs)) if (k < zDay(Date.now() - 10 * 864e5, ln.tz).key) delete ln.abs[k];
    await save(); return {};
  }

  if (P === 'lrun') {
    const ln = LN(); if (ln.did !== me.id) E('مينفعش', 403);
    const m = (ln.members || []).find(x => x.id === b.mid && x.active) || E('الطالب غير موجود');
    const leg = b.leg === 'back' ? 'back' : 'go', key = zDay(Date.now(), ln.tz).key + ':' + leg;
    ln.runs = ln.runs || {}; const r = ln.runs[key] = ln.runs[key] || { p: [], d: [] };
    const pu = db.users.find(u => u.id === m.pid);
    if (b.act === 'pick' && !r.p.includes(m.id)) { r.p.push(m.id); push(pu, '🚗 ' + m.student + ' ركب مع السواق ' + ln.dname + (leg === 'go' ? ' في الطريق للمدرسة' : ' في الطريق للبيت'), 'urgent'); }
    if (b.act === 'drop' && !r.d.includes(m.id)) { r.d.push(m.id); push(pu, leg === 'go' ? '🏫 ' + m.student + ' وصل المدرسة بالسلامة' : '🏠 ' + m.student + ' وصل البيت بالسلامة', 'urgent'); }
    for (const k of Object.keys(ln.runs)) if (k.slice(0, 10) < zDay(Date.now() - 10 * 864e5, ln.tz).key) delete ln.runs[k];
    await save(); return {};
  }

  if (P === 'lbillpaid') {
    const ln = LN(); if (ln.did !== me.id) E('مينفعش', 403);
    const bl = (ln.bills || []).find(x => x.id === b.bid && x.status === 'due') || E('الفاتورة غير موجودة');
    bl.status = 'paid'; bl.paidAt = Date.now(); bl.comm = +(bl.amount * c.commission / 100).toFixed(2);
    me.balance = +((Number(me.balance) || 0) - bl.comm).toFixed(2);
    push(db.users.find(u => u.id === bl.pid), '✅ السواق أكد استلام ' + bl.amount + ' ج.م اشتراك المدرسة لـ ' + bl.student);
    await save(); return {};
  }

  if (P === 'sreq') {
    if (me.role !== 'passenger') E('للركاب فقط', 403);
    if (!svcOpen('school')) E('الخدمة دي متوقفة مؤقتًا من الإدارة');
    const r = { id: id(), pid: me.id, pname: me.name, pphone: me.phone, student: String(b.student || '').trim().slice(0, 40) || E('اكتب اسم الطالب'),
      home: ptOk(b.home), school: ptOk(b.school), dir: ['go', 'back', 'both'].includes(b.dir) ? b.dir : 'both', days: daysOk(b.days),
      goTime: tmOk(b.goTime), retTime: tmOk(b.retTime), status: 'open', ts: Date.now() };
    if (!r.school.name) E('اختار المدرسة');
    (db.sreqs = db.sreqs || []).push(r); if (db.sreqs.length > 500) db.sreqs.shift();
    note('school', 'طلب خط مدرسة بدون خط متاح: ' + me.name + ' - ' + r.student + ' - ' + r.school.name);
    await save(); return {};
  }

  if (P === 'sreqcancel') { const r = (db.sreqs || []).find(x => x.id === b.id && x.pid === me.id) || E('الطلب غير موجود'); r.status = 'cancelled'; await save(); return {}; }

  if (P === 'svcpref') {
    if (me.role !== 'driver') E('للسواقين فقط', 403);
    const ok = SVC_OF(dVeh(me)), list = (Array.isArray(b.svcs) ? b.svcs : []).filter(x => ok.includes(x));
    if (!list.length) E('لازم تفضّل نوع رحلة واحد على الأقل مفتوح');
    me.svcs = [...new Set(list)]; await save(); return {};
  }

  if (P === 'profile') { if (me.role !== 'driver') E('للسواقين فقط', 403); me.wallet = String(b.wallet || '').slice(0, 60); await save(); return {}; }

  if (P === 'docs') {
    if (me.role !== 'driver') E('للسواقين فقط', 403);
    const buf = Buffer.from(String(b.pdf || ''), 'base64');
    if (buf.length < 100 || buf.length > 12e6 || buf.slice(0, 4).toString() !== '%PDF') E('ملف غير صالح');
    fs.mkdirSync(UP, { recursive: true }); fs.writeFileSync(path.join(UP, me.id + '.pdf'), buf);
    me.docs = Date.now(); me.docsOk = false; me.docsRej = false;
    note('driver', 'مستندات جديدة من السواق: ' + me.name + ' - ' + me.phone);
    await save(); return {};
  }

  if (P === 'wallet/transfer') {
    const t = db.trips.find(x => x.id === b.tid);
    if (me.role !== 'driver' || !t || t.did !== me.id || t.status !== 'completed') E('التحويل متاح للسائق صاحب الرحلة المكتملة فقط');
    const amount = Math.round(Number(b.amount) * 100) / 100;
    if (!(amount > 0 && amount <= 100000)) E('اكتب مبلغ صحيح');
    const pu = user(t.pid);
    me.balance = +((Number(me.balance) || 0) - amount).toFixed(2);
    pu.walletBalance = +((Number(pu.walletBalance) || 0) + amount).toFixed(2);
    t.walletTransferDone = +((Number(t.walletTransferDone) || 0) + amount).toFixed(2);
    t.walletTransferAt = Date.now();
    push(pu, '💳 السائق أضاف ' + amount + ' ج.م إلى محفظتك. رصيدك الحالي ' + pu.walletBalance + ' ج.م');
    note('wallet', 'تحويل من سائق لمحفظة راكب: ' + me.name + ' إلى ' + pu.name + ' - ' + amount + ' ج.م');
    await save();
    return { walletBalance: pu.walletBalance, driverBalance: me.balance };
  }

  if (P === 'history') {
    return db.trips.filter(x => x.did && (x.pid === me.id || x.did === me.id) && ['completed', 'cancelled'].includes(x.status)).slice(-50).reverse()
      .map(x => ({
        id: x.id, to: x.to, km: x.km, price: x.price || x.fare, disc: x.disc || 0, net: x.net,
        lost: x.lost || null, msgs: x.lost ? x.msgs : undefined, dphone: x.dphone, pphone: x.pphone,
        comm: x.comm, status: x.status, type: x.type, dname: x.dname, pname: x.pname, created: x.created,
        cby: x.cby, walletTransferDone: x.walletTransferDone || 0, walletPaid: x.walletPaid || 0,
        cashRemainder: x.cashRemainder || 0, pay: x.pay
      }));
  }

  const t = db.trips.find(x => x.id === b.tid);
  if (P === 'inboxread') { (me.inbox || []).forEach(m => { m.read = true; }); await save(); return {}; }

  if (P === 'calllog') {
    if (!t || (t.pid !== me.id && t.did !== me.id)) E('مينفعش');
    (t.calls = t.calls || []).push({ f: t.pid === me.id ? 'p' : 'd', ts: Date.now() });
    if (t.calls.length > 50) t.calls.shift();
    await save(); return {};
  }

  if (P === 'call/start') {
    if (!callOk(t) || (t.pid !== me.id && t.did !== me.id)) E('المكالمة متاحة بعد قبول السواق للرحلة فقط');
    if ([...calls.values()].some(k => k.tid === t.id && ['ringing', 'active'].includes(k.status) && Date.now() - k.ts < 3 * 36e5)) E('فيه مكالمة شغالة على الرحلة دي');
    const sdp = String(b.sdp || ''); if (sdp.length < 20 || sdp.length > 30000) E('بيانات المكالمة غير صحيحة');
    const isP = t.pid === me.id, k = { id: id() + id(), tid: t.id, caller: me.id, callee: isP ? t.did : t.pid, f: isP ? 'p' : 'd', cname: me.name, offer: sdp, status: 'ringing', ts: Date.now() };
    calls.set(k.id, k);
    (t.calls = t.calls || []).push({ id: k.id, f: k.f, ts: k.ts, kind: 'voip', status: 'ringing', dur: 0 });
    if (t.calls.length > 50) t.calls.shift();
    await save(); return { cid: k.id };
  }
  if (P === 'call/state' || P === 'call/answer' || P === 'call/end') {
    const k = calls.get(String(b.cid || ''));
    if (!k) return { status: 'ended' };
    if (k.caller !== me.id && k.callee !== me.id) E('مينفعش', 403);
    if (k.status === 'ringing' && Date.now() - k.ts > 45000) endCall(k, 'missed');
    if (P === 'call/answer') {
      if (k.callee !== me.id || k.status !== 'ringing') E('المكالمة انتهت');
      const sdp = String(b.sdp || ''); if (sdp.length < 20 || sdp.length > 30000) E('بيانات المكالمة غير صحيحة');
      k.answer = sdp; k.status = 'active'; k.acc = Date.now();
      const l = callLog(k); if (l) l.status = 'active';
      await save();
    }
    if (P === 'call/end') endCall(k, k.status === 'ringing' ? (me.id === k.callee ? 'declined' : 'missed') : 'ended');
    return { status: k.status, answer: me.id === k.caller ? k.answer : undefined, dur: k.acc ? Math.round(((k.end || Date.now()) - k.acc) / 1000) : 0 };
  }
  if (P === 'call/rec') {
    if (!t || (t.pid !== me.id && t.did !== me.id)) E('مينفعش');
    const l = (t.calls || []).find(x => x.id === b.cid) || E('المكالمة غير موجودة');
    const buf = Buffer.from(String(b.data || ''), 'base64');
    if (buf.length < 500 || buf.length > 12e6) E('ملف التسجيل غير صالح');
    if (l.rec && (l.recSize || 0) >= buf.length) return {};
    const mime = /^audio\/[\w.+-]+(;.*)?$/.test(String(b.mime || '')) ? String(b.mime).split(';')[0] : 'audio/webm';
    l.rec = await blobPut('rec', l.id, mime, buf); l.recSize = buf.length; l.recBy = t.pid === me.id ? 'p' : 'd';
    await save(); return {};
  }

  if (P === 'lost') {
    if (!t || t.pid !== me.id || t.status !== 'completed' || !t.did) E('مينفعش');
    if (t.lost && t.lost.status === 'open') E('البلاغ مفتوح بالفعل');
    if (Date.now() - (t.done || 0) > 14 * 864e5) E('عدّى وقت طويل على الرحلة، تواصل مع الدعم الفني');
    t.lost = { ts: Date.now(), status: 'open', escalated: false };
    (t.msgs = t.msgs || []).push({ f: 'p', t: '🚨 رسالة هامة: أنا ' + me.name + ' فقدت شيئًا في رحلتك. برجاء الرد والتواصل بأسرع وقت.', ts: Date.now(), urgent: 1 });
    push(user(t.did), '🚨 رسالة هامة: الراكب ' + me.name + ' بيقول إنه فقد شيئًا في رحلتك. ردّ عليه حالًا.', 'urgent');
    note('lost', 'بلاغ فقدان أغراض: ' + me.name + ' - رحلة إلى ' + t.to + ' مع السواق ' + t.dname);
    await save(); return {};
  }

  if (P === 'lostclose') { if (!t || (t.pid !== me.id && t.did !== me.id) || !t.lost) E('مينفعش'); t.lost.status = 'closed'; await save(); return {}; }

  if (P === 'take') {
    if (me.role !== 'driver' || !me.approved || me.blocked || !me.online || me.balance < c.minBalance) E('مش مسموح لك بقبول طلبات', 403);
    if (!t || !['open', 'scheduled'].includes(t.status)) E('الطلب اتاخد أو اتلغى');
    if (t.status === 'open' && active(me)) E('عندك رحلة شغالة');
    if (t.status === 'scheduled' && overlap(me, t)) E('عندك حجز تاني في نفس الميعاد تقريبًا');
    if (!canTake(me, t)) E('نوع الرحلة دي مش مناسب لمركبتك أو مقفول من إعداداتك');
    if (t.pay === 'instapay' && !me.wallet) E('الراكب اختار إنستا باي، سجّل رقم المحفظة في بياناتك الأول');
    if (t.pay === 'wallet') {
      const pu = user(t.pid), gross = t.fare || t.sug;
      const promoActive = t.promo && isOpen(t.promo.type || 'admin');
      const promoPct = promoActive ? t.promo.pct : 0;
      const disc = promoActive ? Math.min(c.discMax, Math.round(gross * promoPct / 100)) : 0;
      const due = Math.max(0, gross - disc);
      const wb = Math.max(0, Number(pu.walletBalance) || 0);
      const wPaid = +Math.min(wb, due).toFixed(2);
      const cashRem = +(due - wPaid).toFixed(2);
      pu.walletBalance = +(wb - wPaid).toFixed(2);
      t.walletPaid = wPaid;
      t.cashRemainder = cashRem;
    }
    const bk = t.status === 'scheduled';
    Object.assign(t, { did: me.id, dname: me.name, dphone: me.phone, dwallet: me.wallet || '', car: me.car, plate: me.plate, price: t.fare, status: bk ? 'booked' : 'accepted', acc: Date.now() });
    if (bk) push(db.users.find(u => u.id === t.pid), '✅ السواق ' + me.name + ' أكد حجز رحلتك إلى ' + t.to);
    await save(); return {};
  }

  if (P === 'reprice') {
    if (!t || t.pid !== me.id || t.status !== 'open') E('مينفعش');
    const g = t.sug || t.fare;
    t.fare = Math.min(Math.max(Math.round(+b.fare) || t.fare, Math.ceil(g * .5)), Math.round(g * (1 + c.maxRaise / 100)));
    await save(); return {};
  }

  if (P === 'msg') {
    if (!t || (t.pid !== me.id && t.did !== me.id) || !(ACT.includes(t.status) || t.status === 'booked' || (t.lost && t.lost.status === 'open'))) E('مينفعش');
    const txt = String(b.txt || '').trim().slice(0, 300); if (!txt) E('الرسالة فاضية');
    (t.msgs = t.msgs || []).push({ f: t.pid === me.id ? 'p' : 'd', t: txt, ts: Date.now() });
    if (t.lost && t.lost.status === 'open') push(user(t.pid === me.id ? t.did : t.pid), '💬 رد جديد بخصوص بلاغ فقدان الأغراض');
    await save(); return {};
  }

  if (P === 'accept') {
    if (!t || t.pid !== me.id || !['open', 'scheduled'].includes(t.status)) E('الطلب مش متاح');
    const o = t.offers.find(x => x.did === b.did) || E('العرض مش موجود'), d = user(o.did);
    const bk = t.status === 'scheduled';
    if (!bk && active(d)) E('السواق بقى مشغول، اختار عرض تاني');
    if (bk && overlap(d, t)) E('السواق عنده حجز تاني في نفس الميعاد، اختار عرض تاني');
    if (t.pay === 'wallet') {
      const pu = user(t.pid), gross = o.price;
      const promoActive = t.promo && isOpen(t.promo.type || 'admin');
      const promoPct = promoActive ? t.promo.pct : 0;
      const disc = promoActive ? Math.min(c.discMax, Math.round(gross * promoPct / 100)) : 0;
      const due = Math.max(0, gross - disc);
      const wb = Math.max(0, Number(pu.walletBalance) || 0);
      const wPaid = +Math.min(wb, due).toFixed(2);
      const cashRem = +(due - wPaid).toFixed(2);
      pu.walletBalance = +(wb - wPaid).toFixed(2);
      t.walletPaid = wPaid;
      t.cashRemainder = cashRem;
    }
    Object.assign(t, { did: d.id, dname: d.name, dphone: d.phone, dwallet: d.wallet || '', car: d.car, plate: d.plate, price: o.price, status: bk ? 'booked' : 'accepted' });
    if (bk) push(d, '✅ الراكب ' + me.name + ' قبل عرضك وحجز رحلة إلى ' + t.to, 'urgent');
    await save(); return {};
  }

  if (P === 'status') {
    const nx = { accepted: 'arrived', arrived: 'started', started: 'completed' };
    if (!t || t.did !== me.id || nx[t.status] !== b.status) E('حالة غير صحيحة');
    t.status = b.status;
    if (b.status === 'started' && t.svc === 'delivery') t.inspected = Date.now();
    if (b.status === 'completed') completeTrip(t, me);
    await save(); return {};
  }

  if (P === 'cancel') {
    if (!t || (t.pid !== me.id && t.did !== me.id) || !['open', 'accepted', 'arrived', 'scheduled', 'booked'].includes(t.status)) E('مينفعش الإلغاء');
    refundWallet(t);
    if (t.status === 'booked' && t.did === me.id) {
      // السواق اعتذر عن حجز مستقبلي: الطلب يرجع يستقبل عروض تاني
      Object.assign(t, { did: undefined, dname: undefined, dphone: undefined, dwallet: undefined, car: undefined, plate: undefined, price: undefined, status: 'scheduled', offers: (t.offers || []).filter(o => o.did !== me.id) });
      push(db.users.find(u => u.id === t.pid), '⚠️ السواق ' + me.name + ' اعتذر عن حجز رحلتك إلى ' + t.to + '، وطلبك رجع يستقبل عروض من سواقين تانيين');
      await save(); return {};
    }
    if (t.status === 'booked') push(db.users.find(u => u.id === t.did), '❌ الراكب ' + t.pname + ' ألغى الحجز إلى ' + t.to);
    t.status = 'cancelled'; t.cby = t.pid === me.id ? 'p' : 'd';
    await save(); return {};
  }

  if (P === 'rate') {
    if (!t || t.pid !== me.id || t.status !== 'completed' || t.rated) E('مينفعش');
    const d = user(t.did), st = Math.min(5, Math.max(1, Math.round(+b.stars) || 5)), tags = (Array.isArray(b.tags) ? b.tags : []).map(x => String(x).slice(0, 30)).slice(0, 6);
    d.rs += st; d.rc++; t.rated = true; t.stars = st; t.tags = tags; d.tagc = d.tagc || {};
    tags.forEach(x => { d.tagc[x] = (d.tagc[x] || 0) + 1; });
    await save(); return {};
  }

  E('غير موجود', 404);
}

initDb().then(() => {
  pollTelegram();
  setInterval(tick, 30000); tick();
  http.createServer(async (q, r) => {
    const p = new URL(q.url, 'http://x').pathname;
    r.setHeader('Access-Control-Allow-Origin', '*');
    r.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    r.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (q.method === 'OPTIONS') { r.writeHead(204); return r.end(); }
    if (!p.startsWith('/api/')) {
      r.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' });
      return r.end(fs.readFileSync(path.join(__dirname, 'app.html')));
    }
    let b = {};
    if (q.method === 'POST') {
      let s = '';
      for await (const x of q) { s += x; if (s.length > 14e6) { r.writeHead(413); return r.end(); } }
      try { b = JSON.parse(s || '{}'); } catch {}
    }
    const uid = db.tokens[(q.headers.authorization || '').slice(7)];
    const me = uid === 'admin' ? { id: 'admin', role: 'admin', name: 'الإدارة' } : db.users.find(u => u.id === uid);
    if (me && me.role !== 'admin') me.seen = Date.now();
    if (p.startsWith('/api/admin/doc/')) {
      const f = path.join(UP, p.split('/').pop().replace(/[^a-f0-9]/g, '') + '.pdf');
      if (!me || me.role !== 'admin' || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
      r.writeHead(200, { 'Content-Type': 'application/pdf' });
      return r.end(fs.readFileSync(f));
    }
    if (p === '/api/tts') {
      if (!me) { r.writeHead(401); return r.end(); }
      try {
        const a = await ttsAudio(b.text, b.lang);
        if (!a || a.length < 200) { r.writeHead(204); return r.end(); }
        r.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, max-age=86400' });
        return r.end(a);
      } catch (e) { console.warn('TTS failed:', e.message); r.writeHead(502, { 'Content-Type': 'application/json' }); return r.end('{"error":"tts"}'); }
    }
    if (p.startsWith('/api/blob/')) {
      const bid = p.split('/').pop().replace(/[^a-f0-9]/g, '');
      if (!me) { r.writeHead(401); return r.end(); }
      try {
        const row = (await pool.query('select kind,owner,mime,data from blobs where id=$1', [bid])).rows[0];
        const ok = row && (me.role === 'admin' || (row.kind === 'photo' && (me.role === 'driver' || row.owner === me.id)));
        if (!ok) { r.writeHead(404); return r.end(); }
        r.writeHead(200, { 'Content-Type': row.mime || 'application/octet-stream', 'Cache-Control': 'private, max-age=3600' });
        return r.end(row.data);
      } catch (e) { r.writeHead(500); return r.end(); }
    }
    const send = (o, c = 200) => { r.writeHead(c, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(o)); };
    try { send(await route(p.slice(5), b, me)); } catch (e) { send({ error: e.message }, e.code || 400); }
  }).listen(PORT, '0.0.0.0', () => {
    console.log('\nوصلني - Wassalni شغال ✔\n  على الكمبيوتر:  http://localhost:' + PORT);
    for (const l of Object.values(os.networkInterfaces()).flat()) if (l.family === 'IPv4' && !l.internal) console.log('  على الموبايل (نفس الواي فاي):  http://' + l.address + ':' + PORT);
    console.log('  بوت التليجرام: https://t.me/' + TG_BOT_USERNAME);
    console.log('  دخول الإدارة: رقم الموبايل admin و PIN: ' + db.cfg.adminPin + '  (غيّره من لوحة الإدارة)\n');
  });
}).catch(e => { console.error('تعذر الاتصال بـ PostgreSQL:', e.message); process.exit(1); });
