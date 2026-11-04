/* 3dkaii Stall Tool — local-first stall POS synced through a Google Sheet. */
'use strict';

/* ================= Config ================= */
const CONFIG = {
  // SHA-256 (hex) of the app password. To change it, see README.
  PASSWORD_HASH: '0abea514455688600f916d741e374e5f684ddbbecc9e519c16cb0fdafc6e1d93',
  // Optional: prefill the Apps Script URL on every phone (each phone can still change it in Settings).
  SCRIPT_URL: '',
  PULL_EVERY_MS: 45000,
  LOW_STOCK: 2,
  PUSH_BATCH: 200,
};

const TABLES = { products: 'Products', events: 'Events', sales: 'Sales', expenses: 'Expenses', sellers: 'Sellers', days: 'Days' };
const SHEET_TO_KEY = Object.fromEntries(Object.entries(TABLES).map(([k, v]) => [v, k]));
const NUMERIC = {
  products: ['price', 'cost', 'qty'],
  events: ['stallFee'],
  sales: ['qty', 'unitPrice', 'listPrice', 'amount', 'cost'],
  expenses: ['amount'],
  sellers: ['order'],
  days: [],
};
const JSON_FIELDS = { events: ['openingStock'], days: ['summary'] };
const EXPENSE_TYPES = ['rent', 'travel', 'food', 'packaging', 'staff', 'other'];
const LS = { data: 'kaii.data', meta: 'kaii.meta', queue: 'kaii.queue', photos: 'kaii.photos', session: 'kaii.session' };
const EPOCH = '1970-01-01T00:00:00.000Z';

/* ================= Storage ================= */
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; }
    catch { toast('Phone storage is full. Export a backup, then remove some product photos.', 'err'); return false; }
  },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

const emptyDb = () => ({ products: {}, events: {}, sales: {}, expenses: {}, sellers: {}, days: {} });
let db = Object.assign(emptyDb(), store.get(LS.data, {}));
let meta = Object.assign({
  deviceId: '', scriptUrl: CONFIG.SCRIPT_URL, syncKey: '', lastPull: '', lastSyncAt: 0,
  theme: 'auto', passwordHash: '', activeEventId: '', undo: [],
}, store.get(LS.meta, {}));
let queue = store.get(LS.queue, []);
let photos = store.get(LS.photos, {});
let session = Object.assign({ loggedIn: false, sellerId: '' }, store.get(LS.session, {}));

if (!meta.deviceId) { meta.deviceId = uuid().slice(0, 8); saveMeta(); }
seedSellers();

function saveDb() { store.set(LS.data, db); }
function saveMeta() { store.set(LS.meta, meta); }
function saveQueue() { store.set(LS.queue, queue); }
function saveSession() { store.set(LS.session, session); }

function seedSellers() {
  if (Object.keys(db.sellers).length) return;
  // Fixed ids + epoch timestamp: every phone seeds the same rows, and any real rename wins.
  for (let i = 1; i <= 4; i++) {
    db.sellers['seller-' + i] = { id: 'seller-' + i, name: 'Seller ' + i, order: i, deleted: false, updatedAt: EPOCH };
  }
  saveDb();
}

/* ================= Utils ================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nowISO = () => new Date().toISOString();
const pad = (n) => String(n).padStart(2, '0');
const localDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const sum = (arr, f) => arr.reduce((a, x) => a + f(x), 0);

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const inrFmt = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const inr = (n) => (n < 0 ? '−₹' : '₹') + inrFmt.format(Math.abs(Math.round(num(n) * 100) / 100));
const inrShort = (n) => {
  const a = Math.abs(n), s = n < 0 ? '−₹' : '₹';
  if (a >= 1e7) return s + (a / 1e7).toFixed(1).replace(/\.0$/, '') + 'Cr';
  if (a >= 1e5) return s + (a / 1e5).toFixed(1).replace(/\.0$/, '') + 'L';
  return inr(n);
};
const fmtTime = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }); };
const fmtDay = (day) => { if (!day) return ''; const d = new Date(day + 'T00:00:00'); return isNaN(d) ? day : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }); };
const fmtDayShort = (day) => { const d = parseDay(day); return d ? d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }) : day; };
const parseDay = (day) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
const addDays = (day, n) => { const d = parseDay(day); d.setDate(d.getDate() + n); return localDay(d); };
const fmtAgo = (ms) => {
  if (!ms) return 'never';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  return new Date(ms).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
};
const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  if (crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return sha256Fallback(bytes);
}

// Plain-JS SHA-256 for non-HTTPS testing (crypto.subtle needs a secure origin).
function sha256Fallback(bytes) {
  const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const l = bytes.length, withPad = new Uint8Array(((l + 9 + 63) >> 6) << 6);
  withPad.set(bytes); withPad[l] = 0x80;
  const dv = new DataView(withPad.buffer);
  dv.setUint32(withPad.length - 4, l * 8); dv.setUint32(withPad.length - 8, Math.floor(l / 2 ** 29));
  const w = new Uint32Array(64), r = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < withPad.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = r(w[i - 15], 7) ^ r(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = r(w[i - 2], 17) ^ r(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
  }
  return H.map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.textContent = msg;
  const box = $('#toasts');
  box.prepend(t);
  while (box.children.length > 3) box.lastChild.remove();
  setTimeout(() => t.remove(), kind === 'err' ? 3800 : 1800);
}
const buzz = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch { /* ignore */ } };

function download(name, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const csvCell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const toCsv = (rows) => '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\n');
const slug = (s) => String(s || 'event').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'event';

/* ================= Data layer ================= */
const all = (t) => Object.values(db[t]).filter((r) => !r.deleted);

function save(t, rec) {
  rec.updatedAt = nowISO();
  if (rec.deleted === undefined) rec.deleted = false;
  db[t][rec.id] = rec;
  saveDb();
  enqueue(t, rec.id);
  return rec;
}
function softDelete(t, id) {
  const r = db[t][id];
  if (!r) return;
  save(t, Object.assign({}, r, { deleted: true }));
}
function enqueue(t, id) {
  const k = t + ':' + id;
  if (!queue.includes(k)) queue.push(k);
  saveQueue();
  scheduleFlush(300);
}

const sellers = () => all('sellers').sort((a, b) => num(a.order) - num(b.order) || a.name.localeCompare(b.name));
const products = () => all('products').sort((a, b) => a.name.localeCompare(b.name));
const events = () => all('events').sort((a, b) => String(b.startDate).localeCompare(String(a.startDate)));
const activeEvent = () => { const e = db.events[meta.activeEventId]; return e && !e.deleted ? e : null; };
const currentSeller = () => db.sellers[session.sellerId] && !db.sellers[session.sellerId].deleted ? db.sellers[session.sellerId] : null;
const liveSales = () => all('sales');
const eventSales = (eid) => liveSales().filter((s) => s.eventId === eid);
const eventExpenses = (eid) => all('expenses').filter((x) => x.eventId === eid);

function soldMap(sales) {
  const m = {};
  for (const s of sales) m[s.productId] = (m[s.productId] || 0) + num(s.qty);
  return m;
}
// Stock is always computed: units owned (product.qty) − units sold on every device.
const onHand = (p, soldAll = soldMap(liveSales())) => num(p.qty) - (soldAll[p.id] || 0);
const hasOpening = (ev) => ev && ev.openingStock && Object.keys(ev.openingStock).length > 0;

/** Products for the sell screen with the stock that limits each sale. */
function sellableProducts(ev) {
  const sales = liveSales();
  const soldAll = soldMap(sales);
  const soldEv = soldMap(sales.filter((s) => s.eventId === ev.id));
  const useOpening = hasOpening(ev);
  return products()
    .filter((p) => !useOpening || ev.openingStock[p.id] !== undefined)
    .map((p) => {
      const open = useOpening ? num(ev.openingStock[p.id]) : num(p.qty) - (soldAll[p.id] || 0) + (soldEv[p.id] || 0);
      const left = useOpening ? open - (soldEv[p.id] || 0) : onHand(p, soldAll);
      return { p, open, left };
    });
}
function stockLeft(pid) {
  const ev = activeEvent();
  if (!ev) return 0;
  const row = sellableProducts(ev).find((r) => r.p.id === pid);
  return row ? row.left : 0;
}

function summarize(sales) {
  const s = { revenue: 0, items: 0, cash: 0, upi: 0, cogs: 0, count: sales.length, bySeller: {}, byProduct: {}, byDay: {} };
  for (const x of sales) {
    const amt = num(x.amount), q = num(x.qty);
    s.revenue += amt; s.items += q; s.cogs += num(x.cost) * q;
    if (x.payment === 'upi') s.upi += amt; else s.cash += amt;
    const sl = (s.bySeller[x.seller || '—'] ||= { name: x.seller || '—', revenue: 0, items: 0 });
    sl.revenue += amt; sl.items += q;
    const bp = (s.byProduct[x.productId] ||= { id: x.productId, name: x.productName, qty: 0, revenue: 0 });
    bp.qty += q; bp.revenue += amt;
    const d = (s.byDay[x.day] ||= { day: x.day, revenue: 0, items: 0 });
    d.revenue += amt; d.items += q;
  }
  s.best = Object.values(s.byProduct).sort((a, b) => b.qty - a.qty || b.revenue - a.revenue);
  s.sellers = Object.values(s.bySeller).sort((a, b) => b.revenue - a.revenue);
  s.days = Object.values(s.byDay).sort((a, b) => String(a.day).localeCompare(String(b.day)));
  return s;
}

function report(ev) {
  const s = summarize(eventSales(ev.id));
  const exps = eventExpenses(ev.id);
  const expByType = {};
  for (const x of exps) expByType[x.type] = (expByType[x.type] || 0) + num(x.amount);
  const stallFee = num(ev.stallFee);
  const expenses = stallFee + sum(exps, (x) => num(x.amount));
  const net = s.revenue - s.cogs - expenses;
  const a = Date.parse(ev.startDate), b = Date.parse(ev.endDate);
  const nDays = a && b && b >= a ? Math.round((b - a) / 864e5) + 1 : Math.max(1, s.days.length);
  const unsold = hasOpening(ev)
    ? Object.entries(ev.openingStock).map(([pid, open]) => {
      const p = db.products[pid];
      const sold = s.byProduct[pid] ? s.byProduct[pid].qty : 0;
      return { id: pid, name: p ? p.name : 'Removed product', open: num(open), sold, left: num(open) - sold, price: p ? num(p.price) : 0 };
    }).filter((r) => r.left > 0).sort((x, y) => y.left - x.left)
    : [];
  return Object.assign(s, {
    ev, exps, expByType, stallFee, expenses, net, nDays,
    margin: s.revenue ? (net / s.revenue) * 100 : 0,
    perDay: s.revenue / nDays,
    unsold,
  });
}

/* ================= Sync ================= */
let syncState = { busy: false, error: '', flushTimer: null, backoff: 0, pulling: false };
// http is allowed only for a local test server.
const configured = () => /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/.test(meta.scriptUrl.trim()) && meta.syncKey.trim() !== '';

async function api(method, payload) {
  const url = meta.scriptUrl.trim();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  let res;
  try {
    if (method === 'GET') {
      const q = new URLSearchParams(Object.assign({}, payload, { key: meta.syncKey.trim() }));
      res = await fetch(url + (url.includes('?') ? '&' : '?') + q, { cache: 'no-store', signal: ctrl.signal });
    } else {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({}, payload, { key: meta.syncKey.trim() })),
        signal: ctrl.signal,
      });
    }
  } catch (e) {
    throw new Error(navigator.onLine === false ? 'Offline. Sales are saved on this phone.' : 'Could not reach the Script URL.');
  } finally { clearTimeout(timer); }
  if (!res.ok) throw new Error('Script replied with error ' + res.status + '.');
  let j;
  try { j = await res.json(); } catch { throw new Error('Script URL did not return data. Check the deployment access is "Anyone".'); }
  if (!j.ok) throw new Error(j.error === 'bad_key' ? 'Sync key does not match SYNC_KEY in Code.gs.' : (j.error || 'Sync failed.'));
  return j;
}

function serialize(t, rec) {
  const out = Object.assign({ table: TABLES[t] }, rec);
  delete out.photo;
  return out;
}

function scheduleFlush(ms) {
  clearTimeout(syncState.flushTimer);
  syncState.flushTimer = setTimeout(flush, ms);
}

async function flush() {
  if (syncState.busy || !configured() || !queue.length) { renderSync(); return; }
  syncState.busy = true; renderSync();
  try {
    while (queue.length) {
      const keys = queue.slice(0, CONFIG.PUSH_BATCH);
      const stamps = {};
      const records = [];
      for (const k of keys) {
        const [t, id] = k.split(/:(.+)/);
        const r = db[t] && db[t][id];
        if (r) { stamps[k] = r.updatedAt; records.push(serialize(t, r)); }
      }
      await api('POST', { action: 'push', records });
      // Drop only what was sent unchanged; an edit made during the request stays queued.
      queue = queue.filter((k) => {
        if (!keys.includes(k)) return true;
        if (!(k in stamps)) return false;
        const [t, id] = k.split(/:(.+)/);
        return db[t][id].updatedAt !== stamps[k];
      });
      saveQueue();
    }
    syncState.error = ''; syncState.backoff = 0;
    meta.lastSyncAt = Date.now(); saveMeta();
  } catch (e) {
    syncState.error = e.message;
    syncState.backoff = Math.min(syncState.backoff ? syncState.backoff * 2 : 3000, 60000);
    scheduleFlush(syncState.backoff);
  } finally {
    syncState.busy = false; renderSync();
  }
}

function coerce(t, row) {
  const r = Object.assign({}, row);
  delete r.syncedAt; delete r.table;
  r.deleted = r.deleted === true || String(r.deleted).toLowerCase() === 'true';
  for (const f of NUMERIC[t] || []) r[f] = num(r[f]);
  for (const f of JSON_FIELDS[t] || []) {
    if (typeof r[f] === 'string') { try { r[f] = r[f] ? JSON.parse(r[f]) : {}; } catch { r[f] = {}; } }
  }
  return r;
}

// Synced and imported rows are untrusted: ids and dates end up in HTML attributes.
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const SAFE_DAY = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_PHOTO = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

function sanitize(t, r) {
  if (!r || !SAFE_ID.test(String(r.id))) return null;
  for (const f of ['eventId', 'productId', 'sellerId']) if (f in r && r[f] !== '' && !SAFE_ID.test(String(r[f]))) return null;
  for (const f of ['day', 'date', 'startDate', 'endDate']) if (f in r && !SAFE_DAY.test(String(r[f]))) r[f] = '';
  if (t === 'expenses' && !EXPENSE_TYPES.includes(r.type)) r.type = 'other';
  if (t === 'sales' && r.payment !== 'upi') r.payment = 'cash';
  if (t === 'events') {
    const os = {};
    for (const [pid, q] of Object.entries(r.openingStock && typeof r.openingStock === 'object' ? r.openingStock : {})) {
      if (SAFE_ID.test(pid)) os[pid] = num(q);
    }
    r.openingStock = os;
  }
  r.updatedAt = String(r.updatedAt || EPOCH);
  return r;
}

/** Latest updatedAt wins. Returns true if the incoming record replaced the local one. */
function mergeRecord(t, rec) {
  rec = sanitize(t, rec);
  if (!rec || !db[t]) return false;
  const local = db[t][rec.id];
  if (local && String(local.updatedAt) >= String(rec.updatedAt)) return false;
  db[t][rec.id] = rec;
  return true;
}

async function pull() {
  if (!configured() || syncState.pulling) return;
  syncState.pulling = true;
  try {
    const j = await api('GET', { action: 'pull', since: meta.lastPull || '' });
    let changed = 0;
    for (const [sheet, rows] of Object.entries(j.data || {})) {
      const t = SHEET_TO_KEY[sheet];
      if (!t) continue;
      for (const row of rows) if (mergeRecord(t, coerce(t, row))) changed++;
    }
    meta.lastPull = j.serverTime; meta.lastSyncAt = Date.now();
    saveMeta();
    if (changed) { saveDb(); softRender(); }
    if (!queue.length) syncState.error = '';
  } catch (e) {
    syncState.error = e.message;
  } finally {
    syncState.pulling = false; renderSync();
  }
}

async function syncNow(loud) {
  if (!configured()) { if (loud) { toast('Add the Script URL and sync key in Settings first.', 'err'); go('settings'); } return; }
  syncState.backoff = 0;
  await flush();
  await pull();
  if (loud) toast(syncState.error ? syncState.error : 'Synced', syncState.error ? 'err' : 'ok');
}

function renderSync() {
  const el = $('#hdrSync');
  if (!el) return;
  let state, txt;
  if (!configured()) { state = 'off'; txt = 'Not linked'; }
  else if (syncState.error) { state = 'error'; txt = queue.length ? `Error · ${queue.length} waiting` : 'Sync error'; }
  else if (queue.length) { state = syncState.busy ? 'busy' : 'pending'; txt = `${queue.length} pending`; }
  else { state = 'ok'; txt = 'Synced'; }
  el.dataset.state = state;
  $('.sync-txt', el).textContent = txt;
  el.title = syncState.error || txt;
  el.setAttribute('aria-label', 'Sync status: ' + (syncState.error || txt) + '. Tap to sync now.');
  const s = $('#syncStatus');
  if (s) s.innerHTML = syncStatusHtml();
}

function startSync() {
  syncNow(false);
  setInterval(() => { if (document.visibilityState === 'visible') syncNow(false); }, CONFIG.PULL_EVERY_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(false); });
  window.addEventListener('focus', () => syncNow(false));
  window.addEventListener('online', () => syncNow(false));
}

/* ================= UI state ================= */
const ui = {
  view: 'sell', payment: 'cash', sellQty: 1, search: '', cat: '', pickedDay: '',
  stockSearch: '', stockCat: '', openEvent: '', eventTab: 'report', eventsTab: 'list', rankSort: 'net',
};

// The day new sales are recorded on. Empty pickedDay follows the real date, so it rolls over at
// midnight; a picked past date is kept in memory only and resets to today when the app reopens.
const saleDay = () => ui.pickedDay || localDay();
const isBackdated = () => saleDay() !== localDay();
const dayLabel = (day) => day === localDay() ? 'Today' : day === addDays(localDay(), -1) ? 'Yesterday' : fmtDayShort(day);
const dayButton = () => `<button class="day-btn ${isBackdated() ? 'past' : ''}" data-act="pickDay" aria-label="Sale date: ${esc(fmtDay(saleDay()))}. Change date.">
  <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>${esc(dayLabel(saleDay()))}</button>`;
const backdateBanner = () => isBackdated() ? `<div class="day-banner" role="status">
  <span>Recording sales for <b>${esc(fmtDayShort(saleDay()))}</b></span>
  <button class="btn btn-ink" data-act="backToToday">Back to today</button></div>` : '';

const ICON = {
  undo: '<svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4z"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M12 4v12M6 11l6 6 6-6M4 20h16"/></svg>',
};

function go(view) {
  ui.view = view;
  if (view !== 'events') ui.openEvent = '';
  render();
  window.scrollTo(0, 0);
}

function render() {
  renderHeader();
  const main = $('#main');
  const a = document.activeElement;
  const fid = a && main.contains(a) && a.id;
  const caret = fid && a.selectionStart;
  main.innerHTML = VIEWS[ui.view]();
  $$('.tab').forEach((t) => t.setAttribute('aria-current', t.dataset.view === ui.view ? 'page' : 'false'));
  if (fid) {
    const n = document.getElementById(fid);
    if (n) { n.focus(); try { n.setSelectionRange(caret, caret); } catch { /* not a text input */ } }
  }
  renderSync();
}

/** Re-render after background sync without wiping something the user is typing. */
function softRender() {
  if ($('#app').hidden) { if (session.loggedIn && !currentSeller()) showGate(); return; }
  const a = document.activeElement;
  const typing = a && $('#main').contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName) && a.type !== 'search';
  if (typing || !$('#sheet').hidden || $('#app').hidden) { renderHeader(); renderSync(); return; }
  render();
}

function renderHeader() {
  const ev = activeEvent();
  const he = $('#hdrEvent');
  he.textContent = ev ? ev.name : 'Pick an event';
  he.className = 'chip chip-event ' + (ev ? 'live' : 'none');
  he.setAttribute('aria-label', ev ? 'Active event: ' + ev.name : 'No active event. Pick one.');
  const s = currentSeller();
  $('#hdrSeller').textContent = s ? s.name : 'Seller';
  $('#hdrSeller').setAttribute('aria-label', 'Selling as ' + (s ? s.name : 'nobody') + '. Change seller.');
}

/* ================= Views ================= */
const VIEWS = { sell: viewSell, stock: viewStock, today: viewToday, events: viewEvents, settings: viewSettings };

function categoryChips(list, current, act) {
  const cats = [...new Set(list.map((p) => p.category).filter(Boolean))].sort();
  if (!cats.length) return '';
  return `<div class="chips" role="group" aria-label="Category">
    <button data-act="${act}" data-v="" aria-pressed="${!current}">All</button>
    ${cats.map((c) => `<button data-act="${act}" data-v="${esc(c)}" aria-pressed="${current === c}">${esc(c)}</button>`).join('')}
  </div>`;
}
const matches = (p, q, cat) => (!cat || p.category === cat) && (!q || p.name.toLowerCase().includes(q.toLowerCase()));
const thumb = (p) => photos[p.id] ? `<span class="thumb"><img src="${esc(photos[p.id])}" alt=""></span>` : `<span class="thumb" aria-hidden="true">${esc(initials(p.name))}</span>`;

function viewSell() {
  const ev = activeEvent();
  if (!ev) {
    const evs = events();
    return `<div class="view-head"><h1 class="h1">Sell</h1></div>
      <div class="empty"><h2 class="h2">Pick the event you are selling at</h2>
        <p>Every sale is saved to the active event, so reports stay separate.</p>
        ${evs.length ? `<div class="stack" style="margin-top:16px">${evs.slice(0, 6).map((e) => `
          <button class="btn btn-block" data-act="activate" data-id="${e.id}">${esc(e.name)}<span class="muted small">${esc(fmtDay(e.startDate))}</span></button>`).join('')}</div>`
          : `<button class="btn btn-primary" data-act="newEvent">${ICON.plus} Create an event</button>`}
      </div>`;
  }
  const rows = sellableProducts(ev);
  const shown = rows.filter((r) => matches(r.p, ui.search, ui.cat));
  const mySales = liveSales().filter((s) => s.eventId === ev.id && s.day === saleDay());
  const todayTotal = sum(mySales, (s) => num(s.amount));
  const last = lastUndoable();

  let grid;
  if (!products().length) {
    grid = `<div class="empty"><h2 class="h2">No products yet</h2><p>Add what you are selling in Stock.</p>
      <button class="btn btn-primary" data-act="newProduct">${ICON.plus} Add product</button></div>`;
  } else if (!rows.length) {
    grid = `<div class="empty"><h2 class="h2">No stock loaded for this event</h2><p>Set the opening stock carried to ${esc(ev.name)}.</p>
      <button class="btn btn-primary" data-act="openEvent" data-id="${ev.id}" data-tab="stock">Set opening stock</button></div>`;
  } else if (!shown.length) {
    grid = `<div class="empty">Nothing matches “${esc(ui.search)}”.</div>`;
  } else {
    grid = `<div class="sell-grid">${shown.map(({ p, open, left }) => {
      const out = left <= 0, low = !out && left <= CONFIG.LOW_STOCK;
      const fill = open > 0 ? Math.max(0, Math.min(100, (left / open) * 100)) : 0;
      return `<button class="pcard ${out ? 'out' : ''} ${low ? 'low' : ''}" data-sell="${p.id}" style="--fill:${fill.toFixed(0)}%"
        aria-label="${esc(p.name)}, ${inr(p.price)}, ${left} left${out ? ', sold out' : ''}">
        <span class="pc-top">${thumb(p)}<span class="pc-left">${out ? (left < 0 ? left + ' oversold' : 'Sold out') : left + ' left'}</span></span>
        <span class="pc-name">${esc(p.name)}</span>
        <span class="pc-price">${inr(p.price)}</span>
      </button>`;
    }).join('')}</div>`;
  }

  return `
    <div class="sell-bar">
      <div class="seg pay" role="group" aria-label="Payment">
        <button data-act="pay" data-v="cash" aria-pressed="${ui.payment === 'cash'}">Cash</button>
        <button data-act="pay" data-v="upi" aria-pressed="${ui.payment === 'upi'}">UPI</button>
      </div>
      <div class="stepper ${ui.sellQty > 1 ? 'multi' : ''}" role="group" aria-label="Units per tap">
        <button data-act="qty" data-d="-1" aria-label="One less per tap">−</button>
        <output aria-live="polite">×${ui.sellQty}</output>
        <button data-act="qty" data-d="1" aria-label="One more per tap">+</button>
      </div>
    </div>
    ${backdateBanner()}
    <div class="sell-tools">
      ${dayButton()}
      <input id="sellSearch" class="input" type="search" placeholder="Find product" value="${esc(ui.search)}" autocomplete="off" aria-label="Find product">
    </div>
    ${categoryChips(rows.map((r) => r.p), ui.cat, 'sellCat')}
    ${grid}
    <p class="muted small" style="margin:14px 2px 0">Tap a card to sell. Press and hold for quantity, discount or custom price.</p>
    <div class="sell-pad"></div>
    <div class="undo-bar">
      <button class="undo" data-act="undo" ${last ? '' : 'disabled'}>
        ${ICON.undo}<span>Undo last sale<small>${last ? `${esc(last.productName)} ×${last.qty} · ${inr(last.amount)} · ${last.payment === 'upi' ? 'UPI' : 'Cash'}` : 'Nothing to undo'}</small></span>
      </button>
      <div class="till"><b>${inrShort(todayTotal)}</b><span>${sum(mySales, (s) => num(s.qty))} sold ${isBackdated() ? 'on ' + esc(fmtDayShort(saleDay())) : 'today'}</span></div>
    </div>`;
}

function lastUndoable() {
  for (let i = meta.undo.length - 1; i >= 0; i--) {
    const s = db.sales[meta.undo[i]];
    if (s && !s.deleted) return s;
  }
  return null;
}

function viewStock() {
  const list = products();
  const soldAll = soldMap(liveSales());
  const rows = list.map((p) => ({ p, left: onHand(p, soldAll) }));
  const totalItems = sum(rows, (r) => Math.max(0, r.left));
  const worth = sum(rows, (r) => Math.max(0, r.left) * num(r.p.price));
  const costWorth = sum(rows, (r) => Math.max(0, r.left) * num(r.p.cost));
  const shown = rows.filter((r) => matches(r.p, ui.stockSearch, ui.stockCat));
  const lowCount = rows.filter((r) => r.left <= CONFIG.LOW_STOCK).length;
  const ev = activeEvent();
  let atStall = '';
  if (ev && hasOpening(ev)) {
    const sr = sellableProducts(ev);
    atStall = `<div class="stat"><b>${sum(sr, (r) => Math.max(0, r.left))}</b><span>At ${esc(ev.name)}</span></div>`;
  }

  return `
    <div class="view-head"><h1 class="h1">Stock</h1>
      <button class="btn btn-primary" data-act="newProduct">${ICON.plus} Add product</button></div>
    <div class="stats">
      <div class="stat hero"><b>${inr(worth)}</b><span>Total stock worth at selling price</span></div>
      <div class="stat"><b>${totalItems}</b><span>Items in stock</span></div>
      ${atStall || `<div class="stat"><b>${list.length}</b><span>Products</span></div>`}
      ${costWorth ? `<div class="stat"><b>${inrShort(costWorth)}</b><span>Worth at cost</span></div>` : ''}
      <div class="stat"><b class="${lowCount ? 'danger-t' : ''}">${lowCount}</b><span>Low stock (≤ ${CONFIG.LOW_STOCK})</span></div>
    </div>
    <div class="section">
      <div class="sell-tools"><input id="stockSearch" class="input" type="search" placeholder="Search stock" value="${esc(ui.stockSearch)}" aria-label="Search stock"></div>
      ${categoryChips(list, ui.stockCat, 'stockCat')}
      ${!list.length ? `<div class="empty"><h2 class="h2">Your shelf is empty</h2><p>Add each product once with its price and how many you have.</p>
          <button class="btn btn-primary" data-act="newProduct">${ICON.plus} Add first product</button></div>`
        : `<div class="list">
        <div class="stock-head"><span></span><span>Product</span><span style="text-align:right">Price</span><span style="text-align:right">Cost</span><span style="text-align:right">Value</span><span style="text-align:right">Stock left</span></div>
        ${shown.map(({ p, left }) => `
          <button class="li stock-row ${left <= CONFIG.LOW_STOCK ? 'low' : ''}" data-act="editProduct" data-id="${p.id}">
            ${thumb(p)}
            <span class="grow"><span class="title" style="display:block">${esc(p.name)}</span>
              <span class="sub">${esc(p.category || 'No category')} · ${inr(p.price)}</span></span>
            <span class="meta">${inr(p.price)}</span>
            <span class="meta muted">${p.cost ? inr(p.cost) : '—'}</span>
            <span class="meta">${inr(Math.max(0, left) * num(p.price))}</span>
            <span class="qty ${left <= CONFIG.LOW_STOCK ? 'danger-t' : ''}">${left}<small>${inr(Math.max(0, left) * num(p.price))}</small></span>
          </button>`).join('') || '<div class="li muted">No products match.</div>'}
      </div>`}
    </div>`;
}

function viewToday() {
  const ev = activeEvent();
  const day = saleDay();
  const past = isBackdated();
  const sales = liveSales().filter((s) => s.day === day && (!ev || s.eventId === ev.id)).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const s = summarize(sales);
  const closed = all('days').filter((d) => !ev || d.eventId === ev.id).sort((a, b) => String(b.day).localeCompare(String(a.day)));
  const max = Math.max(1, ...s.sellers.map((x) => x.revenue));
  const thisClosed = db.days[(ev ? ev.id : 'all') + '_' + day];

  return `
    ${backdateBanner()}
    <div class="view-head"><div><h1 class="h1">${past ? esc(fmtDayShort(day)) : 'Today'}</h1><div class="muted">${fmtDay(day)}${ev ? ' at ' + esc(ev.name) : ' · all events'}</div></div>
      <div class="row">${dayButton()}
      <button class="btn btn-ink" data-act="closeDay" ${sales.length ? '' : 'disabled'}>${thisClosed && !thisClosed.deleted ? 'Close day again' : 'Close day'}</button></div></div>
    <div class="stats">
      <div class="stat hero"><b>${inr(s.revenue)}</b><span>Revenue ${past ? 'on ' + esc(fmtDayShort(day)) : 'today'} · ${s.count} ${s.count === 1 ? 'sale' : 'sales'}</span></div>
      <div class="stat"><b>${s.items}</b><span>Items sold</span></div>
      <div class="stat"><b>${s.count ? inr(s.revenue / s.count) : '—'}</b><span>Average sale</span></div>
      <div class="stat cash"><b>${inr(s.cash)}</b><span>Cash</span></div>
      <div class="stat upi"><b>${inr(s.upi)}</b><span>UPI</span></div>
    </div>
    ${s.revenue ? `<div class="split-bar" aria-hidden="true"><i class="c" style="width:${(s.cash / s.revenue) * 100}%"></i><i class="u" style="width:${(s.upi / s.revenue) * 100}%"></i></div>` : ''}
    <div class="two-col">
      <div class="section"><h2 class="h2">By seller</h2>
        ${s.sellers.length ? `<div class="bars">${s.sellers.map((x) => barRow(x.name, x.revenue, max, inr(x.revenue) + ` <span class="muted small">· ${x.items}</span>`)).join('')}</div>` : '<p class="muted">No sales yet today.</p>'}
      </div>
      <div class="section"><h2 class="h2">Best sellers</h2>
        ${s.best.length ? `<div class="list">${s.best.slice(0, 5).map((b) => `<div class="li"><span class="grow title">${esc(b.name)}</span><span class="muted">${b.qty} sold</span><span class="amt">${inr(b.revenue)}</span></div>`).join('')}</div>` : '<p class="muted">Sell something to see your top products.</p>'}
      </div>
    </div>
    <div class="section"><h2 class="h2">Sales</h2>
      ${sales.length ? `<div class="list">${sales.map((x) => `
        <div class="li">
          <span class="grow"><span class="title" style="display:block">${esc(x.productName)} ×${x.qty}</span>
            <span class="sub">${enteredLater(x) ? 'added ' + esc(fmtDayShort(localDay(new Date(x.createdAt)))) : fmtTime(x.createdAt)} · ${esc(x.seller || '')}${num(x.unitPrice) !== num(x.listPrice) && x.listPrice ? ' · custom price' : ''}</span></span>
          <span class="tag ${x.payment === 'upi' ? 'upi' : 'cash'}">${x.payment === 'upi' ? 'UPI' : 'Cash'}</span>
          <span class="amt">${inr(x.amount)}</span>
          <button class="icon-btn danger" data-act="deleteSale" data-id="${x.id}" aria-label="Delete sale of ${esc(x.productName)}">${ICON.trash}</button>
        </div>`).join('')}</div>` : '<div class="empty">No sales today yet. Head to Sell to ring one up.</div>'}
    </div>
    ${closed.length ? `<div class="section"><h2 class="h2">Closed days</h2><div class="list">${closed.map((d) => {
      const sm = d.summary || {};
      return `<div class="li"><span class="grow"><span class="title" style="display:block">${fmtDay(d.day)}</span>
        <span class="sub">${num(sm.items)} items · Cash ${inr(sm.cash)} · UPI ${inr(sm.upi)} · closed by ${esc(d.closedBy || '')}</span></span>
        <span class="amt">${inr(sm.revenue)}</span></div>`;
    }).join('')}</div></div>` : ''}`;
}

/** True for a sale recorded on a past date (entered after the day it belongs to). */
const enteredLater = (s) => { const d = new Date(s.createdAt); return !isNaN(d) && localDay(d) !== s.day; };

function barRow(label, value, max, valHtml, cls = 'pos', min = 0) {
  const range = Math.max(1, max - Math.min(0, min));
  const zero = (Math.abs(Math.min(0, min)) / range) * 100;
  const w = (Math.abs(value) / range) * 100;
  const left = value >= 0 ? zero : zero - w;
  return `<div class="bar-row"><span class="lbl" title="${esc(label)}">${esc(label)}</span>
    <span class="bar-track">${min < 0 ? `<span class="zero" style="left:${zero}%"></span>` : ''}<i class="${cls}" style="left:${left}%;width:${Math.max(w, value ? 1 : 0)}%"></i></span>
    <span class="val">${valHtml}</span></div>`;
}

function viewEvents() {
  if (ui.openEvent && db.events[ui.openEvent] && !db.events[ui.openEvent].deleted) return viewEventDetail(db.events[ui.openEvent]);
  const evs = events();
  const tabs = `<div class="seg" role="group" aria-label="Events view" style="margin-bottom:16px">
    <button data-act="eventsTab" data-v="list" aria-pressed="${ui.eventsTab === 'list'}">All events</button>
    <button data-act="eventsTab" data-v="compare" aria-pressed="${ui.eventsTab === 'compare'}">Compare</button></div>`;
  const head = `<div class="view-head"><h1 class="h1">Events</h1><button class="btn btn-primary" data-act="newEvent">${ICON.plus} New event</button></div>`;
  if (!evs.length) {
    return head + `<div class="empty"><h2 class="h2">No events yet</h2><p>Create the stall or expo you are heading to, then load its stock.</p>
      <button class="btn btn-primary" data-act="newEvent">${ICON.plus} Create event</button></div>`;
  }
  if (ui.eventsTab === 'compare') return head + tabs + viewCompare(evs);
  const act = meta.activeEventId;
  return head + tabs + `<div class="stack">${evs.map((e) => {
    const r = report(e);
    return `<div class="panel ev-card">
      <div class="row"><div><h2 class="h2">${esc(e.name)} ${e.id === act ? '<span class="tag live">Active</span>' : ''}</h2>
        <div class="muted small">${esc(e.location || 'No location')} · ${fmtDay(e.startDate)}${e.endDate && e.endDate !== e.startDate ? ' – ' + fmtDay(e.endDate) : ''}</div></div>
        <div style="text-align:right"><div class="num ${r.net < 0 ? 'danger-t' : ''}" style="font-size:22px">${inr(r.net)}</div><div class="muted small">net profit</div></div></div>
      <div class="muted small">${inr(r.revenue)} revenue · ${r.items} items · ${inr(r.expenses)} expenses</div>
      <div class="row">
        <button class="btn grow" data-act="openEvent" data-id="${e.id}">Open</button>
        ${e.id === act ? '' : `<button class="btn btn-ink grow" data-act="activate" data-id="${e.id}">Sell here</button>`}
      </div></div>`;
  }).join('')}</div>`;
}

function viewCompare(evs) {
  const reps = evs.map(report);
  const key = { net: (r) => r.net, revenue: (r) => r.revenue, margin: (r) => r.margin, items: (r) => r.items }[ui.rankSort];
  reps.sort((a, b) => key(b) - key(a));
  const byNet = [...reps].sort((a, b) => b.net - a.net);
  const best = byNet[0], worst = byNet.length > 1 ? byNet[byNet.length - 1] : null;
  const vals = reps.map(key);
  const max = Math.max(0, ...vals), min = Math.min(0, ...vals);
  const fmt = (r) => ui.rankSort === 'margin' ? r.margin.toFixed(1) + '%' : ui.rankSort === 'items' ? String(r.items) : inrShort(key(r));
  return `
    <div class="row no-print" style="justify-content:space-between;margin-bottom:12px">
      <div class="seg" role="group" aria-label="Sort by">
        ${[['net', 'Net profit'], ['revenue', 'Revenue'], ['margin', 'Margin'], ['items', 'Items']].map(([v, l]) => `<button data-act="rankSort" data-v="${v}" aria-pressed="${ui.rankSort === v}">${l}</button>`).join('')}
      </div>
      <div class="row"><button class="btn" data-act="exportCompare">${ICON.down} CSV</button><button class="btn" data-act="print">Print</button></div>
    </div>
    <h2 class="print-only h1">3dkaii event comparison</h2>
    <div class="panel"><div class="bars">${reps.map((r) => {
      const cls = r === best && reps.length > 1 ? 'best' : r === worst ? 'worst' : (key(r) < 0 ? 'neg' : 'pos');
      return barRow(r.ev.name, key(r), max, fmt(r), cls, min);
    }).join('')}</div></div>
    <div class="section"><div class="list rank">${reps.map((r) => `
      <button class="li ${r === best && reps.length > 1 ? 'best' : ''} ${r === worst ? 'worst' : ''}" data-act="openEvent" data-id="${r.ev.id}">
        <span class="grow"><span class="title" style="display:block">${esc(r.ev.name)} ${r === best && reps.length > 1 ? '<span class="tag cash">Best</span>' : ''}${r === worst ? '<span class="tag low">Worst</span>' : ''}</span>
          <span class="sub">${inr(r.revenue)} revenue · ${r.items} items · ${r.margin.toFixed(1)}% margin · ${inr(r.perDay)}/day</span></span>
        <span class="amt ${r.net < 0 ? 'danger-t' : ''}">${inr(r.net)}</span>
      </button>`).join('')}</div></div>`;
}

function viewEventDetail(ev) {
  const t = ui.eventTab;
  const isActive = ev.id === meta.activeEventId;
  return `
    <div class="row no-print" style="margin-bottom:10px">
      <button class="btn btn-ghost" data-act="closeEvent" style="padding-left:4px">${ICON.back} Events</button>
    </div>
    <div class="view-head"><div><h1 class="h1">${esc(ev.name)}</h1>
      <div class="muted">${esc(ev.location || 'No location')} · ${fmtDay(ev.startDate)}${ev.endDate && ev.endDate !== ev.startDate ? ' – ' + fmtDay(ev.endDate) : ''}</div></div>
      <div class="row no-print">
        <button class="btn" data-act="editEvent" data-id="${ev.id}">${ICON.edit} Edit</button>
        ${isActive ? '<span class="tag live">Active on this phone</span>' : `<button class="btn btn-ink" data-act="activate" data-id="${ev.id}">Sell here</button>`}
      </div></div>
    <div class="seg no-print" role="group" aria-label="Event section" style="margin-bottom:16px">
      <button data-act="eventTab" data-v="report" aria-pressed="${t === 'report'}">Report</button>
      <button data-act="eventTab" data-v="stock" aria-pressed="${t === 'stock'}">Opening stock</button>
      <button data-act="eventTab" data-v="expenses" aria-pressed="${t === 'expenses'}">Expenses</button>
    </div>
    ${t === 'stock' ? viewOpeningStock(ev) : t === 'expenses' ? viewExpenses(ev) : viewReport(ev)}`;
}

function viewReport(ev) {
  const r = report(ev);
  const maxDay = Math.max(1, ...r.days.map((d) => d.revenue));
  const maxSeller = Math.max(1, ...r.sellers.map((d) => d.revenue));
  return `
    <div class="row no-print" style="justify-content:flex-end;margin-bottom:12px">
      <button class="btn" data-act="exportReport" data-id="${ev.id}">${ICON.down} CSV</button>
      <button class="btn" data-act="print">Print summary</button>
    </div>
    <div class="stats">
      <div class="stat hero ${r.net < 0 ? 'neg' : ''}"><b>${inr(r.net)}</b><span>Net profit · ${r.margin.toFixed(1)}% margin</span></div>
      <div class="stat"><b>${inr(r.revenue)}</b><span>Revenue</span></div>
      <div class="stat"><b>${r.items}</b><span>Items sold</span></div>
      <div class="stat cash"><b>${inr(r.cash)}</b><span>Cash</span></div>
      <div class="stat upi"><b>${inr(r.upi)}</b><span>UPI</span></div>
      <div class="stat"><b>${inr(r.perDay)}</b><span>Revenue per day (${r.nDays} ${r.nDays === 1 ? 'day' : 'days'})</span></div>
    </div>
    <div class="two-col">
      <div class="section"><h2 class="h2">Profit</h2>
        <div class="panel"><dl class="kv">
          <dt>Revenue</dt><dd>${inr(r.revenue)}</dd>
          <dt>Cost of goods sold</dt><dd>−${inr(r.cogs)}</dd>
          <dt>Stall fee</dt><dd>−${inr(r.stallFee)}</dd>
          ${EXPENSE_TYPES.filter((x) => r.expByType[x]).map((x) => `<dt>${cap(x)}</dt><dd>−${inr(r.expByType[x])}</dd>`).join('')}
          <dt class="total">Net profit</dt><dd class="total ${r.net < 0 ? 'danger-t' : ''}">${inr(r.net)}</dd>
        </dl></div>
        ${r.cogs === 0 && r.revenue > 0 ? '<p class="muted small">Add cost prices to products to include cost of goods.</p>' : ''}
      </div>
      <div class="section"><h2 class="h2">Revenue by day</h2>
        ${r.days.length ? `<div class="panel"><div class="bars">${r.days.map((d) => barRow(fmtDay(d.day), d.revenue, maxDay, inrShort(d.revenue))).join('')}</div></div>` : '<p class="muted">No sales yet.</p>'}
      </div>
      <div class="section"><h2 class="h2">Best sellers</h2>
        ${r.best.length ? `<div class="list">${r.best.slice(0, 8).map((b) => `<div class="li"><span class="grow title">${esc(b.name)}</span><span class="muted">${b.qty} sold</span><span class="amt">${inr(b.revenue)}</span></div>`).join('')}</div>` : '<p class="muted">No sales yet.</p>'}
      </div>
      <div class="section"><h2 class="h2">By seller</h2>
        ${r.sellers.length ? `<div class="panel"><div class="bars">${r.sellers.map((x) => barRow(x.name, x.revenue, maxSeller, inrShort(x.revenue))).join('')}</div></div>` : '<p class="muted">No sales yet.</p>'}
      </div>
    </div>
    <div class="section"><h2 class="h2">Unsold stock to bring back</h2>
      ${!hasOpening(ev) ? '<p class="muted">Set opening stock for this event to track what comes back.</p>'
        : r.unsold.length ? `<div class="list">${r.unsold.map((u) => `<div class="li"><span class="grow"><span class="title" style="display:block">${esc(u.name)}</span>
          <span class="sub">Took ${u.open} · sold ${u.sold}</span></span><span class="amt">${u.left} back</span></div>`).join('')}
          <div class="li"><span class="grow title">Total</span><span class="amt">${sum(r.unsold, (u) => u.left)} items · ${inr(sum(r.unsold, (u) => u.left * u.price))}</span></div></div>`
          : '<p class="muted">Everything sold. Nothing to bring back.</p>'}
    </div>`;
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function viewOpeningStock(ev) {
  const list = products();
  const os = ev.openingStock || {};
  const sold = soldMap(eventSales(ev.id));
  if (!list.length) return `<div class="empty"><h2 class="h2">Add products first</h2><button class="btn btn-primary" data-act="newProduct">${ICON.plus} Add product</button></div>`;
  return `
    <div class="panel" style="margin-bottom:12px">
      <p style="margin:0 0 12px">How many of each product did you carry to this event? Selling is limited to this stock.</p>
      <div class="row"><button class="btn btn-primary grow" data-act="copyStock" data-id="${ev.id}">Copy from inventory</button>
        <button class="btn grow" data-act="clearStock" data-id="${ev.id}">Clear</button></div>
    </div>
    <form data-form="openingStock" data-id="${ev.id}">
      <div class="list">${list.map((p) => `
        <label class="os-row"><span><span class="title" style="display:block">${esc(p.name)}</span>
          <span class="sub muted small">${sold[p.id] ? `${sold[p.id]} sold here · ` : ''}${onHand(p)} in inventory</span></span>
          <input class="input" type="number" inputmode="numeric" min="0" name="${p.id}" value="${os[p.id] ?? ''}" placeholder="0" aria-label="Opening stock for ${esc(p.name)}"></label>`).join('')}
      </div>
      <button class="btn btn-ink btn-block" style="margin-top:14px">Save opening stock</button>
    </form>`;
}

function viewExpenses(ev) {
  const exps = eventExpenses(ev.id).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const total = num(ev.stallFee) + sum(exps, (x) => num(x.amount));
  return `
    <form class="panel" data-form="expense" data-id="${ev.id}" style="margin-bottom:14px">
      <h2 class="h2" style="margin-bottom:12px">Add expense</h2>
      <div class="chips" role="radiogroup" aria-label="Expense type" id="expTypes">
        ${EXPENSE_TYPES.map((x, i) => `<button type="button" data-act="expType" data-v="${x}" aria-pressed="${i === 0}">${cap(x)}</button>`).join('')}
      </div>
      <input type="hidden" name="type" value="rent">
      <div class="grid2" style="margin-top:10px">
        <label class="field"><span>Amount (₹)</span><input class="input" name="amount" type="number" inputmode="decimal" min="0" step="any" required></label>
        <label class="field"><span>Note</span><input class="input" name="note" type="text" placeholder="Optional"></label>
      </div>
      <label class="field"><span>Date</span><input class="input" name="date" type="date" value="${saleDay()}" max="${localDay()}" required></label>
      <button class="btn btn-ink btn-block">Add expense</button>
    </form>
    <div class="list">
      <div class="li"><span class="grow"><span class="title" style="display:block">Stall fee</span><span class="sub">Edit the event to change it</span></span><span class="amt">${inr(ev.stallFee)}</span></div>
      ${exps.map((x) => `<div class="li"><span class="grow"><span class="title" style="display:block">${cap(x.type || 'other')}</span>
        <span class="sub">${esc(x.note || '')}${x.note ? ' · ' : ''}${fmtDay(x.date)}</span></span>
        <span class="amt">${inr(x.amount)}</span>
        <button class="icon-btn danger" data-act="deleteExpense" data-id="${x.id}" aria-label="Delete expense">${ICON.trash}</button></div>`).join('')}
      <div class="li"><span class="grow title">Total expenses</span><span class="amt">${inr(total)}</span></div>
    </div>`;
}

function syncStatusHtml() {
  let line;
  if (!configured()) line = '<span class="tag">Not linked</span> Sales stay on this phone until you add the Script URL and key.';
  else if (syncState.error) line = `<span class="tag low">Error</span> ${esc(syncState.error)}`;
  else if (queue.length) line = `<span class="tag" style="background:#F08C00;color:#1c1400">${queue.length} pending</span> Waiting to upload.`;
  else line = '<span class="tag cash">Synced</span> Everything is in the Sheet.';
  return `${line}<br><span class="muted small">Last synced ${fmtAgo(meta.lastSyncAt)} · device ${esc(meta.deviceId)}</span>`;
}

function viewSettings() {
  const sl = sellers();
  return `<div class="settings">
    <div class="view-head"><h1 class="h1">Settings</h1></div>
    <div class="two-col" style="align-items:start">
    <div>
    <form class="panel" data-form="sync">
      <h2 class="h2">Google Sheet sync</h2>
      <label class="field"><span>Apps Script URL</span><input class="input" id="setUrl" name="url" type="url" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(meta.scriptUrl)}" autocomplete="off"></label>
      <label class="field"><span>Sync key</span><input class="input" id="setKey" name="key" type="password" value="${esc(meta.syncKey)}" autocomplete="off"></label>
      <p id="syncStatus" style="margin:0 0 14px">${syncStatusHtml()}</p>
      <div class="row"><button class="btn btn-ink grow">Save</button>
        <button class="btn grow" type="button" data-act="testConn">Test connection</button>
        <button class="btn grow" type="button" data-act="forceSync">Force sync now</button></div>
    </form>
    <form class="panel" data-form="sellers">
      <h2 class="h2">Sellers</h2>
      ${sl.map((s) => `<div class="seller-edit"><input class="input" id="seller_${s.id}" name="${s.id}" value="${esc(s.name)}" aria-label="Seller name" required>
        <button type="button" class="icon-btn danger" data-act="removeSeller" data-id="${s.id}" aria-label="Remove ${esc(s.name)}">${ICON.trash}</button></div>`).join('')}
      <div class="row" style="margin-top:6px"><button type="button" class="btn grow" data-act="addSeller">${ICON.plus} Add seller</button><button class="btn btn-ink grow">Save names</button></div>
    </form>
    </div><div>
    <div class="panel">
      <h2 class="h2">Look</h2>
      <div class="seg" role="group" aria-label="Theme">
        ${[['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<button data-act="theme" data-v="${v}" aria-pressed="${meta.theme === v}">${l}</button>`).join('')}
      </div>
    </div>
    <form class="panel" data-form="password">
      <h2 class="h2">Password</h2>
      <label class="field"><span>Current password</span><input class="input" name="cur" type="password" autocomplete="current-password" required></label>
      <label class="field"><span>New password</span><input class="input" name="next" type="password" autocomplete="new-password" minlength="4" required></label>
      <button class="btn btn-ink btn-block">Change password on this phone</button>
      <p class="muted small" style="margin:10px 0 0">To change it for every phone, set PASSWORD_HASH in app.js (see README).</p>
    </form>
    <div class="panel">
      <h2 class="h2">Backup</h2>
      <div class="stack">
        <button class="btn" data-act="exportJson">${ICON.down} Export all data (JSON)</button>
        <button class="btn" data-act="exportSales">${ICON.down} Export sales (CSV)</button>
        <label class="btn" style="cursor:pointer">Import JSON backup<input type="file" accept="application/json,.json" data-act-change="importJson" hidden></label>
        <button class="btn btn-danger" data-act="resetLocal">Reset data on this phone</button>
      </div>
    </div>
    <div class="panel">
      <h2 class="h2">This phone</h2>
      <div class="row"><button class="btn grow" data-act="pickSeller">Switch seller</button><button class="btn grow" data-act="logout">Log out</button></div>
    </div>
    </div></div></div>`;
}

/* ================= Sheets (modals) ================= */
let sheetResolve = null;
function openSheet(html) {
  const w = $('#sheet');
  $('.sheet', w).innerHTML = html;
  w.hidden = false;
  const f = $('.sheet [autofocus]', w) || $('.sheet input, .sheet button', w);
  if (f && matchMedia('(min-width: 900px)').matches) f.focus();
}
function closeSheet(result) {
  $('#sheet').hidden = true;
  $('#sheet .sheet').innerHTML = '';
  if (sheetResolve) { const r = sheetResolve; sheetResolve = null; r(result); }
  render();
}
function confirmSheet(title, body, okLabel, danger) {
  return new Promise((resolve) => {
    openSheet(`<h2 class="h2">${esc(title)}</h2>${body ? `<p>${body}</p>` : ''}
      <div class="sheet-actions"><button class="btn" data-act="close">Cancel</button>
      <button class="btn ${danger ? 'btn-danger' : 'btn-ink'}" data-act="confirmOk">${esc(okLabel)}</button></div>`);
    sheetResolve = resolve;
  });
}

function productSheet(p) {
  const isNew = !p;
  p = p || { name: '', price: '', cost: '', qty: 0, category: '' };
  const cats = [...new Set(products().map((x) => x.category).filter(Boolean))];
  const left = isNew ? '' : onHand(p);
  openSheet(`<form data-form="product" data-id="${isNew ? '' : p.id}">
    <h2 class="h2">${isNew ? 'Add product' : 'Edit product'}</h2>
    <label class="field"><span>Name</span><input class="input" name="name" value="${esc(p.name)}" required autofocus></label>
    <div class="grid2">
      <label class="field"><span>Selling price (₹)</span><input class="input" name="price" type="number" inputmode="decimal" min="0" step="any" value="${esc(p.price)}" required></label>
      <label class="field"><span>Cost price (₹, optional)</span><input class="input" name="cost" type="number" inputmode="decimal" min="0" step="any" value="${esc(p.cost || '')}"></label>
      <label class="field"><span>Stock left now</span><input class="input" name="left" type="number" inputmode="numeric" min="0" step="1" value="${left}" required></label>
      <label class="field"><span>Category</span><input class="input" name="category" list="catList" value="${esc(p.category || '')}" placeholder="e.g. Keychains"></label>
    </div>
    <datalist id="catList">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
    <div class="field"><span>Photo (stays on this phone)</span>
      <div class="photo-pick"><span class="thumb" id="photoPrev">${photos[p.id] ? `<img src="${photos[p.id]}" alt="">` : esc(initials(p.name || '+'))}</span>
        <label class="btn" style="cursor:pointer">Choose photo<input type="file" accept="image/*" data-act-change="photo" hidden></label>
        <button type="button" class="btn btn-ghost" data-act="removePhoto">Remove</button></div>
      <input type="hidden" name="photo" value="${photos[p.id] ? 'keep' : ''}">
    </div>
    <div class="sheet-actions">
      ${isNew ? '<button type="button" class="btn" data-act="close">Cancel</button>' : `<button type="button" class="btn btn-danger" data-act="deleteProduct" data-id="${p.id}">Delete</button>`}
      <button class="btn btn-primary">${isNew ? 'Add product' : 'Save'}</button>
    </div>
  </form>`);
}
let pendingPhoto = null;

function eventSheet(ev) {
  const isNew = !ev;
  ev = ev || { name: '', location: '', startDate: localDay(), endDate: localDay(), stallFee: '', notes: '' };
  openSheet(`<form data-form="event" data-id="${isNew ? '' : ev.id}">
    <h2 class="h2">${isNew ? 'New event' : 'Edit event'}</h2>
    <label class="field"><span>Event name</span><input class="input" name="name" value="${esc(ev.name)}" placeholder="e.g. Comic Con Delhi" required autofocus></label>
    <label class="field"><span>Location</span><input class="input" name="location" value="${esc(ev.location)}"></label>
    <div class="grid2">
      <label class="field"><span>Start date</span><input class="input" name="startDate" type="date" value="${esc(ev.startDate)}" required></label>
      <label class="field"><span>End date</span><input class="input" name="endDate" type="date" value="${esc(ev.endDate)}" required></label>
    </div>
    <label class="field"><span>Stall fee (₹)</span><input class="input" name="stallFee" type="number" inputmode="decimal" min="0" step="any" value="${esc(ev.stallFee)}"></label>
    <label class="field"><span>Notes</span><textarea class="input" name="notes">${esc(ev.notes)}</textarea></label>
    <div class="sheet-actions">
      ${isNew ? '<button type="button" class="btn" data-act="close">Cancel</button>' : `<button type="button" class="btn btn-danger" data-act="deleteEvent" data-id="${ev.id}">Delete</button>`}
      <button class="btn btn-primary">${isNew ? 'Create event' : 'Save'}</button>
    </div></form>`);
}

function sellSheet(pid) {
  const p = db.products[pid];
  if (!p) return;
  const left = stockLeft(pid);
  if (left <= 0) { toast(p.name + ' is sold out.', 'err'); buzz([60, 40, 60]); return; }
  openSheet(`<form data-form="sellCustom" data-id="${pid}">
    <h2 class="h2">${esc(p.name)}</h2>
    <p class="muted" style="margin-top:-8px">${inr(p.price)} each · ${left} left</p>
    <div class="field"><span>Quantity</span>
      <div class="stepper" style="width:max-content"><button type="button" data-act="sheetQty" data-d="-1" aria-label="One less">−</button>
      <output id="sqOut">${Math.min(ui.sellQty, left)}</output><button type="button" data-act="sheetQty" data-d="1" data-max="${left}" aria-label="One more">+</button></div>
      <input type="hidden" name="qty" value="${Math.min(ui.sellQty, left)}"></div>
    <div class="grid2">
      <label class="field"><span>Price each (₹)</span><input class="input" name="price" type="number" inputmode="decimal" min="0" step="any" value="${num(p.price)}"></label>
      <label class="field"><span>Discount on total (₹)</span><input class="input" name="discount" type="number" inputmode="decimal" min="0" step="any" placeholder="0"></label>
    </div>
    <div class="seg pay" role="group" aria-label="Payment" style="width:100%">
      <button type="button" data-act="sheetPay" data-v="cash" aria-pressed="${ui.payment === 'cash'}">Cash</button>
      <button type="button" data-act="sheetPay" data-v="upi" aria-pressed="${ui.payment === 'upi'}">UPI</button></div>
    <input type="hidden" name="payment" value="${ui.payment}">
    <div class="sheet-actions"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn btn-primary">Sell</button></div>
  </form>`);
}

function dayPickerSheet() {
  const today = localDay();
  const ev = activeEvent();
  const quick = [today, addDays(today, -1)];
  // Offer every day of the active event up to today (capped at a week) as one-tap choices.
  if (ev && parseDay(ev.startDate)) {
    const end = ev.endDate && ev.endDate < today ? ev.endDate : today;
    for (let d = ev.startDate, n = 0; d <= end && n < 7; d = addDays(d, 1), n++) if (!quick.includes(d)) quick.push(d);
  }
  quick.sort().reverse();
  const outside = ev && parseDay(ev.startDate) && (saleDay() < ev.startDate || (ev.endDate && saleDay() > ev.endDate));
  openSheet(`<form data-form="pickDay">
    <h2 class="h2">Which day are you selling for?</h2>
    <p class="muted" style="margin-top:-8px">Pick a past date to enter sales you missed. It goes back to today when the app is reopened.</p>
    <div class="chips" role="group" aria-label="Quick dates" style="flex-wrap:wrap">
      ${quick.map((d) => `<button type="button" data-act="quickDay" data-v="${d}" aria-pressed="${d === saleDay()}">${esc(dayLabel(d))}</button>`).join('')}
    </div>
    <label class="field" style="margin-top:10px"><span>Or any date</span><input class="input" name="day" type="date" value="${saleDay()}" max="${today}" required></label>
    ${outside ? `<p class="danger-t small">This date is outside ${esc(ev.name)} (${esc(fmtDay(ev.startDate))} – ${esc(fmtDay(ev.endDate))}).</p>` : ''}
    <div class="sheet-actions"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn btn-primary">Use this date</button></div>
  </form>`);
}

function setSaleDay(day) {
  if (!SAFE_DAY.test(day) || day > localDay()) { toast('Pick today or an earlier date.', 'err'); return false; }
  ui.pickedDay = day === localDay() ? '' : day;
  return true;
}

function sellerSheet() {
  openSheet(`<h2 class="h2">Who is selling on this phone?</h2>
    <div class="seller-pick">${sellers().map((s) => `<button class="btn" data-act="setSeller" data-id="${s.id}" aria-pressed="${s.id === session.sellerId}">${esc(s.name)}</button>`).join('')}</div>`);
}

/* ================= Selling ================= */
function sell(pid, qty, opts = {}) {
  const ev = activeEvent();
  const p = db.products[pid];
  if (!ev || !p) return;
  const seller = currentSeller();
  if (!seller) { sellerSheet(); return; }
  const left = stockLeft(pid);
  if (left <= 0) { toast(p.name + ' is sold out.', 'err'); buzz([60, 40, 60]); return; }
  if (qty > left) { toast(`Only ${left} of ${p.name} left.`, 'err'); buzz([60, 40, 60]); return; }
  const unit = opts.price != null ? num(opts.price) : num(p.price);
  const amount = Math.max(0, unit * qty - num(opts.discount));
  const payment = opts.payment || ui.payment;
  const s = save('sales', {
    id: uuid(), eventId: ev.id, productId: p.id, productName: p.name, category: p.category || '',
    qty, unitPrice: unit, listPrice: num(p.price), amount, cost: num(p.cost), payment,
    seller: seller.name, sellerId: seller.id, deviceId: meta.deviceId, day: saleDay(), createdAt: nowISO(), deleted: false,
  });
  meta.undo.push(s.id);
  meta.undo = meta.undo.slice(-30);
  ui.sellQty = 1;
  ui.payment = 'cash'; // every sale starts on Cash so a forgotten UPI toggle never sticks
  saveMeta();
  buzz(35);
  toast(`Sold ${qty} × ${p.name} · ${inr(amount)} ${payment === 'upi' ? 'UPI' : 'Cash'}${isBackdated() ? ' · ' + fmtDayShort(saleDay()) : ''}`, payment === 'upi' ? 'upi' : 'ok');
  render();
  const card = $(`[data-sell="${CSS.escape(pid)}"]`);
  if (card) { card.classList.remove('flash'); void card.offsetWidth; card.classList.add('flash'); }
}

function undoLast() {
  const s = lastUndoable();
  if (!s) return;
  softDelete('sales', s.id);
  meta.undo = meta.undo.filter((id) => id !== s.id);
  saveMeta();
  buzz([20, 30, 20]);
  toast(`Undone: ${s.productName} ×${s.qty}`);
  render();
}

/* ================= Actions ================= */
const ACTIONS = {
  go: (el, e) => { e.preventDefault(); go(el.dataset.view); },
  close: () => closeSheet(false),
  confirmOk: () => closeSheet(true),
  syncNow: () => syncNow(true),
  // Uploads anything pending, then re-downloads the whole Sheet.
  forceSync: async () => { saveSyncFields(); meta.lastPull = ''; saveMeta(); await syncNow(true); render(); },
  testConn: async () => {
    saveSyncFields();
    if (!configured()) { toast('Enter an https Script URL and the sync key.', 'err'); return; }
    try { await api('GET', { action: 'ping' }); syncState.error = ''; toast('Connected to the Sheet', 'ok'); }
    catch (e) { syncState.error = e.message; toast(e.message, 'err'); }
    renderSync();
  },
  pay: (el) => { ui.payment = el.dataset.v; render(); },
  qty: (el) => { ui.sellQty = Math.max(1, Math.min(99, ui.sellQty + Number(el.dataset.d))); render(); },
  sellCat: (el) => { ui.cat = el.dataset.v; render(); },
  stockCat: (el) => { ui.stockCat = el.dataset.v; render(); },
  undo: undoLast,
  pickSeller: sellerSheet,
  setSeller: (el) => { session.sellerId = el.dataset.id; saveSession(); closeSheet(); toast('Selling as ' + db.sellers[el.dataset.id].name); },
  newProduct: () => { pendingPhoto = null; productSheet(null); },
  editProduct: (el) => { pendingPhoto = null; productSheet(db.products[el.dataset.id]); },
  removePhoto: () => { pendingPhoto = ''; $('#photoPrev').textContent = '+'; $('[name=photo]').value = ''; },
  deleteProduct: async (el) => {
    const p = db.products[el.dataset.id];
    const ok = await confirmSheet(`Delete ${p.name}?`, 'Past sales stay in reports. The product disappears from Sell and Stock on every phone.', 'Delete product', true);
    if (!ok) return;
    softDelete('products', p.id); delete photos[p.id]; store.set(LS.photos, photos); toast('Product deleted'); render();
  },
  newEvent: () => eventSheet(null),
  editEvent: (el) => eventSheet(db.events[el.dataset.id]),
  deleteEvent: async (el) => {
    const ev = db.events[el.dataset.id];
    const n = eventSales(ev.id).length;
    const ok = await confirmSheet(`Delete ${ev.name}?`, n ? `Its ${n} sales will be hidden from reports.` : 'This event has no sales.', 'Delete event', true);
    if (!ok) return;
    softDelete('events', ev.id);
    if (meta.activeEventId === ev.id) { meta.activeEventId = ''; saveMeta(); }
    ui.openEvent = ''; toast('Event deleted'); render();
  },
  activate: (el) => { meta.activeEventId = el.dataset.id; saveMeta(); ui.search = ''; ui.cat = ''; toast('Selling at ' + db.events[el.dataset.id].name, 'ok'); go('sell'); },
  openEvent: (el) => { ui.view = 'events'; ui.openEvent = el.dataset.id; ui.eventTab = el.dataset.tab || 'report'; render(); window.scrollTo(0, 0); },
  closeEvent: () => { ui.openEvent = ''; render(); },
  eventTab: (el) => { ui.eventTab = el.dataset.v; render(); },
  eventsTab: (el) => { ui.eventsTab = el.dataset.v; render(); },
  rankSort: (el) => { ui.rankSort = el.dataset.v; render(); },
  copyStock: (el) => {
    const ev = db.events[el.dataset.id];
    const soldEv = soldMap(eventSales(ev.id));
    const soldAll = soldMap(liveSales());
    const os = {};
    for (const p of products()) {
      const carried = onHand(p, soldAll) + (soldEv[p.id] || 0);
      if (carried > 0) os[p.id] = carried;
    }
    save('events', Object.assign({}, ev, { openingStock: os }));
    toast(`Copied ${Object.keys(os).length} products from inventory`, 'ok'); render();
  },
  clearStock: async (el) => {
    const ok = await confirmSheet('Clear opening stock?', 'Selling will fall back to the whole inventory.', 'Clear', true);
    if (!ok) return;
    const ev = db.events[el.dataset.id];
    save('events', Object.assign({}, ev, { openingStock: {} })); render();
  },
  expType: (el) => {
    $$('#expTypes button').forEach((b) => b.setAttribute('aria-pressed', b === el));
    el.closest('form').elements.type.value = el.dataset.v;
  },
  deleteExpense: async (el) => {
    const ok = await confirmSheet('Delete this expense?', '', 'Delete', true);
    if (ok) { softDelete('expenses', el.dataset.id); render(); }
  },
  deleteSale: async (el) => {
    const s = db.sales[el.dataset.id];
    const ok = await confirmSheet('Delete this sale?', `${esc(s.productName)} ×${s.qty} · ${inr(s.amount)} by ${esc(s.seller)}. Stock goes back up on every phone.`, 'Delete sale', true);
    if (!ok) return;
    softDelete('sales', s.id); toast('Sale deleted'); render();
  },
  closeDay: async () => {
    const ev = activeEvent();
    const day = saleDay();
    const sales = liveSales().filter((s) => s.day === day && (!ev || s.eventId === ev.id));
    const s = summarize(sales);
    const ok = await confirmSheet(isBackdated() ? `Close ${fmtDayShort(day)}?` : 'Close the day?', `Saves the summary for ${esc(fmtDay(day))}: ${inr(s.revenue)} from ${s.items} items (Cash ${inr(s.cash)}, UPI ${inr(s.upi)}). You can keep selling after.`, 'Close day');
    if (!ok) return;
    const id = (ev ? ev.id : 'all') + '_' + day;
    save('days', {
      id, eventId: ev ? ev.id : '', day, closedBy: currentSeller() ? currentSeller().name : '', closedAt: nowISO(),
      summary: { revenue: s.revenue, items: s.items, cash: s.cash, upi: s.upi, count: s.count, sellers: s.sellers, best: s.best.slice(0, 5) },
    });
    toast('Day closed and saved', 'ok'); render();
  },
  sheetQty: (el) => {
    const f = el.closest('form');
    const max = Number($('[data-max]', f).dataset.max);
    const v = Math.max(1, Math.min(max, Number(f.elements.qty.value) + Number(el.dataset.d)));
    f.elements.qty.value = v; $('#sqOut').textContent = v;
  },
  sheetPay: (el) => {
    const f = el.closest('form');
    $$('[data-act=sheetPay]', f).forEach((b) => b.setAttribute('aria-pressed', b === el));
    f.elements.payment.value = el.dataset.v;
  },
  theme: (el) => { meta.theme = el.dataset.v; saveMeta(); applyTheme(); render(); },
  addSeller: () => {
    const order = Math.max(0, ...sellers().map((s) => num(s.order))) + 1;
    const s = save('sellers', { id: uuid(), name: 'Seller ' + order, order });
    render();
    const inp = document.getElementById('seller_' + s.id);
    if (inp) { inp.focus(); inp.select(); }
  },
  removeSeller: async (el) => {
    if (sellers().length <= 1) { toast('Keep at least one seller.', 'err'); return; }
    const s = db.sellers[el.dataset.id];
    const ok = await confirmSheet(`Remove ${s.name}?`, 'Their past sales stay in reports.', 'Remove', true);
    if (ok) { softDelete('sellers', s.id); render(); }
  },
  exportJson: () => download(`3dkaii-backup-${localDay()}.json`, JSON.stringify({ app: '3dkaii-stall', version: 1, exportedAt: nowISO(), data: db, photos }), 'application/json'),
  exportSales: () => {
    const rows = [['Sale date', 'Entered at', 'Event', 'Product', 'Category', 'Qty', 'Unit price', 'Amount', 'Cost each', 'Payment', 'Seller', 'Deleted', 'Sale ID']];
    Object.values(db.sales).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).forEach((s) => rows.push([
      s.day, new Date(s.createdAt).toLocaleString('en-IN'), db.events[s.eventId] ? db.events[s.eventId].name : '', s.productName, s.category, s.qty, s.unitPrice, s.amount, s.cost, s.payment === 'upi' ? 'UPI' : 'Cash', s.seller, s.deleted ? 'yes' : '', s.id]));
    download(`3dkaii-sales-${localDay()}.csv`, toCsv(rows), 'text/csv');
  },
  exportReport: (el) => {
    const r = report(db.events[el.dataset.id]);
    const rows = [['3dkaii event report'], ['Event', r.ev.name], ['Location', r.ev.location], ['Dates', r.ev.startDate, r.ev.endDate], [],
      ['Revenue', r.revenue], ['Items sold', r.items], ['Cash', r.cash], ['UPI', r.upi], ['Cost of goods sold', r.cogs], ['Stall fee', r.stallFee],
      ...EXPENSE_TYPES.filter((x) => r.expByType[x]).map((x) => [cap(x), r.expByType[x]]),
      ['Total expenses', r.expenses], ['Net profit', r.net], ['Margin %', r.margin.toFixed(1)], ['Revenue per day', Math.round(r.perDay)], [],
      ['Best sellers', 'Qty', 'Revenue'], ...r.best.map((b) => [b.name, b.qty, b.revenue]), [],
      ['Seller', 'Items', 'Revenue'], ...r.sellers.map((s) => [s.name, s.items, s.revenue]), [],
      ['Day', 'Items', 'Revenue'], ...r.days.map((d) => [d.day, d.items, d.revenue]), [],
      ['Unsold to bring back', 'Took', 'Sold', 'Left'], ...r.unsold.map((u) => [u.name, u.open, u.sold, u.left])];
    download(`3dkaii-${slug(r.ev.name)}-report.csv`, toCsv(rows), 'text/csv');
  },
  exportCompare: () => {
    const rows = [['Rank', 'Event', 'Start', 'End', 'Revenue', 'Items', 'Cash', 'UPI', 'COGS', 'Expenses', 'Net profit', 'Margin %', 'Revenue per day']];
    events().map(report).sort((a, b) => b.net - a.net).forEach((r, i) => rows.push([i + 1, r.ev.name, r.ev.startDate, r.ev.endDate, r.revenue, r.items, r.cash, r.upi, r.cogs, r.expenses, r.net, r.margin.toFixed(1), Math.round(r.perDay)]));
    download(`3dkaii-event-comparison-${localDay()}.csv`, toCsv(rows), 'text/csv');
  },
  print: () => window.print(),
  resetLocal: async () => {
    const a = await confirmSheet('Reset data on this phone?', 'Removes all products, events and sales stored on this phone. The Google Sheet is not touched.', 'Continue', true);
    if (!a) return;
    const pending = queue.length ? `<b>${queue.length} changes have not reached the Sheet yet and will be lost.</b> ` : '';
    const b = await confirmSheet('Are you sure?', pending + 'Export a backup first if unsure.', 'Reset this phone', true);
    if (!b) return;
    db = emptyDb(); queue = []; photos = {}; meta.lastPull = ''; meta.undo = []; meta.activeEventId = '';
    seedSellers(); saveDb(); saveQueue(); store.set(LS.photos, photos); saveMeta();
    toast('This phone was reset. Pulling from the Sheet…'); render(); syncNow(false);
  },
  logout: () => { session.loggedIn = false; saveSession(); showGate(); },
  pickDay: dayPickerSheet,
  quickDay: (el) => { if (setSaleDay(el.dataset.v)) { closeSheet(); toast(isBackdated() ? 'Now recording sales for ' + fmtDayShort(saleDay()) : 'Back to today'); } },
  backToToday: () => { ui.pickedDay = ''; toast('Back to today'); render(); },
};

const FORMS = {
  pickDay: (f) => {
    if (!setSaleDay(f.elements.day.value)) return;
    closeSheet();
    toast(isBackdated() ? 'Now recording sales for ' + fmtDayShort(saleDay()) : 'Back to today');
  },
  product: (f) => {
    const id = f.dataset.id;
    const old = id ? db.products[id] : null;
    const v = Object.fromEntries(new FormData(f));
    const rec = Object.assign({}, old || { id: uuid() }, {
      name: v.name.trim(), price: num(v.price), cost: num(v.cost), category: v.category.trim(),
    });
    // The user types stock left; we store total units owned so remote sales keep subtracting correctly.
    const sold = old ? (soldMap(liveSales())[old.id] || 0) : 0;
    rec.qty = Math.round(num(v.left)) + sold;
    save('products', rec);
    if (pendingPhoto !== null) {
      if (pendingPhoto) photos[rec.id] = pendingPhoto; else delete photos[rec.id];
      store.set(LS.photos, photos);
    }
    pendingPhoto = null;
    closeSheet();
    toast(old ? 'Product saved' : 'Product added', 'ok');
  },
  event: (f) => {
    const id = f.dataset.id;
    const old = id ? db.events[id] : null;
    const v = Object.fromEntries(new FormData(f));
    if (v.endDate < v.startDate) { toast('End date is before the start date.', 'err'); return; }
    const rec = save('events', Object.assign({}, old || { id: uuid(), openingStock: {} }, {
      name: v.name.trim(), location: v.location.trim(), startDate: v.startDate, endDate: v.endDate, stallFee: num(v.stallFee), notes: v.notes.trim(),
    }));
    if (!old && !activeEvent()) { meta.activeEventId = rec.id; saveMeta(); }
    if (!old) { ui.view = 'events'; ui.openEvent = rec.id; ui.eventTab = 'stock'; }
    closeSheet();
    toast(old ? 'Event saved' : 'Event created. Now load its stock.', 'ok');
  },
  openingStock: (f) => {
    const ev = db.events[f.dataset.id];
    const os = {};
    for (const [pid, val] of new FormData(f)) { const n = Math.round(num(val)); if (n > 0) os[pid] = n; }
    save('events', Object.assign({}, ev, { openingStock: os }));
    toast('Opening stock saved', 'ok'); render();
  },
  expense: (f) => {
    const v = Object.fromEntries(new FormData(f));
    if (!(num(v.amount) > 0)) { toast('Enter an amount.', 'err'); return; }
    if (!SAFE_DAY.test(v.date) || v.date > localDay()) { toast('Pick a date that is today or earlier.', 'err'); return; }
    save('expenses', { id: uuid(), eventId: f.dataset.id, type: v.type, amount: num(v.amount), note: v.note.trim(), date: v.date, createdAt: nowISO(), seller: currentSeller() ? currentSeller().name : '' });
    toast('Expense added', 'ok'); render();
  },
  sellCustom: (f) => {
    const v = Object.fromEntries(new FormData(f));
    const pid = f.dataset.id;
    $('#sheet').hidden = true; $('#sheet .sheet').innerHTML = '';
    sell(pid, Math.max(1, Math.round(num(v.qty))), { price: v.price === '' ? null : num(v.price), discount: num(v.discount), payment: v.payment });
  },
  sync: () => { saveSyncFields(); toast('Sync settings saved', 'ok'); syncNow(false); render(); },
  sellers: (f) => {
    let changed = 0;
    for (const [id, name] of new FormData(f)) {
      const s = db.sellers[id];
      if (s && name.trim() && s.name !== name.trim()) { save('sellers', Object.assign({}, s, { name: name.trim() })); changed++; }
    }
    toast(changed ? 'Seller names saved' : 'No changes', changed ? 'ok' : ''); render();
  },
  password: async (f) => {
    const v = Object.fromEntries(new FormData(f));
    if (await sha256Hex(v.cur) !== passwordHash()) { toast('Current password is wrong.', 'err'); return; }
    meta.passwordHash = await sha256Hex(v.next); saveMeta(); f.reset();
    session.hash = passwordHash(); saveSession();
    toast('Password changed on this phone', 'ok');
  },
};

function saveSyncFields() {
  const u = $('#setUrl'), k = $('#setKey');
  if (u) meta.scriptUrl = u.value.trim();
  if (k) meta.syncKey = k.value.trim();
  syncState.error = '';
  saveMeta();
}

const CHANGES = {
  photo: async (input) => {
    const file = input.files[0];
    if (!file) return;
    try {
      pendingPhoto = await compressImage(file, 240, 0.72);
      $('#photoPrev').innerHTML = `<img src="${pendingPhoto}" alt="">`;
      $('[name=photo]').value = 'new';
    } catch { toast('Could not read that photo.', 'err'); }
  },
  importJson: async (input) => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); } catch { toast('That file is not a valid JSON backup.', 'err'); return; }
    if (!data || data.app !== '3dkaii-stall' || !data.data) { toast('That file is not a 3dkaii backup.', 'err'); return; }
    const ok = await confirmSheet('Import this backup?', `Exported ${esc(new Date(data.exportedAt).toLocaleString('en-IN'))}. Newer records win; nothing newer on this phone is overwritten.`, 'Import');
    if (!ok) return;
    let n = 0;
    for (const t of Object.keys(TABLES)) {
      for (const raw of Object.values(data.data[t] || {})) {
        const rec = coerce(t, raw);
        if (mergeRecord(t, rec)) { n++; if (rec.updatedAt !== EPOCH) { const k = t + ':' + rec.id; if (!queue.includes(k)) queue.push(k); } }
      }
    }
    for (const [pid, src] of Object.entries(data.photos || {})) {
      if (SAFE_ID.test(pid) && SAFE_PHOTO.test(String(src))) photos[pid] = src;
    }
    saveDb(); saveQueue(); store.set(LS.photos, photos);
    toast(`Imported ${n} records`, 'ok'); render(); scheduleFlush(300);
  },
};

function compressImage(file, max, quality) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
    img.src = url;
  });
}

/* ================= Events wiring ================= */
let press = null;
let suppressClick = false;

document.addEventListener('pointerdown', (e) => {
  const card = e.target.closest('[data-sell]');
  if (!card || e.button > 0) return;
  suppressClick = false;
  press = {
    x: e.clientX, y: e.clientY,
    t: setTimeout(() => { suppressClick = true; press = null; buzz(15); sellSheet(card.dataset.sell); }, 480),
  };
});
const cancelPress = () => { if (press) { clearTimeout(press.t); press = null; } };
document.addEventListener('pointermove', (e) => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) cancelPress(); });
document.addEventListener('pointerup', cancelPress);
document.addEventListener('pointercancel', cancelPress);
document.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-sell]')) e.preventDefault(); });

document.addEventListener('click', (e) => {
  const card = e.target.closest('[data-sell]');
  if (card) {
    if (suppressClick) { suppressClick = false; return; }
    sell(card.dataset.sell, ui.sellQty);
    return;
  }
  const el = e.target.closest('[data-act]');
  if (el && ACTIONS[el.dataset.act]) ACTIONS[el.dataset.act](el, e);
});

document.addEventListener('submit', (e) => {
  const f = e.target.closest('[data-form]');
  if (!f) return;
  e.preventDefault();
  if (FORMS[f.dataset.form]) FORMS[f.dataset.form](f);
});

document.addEventListener('change', (e) => {
  const a = e.target.dataset.actChange;
  if (a && CHANGES[a]) CHANGES[a](e.target);
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'sellSearch') { ui.search = e.target.value; render(); }
  if (e.target.id === 'stockSearch') { ui.stockSearch = e.target.value; render(); }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(false);
});

window.addEventListener('beforeprint', () => document.body.classList.add('printing'));
window.addEventListener('afterprint', () => document.body.classList.remove('printing'));

/* ================= Theme ================= */
function applyTheme() {
  const root = document.documentElement;
  if (meta.theme === 'auto') delete root.dataset.theme; else root.dataset.theme = meta.theme;
  const dark = meta.theme === 'dark' || (meta.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  $('#themeColor').setAttribute('content', dark ? '#0C131B' : '#EEF1F4');
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

/* ================= Gate (login + seller) ================= */
function showGate() {
  $('#app').hidden = true;
  const g = $('#gate');
  g.hidden = false;
  if (!session.loggedIn) {
    g.innerHTML = `<form class="gate-card" data-gate="login">
      <span class="brand">3dkaii</span>
      <p>Stall tool. Enter the team password to start selling on this phone.</p>
      <label class="field"><span>Password</span><input class="input" id="gatePw" type="password" autocomplete="current-password" required autofocus></label>
      <button class="btn btn-primary btn-block">Unlock</button>
      <p class="muted small" id="gateMsg" role="alert" style="margin-top:12px"></p>
    </form>`;
    $('#gatePw').focus();
  } else {
    g.innerHTML = `<div class="gate-card"><span class="brand">3dkaii</span>
      <p>Who is selling on this phone? Every sale is tagged with this name.</p>
      <div class="seller-pick">${sellers().map((s) => `<button class="btn" data-gate-seller="${s.id}">${esc(s.name)}</button>`).join('')}</div>
      <p class="muted small" style="margin-top:14px">Rename sellers later in Settings.</p></div>`;
  }
}

$('#gate').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = $('#gatePw').value;
  const h = await sha256Hex(pw);
  if (h === passwordHash()) {
    session.loggedIn = true; session.hash = h; saveSession(); boot();
  } else {
    $('#gateMsg').textContent = 'Wrong password. Ask the stall owner for it.';
    buzz([60, 40, 60]);
    $('#gatePw').select();
  }
});
$('#gate').addEventListener('click', (e) => {
  const b = e.target.closest('[data-gate-seller]');
  if (!b) return;
  session.sellerId = b.dataset.gateSeller; saveSession(); boot();
});

let syncStarted = false;
const passwordHash = () => meta.passwordHash || CONFIG.PASSWORD_HASH;

function boot() {
  applyTheme();
  // A changed password logs out every phone that unlocked with the old one.
  if (session.loggedIn && session.hash !== passwordHash()) { session.loggedIn = false; saveSession(); }
  if (!session.loggedIn || !currentSeller()) { showGate(); if (session.loggedIn && !syncStarted) { syncStarted = true; startSync(); } return; }
  $('#gate').hidden = true;
  $('#app').hidden = false;
  render();
  if (!syncStarted) { syncStarted = true; startSync(); }
}

// Other tabs/windows on the same phone write the same storage; keep them in step.
window.addEventListener('storage', (e) => {
  if (e.key === LS.data) { db = Object.assign(emptyDb(), store.get(LS.data, {})); softRender(); }
  if (e.key === LS.queue) { queue = store.get(LS.queue, []); renderSync(); }
});

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => { /* offline install not available */ }));
}

applyTheme();
boot();
