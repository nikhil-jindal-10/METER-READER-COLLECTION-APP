/* EDD II Orai – Field App (PWA)
 * Forms: 1) Mobile collection  2) Duplicate consumer  3) Wrong tariff (with photos)
 * Works offline: consumer list + unsent entries are kept on the phone.
 */
'use strict';

const CFG = window.APP_CONFIG || {};
const SCRIPT_URL = (CFG.SCRIPT_URL || '').trim();
const APP_VERSION = '3.6.1';
const APP_NAME = 'Meter reader kuthond';

/* ====================== small helpers ====================== */
const $app = document.getElementById('app');
const $title = document.getElementById('title');
const $back = document.getElementById('backBtn');
const $net = document.getElementById('net');
document.getElementById('ver').textContent = 'v' + APP_VERSION;

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
let toastTimer;
function toast(msg, ms = 2500) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.style.display = 'block';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.style.display = 'none'; }, ms);
}
function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
}
function nowStr(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function todayStr() { return nowStr().slice(0, 10); }
function pad10(s) { s = String(s || '').replace(/\D/g, ''); return s ? s.padStart(10, '0') : ''; }
function validMobile(m) { return /^[6-9]\d{9}$/.test(m) && !/^(\d)\1{9}$/.test(m); }
function setTitle(t, showBack) { $title.textContent = t; $back.classList.toggle('hidden', !showBack); }

/* ====================== storage (IndexedDB) ====================== */
let _db;
function idb() {
  if (_db) return Promise.resolve(_db);
  return new Promise((res, rej) => {
    const r = indexedDB.open('edd2-field', 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('records')) {
        const s = db.createObjectStore('records', { keyPath: 'id' });
        s.createIndex('status', 'status');
      }
    };
    r.onsuccess = () => { _db = r.result; res(_db); };
    r.onerror = () => rej(r.error);
  });
}
async function tx(store, mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then(v => { out = v; });
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}
const req2p = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const kvGet = k => tx('kv', 'readonly', s => req2p(s.get(k)));
const kvSet = (k, v) => tx('kv', 'readwrite', s => { s.put(v, k); });
const recPut = r => {
  if (typeof LOCAL_RECS !== 'undefined') { const i = LOCAL_RECS.findIndex(x => x.id === r.id); if (i >= 0) LOCAL_RECS[i] = r; else LOCAL_RECS.push(r); }
  return tx('records', 'readwrite', s => { s.put(r); });
};
const recAll = () => tx('records', 'readonly', s => req2p(s.getAll()));

/* ====================== auth ====================== */
function getAuth() { try { return JSON.parse(localStorage.getItem('auth') || 'null'); } catch (e) { return null; } }
function setAuth(a) { a ? localStorage.setItem('auth', JSON.stringify(a)) : localStorage.removeItem('auth'); }

/* ====================== server ====================== */
async function api(payload, timeoutMs = 60000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(SCRIPT_URL, { method: 'POST', body: JSON.stringify(payload), signal: ctl.signal, redirect: 'follow' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

/* ====================== consumer data ====================== */
const DATA = { map: null, count: 0, version: null, savedAt: null };
const F = ['acct', 'name', 'father', 'address', 'village', 'sdo', 'oldMobile', 'tariff', 'load', 'status', 'meter'];

async function gunzipToText(blob) {
  const ds = new DecompressionStream('gzip');
  const stream = blob.stream().pipeThrough(ds);
  return await new Response(stream).text();
}
function buildIndex(text) {
  const map = new Map();
  let start = 0;
  const n = text.length;
  while (start < n) {
    let end = text.indexOf('\n', start);
    if (end === -1) end = n;
    const tab = text.indexOf('\t', start);
    if (tab > start && tab < end) map.set(text.slice(start, tab), text.slice(start, end));
    start = end + 1;
  }
  return map;
}
async function loadLocalData() {
  const meta = await kvGet('dataMeta');
  const blob = await kvGet('dataGz');
  if (!meta || !blob) return false;
  const text = await gunzipToText(blob);
  DATA.map = buildIndex(text);
  DATA.count = DATA.map.size;
  DATA.version = meta.version;
  DATA.savedAt = meta.savedAt;
  return true;
}
async function downloadData(onStatus) {
  const auth = getAuth();
  onStatus && onStatus('सर्वर से सूची मंगाई जा रही है… (1–2 मिनट लग सकते हैं)');
  const res = await api({ action: 'data', pin: auth.pin }, 240000);
  if (!res.ok) throw new Error(res.error || 'डेटा नहीं मिला');
  onStatus && onStatus('सूची फ़ोन में सेव हो रही है…');
  const bin = atob(res.gz);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: 'application/gzip' });
  await kvSet('dataGz', blob);
  await kvSet('dataMeta', { version: res.version, savedAt: nowStr() });
  await loadLocalData();
}
function lookup(input) {
  if (!DATA.map) return null;
  const key = pad10(input);
  const line = key && DATA.map.get(key);
  if (!line) return null;
  const parts = line.split('\t');
  const o = {};
  F.forEach((k, i) => { o[k] = parts[i] || ''; });
  return o;
}

/* ====================== sync queue ====================== */
let syncing = false;
async function syncNow(manual) {
  if (syncing) return;
  const auth = getAuth();
  if (!auth || !SCRIPT_URL) return;
  if (!navigator.onLine) { if (manual) toast('इंटरनेट नहीं है – नेटवर्क मिलते ही अपने आप भेजेंगे'); return; }
  syncing = true; updateNet();
  let sent = 0, failed = 0, dups = 0;
  try {
    const all = (await recAll()).filter(isPending).sort((a, b) => a.time.localeCompare(b.time));
    for (const rec of all) {
      try {
        const payload = Object.assign({}, rec); delete payload.status; delete payload.error;
        const res = await api({ action: 'save', pin: auth.pin, record: payload }, 90000);
        if (res.ok) {
          rec.status = 'sent'; rec.sentAt = nowStr();
          delete rec.error; await recPut(rec); sent++;
        } else if (res.dupAccount) {
          rec.status = 'dup'; rec.error = res.error || 'यह खाता पहले से दर्ज है'; await recPut(rec); dups++;
        } else {
          rec.status = 'failed'; rec.error = res.error || 'error'; await recPut(rec); failed++;
          if (res.auth === false) { toast('PIN अब मान्य नहीं है – ऑफिस से संपर्क करें', 4000); break; }
        }
      } catch (e) { failed++; break; } // network problem – try later
    }
  } finally {
    syncing = false; updateNet();
    if (manual || sent || dups) toast((sent ? `✅ ${sent} एंट्री अपलोड हुईं` + (failed ? `, ${failed} बाकी` : '') : (failed ? 'भेजने में दिक्कत – बाद में फिर कोशिश होगी' : (dups ? '' : 'अपलोड को कुछ बाकी नहीं')))
      + (dups ? ` ⚠️ ${dups} एंट्री नहीं ली गई – खाता पहले से दर्ज था` : ''), dups ? 4500 : 2500);

    if (currentView === 'home') renderHome();
  }
}
function isPending(r) { return r.status !== 'sent' && r.status !== 'dup'; }
async function pendingCount() { return (await recAll()).filter(isPending).length; }

/* ---------- accounts already entered (no repeat entry for the same account in the same form) ---------- */
function recAccts(r) { return r.type === 'duplicate' ? (r.accounts || []).map(x => x.acct) : [r.acct]; }
var LOCAL_RECS = [];
async function refreshLocalRecs() { LOCAL_RECS = await recAll(); }
/** Returns a Hindi message if this account can't be entered again in this form, else ''. */
function blockedMsg(type, acct) {
  if (!acct || type === 'bcd') return '';
  const local = LOCAL_RECS.find(r => r.type === type && r.status !== 'dup' && recAccts(r).includes(acct) && (type !== 'mobile' || r.mobile));
  if (local) return `⛔ यह खाता इस फॉर्म में ${local.time} को आप दर्ज कर चुके हैं – दोबारा एंट्री नहीं हो सकती।`;
  return '';
}

async function updateNet() {
  const p = await pendingCount().catch(() => 0);
  $net.textContent = (navigator.onLine ? '🟢 ऑनलाइन' : '🔴 ऑफलाइन') + (syncing ? ' · भेज रहे…' : (p ? ` · ${p} बाकी` : ''));
}
window.addEventListener('online', () => { updateNet(); syncNow(); });
window.addEventListener('offline', updateNet);
setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 90000);

/* ====================== GPS ====================== */
const GPS = { watch: null, best: null, el: null };
function gpsStart(el) {
  GPS.best = null; GPS.el = el; gpsShow();
  if (!navigator.geolocation) { if (el) el.textContent = '📍 GPS उपलब्ध नहीं'; return; }
  gpsStop(true);
  GPS.watch = navigator.geolocation.watchPosition(p => {
    const c = p.coords;
    if (!GPS.best || c.accuracy < GPS.best.acc) GPS.best = { lat: +c.latitude.toFixed(6), lng: +c.longitude.toFixed(6), acc: Math.round(c.accuracy) };
    gpsShow();
  }, err => {
    if (!GPS.el) return;
    GPS.el.textContent = err.code === 1
      ? '📍 लोकेशन की अनुमति बंद है: Chrome में ⋮ → Settings → Site settings → Location → इस साइट को "Allow" करें। फ़ोन की Location भी चालू रखें।'
      : '📍 GPS नहीं मिला – फ़ोन की Location चालू करें, खुले में खड़े हों।';
  },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
}
function gpsShow() {
  if (!GPS.el) return;
  GPS.el.textContent = GPS.best ? `📍 GPS मिला (±${GPS.best.acc} मी)` : '📍 GPS खोज रहे हैं…';
}
function gpsStop(keepEl) { if (GPS.watch != null) navigator.geolocation.clearWatch(GPS.watch); GPS.watch = null; if (!keepEl) GPS.el = null; }

/* ====================== UI widgets ====================== */
function chips(options, { multi = false, onChange } = {}) {
  let value = multi ? [] : '';
  const wrap = h('div', { class: 'chips' });
  const btns = options.map(([val, label]) => {
    const b = h('button', { type: 'button', class: 'chip' }, label);
    b.addEventListener('click', () => {
      if (multi) { value = value.includes(val) ? value.filter(v => v !== val) : value.concat(val); }
      else value = val;
      btns.forEach((x, i) => x.classList.toggle('on', multi ? value.includes(options[i][0]) : options[i][0] === value));
      onChange && onChange(value);
    });
    return b;
  });
  btns.forEach(b => wrap.append(b));
  return { el: wrap, get value() { return value; }, set(v) { value = v; btns.forEach((x, i) => x.classList.toggle('on', options[i][0] === v)); } };
}
function question(label, required, ...content) {
  return h('div', null, h('label', { class: 'q' }, label, required ? h('span', { class: 'req' }, ' *') : null), ...content);
}
function errLine() { return h('div', { class: 'err-text' }); }

function consumerCard(c, { showTariff, showMeter, hideOldMobile } = {}) {
  const rows = [
    ['नाम', c.name], ['पिता/पति', c.father], ['पता', c.address], ['गाँव', c.village],
    ...(hideOldMobile ? [] : [['पुराना मोबाइल', c.oldMobile || '—']]), ['उपखंड', c.sdo], ['कनेक्शन', c.status]
  ];
  if (showTariff) rows.push(['टैरिफ कोड', c.tariff || '—'], ['भार (kW)', c.load || '—']);
  if (showTariff || showMeter) rows.push(['मीटर नं.', c.meter || '—']);
  return h('div', { class: 'info ok', html: '✅ <b>खाता</b> ' + esc(c.acct) + '<br>' + rows.map(([k, v]) => `<b>${esc(k)}</b> ${esc(v || '—')}`).join('<br>') });
}

/** Account number field with instant lookup. */
function accountField({ label = 'खाता संख्या (Account No.)', showTariff = false, showMeter = false, formType = '', onChange } = {}) {
  const input = h('input', { type: 'tel', inputmode: 'numeric', autocomplete: 'off', placeholder: 'बिल पर लिखी खाता संख्या', maxlength: '10' });
  const out = h('div');
  const err = errLine();
  const state = { acct: '', consumer: null };
  function update() {
    input.value = input.value.replace(/\D/g, '');
    const v = input.value;
    state.acct = v.length >= 5 ? pad10(v) : '';
    state.consumer = state.acct ? lookup(v) : null;
    state.blocked = formType ? blockedMsg(formType, state.acct) : '';
    out.innerHTML = ''; err.textContent = '';
    if (state.blocked) out.append(h('div', { class: 'info err' }, state.blocked));
    if (state.consumer) out.append(consumerCard(state.consumer, { showTariff, showMeter, hideOldMobile: formType === 'mobile' }));
    else if (v.length >= 5) out.append(h('div', { class: 'info warn' }, '⚠️ यह खाता संख्या सूची में नहीं मिली। नंबर दोबारा जाँचें। फिर भी आगे बढ़ सकते हैं।'));
    onChange && onChange(state);
  }
  input.addEventListener('input', update);
  return {
    el: question(label, true, input, err, out), input, err, state,
    focus() { input.focus(); }
  };
}

function photoPicker(max = 3) {
  const photos = [];
  const list = h('div', { class: 'photos' });
  // The file inputs sit inside <label>s (not hidden with display:none, no script click):
  // that works in more browsers. "कैमरा" asks for the camera, "गैलरी" lets the reader pick a photo
  // already taken with the phone's own camera app (works even where the camera won't open).
  function picker(icon, text, camera) {
    const input = h('input', { type: 'file', accept: 'image/*', class: 'fileinput' });
    if (camera) input.setAttribute('capture', 'environment');
    let opened = false;
    input.addEventListener('click', () => {
      opened = false;
      const onHide = () => { if (document.visibilityState === 'hidden') opened = true; };
      document.addEventListener('visibilitychange', onHide);
      window.addEventListener('blur', () => { opened = true; }, { once: true });
      setTimeout(() => {
        document.removeEventListener('visibilitychange', onHide);
        if (!opened && !input.files.length && camera)
          toast('कैमरा नहीं खुला। फ़ोन के कैमरे से फोटो लेकर "गैलरी" से चुनें, या ऐप Chrome में खोलें।', 6000);
      }, 4000);
    });
    input.addEventListener('change', async () => {
      opened = true;
      const files = [...(input.files || [])].slice(0, max - photos.length); input.value = '';
      for (const f of files) {
        try { photos.push(await compressImage(f)); } catch (e) { toast('फोटो नहीं ले पाए – दोबारा कोशिश करें'); }
      }
      draw();
    });
    if (!camera) input.setAttribute('multiple', '');
    return h('label', { class: 'addph' }, input, h('span', null, icon), text);
  }
  const cam = picker('📷', 'कैमरा', true), gal = picker('🖼️', 'गैलरी', false);
  function draw() {
    list.innerHTML = '';
    photos.forEach((src, i) => {
      const x = h('button', { type: 'button', class: 'x', 'aria-label': 'हटाएँ' }, '×');
      x.addEventListener('click', () => { photos.splice(i, 1); draw(); });
      list.append(h('div', { class: 'ph' }, h('img', { src }), x));
    });
    if (photos.length < max) list.append(cam, gal);
  }
  draw();
  return { el: h('div', null, list), photos };
}

/* Opened inside another app's built-in browser (WhatsApp, Telegram, Facebook, a phone browser shell…)?
   Those often block the camera and location. */
function inAppBrowser() {
  const ua = navigator.userAgent || '';
  return /; wv\)/.test(ua) || /FBAN|FBAV|Instagram|Line\/|Snapchat|Telegram|WhatsApp|GSA\//i.test(ua);
}
function chromeIntentUrl() {
  return 'intent://' + location.host + location.pathname + location.search + '#Intent;scheme=https;package=com.android.chrome;end';
}
function browserWarning() {
  if (!inAppBrowser()) return document.createTextNode('');   // nothing to show (append(null) would print "null")
  const btn = h('a', { class: 'btn', href: chromeIntentUrl(), style: 'text-align:center;text-decoration:none;background:#C62828' }, 'Chrome में खोलें');
  return h('div', { class: 'info err', style: 'margin-bottom:12px' },
    h('b', { style: 'min-width:0' }, '⚠️ ऐप किसी दूसरे ऐप के अंदर खुला है।'),
    h('div', null, 'यहाँ कैमरा और लोकेशन काम नहीं करते। नीचे बटन दबाकर Chrome में खोलें, फिर ⋮ → "Add to Home screen" करें।'), btn);
}
function compressImage(file, maxSide = 1280, quality = 0.7) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      let { width: w, height: hh } = img;
      const s = Math.min(1, maxSide / Math.max(w, hh));
      w = Math.round(w * s); hh = Math.round(hh * s);
      const cv = document.createElement('canvas'); cv.width = w; cv.height = hh;
      const ctx = cv.getContext('2d'); ctx.drawImage(img, 0, 0, w, hh);
      // stamp date-time on the photo
      const stamp = nowStr() + (GPS.best ? `  ${GPS.best.lat},${GPS.best.lng}` : '');
      const fs = Math.max(16, Math.round(w / 40));
      ctx.font = `bold ${fs}px sans-serif`;
      const tw = ctx.measureText(stamp).width;
      ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(0, hh - fs * 1.8, tw + fs, fs * 1.8);
      ctx.fillStyle = '#fff'; ctx.fillText(stamp, fs / 2, hh - fs * 0.55);
      URL.revokeObjectURL(url);
      res(cv.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('img')); };
    img.src = url;
  });
}

/* ====================== views ====================== */
function signature() { return h('p', { class: 'sign' }, 'Developed by Nikhil Jindal · ऐप v' + APP_VERSION); }
let currentView = '';
$back.addEventListener('click', () => { gpsStop(); renderHome(); });

function renderSetupMissing() {
  setTitle('सेटअप बाकी', false);
  $app.innerHTML = '';
  $app.append(h('div', { class: 'card' }, h('h2', null, 'Apps Script URL नहीं डाला गया'),
    h('p', { class: 'muted' }, 'config.js फ़ाइल में SCRIPT_URL डालें (README देखें)।')));
}

function renderLogin() {
  currentView = 'login'; setTitle('लॉगिन', false); $app.innerHTML = '';
  const pin = h('input', { type: 'password', inputmode: 'numeric', maxlength: '10', placeholder: 'PIN (4–10 अंक)', autocomplete: 'off' });
  const err = errLine();
  const btn = h('button', { class: 'btn' }, 'लॉगिन करें');
  btn.addEventListener('click', async () => {
    err.textContent = '';
    if (!/^\d{4,10}$/.test(pin.value)) { err.textContent = '4 से 10 अंकों का PIN डालें'; return; }
    if (!navigator.onLine) { err.textContent = 'पहली बार लॉगिन के लिए इंटरनेट चाहिए'; return; }
    btn.disabled = true; btn.textContent = 'जाँच रहे हैं…';
    try {
      const r = await api({ action: 'login', pin: pin.value }, 30000);
      if (!r.ok) throw new Error(r.error || 'गलत PIN');
      setAuth({ pin: pin.value, name: r.name });
      toast('नमस्ते, ' + r.name);
      start();
    } catch (e) { err.textContent = e.message === 'Failed to fetch' ? 'सर्वर से संपर्क नहीं हो सका' : e.message; }
    btn.disabled = false; btn.textContent = 'लॉगिन करें';
  });
  $app.append(h('div', { class: 'card' },
    h('h2', null, APP_NAME),
    h('p', { class: 'muted' }, 'ऑफिस से मिला अपना PIN डालें।'),
    question('PIN', true, pin, err), btn), signature());
}

function renderDownload(isUpdate) {
  currentView = 'download'; setTitle('उपभोक्ता सूची', !!DATA.map); $app.innerHTML = '';
  const msg = h('p', { class: 'muted' }, 'सभी उपभोक्ताओं की सूची (लगभग 10 MB) एक बार फ़ोन में डाउनलोड होगी। इसके बाद ऐप बिना इंटरनेट के चलेगा। Wi-Fi या अच्छे नेटवर्क पर करें।');
  const bar = h('div', { class: 'progress hidden' }, h('div'));
  const btn = h('button', { class: 'btn' }, isUpdate ? 'सूची अपडेट करें' : 'सूची डाउनलोड करें');
  btn.addEventListener('click', async () => {
    if (!navigator.onLine) { toast('इंटरनेट नहीं है'); return; }
    btn.disabled = true; bar.classList.remove('hidden');
    let w = 5; const tick = setInterval(() => { w = Math.min(92, w + 2); bar.firstChild.style.width = w + '%'; }, 1500);
    try {
      await downloadData(s => { msg.textContent = s; });
      bar.firstChild.style.width = '100%';
      toast(`✅ ${DATA.count.toLocaleString('en-IN')} उपभोक्ता सेव हुए`);
      renderHome();
    } catch (e) {
      msg.textContent = '❌ डाउनलोड नहीं हुआ: ' + (e.name === 'AbortError' ? 'समय समाप्त' : e.message) + '। फिर कोशिश करें।';
      btn.disabled = false;
    } finally { clearInterval(tick); }
  });
  $app.append(h('div', { class: 'card' }, h('h2', null, isUpdate ? 'सूची अपडेट' : 'पहली बार सेटअप'), msg, bar, btn));
}

async function renderHome() {
  currentView = 'home'; gpsStop(); setTitle(APP_NAME, false);
  const auth = getAuth();
  const recs = await recAll();
  const today = todayStr();
  const cnt = t => recs.filter(r => r.type === t && r.time.startsWith(today)).length;
  LOCAL_RECS = recs;
  const pend = recs.filter(isPending).length;
  const failed = recs.filter(r => r.status === 'failed');
  $app.innerHTML = '';
  $app.append(
    browserWarning(),
    h('div', { class: 'card' },
      h('div', { class: 'row' }, h('div', { style: 'flex:1' }, h('div', { class: 'muted' }, 'रीडर'), h('h2', null, auth.name)),
        h('div', { style: 'text-align:right' }, h('div', { class: 'muted' }, 'सूची में'), h('b', null, DATA.count.toLocaleString('en-IN')))),
      h('div', { class: 'stat' }, h('span', null, 'आज की कुल एंट्री'), h('b', null, recs.filter(r => r.time.startsWith(today)).length)),
      h('div', { class: 'stat' }, h('span', null, 'अपलोड बाकी'), h('b', { style: pend ? 'color:var(--amber)' : '' }, pend))
    ),
    bigBtn('📊', 'मीटर रीडर प्रगति', 'बिल बनाम मोबाइल नंबर – सभी रीडर', () => renderProgress(), '#0B3D2E'),
    h('div', { class: 'tiles' }, FORMS.map(f => {
      const n = cnt(f.type);
      const t = h('button', { class: 'tile', style: `background:${f.color}` }, h('span', { class: 'ico' }, f.ico), h('span', null, f.name),
        n ? h('span', { class: 'badge' }, 'आज ' + n) : null);
      t.addEventListener('click', f.open);
      return t;
    }))
  );
  if (failed.length) $app.append(h('div', { class: 'info err' }, `❗ ${failed.length} एंट्री सर्वर ने नहीं ली: ` + esc(failed[0].error || '')));
  const syncBtn = h('button', { class: 'btn green' }, `⬆️ अभी अपलोड करें (${pend})`);
  syncBtn.addEventListener('click', () => syncNow(true));
  const listBtn = h('button', { class: 'btn light' }, '📋 मेरी एंट्री देखें');
  listBtn.addEventListener('click', renderMyEntries);
  const updBtn = h('button', { class: 'btn light' }, '🔄 उपभोक्ता सूची अपडेट करें');
  updBtn.addEventListener('click', () => renderDownload(true));
  const outBtn = h('button', { class: 'btn gray' }, 'लॉगआउट');
  outBtn.addEventListener('click', async () => {
    if (await pendingCount()) { toast('पहले सभी एंट्री भेजें, फिर लॉगआउट करें', 3500); return; }
    if (confirm('लॉगआउट करें?')) { setAuth(null); renderLogin(); }
  });
  $app.append(syncBtn, listBtn, updBtn, outBtn,
    h('p', { class: 'muted', style: 'text-align:center;margin-top:16px' }, `सूची: ${DATA.savedAt || '—'}`), signature());
  updateNet();
}
function bigBtn(ico, title, sub, fn, color) {
  const b = h('button', { class: 'btn big', style: color ? `background:${color}` : '' }, h('span', { class: 'ico' }, ico), h('span', null, title, h('small', null, sub)));
  b.addEventListener('click', fn);
  return b;
}

/** Summary box shown before every save. Resolves true (save) or false (go back). */
function confirmBox(title, rows, warnings = []) {
  return new Promise(resolve => {
    const yes = h('button', { class: 'btn green' }, '✅ हाँ, सेव करें');
    const no = h('button', { class: 'btn gray' }, '✏️ वापस जाएँ, बदलें');
    const box = h('div', { class: 'modal' }, h('div', { class: 'sheet' },
      h('h2', null, title),
      h('div', { class: 'info', style: 'background:#f6f8fb;border:1px solid var(--line)', html: rows.filter(r => r[1]).map(([k, v]) => `<b>${esc(k)}</b> ${esc(v)}`).join('<br>') }),
      warnings.map(w => h('div', { class: 'info warn' }, '⚠️ ' + w)),
      yes, no));
    const done = v => { box.remove(); resolve(v); };
    yes.addEventListener('click', () => done(true));
    no.addEventListener('click', () => done(false));
    document.body.append(box);
  });
}
function openPhoto(src) {
  const ov = h('div', { class: 'viewer' }, h('img', { src }), h('div', { class: 'muted', style: 'color:#ddd;margin-top:8px' }, 'बंद करने के लिए टैप करें'));
  ov.addEventListener('click', () => ov.remove());
  document.body.append(ov);
}
async function renderMyEntries() {
  currentView = 'list'; setTitle('मेरी एंट्री', true);
  const recs = (await recAll()).sort((a, b) => b.time.localeCompare(a.time)).slice(0, 150);
  const st = { sent: ['sent', 'अपलोड हुआ'], pending: ['pending', 'बाकी'], failed: ['failed', 'त्रुटि'], dup: ['failed', 'दोहराव – नहीं ली गई'] };
  $app.innerHTML = '';
  if (!recs.length) $app.append(h('div', { class: 'card muted' }, 'अभी कोई एंट्री नहीं।'));
  recs.forEach(r => {
    const s = st[r.status] || st.pending;
    const f = FORMS.find(x => x.type === r.type) || { ico: '', name: r.type };
    const detail = r.summary || r.mobile || r.result || r.actualUseLabel || '';
    const pics = (r.photos || []).map(p => typeof p === 'string' ? p : p.data);
    $app.append(h('div', { class: 'card' },
      h('div', { class: 'row' }, h('b', { style: 'flex:1' }, f.ico + ' ' + f.name), h('span', { class: 'pill ' + s[0] }, s[1])),
      h('div', null, r.acct ? 'खाता ' + r.acct : ''),
      h('div', { class: 'muted' }, r.time + (detail ? ' · ' + detail : '') + (r.error ? ' · ' + r.error : '')),
      pics.length ? h('div', { class: 'photos' }, pics.map(src => {
        const im = h('img', { src }); im.addEventListener('click', () => openPhoto(src));
        return h('div', { class: 'ph' }, im);
      })) : null));
  });
}

/* ---------- Form 1: Mobile collection ---------- */
const STATUS_OPTS = [['collected', '✅ नंबर मिला'], ['locked', '🔒 घर बंद'], ['refused', '❌ मना किया'], ['no_mobile', '📵 मोबाइल नहीं है'], ['vacant', '🏚️ घर खाली'], ['other', 'अन्य']];
const OWNER_OPTS = [['self', 'स्वयं'], ['family', 'परिवार का सदस्य'], ['tenant', 'किरायेदार'], ['other', 'अन्य']];

async function renderMobile() {
  currentView = 'mobile'; setTitle('📱 मोबाइल नंबर संग्रह', true); $app.innerHTML = '';
  const recs = await recAll(); LOCAL_RECS = recs;
  const gpsEl = h('div', { class: 'gps' });
  const notFoundName = h('input', { type: 'text', placeholder: 'उपभोक्ता का नाम' });
  const nameBlock = question('उपभोक्ता का नाम लिखें', true, notFoundName);
  const detailsOk = chips([['yes', 'हाँ, सही है'], ['no', 'नहीं, गलत है']]);
  const detailsBlock = question('क्या ऊपर दिखाया गया नाम/पता सही है?', true, detailsOk.el);
  const prevWarn = h('div');
  const acc = accountField({
    formType: 'mobile',
    onChange: st => {
      nameBlock.classList.toggle('hidden', !(st.acct && !st.consumer) || !!st.blocked);
      detailsBlock.classList.toggle('hidden', !st.consumer || !!st.blocked);
      prevWarn.innerHTML = '';
      const prev = !st.blocked && st.acct && recs.find(r => r.type === 'mobile' && r.acct === st.acct && r.status !== 'dup');
      if (prev) prevWarn.append(h('div', { class: 'info warn' }, `ℹ️ यह खाता ${prev.time} को दर्ज हुआ था पर नंबर नहीं मिला (${prev.statusLabel || ''})। अब नंबर मिले तो दर्ज करें।`));
    }
  });
  nameBlock.classList.add('hidden'); detailsBlock.classList.add('hidden');

  const mob1 = h('input', { type: 'tel', inputmode: 'numeric', maxlength: '10', placeholder: '10 अंकों का मोबाइल' });
  const mob2 = h('input', { type: 'tel', inputmode: 'numeric', maxlength: '10', placeholder: 'मोबाइल दोबारा' });
  const mErr = errLine(), m2Err = errLine();
  const dupWarn = h('div');
  const owner = chips(OWNER_OPTS);
  const mobBlock = h('div', { class: 'hidden' },
    question('उपभोक्ता का मोबाइल नंबर', true, mob1, mErr, dupWarn),
    question('मोबाइल नंबर दोबारा डालें', true, mob2, m2Err),
    question('यह नंबर किसका है?', false, owner.el));
  const status = chips(STATUS_OPTS, { onChange: v => mobBlock.classList.toggle('hidden', v !== 'collected') });
  const remarks = h('textarea', { placeholder: 'कोई और जानकारी (वैकल्पिक)' });

  mob1.addEventListener('input', () => {
    mob1.value = mob1.value.replace(/\D/g, ''); mErr.textContent = ''; dupWarn.innerHTML = '';
    if (mob1.value.length === 10) {
      if (!validMobile(mob1.value)) mErr.textContent = 'सही 10 अंकों का मोबाइल नंबर डालें (6, 7, 8 या 9 से शुरू)';
      else {
        const same = recs.filter(r => r.type === 'mobile' && r.mobile === mob1.value && r.acct !== acc.state.acct);
        if (same.length) dupWarn.append(h('div', { class: 'info warn' }, `⚠️ यह नंबर पहले ${same.length} और खाते (${same.slice(0, 3).map(r => r.acct).join(', ')}) में डाला जा चुका है। उपभोक्ता से पक्का करें।`));
      }
    }
  });
  mob2.addEventListener('input', () => { mob2.value = mob2.value.replace(/\D/g, ''); m2Err.textContent = ''; });

  const save = h('button', { class: 'btn green' }, '💾 सेव करें और अगला');
  save.addEventListener('click', async () => {
    const st = acc.state; let bad = false;
    acc.err.textContent = ''; mErr.textContent = ''; m2Err.textContent = '';
    if (st.blocked) { toast(st.blocked, 4000); return; }
    if (!st.acct) { acc.err.textContent = 'खाता संख्या (5–10 अंक) डालें'; bad = true; }
    if (st.acct && !st.consumer && !notFoundName.value.trim()) { toast('उपभोक्ता का नाम लिखें'); bad = true; }
    if (st.consumer && !detailsOk.value) { toast('नाम/पता सही है या नहीं – चुनें'); bad = true; }
    if (!status.value) { toast('परिणाम चुनें'); bad = true; }
    if (status.value === 'collected') {
      if (!validMobile(mob1.value)) { mErr.textContent = 'सही 10 अंकों का मोबाइल नंबर डालें'; bad = true; }
      else if (mob1.value !== mob2.value) { m2Err.textContent = 'दोनों नंबर मेल नहीं खाते – दोबारा डालें'; bad = true; }
    }
    if (bad) return;
    const c = st.consumer;
    const resLabel = STATUS_OPTS.find(o => o[0] === status.value)[1];
    const warns = [];
    if (!c) warns.push('यह खाता सूची में नहीं है – खाता संख्या फिर से देख लें।');
    if (!await confirmBox('क्या यह जानकारी सही है?', [
      ['खाता', st.acct], ['नाम', c ? c.name : notFoundName.value.trim()], ['गाँव', c && c.village],
      ['नाम/पता सही?', c ? (detailsOk.value === 'yes' ? 'हाँ' : 'नहीं') : ''], ['परिणाम', resLabel],
      ['मोबाइल', status.value === 'collected' ? mob1.value : ''],
      ['नंबर किसका', status.value === 'collected' && owner.value ? OWNER_OPTS.find(o => o[0] === owner.value)[1] : ''],
      ['टिप्पणी', remarks.value.trim()]], warns)) return;
    const rec = {
      id: uid(), type: 'mobile', time: nowStr(), status: 'pending', acct: st.acct,
      consumer: c ? { name: c.name, father: c.father, village: c.village, sdo: c.sdo, oldMobile: c.oldMobile } : null,
      newName: c ? '' : notFoundName.value.trim(),
      detailsOk: c ? (detailsOk.value === 'yes' ? 'हाँ' : 'नहीं') : '',
      statusLabel: STATUS_OPTS.find(o => o[0] === status.value)[1].replace(/^\S+\s/, ''),
      mobile: status.value === 'collected' ? mob1.value : '',
      owner: status.value === 'collected' && owner.value ? OWNER_OPTS.find(o => o[0] === owner.value)[1] : '',
      remarks: remarks.value.trim(), gps: GPS.best
    };
    rec.result = rec.statusLabel;
    rec.summary = rec.mobile || rec.result;
    rec.cols = {
      'Account No': rec.acct, 'Name (master)': c ? c.name : '', 'Father/Husband (master)': c ? c.father : '',
      'Village (master)': c ? c.village : '', 'SDO (master)': c ? c.sdo : '', 'Old Mobile (master)': c ? c.oldMobile : '',
      'Details Correct?': rec.detailsOk, 'Name (if not in list)': rec.newName, 'Result': rec.result,
      'New Mobile': rec.mobile, 'Whose Number': rec.owner, 'Remarks': rec.remarks,
      // not shown to the reader: marked for the office to check (possible copying of the old number)
      'Same as Old Mobile': rec.mobile && c && c.oldMobile && rec.mobile === c.oldMobile ? 'हाँ' : ''
    };
    await recPut(rec);
    toast('✅ सेव हुआ – अगला उपभोक्ता');
    syncNow(); updateNet();
    renderMobile(); // fresh form for next house
  });

  $app.append(h('div', { class: 'card' }, acc.el, prevWarn, nameBlock, detailsBlock,
    question('परिणाम', true, status.el), mobBlock, question('टिप्पणी', false, remarks), gpsEl),
    signature(), h('div', { class: 'bar' }, save));
  gpsStart(gpsEl);
  setTimeout(() => acc.focus(), 50);
}

/* ---------- Form 2: Duplicate consumer ---------- */
const DUP_REASONS = [['same_premises', 'एक ही परिसर पर दो/अधिक कनेक्शन'], ['not_pd', 'पुराना कनेक्शन PD नहीं हुआ'], ['same_person', 'एक ही व्यक्ति के दो खाते'], ['other', 'अन्य']];

function renderDuplicate() {
  currentView = 'duplicate'; setTitle('👥 डुप्लीकेट उपभोक्ता', true); $app.innerHTML = '';
  const gpsEl = h('div', { class: 'gps' });
  const fields = [];
  const accWrap = h('div');
  const inUseWrap = h('div');
  let inUse = { value: '' };
  function redrawInUse() {
    const opts = fields.filter(f => f.state.acct).map((f, i) => [f.state.acct, `खाता ${i + 1}: ${f.state.acct}`]);
    opts.push(['all', 'सभी चालू हैं'], ['unknown', 'पता नहीं']);
    const prev = inUse.value;
    inUse = chips(opts);
    if (opts.some(o => o[0] === prev)) inUse.set(prev);
    inUseWrap.innerHTML = '';
    inUseWrap.append(question('अभी कौन-सा खाता इस्तेमाल में है?', false, inUse.el));
  }
  function addAccount() {
    const n = fields.length + 1;
    const f = accountField({ label: `खाता संख्या ${n}`, formType: 'duplicate', onChange: redrawInUse });
    fields.push(f);
    accWrap.append(h('div', { class: 'acc-block' }, f.el));
    if (fields.length >= 3) addBtn.classList.add('hidden');
    redrawInUse();
    return f;
  }
  const addBtn = h('button', { type: 'button', class: 'btn light' }, '➕ तीसरा खाता जोड़ें');
  addBtn.addEventListener('click', () => addAccount().focus());
  const reason = chips(DUP_REASONS);
  const remarks = h('textarea', { placeholder: 'जैसे: पिता के नाम पर पुराना कनेक्शन, बेटे के नाम नया' });

  const save = h('button', { class: 'btn green' }, '💾 सेव करें और अगला');
  save.addEventListener('click', async () => {
    let bad = false;
    fields.forEach(f => { f.err.textContent = ''; });
    const filled = fields.filter(f => f.state.acct);
    const blk = fields.find(f => f.state.blocked);
    if (blk) { toast(blk.state.blocked, 4000); return; }
    if (!fields[0].state.acct) { fields[0].err.textContent = 'खाता संख्या डालें'; bad = true; }
    if (!fields[1].state.acct) { fields[1].err.textContent = 'दूसरी खाता संख्या डालें'; bad = true; }
    const accts = filled.map(f => f.state.acct);
    if (new Set(accts).size !== accts.length) { toast('एक ही खाता संख्या दो बार डाली गई है'); bad = true; }
    if (!reason.value) { toast('कारण चुनें'); bad = true; }
    if (bad) return;
    const inUseText = inUse.value === 'all' ? 'सभी चालू' : inUse.value === 'unknown' ? 'पता नहीं' : (inUse.value || '');
    const dupRows = filled.map((f, i) => [`खाता ${i + 1}`, f.state.acct + ' – ' + (f.state.consumer ? f.state.consumer.name : '(सूची में नहीं)')]);
    if (!await confirmBox('क्या यह जानकारी सही है?', dupRows.concat([
      ['कारण', DUP_REASONS.find(o => o[0] === reason.value)[1]], ['इस्तेमाल में', inUseText], ['टिप्पणी', remarks.value.trim()]]),
      filled.some(f => !f.state.consumer) ? ['कोई खाता सूची में नहीं है – खाता संख्या फिर से देख लें।'] : [])) return;
    const rec = {
      id: uid(), type: 'duplicate', time: nowStr(), status: 'pending',
      accounts: filled.map(f => ({ acct: f.state.acct, consumer: f.state.consumer ? { name: f.state.consumer.name, sdo: f.state.consumer.sdo } : { name: '(सूची में नहीं)', sdo: '' } })),
      reason: DUP_REASONS.find(o => o[0] === reason.value)[1],
      inUse: inUse.value === 'all' ? 'सभी चालू' : inUse.value === 'unknown' ? 'पता नहीं' : (inUse.value || ''),
      remarks: remarks.value.trim(), gps: GPS.best
    };
    rec.acct = rec.accounts[0].acct;
    rec.summary = rec.accounts.map(x => x.acct).join(', ');
    rec.cols = {};
    [0, 1, 2].forEach(i => {
      const x = rec.accounts[i] || { acct: '', consumer: {} };
      rec.cols['Account ' + (i + 1)] = x.acct; rec.cols['Name ' + (i + 1)] = x.consumer.name || ''; rec.cols['SDO ' + (i + 1)] = x.consumer.sdo || '';
    });
    Object.assign(rec.cols, { 'Reason': rec.reason, 'Account In Use': rec.inUse, 'Remarks': rec.remarks });
    await recPut(rec);
    toast('✅ सेव हुआ');
    syncNow(); updateNet();
    renderDuplicate();
  });

  $app.append(h('div', { class: 'card' },
    h('p', { class: 'muted', style: 'margin:0' }, 'एक ही परिसर/व्यक्ति के सभी खाते डालें।'),
    accWrap, addBtn, question('कारण', true, reason.el), inUseWrap, question('टिप्पणी', false, remarks), gpsEl),
    signature(), h('div', { class: 'bar' }, save));
  addAccount(); addAccount();
  gpsStart(gpsEl);
  setTimeout(() => fields[0].focus(), 50);
}

/* ---------- Generic form engine (tariff + all newer forms) ---------- */
const USE_OPTS = [['domestic', '🏠 घरेलू'], ['commercial', '🏪 व्यावसायिक (दुकान/ऑफिस)'], ['industrial', '🏭 औद्योगिक (चक्की/वर्कशॉप)'],
  ['agri', '🌾 कृषि / नलकूप'], ['private_school', '🎒 निजी स्कूल'], ['institution', '🏫 सरकारी / संस्था'], ['other', 'अन्य']];
const isPD = c => /(^|\s)(PD|FPD|APD)\b/i.test(c.status || '');

/*  Field kinds: chips | text | number | date | mobile | textarea | photo
 *  col = column name in the Google Sheet.  */
const FORM_SPECS = {
  tariff: {
    title: '🏪 गलत टैरिफ', account: { showTariff: true },
    fields: [
      { key: 'use', kind: 'chips', label: 'परिसर में वास्तविक उपयोग', col: 'Actual Use', options: USE_OPTS, required: true },
      { key: 'activity', kind: 'text', label: 'क्या गतिविधि दिखी?', col: 'Activity Seen', placeholder: 'जैसे: किराना दुकान, आटा चक्की, ढाबा', required: true },
      { key: 'photos', kind: 'photo', label: 'परिसर की फोटो (1–3)', col: 'Photo', max: 3, required: true },
    ]
  },
  untraceable: {
    title: '🔍 उपभोक्ता नहीं मिला', account: {},
    fields: [
      { key: 'reason', kind: 'chips', label: 'कारण', col: 'Reason', required: true, options: [
        ['addr', 'पता नहीं मिला'], ['demolished', 'मकान ध्वस्त / खाली प्लॉट'], ['unknown', 'कोई उपभोक्ता को नहीं जानता'],
        ['locked', 'परिसर लंबे समय से बंद'], ['wrong_village', 'गाँव/क्षेत्र गलत दर्ज'], ['other', 'अन्य']] },
      { key: 'info', kind: 'text', label: 'पड़ोसी/गाँव वालों से मिली जानकारी', col: 'Local Information', placeholder: 'जैसे: परिवार दिल्ली चला गया' },
      { key: 'photos', kind: 'photo', label: 'फोटो (वैकल्पिक)', col: 'Photo', max: 1 },
    ]
  },
  smart: {
    title: '📟 साइट पर स्मार्ट मीटर लगा, सिस्टम में नॉन-स्मार्ट फीड', account: { showMeter: true },
    fields: [
      { key: 'smartNo', kind: 'text', label: 'साइट पर लगे स्मार्ट मीटर का नंबर', col: 'Smart Meter No (site)', placeholder: 'मीटर पर लिखा नंबर', required: true, upper: true },
      { key: 'photos', kind: 'photo', label: 'मीटर की फोटो (वैकल्पिक)', col: 'Meter Photo', max: 1 },
    ],
    warn: (c, v) => c && c.meter && v.smartNo && c.meter.toUpperCase() === v.smartNo.toUpperCase() ? ['यह वही मीटर नंबर है जो सिस्टम में पहले से है।'] : []
  },
  nonsmart: {
    title: '🧮 साइट पर नॉन-स्मार्ट, सिस्टम में स्मार्ट', account: { showMeter: true },
    fields: [
      { key: 'meterOk', kind: 'chips', label: 'साइट पर मीटर की हालत', col: 'Meter Condition', required: true,
        options: [['ok', '✅ मीटर ठीक है'], ['damaged', '⚠️ मीटर खराब / जला / टूटा'], ['none', '❌ मीटर नहीं लगा']] },
      { key: 'meterNo', kind: 'text', label: 'साइट पर लगे (नॉन-स्मार्ट) मीटर का नंबर', col: 'Non-Smart Meter No (site)', placeholder: 'मीटर पर लिखा नंबर',
        required: true, upper: true, showIf: r => r.meterOk && r.meterOk !== 'none' },
      { key: 'reading', kind: 'number', label: 'मीटर रीडिंग (kWh)', col: 'Meter Reading (kWh)', required: true, placeholder: 'मीटर पर दिख रही रीडिंग',
        showIf: r => r.meterOk === 'ok' },
      { key: 'demand', kind: 'number', label: 'डिमांड / MD (kW)', col: 'Demand MD (kW)', required: true, placeholder: 'मीटर पर दिख रही डिमांड',
        showIf: r => r.meterOk === 'ok' },
      { key: 'photos', kind: 'photo', label: 'मीटर की फोटो (वैकल्पिक)', col: 'Meter Photo', max: 1 },
    ],
    warn: (c, v) => c && c.meter && v.meterNo && c.meter.toUpperCase() === v.meterNo.toUpperCase() ? ['यह वही मीटर नंबर है जो सिस्टम में दर्ज है।'] : []
  },
  otherarea: {
    title: '📍 दूसरे क्षेत्र का कनेक्शन', account: { showSdo: true },
    fields: [
      { key: 'actual', kind: 'text', label: 'कनेक्शन असल में कहाँ है? (गाँव/मोहल्ला)', col: 'Actual Location', required: true },
      { key: 'belongs', kind: 'text', label: 'किस उपखंड/फीडर/क्षेत्र में होना चाहिए?', col: 'Should Belong To', placeholder: 'पता हो तो लिखें' },
    ]
  },
  pd_active: {
    title: '⚡ सिस्टम में PD, साइट पर चालू', account: { showMeter: true },
    fields: [
      { key: 'meterState', kind: 'chips', label: 'साइट पर स्थिति', col: 'Site Condition', required: true, options: [
        ['meter', 'मीटर लगा है, बिजली चालू'], ['direct', 'बिना मीटर सीधा कनेक्शन'], ['other', 'अन्य']] },
      { key: 'meterOk', kind: 'chips', label: 'मीटर की हालत', col: 'Meter Condition', required: true,
        showIf: r => r.meterState === 'meter', options: [['ok', '✅ मीटर ठीक है'], ['damaged', '⚠️ मीटर खराब / जला / टूटा']] },
      { key: 'meterNo', kind: 'text', label: 'साइट पर मीटर नंबर', col: 'Meter No (site)', upper: true, showIf: r => r.meterState === 'meter' },
      { key: 'reading', kind: 'number', label: 'मीटर रीडिंग (kWh)', col: 'Meter Reading (kWh)', required: true, placeholder: 'मीटर पर दिख रही रीडिंग',
        showIf: r => r.meterState === 'meter' && r.meterOk === 'ok' },
      { key: 'demand', kind: 'number', label: 'डिमांड / MD (kW)', col: 'Demand MD (kW)', required: true, placeholder: 'मीटर पर दिख रही डिमांड',
        showIf: r => r.meterState === 'meter' && r.meterOk === 'ok' },
      { key: 'use', kind: 'chips', label: 'उपयोग', col: 'Use', options: USE_OPTS },
      { key: 'photos', kind: 'photo', label: 'फोटो (वैकल्पिक, 1–2)', col: 'Photo', max: 2 },
    ],
    warn: c => c && !isPD(c) ? [`सिस्टम में इस कनेक्शन की स्थिति "${c.status}" है, PD नहीं। खाता संख्या जाँच लें।`] : []
  },
  active_pd: {
    title: '🔌 सिस्टम में चालू, साइट पर PD', account: { showMeter: true },
    fields: [
      { key: 'site', kind: 'chips', label: 'साइट पर स्थिति', col: 'Site Condition', required: true, options: [
        ['meter_removed', 'मीटर हटाया जा चुका'], ['cut', 'कनेक्शन कटा (लाइन नहीं)'], ['vacant', 'घर खाली / बंद'],
        ['demolished', 'परिसर ध्वस्त'], ['other', 'अन्य']] },
      { key: 'since', kind: 'text', label: 'कब से? (लगभग)', col: 'Since When', placeholder: 'जैसे: 2 साल से' },
      { key: 'photos', kind: 'photo', label: 'फोटो (वैकल्पिक, 1–2)', col: 'Photo', max: 2 },
    ],
    warn: c => c && isPD(c) ? [`सिस्टम में यह कनेक्शन पहले से "${c.status}" है।`] : []
  },
  bcd: {
    title: '📝 BCD – लेजराइज़ नहीं', account: null,
    intro: 'कनेक्शन दिया गया है पर बिलिंग सिस्टम में खाता नहीं बना।',
    fields: [
      { key: 'name', kind: 'text', label: 'उपभोक्ता का नाम', col: 'Consumer Name', required: true },
      { key: 'father', kind: 'text', label: 'पिता/पति का नाम', col: 'Father/Husband' },
      { key: 'address', kind: 'text', label: 'पता / गाँव', col: 'Address / Village', required: true },
      { key: 'mobile', kind: 'mobile', label: 'मोबाइल नंबर', col: 'Mobile' },
      { key: 'regNo', kind: 'text', label: 'रसीद / आवेदन नंबर', col: 'Receipt / Application No', upper: true },
      { key: 'connDate', kind: 'date', label: 'कनेक्शन की तारीख', col: 'Connection Date' },
      { key: 'meterNo', kind: 'text', label: 'मीटर नंबर', col: 'Meter No (site)', upper: true },
      { key: 'load', kind: 'number', label: 'भार (kW)', col: 'Load kW' },
      { key: 'use', kind: 'chips', label: 'उपयोग', col: 'Use', options: USE_OPTS },
      { key: 'photos', kind: 'photo', label: 'परिसर की फोटो (1–3)', col: 'Premises Photo', max: 3, required: true },
      { key: 'receipt', kind: 'photo', label: 'कनेक्शन रसीद की फोटो (वैकल्पिक)', col: 'Receipt Photo', max: 1 },
      { key: 'meterPhoto', kind: 'photo', label: 'मीटर नंबर की फोटो (वैकल्पिक)', col: 'Meter Photo', max: 1 },
    ]
  }
};

function renderForm(type) {
  const spec = FORM_SPECS[type];
  currentView = type; setTitle(spec.title, true); $app.innerHTML = '';
  const gpsEl = h('div', { class: 'gps' });
  const card = h('div', { class: 'card' });
  if (spec.intro) card.append(h('p', { class: 'muted', style: 'margin:0' }, spec.intro));

  let acc = null, notFoundName = null;
  if (spec.account) {
    notFoundName = h('input', { type: 'text', placeholder: 'उपभोक्ता का नाम' });
    const nameBlock = question('उपभोक्ता का नाम लिखें', true, notFoundName);
    nameBlock.classList.add('hidden');
    const warnBox = h('div');
    acc = accountField(Object.assign({}, spec.account, { formType: type,
      onChange: st => {
        nameBlock.classList.toggle('hidden', !(st.acct && !st.consumer));
        warnBox.innerHTML = '';
        if (spec.warn && st.consumer) spec.warn(st.consumer, {}).forEach(w => warnBox.append(h('div', { class: 'info warn' }, '⚠️ ' + w)));
      }
    }));
    card.append(acc.el, warnBox, nameBlock);
  }

  const ctl = {};
  const raw = () => { const r = {}; Object.keys(ctl).forEach(k => { r[k] = ctl[k].raw(); }); return r; };
  const visible = f => !f.showIf || f.showIf(raw());
  const refresh = () => spec.fields.forEach(f => { if (ctl[f.key]) ctl[f.key].wrap.classList.toggle('hidden', !visible(f)); });
  spec.fields.forEach(f => {
    let el, get, rawGet;
    if (f.kind === 'chips') {
      const c = chips(f.options, { onChange: () => refresh() }); el = c.el; rawGet = () => c.value;
      get = () => c.value ? f.options.find(o => o[0] === c.value)[1].replace(/^[^\sऀ-ॿ\w]+\s/u, '') : '';
    }
    else if (f.kind === 'photo') { const pp = photoPicker(f.max || 1); el = pp.el; get = () => pp.photos; }
    else if (f.kind === 'textarea') { el = h('textarea', { placeholder: f.placeholder || '' }); get = () => el.value.trim(); }
    else {
      const attrs = { type: 'text', placeholder: f.placeholder || '' };
      if (f.kind === 'number') Object.assign(attrs, { type: 'number', inputmode: 'decimal', step: 'any', min: '0' });
      if (f.kind === 'date') attrs.type = 'date';
      if (f.kind === 'mobile') Object.assign(attrs, { type: 'tel', inputmode: 'numeric', maxlength: '10', placeholder: '10 अंकों का मोबाइल (वैकल्पिक)' });
      el = h('input', attrs);
      if (f.kind === 'mobile') el.addEventListener('input', () => { el.value = el.value.replace(/\D/g, ''); });
      get = () => f.upper ? el.value.trim().toUpperCase() : el.value.trim();
    }
    const wrap = question(f.label, !!f.required, el);
    ctl[f.key] = { f, get, raw: rawGet || get, wrap };
    card.append(wrap);
  });
  refresh();
  const remarks = h('textarea', { placeholder: 'कोई और जानकारी (वैकल्पिक)' });
  card.append(question('टिप्पणी', false, remarks), gpsEl);

  const save = h('button', { class: 'btn green' }, '💾 सेव करें और अगला');
  save.addEventListener('click', async () => {
    const v = {}; Object.keys(ctl).forEach(k => {
      const f = ctl[k].f; v[k] = visible(f) ? ctl[k].get() : (f.kind === 'photo' ? [] : '');
    });
    const st = acc ? acc.state : null; const c = st && st.consumer;
    if (acc) {
      acc.err.textContent = '';
      if (st.blocked) return toast(st.blocked, 4000);
      if (!st.acct) { acc.err.textContent = 'खाता संख्या (5–10 अंक) डालें'; acc.input.scrollIntoView({ block: 'center' }); return; }
      if (!c && !notFoundName.value.trim()) return toast('उपभोक्ता का नाम लिखें');
    }
    for (const k of Object.keys(ctl)) {
      const f = ctl[k].f, val = v[k];
      if (!visible(f)) continue;
      const empty = f.kind === 'photo' ? !val.length : !val;
      if (f.required && empty) return toast(f.kind === 'photo' ? `${f.label}: कम से कम 1 फोटो लें` : `"${f.label}" भरें / चुनें`);
      if (f.kind === 'mobile' && val && !validMobile(val)) return toast('सही 10 अंकों का मोबाइल नंबर डालें');
    }
    // summary + warnings
    const rows = [];
    if (acc) rows.push(['खाता', st.acct], ['नाम', c ? c.name : notFoundName.value.trim()]);
    if (acc && c && spec.account.showTariff) rows.push(['टैरिफ कोड', c.tariff]);
    if (acc && c && spec.account.showMeter) rows.push(['मीटर (सिस्टम)', c.meter], ['स्थिति (सिस्टम)', c.status]);
    if (acc && c && spec.account.showSdo) rows.push(['उपखंड (सिस्टम)', c.sdo]);
    spec.fields.filter(visible).forEach(f => {
      const val = v[f.key];
      rows.push([f.label.replace(/\s*\(.*?\)\s*$/, ''), f.kind === 'photo' ? (val.length ? val.length + ' फोटो' : '') : val]);
    });
    rows.push(['टिप्पणी', remarks.value.trim()]);
    const warns = (spec.warn ? spec.warn(c, v) : []).slice();
    if (!GPS.best) warns.push('GPS अभी नहीं मिला – बिना लोकेशन के सेव होगा।');
    if (acc && !c) warns.push('यह खाता सूची में नहीं है – खाता संख्या फिर से देख लें।');
    if (!await confirmBox('क्या यह जानकारी सही है?', rows, warns)) return;

    const cols = {};
    if (acc) Object.assign(cols, {
      'Account No': st.acct, 'Name (master)': c ? c.name : '', 'Father/Husband (master)': c ? c.father : '',
      'Village (master)': c ? c.village : '', 'SDO (master)': c ? c.sdo : '', 'Connection Status (master)': c ? c.status : '',
      'Meter No (master)': c ? c.meter : '', 'Tariff Code (master)': c ? c.tariff : '', 'Load kW (master)': c ? c.load : '',
      'Name (if not in list)': c ? '' : notFoundName.value.trim()
    });
    const photos = [];
    spec.fields.forEach(f => {
      if (f.kind === 'photo') {
        v[f.key].forEach((data, i) => photos.push({ col: (f.max || 1) > 1 ? `${f.col} ${i + 1}` : f.col, data }));
        for (let i = 0; i < (f.max || 1); i++) cols[(f.max || 1) > 1 ? `${f.col} ${i + 1}` : f.col] = '';
      } else cols[f.col] = v[f.key];
    });
    cols['Remarks'] = remarks.value.trim();
    const firstText = spec.fields.find(f => f.kind !== 'photo' && v[f.key]);
    const rec = {
      id: uid(), type, time: nowStr(), status: 'pending', acct: acc ? st.acct : '',
      summary: acc ? (firstText ? v[firstText.key] : '') : [v.name, v.address].filter(Boolean).join(' · '),
      cols, photos, gps: GPS.best
    };
    await recPut(rec);
    toast('✅ सेव हुआ');
    syncNow(); updateNet();
    renderForm(type);
  });

  $app.append(browserWarning(), card, signature(), h('div', { class: 'bar' }, save));
  gpsStart(gpsEl);
  setTimeout(() => { if (acc) acc.focus(); }, 50);
}

/* ---------- Home tiles ---------- */
const FORMS = [
  { type: 'mobile', ico: '📱', name: 'मोबाइल नंबर संग्रह', color: '#2E75B6', open: () => renderMobile() },
  { type: 'duplicate', ico: '👥', name: 'डुप्लीकेट उपभोक्ता', color: '#6A4C93', open: () => renderDuplicate() },
  { type: 'tariff', ico: '🏪', name: 'गलत टैरिफ', color: '#B5532B' },
  { type: 'untraceable', ico: '🔍', name: 'उपभोक्ता नहीं मिला', color: '#5D6D7E' },
  { type: 'smart', ico: '📟', name: 'साइट पर स्मार्ट मीटर लगा, सिस्टम में नॉन-स्मार्ट फीड', color: '#00897B' },
  { type: 'nonsmart', ico: '🧮', name: 'साइट पर नॉन-स्मार्ट, सिस्टम में स्मार्ट', color: '#558B2F' },
  { type: 'otherarea', ico: '📍', name: 'दूसरे क्षेत्र का कनेक्शन', color: '#8D6E63' },
  { type: 'pd_active', ico: '⚡', name: 'सिस्टम में PD, साइट पर चालू', color: '#C62828' },
  { type: 'active_pd', ico: '🔌', name: 'सिस्टम में चालू, साइट पर PD', color: '#AD1457' },
  { type: 'bcd', ico: '📝', name: 'BCD – लेजराइज़ नहीं', color: '#283593' },
];
FORMS.forEach(f => { if (!f.open) f.open = () => renderForm(f.type); });

/* ---------- Progress (all readers) ---------- */
let REPORT = null;
async function renderProgress() {
  currentView = 'progress'; gpsStop(); setTitle('📊 मीटर रीडर प्रगति', true);
  $app.innerHTML = '';
  const wait = h('div', { class: 'card muted' }, 'सर्वर से प्रगति ला रहे हैं… (पहली बार 20–40 सेकंड)');
  $app.append(wait);
  if (!navigator.onLine) { wait.textContent = 'प्रगति देखने के लिए इंटरनेट चाहिए।'; return; }
  let d;
  try { d = await api({ action: 'report', pin: getAuth().pin }, 180000); }
  catch (e) { wait.textContent = 'सर्वर से संपर्क नहीं हो सका – फिर कोशिश करें।'; return; }
  if (currentView !== 'progress') return;
  if (!d.ok) { wait.textContent = '❌ ' + (d.error === 'unknown action' ? 'सर्वर (Code.gs) पुराना है – नया Code.gs डिप्लॉय करें।' : (d.error || 'त्रुटि')); return; }
  REPORT = prepareReport(d);
  drawProgress({ cats: [], reader: '', upto: REPORT.cutoff ? 'report' : 'now' });
}

/* dd/mm/yyyy -> yyyy-mm-dd */
function isoOf(dmy) {
  const v = String(dmy || '');
  const m = v.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const d = v.match(/^[A-Z][a-z]{2} ([A-Z][a-z]{2}) (\d{1,2}) (\d{4})/);   // "Thu Dec 03 2026 00:00:00 GMT+0530"
  if (d) { const mo = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'].indexOf(d[1]) + 1; if (mo) return `${d[3]}-${String(mo).padStart(2, '0')}-${d[2].padStart(2, '0')}`; }
  return '';
}
function dmyOf(v) { const iso = isoOf(v); return iso ? iso.split('-').reverse().join('/') : String(v || ''); }

function prepareReport(d) {
  const cache = {};
  const info = acct => { if (!(acct in cache)) { const c = acct ? lookup(acct) : null; cache[acct] = c; } return cache[acct]; };
  const billed = d.billed.map(([acct, readerName, readerId, cat, name, village, date]) => {
    const c = (!name || !village || !cat) ? info(acct) : null;
    return { acct, reader: readerName || (readerId ? readerId + ' (अज्ञात ID)' : 'अज्ञात'), cat: cat || (c && c.tariff) || 'अज्ञात',
      name: name || (c ? c.name : ''), village: village || (c ? c.village : ''), date };
  });
  const catByAcct = {}; billed.forEach(b => { catByAcct[b.acct] = b.cat; });
  const catOf = acct => catByAcct[acct] || ((info(acct) || {}).tariff) || 'अज्ञात';
  const entry = (form, acct, by, at, dup, num, result, nm, extra) => {
    const c = info(acct);
    return { form, acct, by, at, day: String(at).slice(0, 10), dup, num: num || '', result: result || '', extra: extra || {},
      cat: acct ? catOf(acct) : '', name: nm || (c ? c.name : ''), village: c ? c.village : '' };
  };
  const mob = (d.mobileList || []).map(([acct, by, num, at, dup, result]) => entry('mobile', acct, by, at, dup, num, result));
  const oth = (d.otherList || []).map(([t, acct, by, at, dup, nm, extra]) => entry(t, acct, by, at, dup, '', '', nm, extra));
  const cats = [...new Set(billed.map(b => b.cat).concat(mob.map(x => x.cat)).filter(Boolean))].sort();
  const readers = [...new Set(billed.map(b => b.reader).concat(mob.map(x => x.by), oth.map(x => x.by)))].filter(Boolean).sort();
  d.billedInfo.reportDate = d.billedInfo.reportDate ? dmyOf(d.billedInfo.reportDate) : '';
  return { d, billed, mob, oth, cats, readers, cutoff: isoOf(d.billedInfo.reportDate) };
}

const STATUS_TXT = { got: 'नंबर मिला', nonum: 'एंट्री हुई, नंबर नहीं मिला', none: 'मोबाइल एंट्री नहीं हुई' };
function pctOf(a, b) { return b ? Math.round(a * 100 / b) : 0; }
function colorFor(p) { return p >= 80 ? 'var(--green)' : p >= 40 ? '#F9A825' : 'var(--red)'; }
function fname(t) { const x = FORMS.find(y => y.type === t); return x ? x.name : t; }

function drawProgress(f) {
  const R = REPORT, d = R.d, bi = d.billedInfo;
  $app.innerHTML = '';
  const cutoff = f.upto === 'report' && R.cutoff ? R.cutoff : '';
  const inCat = c => !f.cats.length || f.cats.includes(c);
  const inTime = e => !cutoff || e.day <= cutoff;

  // entries in view (time + category)
  const mob = R.mob.filter(e => inTime(e) && inCat(e.cat));
  const oth = R.oth.filter(e => inTime(e) && (!f.cats.length || (e.cat && inCat(e.cat))));
  const later = R.mob.concat(R.oth).filter(e => cutoff && e.day > cutoff).length;
  // account status from the entries in view: number got > entry without number > nothing
  const best = {};
  R.mob.filter(inTime).forEach(e => {
    const b = best[e.acct];
    if (!b || (e.num && !b.num) || (!!e.num === !!b.num && e.at > b.at)) best[e.acct] = e;
  });
  const billed = R.billed.filter(b => inCat(b.cat)).map(b => {
    const e = best[b.acct];
    return Object.assign({}, b, { status: !e ? 'none' : (e.num ? 'got' : 'nonum'), mobile: e ? e.num : '', result: e ? e.result : '', by: e ? e.by : '', at: e ? e.at : '' });
  });

  // 1. till what date
  $app.append(h('div', { class: 'card', style: 'background:#0B3D2E;color:#fff;border:0' },
    h('div', { style: 'font-size:14px;opacity:.85' }, 'बिल्ड रिपोर्ट'),
    h('div', { style: 'font-size:22px;font-weight:700' }, bi.reportDate ? bi.reportDate + ' तक का डेटा' : (bi.loaded ? 'तारीख उपलब्ध नहीं' : 'अभी नहीं आई')),
    h('div', { style: 'font-size:12px;opacity:.75;margin-top:4px' }, 'अपडेट: ' + d.generatedAt)));

  // 2. which entries are counted
  if (R.cutoff) {
    const upto = chips([['report', `${bi.reportDate} तक (रिपोर्ट के बराबर)`], ['now', 'अभी तक (आज सहित)']], { onChange: v => drawProgress(Object.assign({}, f, { upto: v })) });
    upto.set(f.upto);
    $app.append(h('div', { class: 'card' }, question('ऐप की एंट्री कब तक की गिनें', false, upto.el),
      cutoff ? h('div', { class: 'info warn', style: 'margin-top:8px' }, later ? `${bi.reportDate} के बाद की ${later} एंट्री इस गिनती में शामिल नहीं हैं, ताकि बिल और एंट्री एक ही तारीख तक की हों।` : `सभी एंट्री ${bi.reportDate} तक की हैं।`) : null));
  }

  // 3. filters: supply category (several) + reader
  const catWrap = h('div', { class: 'chips' });
  const allBtn = h('button', { type: 'button', class: 'chip' + (f.cats.length ? '' : ' on') }, 'सभी');
  allBtn.addEventListener('click', () => drawProgress(Object.assign({}, f, { cats: [] })));
  catWrap.append(allBtn);
  R.cats.forEach(c => {
    const b = h('button', { type: 'button', class: 'chip' + (f.cats.includes(c) ? ' on' : '') }, c);
    b.addEventListener('click', () => {
      const set = f.cats.includes(c) ? f.cats.filter(x => x !== c) : f.cats.concat(c);
      drawProgress(Object.assign({}, f, { cats: set }));
    });
    catWrap.append(b);
  });
  const selRd = h('select', null, h('option', { value: '' }, 'सभी मीटर रीडर'), R.readers.map(r => h('option', { value: r, selected: r === f.reader }, r)));
  selRd.addEventListener('change', () => drawProgress(Object.assign({}, f, { reader: selRd.value })));
  $app.append(h('div', { class: 'card' }, question('सप्लाई कैटेगरी (एक या ज़्यादा चुनें)', false, catWrap), question('मीटर रीडर', false, selRd)));

  const filterText = [f.cats.length ? f.cats.join(', ') : 'सभी कैटेगरी', cutoff ? bi.reportDate + ' तक' : 'अभी तक'].join(' · ');

  const summary = [];
  function pctBar(label, pc) {
    return h('div', { style: 'margin-top:8px' },
      h('div', { class: 'row' }, h('span', { style: 'flex:1;font-size:14px' }, label), h('b', { style: `font-size:18px;color:${colorFor(pc)}` }, pc + '%')),
      h('div', { class: 'progress', style: 'margin-top:4px' }, h('div', { style: `width:${pc}%;background:${colorFor(pc)}` })));
  }
  function block(title, myBilled, myMob, myOth) {
    const notFilled = myBilled.filter(b => b.status === 'none');           // bill made, no mobile form at all
    const notGot = myBilled.filter(b => b.status !== 'got');               // bill made, no number yet (no form, or form without number)
    const billedGot = myBilled.filter(b => b.status === 'got').length;      // bill made, number collected
    const billedForm = myBilled.length - notFilled.length;                  // bill made, form filled (number or not)
    const got = myMob.filter(e => e.num), dups = myMob.filter(e => e.dup);
    const pGot = pctOf(billedGot, myBilled.length), pForm = pctOf(billedForm, myBilled.length);
    const ofForm = {}; FORMS.forEach(x => { if (x.type !== 'mobile') ofForm[x.type] = myOth.filter(e => e.form === x.type).length; });
    const has = bi.loaded && myBilled.length;
    summary.push({ title, billed: bi.loaded ? myBilled.length : '', forms: myMob.length, got: got.length,
      notGot: bi.loaded ? notGot.length : '', notFilled: bi.loaded ? notFilled.length : '', pForm: has ? pForm + '%' : '', pGot: has ? pGot + '%' : '', dups: dups.length, ofForm });
    const T = what => `${title} – ${what} (${filterText})`;
    const forms = FORMS.filter(x => x.type !== 'mobile').map(x => [x, myOth.filter(e => e.form === x.type)]).filter(x => x[1].length);
    return h('div', { class: 'card' },
      h('h2', { style: 'margin:0' }, title),
      has ? pctBar('📝 फॉर्म भरा % (बिल वाले खाते जिनका फॉर्म भरा ÷ कुल बिल)', pForm) : null,
      has ? pctBar('✅ नंबर मिला % (बिल वाले खाते जिनका नंबर मिला ÷ कुल बिल)', pGot) : null,
      h('div', { style: 'height:8px' }),
      numRow('🧾 बिल बने (बिल्ड रिपोर्ट के अनुसार)', bi.loaded ? myBilled : null, T('बिल बने'), 'billed'),
      numRow('📝 मोबाइल नंबर फॉर्म भरे', myMob, T('मोबाइल फॉर्म भरे'), 'entry'),
      numRow('✅ मोबाइल नंबर मिले', got, T('मोबाइल नंबर मिले'), 'entry', 'var(--green)'),
      numRow('🔴 बिल बने पर मोबाइल नंबर नहीं मिला', bi.loaded ? notGot : null, T('बिल बने पर नंबर नहीं मिला'), 'billed', 'var(--red)', true),
      numRow('🔴 बिल बना पर मोबाइल फॉर्म नहीं भरा', bi.loaded ? notFilled : null, T('बिल बना पर फॉर्म नहीं भरा'), 'billed', 'var(--red)', true),
      dups.length ? numRow('⚠️ संभावित डुप्लीकेट एंट्री', dups, T('संभावित डुप्लीकेट'), 'entry', 'var(--amber)') : null,
      forms.length ? h('div', { class: 'muted', style: 'margin:10px 0 2px;font-weight:600' }, 'अन्य फॉर्म') : null,
      forms.map(([x, list]) => numRow(x.ico + ' ' + x.name, list, T(x.name), 'entry')));
  }

  if (!f.reader) $app.append(block('पूरा उपखण्ड', billed, mob, oth));
  $app.append(h('h2', { style: 'margin:16px 4px 8px' }, 'मीटर रीडर वार'));
  const list = (f.reader ? [f.reader] : R.readers).map(name => ({
    name, b: billed.filter(x => x.reader === name), m: mob.filter(e => e.by === name), o: oth.filter(e => e.by === name)
  })).filter(x => x.b.length || x.m.length || x.o.length)
    .sort((a, b) => b.b.filter(x => x.status === 'none').length - a.b.filter(x => x.status === 'none').length || b.b.length - a.b.length);
  if (!list.length) $app.append(h('div', { class: 'card muted' }, 'इस फ़िल्टर में कोई डेटा नहीं।'));
  list.forEach(x => $app.append(block(x.name, x.b, x.m, x.o)));
  const sumPdf = h('button', { class: 'btn', style: 'background:#0B3D2E' }, '📄 सारांश रिपोर्ट PDF');
  const sumXls = h('button', { class: 'btn light' }, '⬇️ सारांश रिपोर्ट Excel');
  const sumTitle = 'मोबाइल नंबर संग्रह – सारांश (' + filterText + (f.reader ? ' · ' + f.reader : '') + ')';
  sumPdf.addEventListener('click', () => summaryPdf(sumTitle, summary, bi));
  sumXls.addEventListener('click', () => { const t = summaryTable(summary); downloadExcel(sumTitle, t.head, t.rows); });
  $app.insertBefore(h('div', { class: 'card' }, h('h2', null, '📄 सारांश रिपोर्ट'),
    h('p', { class: 'muted', style: 'margin:0' }, 'इस स्क्रीन पर जो दिख रहा है (चुनी गई तारीख, कैटेगरी, रीडर) वही एक तालिका में।'), sumPdf, sumXls), $app.children[3] || null);
  $app.append(h('p', { class: 'muted' }, 'किसी भी नीले अंक पर टैप करें – वही सूची Excel या PDF में डाउनलोड होगी। "बिल बना पर फॉर्म नहीं भरा" = रीडर के बिल वाले खाते जिनका मोबाइल फॉर्म अभी तक किसी ने नहीं भरा। "मोबाइल फॉर्म भरे" और "नंबर मिले" = रीडर ने खुद भरे।'));
  const again = h('button', { class: 'btn light' }, '🔄 फिर से लोड करें');
  again.addEventListener('click', renderProgress);
  $app.append(again, signature());
}

/* a count you can tap → download that list */
function numRow(label, list, title, kind, color, highlight) {
  if (list == null) return h('div', { class: 'stat' + (highlight ? ' hl' : '') }, h('span', null, label), h('b', null, '—'));
  const n = list.length;
  const v = h('button', { type: 'button', class: 'numlink', style: color ? `color:${color}` : '' }, n.toLocaleString('en-IN'));
  v.addEventListener('click', ev => { ev.stopPropagation(); if (!n) return toast('सूची खाली है'); listSheet(title, kind, list); });
  return h('div', { class: 'stat' + (highlight ? ' hl' : '') }, h('span', null, label), v);
}
function statRow(label, val, color) { return h('div', { class: 'stat' }, h('span', null, label), h('b', { style: color ? `color:${color}` : '' }, val)); }

const HEAD_BILLED = ['क्र.', 'खाता संख्या', 'उपभोक्ता का नाम', 'गाँव/क्षेत्र', 'सप्लाई कैटेगरी', 'बिल बनाने वाला रीडर', 'बिल तारीख', 'स्थिति', 'मोबाइल नंबर', 'परिणाम', 'एंट्री करने वाला', 'एंट्री समय'];
const HEAD_ENTRY = ['क्र.', 'खाता संख्या', 'उपभोक्ता का नाम', 'गाँव/क्षेत्र', 'सप्लाई कैटेगरी', 'फॉर्म', 'एंट्री करने वाला', 'एंट्री समय', 'मोबाइल नंबर', 'परिणाम', 'संभावित डुप्लीकेट'];
const COL_HI = {
  'Connection Status (master)': 'कनेक्शन स्थिति (सिस्टम)', 'Meter No (master)': 'मीटर नं. (सिस्टम)', 'Tariff Code (master)': 'टैरिफ कोड (सिस्टम)',
  'Load kW (master)': 'भार kW (सिस्टम)', 'Name (if not in list)': 'नाम (सूची में नहीं)', 'Actual Use': 'वास्तविक उपयोग (साइट)',
  'Activity Seen': 'क्या गतिविधि दिखी', 'Remarks': 'टिप्पणी', 'Reason': 'कारण', 'Local Information': 'स्थानीय जानकारी',
  'Smart Meter No (site)': 'स्मार्ट मीटर नं. (साइट)', 'Non-Smart Meter No (site)': 'नॉन-स्मार्ट मीटर नं. (साइट)', 'Meter Photo': 'मीटर फोटो',
  'Meter Condition': 'मीटर की हालत', 'Meter Reading (kWh)': 'मीटर रीडिंग (kWh)', 'Demand MD (kW)': 'डिमांड (kW)',
  'Actual Location': 'असल में कहाँ है', 'Should Belong To': 'किस क्षेत्र का होना चाहिए', 'Site Condition': 'साइट पर स्थिति',
  'Meter No (site)': 'मीटर नं. (साइट)', 'Use': 'उपयोग', 'Since When': 'कब से', 'Consumer Name': 'उपभोक्ता का नाम',
  'Father/Husband': 'पिता/पति', 'Address / Village': 'पता / गाँव', 'Mobile': 'मोबाइल', 'Receipt / Application No': 'रसीद / आवेदन नं.',
  'Connection Date': 'कनेक्शन की तारीख', 'Load kW': 'भार (kW)', 'Receipt Photo': 'रसीद फोटो', 'Account In Use': 'इस्तेमाल में खाता',
  'Location': 'लोकेशन (GPS)', 'Earlier Visit': 'पिछली विज़िट'
};
function colHi(k) {
  if (COL_HI[k]) return COL_HI[k];
  let m = k.match(/^Premises Photo (\d)$/); if (m) return 'परिसर फोटो ' + m[1];
  m = k.match(/^Photo (\d)$/); if (m) return 'फोटो ' + m[1];
  m = k.match(/^(Account|Name|SDO) (\d)$/); if (m) return ({ Account: 'खाता ', Name: 'नाम ', SDO: 'उपखंड ' })[m[1]] + m[2];
  return k;
}
function listRows(kind, list, extraKeys) {
  if (kind === 'billed') return list.map((r, i) => [i + 1, r.acct, r.name, r.village, r.cat, r.reader, r.date, STATUS_TXT[r.status], r.mobile, r.result, r.by, r.at]);
  if (extraKeys) return list.map((e, i) => [i + 1, e.acct, e.name, e.village, e.cat, fname(e.form), e.by, e.at]
    .concat(extraKeys.map(k => e.extra[k] || ''), [e.dup ? 'हाँ' : '']));
  return list.map((e, i) => [i + 1, e.acct, e.name, e.village, e.cat, fname(e.form), e.by, e.at, e.num, e.result, e.dup ? 'हाँ' : '']);
}
function listSheet(title, kind, list) {
  // a list of one non-mobile form → that form's own details as columns
  const forms = new Set(list.map(e => e.form));
  let extraKeys = null;
  if (kind === 'entry' && !forms.has('mobile')) {
    extraKeys = [];
    list.forEach(e => Object.keys(e.extra || {}).forEach(k => { if (!extraKeys.includes(k)) extraKeys.push(k); }));
    // site details first, system details after, photos and GPS last
    const rank = k => /^location$/i.test(k) ? 4 : /photo/i.test(k) ? 3 : /\(master\)/.test(k) ? 2 : 1;
    extraKeys.sort((a, b) => rank(a) - rank(b) || (/photo/i.test(a) && /photo/i.test(b) ? a.localeCompare(b) : 0));
  }
  const head = kind === 'billed' ? HEAD_BILLED
    : extraKeys ? ['क्र.', 'खाता संख्या', 'उपभोक्ता का नाम', 'गाँव/क्षेत्र', 'सप्लाई कैटेगरी', 'फॉर्म', 'एंट्री करने वाला', 'एंट्री समय'].concat(extraKeys.map(colHi), ['संभावित डुप्लीकेट'])
    : HEAD_ENTRY;
  const rows = listRows(kind, list, extraKeys);
  const x = h('button', { class: 'btn' }, '⬇️ Excel डाउनलोड');
  const p = h('button', { class: 'btn gray' }, '⬇️ PDF डाउनलोड');
  const c = h('button', { class: 'btn light' }, 'बंद करें');
  const preview = h('div', { class: 'muted', style: 'max-height:160px;overflow:auto;margin-top:8px;font-size:13px' },
    rows.slice(0, 8).map(r => h('div', null, r[1] + ' · ' + (r[2] || '') + (kind === 'billed' ? ' · ' + r[7] : ' · ' + (extraKeys ? r.slice(8, 10).filter(Boolean).join(' · ') : (r[8] || r[9] || r[5]))))),
    rows.length > 8 ? h('div', null, `… और ${rows.length - 8}`) : null);
  const box = h('div', { class: 'modal' }, h('div', { class: 'sheet' }, h('h2', null, title), h('div', null, `${rows.length.toLocaleString('en-IN')} पंक्तियाँ`), preview, x, p, c));
  x.addEventListener('click', () => downloadExcel(title, head, rows));
  p.addEventListener('click', () => downloadPdf(title, head, rows));
  c.addEventListener('click', () => box.remove());
  box.addEventListener('click', e => { if (e.target === box) box.remove(); });
  document.body.append(box);
}

/* ---------- downloads ---------- */
function loadScript(src) {
  return new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = src; sc.onload = res; sc.onerror = rej; document.head.append(sc); });
}
function fileSafe(t) { return String(t).replace(/[^\p{L}\p{M}\p{N}]+/gu, '_').replace(/^_|_$/g, '').slice(0, 60); }
async function downloadExcel(title, head, rows) {
  toast('Excel बन रही है…');
  try {
    if (!window.XLSX) await loadScript('https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js');
    const ws = XLSX.utils.aoa_to_sheet([[title + ' · ' + REPORT.d.generatedAt + ' · Meter reader kuthond v' + APP_VERSION], head].concat(rows));
    ws['!cols'] = head.map((x, i) => ({ wch: i === 0 ? 6 : (i === 2 ? 24 : 16) }));
    for (let i = 0; i < rows.length; i++) { const cell = ws[XLSX.utils.encode_cell({ r: i + 2, c: 1 })]; if (cell) { cell.t = 's'; cell.z = '@'; } }
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'सूची');
    XLSX.writeFile(wb, fileSafe(title) + '_' + todayStr() + '.xlsx');
  } catch (e) { toast('Excel नहीं बन पाई – इंटरनेट जाँचें'); }
}
function pdfCell(x) {
  const v = String(x == null ? '' : x);
  if (/^https?:\/\//.test(v)) return '<td><a href="' + esc(v) + '">फोटो देखें</a></td>';
  if (/^-?\d+\.\d+,-?\d+\.\d+$/.test(v)) return '<td><a href="https://maps.google.com/?q=' + esc(v) + '">' + esc(v) + '</a></td>';
  return '<td>' + esc(v) + '</td>';
}
function summaryTable(summary) {
  const used = FORMS.filter(x => x.type !== 'mobile' && summary.some(s => s.ofForm[x.type]));
  const head = ['', 'बिल बने', 'मोबाइल फॉर्म भरे', 'मोबाइल नंबर मिले', 'बिल बने पर नंबर नहीं मिला', 'बिल बना पर फॉर्म नहीं भरा', 'फॉर्म भरा %', 'नंबर मिला %', 'संभावित डुप्लीकेट'].concat(used.map(x => x.name));
  const rows = summary.map(s => [s.title, s.billed, s.forms, s.got, s.notGot, s.notFilled, s.pForm, s.pGot, s.dups].concat(used.map(x => s.ofForm[x.type] || 0)));
  return { head, rows };
}
function summaryPdf(title, summary, bi) {
  const t = summaryTable(summary);
  const html = `<!DOCTYPE html><html lang="hi"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>@page{size:A4 landscape;margin:10mm}body{font-family:"Noto Sans Devanagari","Nirmala UI",Arial,sans-serif;font-size:11px;color:#1d2433}
h1{font-size:16px;margin:0 0 2px}p{margin:0 0 10px;color:#555}table{border-collapse:collapse;width:100%}
th,td{border:1px solid #999;padding:5px 6px;text-align:right}th{background:#dfe7f2;text-align:center}td:first-child,th:first-child{text-align:left}
tr.total td{font-weight:700;background:#f3f6fa}td.hl{background:#fdecea;color:#C62828;font-weight:700}th.hl{background:#f8c9c4}
tr{page-break-inside:avoid}thead{display:table-header-group}.foot{margin-top:10px;font-size:10px;color:#777}</style></head>
<body><h1>${esc(title)}</h1><p>बिल्ड रिपोर्ट: ${esc(bi.reportDate ? bi.reportDate + ' तक का डेटा' : '—')} · बनाया: ${esc(REPORT.d.generatedAt)}</p>
<table><thead><tr>${t.head.map((x, i) => '<th' + (i === 4 || i === 5 ? ' class="hl"' : '') + '>' + esc(x) + '</th>').join('')}</tr></thead><tbody>
${t.rows.map((r, j) => '<tr' + (j === 0 && summary[0].title === 'पूरा उपखण्ड' ? ' class="total"' : '') + '>' + r.map((x, i) => '<td' + (i === 4 || i === 5 ? ' class="hl"' : '') + '>' + esc(x) + '</td>').join('') + '</tr>').join('')}
</tbody></table>
<div class="foot">"बिल बने पर नंबर नहीं मिला" = रीडर के बिल वाले खाते जिनका नंबर अभी तक नहीं मिला (फॉर्म नहीं भरा, या भरा पर नंबर नहीं मिला)। "बिल बना पर फॉर्म नहीं भरा" = रीडर के बिल वाले खाते जिनका मोबाइल फॉर्म अभी तक किसी ने नहीं भरा। फॉर्म भरा % = बिल वाले खाते जिनका फॉर्म भरा ÷ कुल बिल। नंबर मिला % = बिल वाले खाते जिनका नंबर मिला ÷ कुल बिल। "मोबाइल फॉर्म भरे" और "मोबाइल नंबर मिले" = रीडर ने खुद भरे। · Meter reader kuthond v${APP_VERSION} · Developed by Nikhil Jindal</div>
<script>window.onload=function(){setTimeout(function(){window.print()},300)}<\/script></body></html>`;
  const w = window.open('', '_blank');
  if (w) { w.document.open(); w.document.write(html); w.document.close(); }
  else {
    const fr = h('iframe', { style: 'position:fixed;right:0;bottom:0;width:0;height:0;border:0' });
    document.body.append(fr); fr.contentDocument.open(); fr.contentDocument.write(html.replace(/<script>[\s\S]*<\/script>/, '')); fr.contentDocument.close();
    setTimeout(() => { fr.contentWindow.print(); setTimeout(() => fr.remove(), 60000); }, 400);
  }
  toast('प्रिंट विंडो में "Save as PDF" चुनें', 4000);
}
function downloadPdf(title, head, rows) {
  const html = `<!DOCTYPE html><html lang="hi"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>@page{size:A4 landscape;margin:10mm}body{font-family:"Noto Sans Devanagari","Nirmala UI",Arial,sans-serif;font-size:10px}
h1{font-size:14px;margin:0 0 4px}p{margin:0 0 8px;color:#555}table{border-collapse:collapse;width:100%}
th,td{border:1px solid #999;padding:3px 4px;text-align:left}th{background:#dfe7f2}tr{page-break-inside:avoid}thead{display:table-header-group}</style></head>
<body><h1>${esc(title)}</h1><p>Meter reader kuthond v${APP_VERSION} · ${esc(REPORT.d.generatedAt)} · ${rows.length} पंक्तियाँ</p>
<table><thead><tr>${head.map(x => '<th>' + esc(x) + '</th>').join('')}</tr></thead><tbody>
${rows.map(r => '<tr>' + r.map(pdfCell).join('') + '</tr>').join('')}
</tbody></table><script>window.onload=function(){setTimeout(function(){window.print()},300)}<\/script></body></html>`;
  const w = window.open('', '_blank');
  if (w) { w.document.open(); w.document.write(html); w.document.close(); }
  else {
    const fr = h('iframe', { style: 'position:fixed;right:0;bottom:0;width:0;height:0;border:0' });
    document.body.append(fr); fr.contentDocument.open(); fr.contentDocument.write(html.replace(/<script>[\s\S]*<\/script>/, '')); fr.contentDocument.close();
    setTimeout(() => { fr.contentWindow.print(); setTimeout(() => fr.remove(), 60000); }, 400);
  }
  toast('प्रिंट विंडो में "Save as PDF" चुनें', 4000);
}

/* ====================== start ====================== */
async function start() {
  updateNet();
  if (!SCRIPT_URL || SCRIPT_URL.includes('PASTE')) return renderSetupMissing();
  if (!getAuth()) return renderLogin();
  $app.innerHTML = '<div class="card muted">सूची लोड हो रही है…</div>';
  try {
    const ok = DATA.map ? true : await loadLocalData();
    if (!ok) return renderDownload(false);
  } catch (e) { return renderDownload(false); }
  renderHome();
  syncNow();
  refreshRole();
}
async function refreshRole() {
  const a = getAuth();
  if (!a || !navigator.onLine) return;
  try {
    const r = await api({ action: 'login', pin: a.pin }, 20000);
    if (r.ok && r.name !== a.name) {
      setAuth(Object.assign({}, a, { name: r.name }));
      if (currentView === 'home') renderHome();
    }
  } catch (e) { }
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
start();
