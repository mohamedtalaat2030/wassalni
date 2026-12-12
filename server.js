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
  const r = await pool.query('select kind,id,data from docs');
  if (!r.rows.length) {
    try { Object.assign(db, JSON.parse(fs.readFileSync(F, 'utf8'))); console.log('تم نقل data.json إلى PostgreSQL'); } catch {}
    await save();
    return;
  }
  db.users = []; db.trips = []; db.pays = []; db.notes = []; db.tokens = {}; db.tgChats = {};
  for (const { kind, id: i, data } of r.rows) {
    snap.set(kind + i, JSON.stringify(data));
    if (kind === 'cfg') Object.assign(db.cfg, data);
    else if (kind === 'tg' && i === 'chats') db.tgChats = data || {};
    else if (kind === 'user') db.users.push(data);
    else if (kind === 'trip') db.trips.push(data);
    else if (kind === 'pay') db.pays.push(data);
    else if (kind === 'note') db.notes.push(data);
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
  rating: u.rc ? +(u.rs / u.rc).toFixed(1) : 5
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
    places: c.places, types: T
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

async function route(P, b, me) {
  // البحث عن الأماكن: TomTom أولاً، ثم OpenStreetMap تلقائيًا
  if (P === 'places/search') {
    const q = String(b.q || '').trim().slice(0, 160);
    if (q.length < 2) return { results: [] };

    const lat = Number.isFinite(Number(b.lat)) ? Number(b.lat) : 30.0444;
    const lon = Number.isFinite(Number(b.lon)) ? Number(b.lon) : 31.2357;

    const clean = rows => (rows || []).map(x => ({
      lat: Number(x.lat),
      lng: Number(x.lng),
      name: String(x.name || '').trim()
    })).filter(x =>
      Number.isFinite(x.lat) &&
      Number.isFinite(x.lng) &&
      x.name
    ).slice(0, 7);

    // المحاولة الأولى: TomTom
    if (c.tomtomKey) {
      try {
        const u = new URL(
          'https://api.tomtom.com/search/2/search/' +
          encodeURIComponent(q) + '.json'
        );

        u.search = new URLSearchParams({
          key: c.tomtomKey,
          limit: '7',
          lat: String(lat),
          lon: String(lon),
          countrySet: 'EG',
          language: 'ar'
        }).toString();

        const r = await fetch(u, {
          signal: AbortSignal.timeout(7000)
        });

        if (r.ok) {
          const j = await r.json();

          const results = clean((j.results || []).map(x => ({
            lat: x.position && x.position.lat,
            lng: x.position && x.position.lon,
            name: [
              x.poi && x.poi.name,
              x.address && x.address.freeformAddress
            ].filter(Boolean).join('، ')
          })));

          if (results.length) {
            return { results, provider: 'tomtom' };
          }
        }
      } catch (e) {
        console.warn('TomTom search fallback:', e.message);
      }
    }

    // المحاولة الثانية: OpenStreetMap
    try {
      const u = new URL(
        'https://nominatim.openstreetmap.org/search'
      );

      u.search = new URLSearchParams({
        format: 'jsonv2',
        q,
        limit: '7',
        countrycodes: 'eg',
        'accept-language': 'ar,en',
        addressdetails: '1',
        viewbox: `${lon - 0.7},${lat + 0.7},${lon + 0.7},${lat - 0.7}`,
        bounded: '0'
      }).toString();

      const r = await fetch(u, {
        headers: {
          'User-Agent': 'WassalniApp/1.0 (place search)',
          'Accept-Language': 'ar,en'
        },
        signal: AbortSignal.timeout(10000)
      });

      if (!r.ok) {
        throw new Error('OpenStreetMap HTTP ' + r.status);
      }

      const j = await r.json();

      const results = clean((j || []).map(x => ({
        lat: x.lat,
        lng: x.lon,
        name: x.name || x.display_name
      })));

      return {
        results,
        provider: 'nominatim'
      };

    } catch (e) {
      console.error('Place search failed:', e.message);

      return {
        results: [],
        error: 'تعذر تحميل اقتراحات الأماكن. تأكد من اتصال السيرفر بالإنترنت.'
      };
    }
  }
  const c = db.cfg;

  if (P === 'register') {
    if (!b.name || !/^\d{8,15}$/.test(b.phone) || !/^\d{4,6}$/.test(b.pin)) E('الاسم، رقم الموبايل (أرقام)، والـ PIN (٤ إلى ٦ أرقام) مطلوبين');
    if (db.users.some(x => x.phone === b.phone && !x.archived)) E('الرقم مسجل قبل كده');
    const priorAccount = db.users.find(x => x.phone === b.phone && x.archived);
    const d = b.role === 'driver';
    if (d && (!b.car || !b.plate)) E('اكتب العربية ورقم اللوحة');
    const u = {
      id: id(), name: String(b.name).slice(0, 40), phone: b.phone, ph: hash(b.pin, b.phone),
      role: d ? 'driver' : 'passenger', created: Date.now(),
      car: String(b.car || '').slice(0, 40), plate: String(b.plate || '').slice(0, 20),
      wallet: String(b.wallet || '').slice(0, 60), approved: !d, blocked: false, online: false,
      balance: 0, walletBalance: 0, rs: 0, rc: 0
    };
    u.welcomeBlocked = !!priorAccount;
    u.regPaid = !!priorAccount;
    u.code = genCode(u.role);
    const rf = !priorAccount && b.ref && db.users.find(x => !x.archived && x.code === String(b.ref).trim().toUpperCase() && x.role === u.role);
    if (rf) u.refBy = rf.id;
    db.users.push(u);
    if (d) note('driver', 'سواق جديد محتاج اعتماد: ' + u.name + ' - ' + u.phone + ' - ' + u.car + ' ' + u.plate);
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
      dloc: d && d.lat ? { lat: d.lat, lng: d.lng, hd: d.hd || 0 } : null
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
        pays: db.pays.slice(-30).reverse()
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

    if (P === 'admin/read') { db.notes.forEach(x => { x.read = true; }); await save(); return {}; }

    if (P === 'admin/pay') {
      const p = db.pays.find(x => x.id === b.id && x.status === 'pending') || E('الطلب غير موجود');
      if (b.ok) { const d = user(p.did); d.balance = +((Number(d.balance) || 0) + Number(p.amount || 0)).toFixed(2); p.status = 'approved'; }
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
      if (b.addPlace) c.places.push({ n: String(b.addPlace.n).slice(0, 40), k: n(b.addPlace.k, 1, 500) });
      if (typeof b.delPlace === 'number' && c.places.length > 1) c.places.splice(b.delPlace, 1);
      await save();
      return { cfg: cfgPub() };
    }
    E('غير موجود', 404);
  }

  if (P === 'trips') {
    if (me.role !== 'passenger') E('للركاب فقط', 403); if (active(me)) E('عندك رحلة شغالة');
    const pt = p => p && Math.abs(+p.lat) <= 90 && Math.abs(+p.lng) <= 180 ? { lat: +p.lat, lng: +p.lng } : E('موقع غير صحيح');
    const from = pt(b.from), dest = pt(b.to), ty = T[b.type] || E('نوع غير صحيح'), km = km_(from, dest);
    if (km < .3 || km > 500) E('المسافة غير مناسبة');
    const routeKm = Number(b.routeKm);
    const billableKm = Number.isFinite(routeKm) && routeKm >= 0.3 && routeKm <= 500 ? +routeKm.toFixed(2) : km;
    const routeMinutes = Number(b.routeMinutes);
    const estimateMinutes = Number.isFinite(routeMinutes) && routeMinutes > 0 && routeMinutes < 1000 ? Math.round(routeMinutes) : Math.max(1, Math.round(billableKm * 2.5));
    const variableFare = c.perKm > 0 ? billableKm * c.perKm : (billableKm * 4 + estimateMinutes * 0.75);
    const s = Math.round((c.base + variableFare) * ty.m / 5) * 5;
    const bp = promosOf(me).sort((x, y) => y.pct - x.pct)[0];
    db.trips.push({
      id: id(), pid: me.id, pname: me.name, pphone: me.phone,
      to: String(b.to.name || 'الوجهة على الخريطة').slice(0, 80),
      fromName: String(b.from.name || 'موقع الراكب').slice(0, 80),
      from, dest, km: billableKm, routeMinutes: estimateMinutes, type: ty.n,
      fare: Math.min(Math.max(Math.round(+b.fare) || s, Math.ceil(s * .5)), Math.round(s * (1 + c.maxRaise / 100))),
      sug: s, pay: ['instapay', 'wallet'].includes(b.pay) ? b.pay : 'cash',
      promo: bp ? { id: bp.id, pct: bp.pct, type: bp.type } : null,
      status: 'open', offers: [], msgs: [], created: Date.now()
    });
    await save(); return {};
  }

  if (P === 'open') {
    if (me.role !== 'driver' || !me.approved || me.blocked || !me.online || me.balance < c.minBalance || active(me)) return { list: [], total: 0 };
    const op = db.trips.filter(t => t.status === 'open'), R = c.radius || 20, near = op.filter(t => !me.lat || km_(me, t.from) <= R);
    return { list: near.map(t => ({ ...t, away: me.lat ? km_(me, t.from) : null, mine: ((t.offers || []).find(o => o.did === me.id) || {}).price || 0 })), total: op.length };
  }

  if (P === 'online') {
    if (me.role !== 'driver') E('للسواقين فقط', 403);
    if (b.on && (!me.approved || me.blocked || me.balance < c.minBalance)) E('مش مسموح لك تشتغل دلوقتي');
    me.online = !!b.on; await save(); return {};
  }

  if (P === 'offer') {
    if (me.role !== 'driver' || !me.approved || me.blocked || !me.online || me.balance < c.minBalance) E('مش مسموح لك بتقديم عروض', 403);
    if (active(me)) E('عندك رحلة شغالة');
    const t = db.trips.find(x => x.id === b.tid && x.status === 'open') || E('الطلب مش متاح');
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
    return db.users.filter(u => !u.archived && u.role === 'driver' && u.online && u.approved && !u.blocked && u.lat && Date.now() - (u.lt || 0) < 60000 && !active(u) && km_(u, o) <= (c.radius || 20))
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
    if (active(me)) E('عندك رحلة شغالة');
    if (!t || t.status !== 'open') E('الطلب اتاخد أو اتلغى');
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
    Object.assign(t, { did: me.id, dname: me.name, dphone: me.phone, dwallet: me.wallet || '', car: me.car, plate: me.plate, price: t.fare, status: 'accepted', acc: Date.now() });
    await save(); return {};
  }

  if (P === 'reprice') {
    if (!t || t.pid !== me.id || t.status !== 'open') E('مينفعش');
    const g = t.sug || t.fare;
    t.fare = Math.min(Math.max(Math.round(+b.fare) || t.fare, Math.ceil(g * .5)), Math.round(g * (1 + c.maxRaise / 100)));
    await save(); return {};
  }

  if (P === 'msg') {
    if (!t || (t.pid !== me.id && t.did !== me.id) || !(ACT.includes(t.status) || (t.lost && t.lost.status === 'open'))) E('مينفعش');
    const txt = String(b.txt || '').trim().slice(0, 300); if (!txt) E('الرسالة فاضية');
    (t.msgs = t.msgs || []).push({ f: t.pid === me.id ? 'p' : 'd', t: txt, ts: Date.now() });
    if (t.lost && t.lost.status === 'open') push(user(t.pid === me.id ? t.did : t.pid), '💬 رد جديد بخصوص بلاغ فقدان الأغراض');
    await save(); return {};
  }

  if (P === 'accept') {
    if (!t || t.pid !== me.id || t.status !== 'open') E('الطلب مش متاح');
    const o = t.offers.find(x => x.did === b.did) || E('العرض مش موجود'), d = user(o.did);
    if (active(d)) E('السواق بقى مشغول، اختار عرض تاني');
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
    Object.assign(t, { did: d.id, dname: d.name, dphone: d.phone, dwallet: d.wallet || '', car: d.car, plate: d.plate, price: o.price, status: 'accepted' });
    await save(); return {};
  }

  if (P === 'status') {
    const nx = { accepted: 'arrived', arrived: 'started', started: 'completed' };
    if (!t || t.did !== me.id || nx[t.status] !== b.status) E('حالة غير صحيحة');
    t.status = b.status;
    if (b.status === 'completed') completeTrip(t, me);
    await save(); return {};
  }

  if (P === 'cancel') {
    if (!t || (t.pid !== me.id && t.did !== me.id) || !['open', 'accepted', 'arrived'].includes(t.status)) E('مينفعش الإلغاء');
    if (t.pay === 'wallet' && Number(t.walletPaid) > 0) {
      const pu = db.users.find(u => u.id === t.pid);
      if (pu) pu.walletBalance = +((Number(pu.walletBalance) || 0) + Number(t.walletPaid)).toFixed(2);
      t.walletPaid = 0; t.cashRemainder = 0;
    }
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
    const send = (o, c = 200) => { r.writeHead(c, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(o)); };
    try { send(await route(p.slice(5), b, me)); } catch (e) { send({ error: e.message }, e.code || 400); }
  }).listen(PORT, '0.0.0.0', () => {
    console.log('\nوصلني - Wassalni شغال ✔\n  على الكمبيوتر:  http://localhost:' + PORT);
    for (const l of Object.values(os.networkInterfaces()).flat()) if (l.family === 'IPv4' && !l.internal) console.log('  على الموبايل (نفس الواي فاي):  http://' + l.address + ':' + PORT);
    console.log('  بوت التليجرام: https://t.me/' + TG_BOT_USERNAME);
    console.log('  دخول الإدارة: رقم الموبايل admin و PIN: ' + db.cfg.adminPin + '  (غيّره من لوحة الإدارة)\n');
  });
}).catch(e => { console.error('تعذر الاتصال بـ PostgreSQL:', e.message); process.exit(1); });
