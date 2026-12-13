#!/usr/bin/env node
// Printer Watch: a small web app for the FlashForge Adventurer 5M Pro.
// Run it on a computer on the same network as the printer:  node server.js
// No packages to install; needs Node.js 18 or newer.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const os = require('os');
const { exec, execFile } = require('child_process');

// ---------- config ----------
// Settings live in config.json, which the setup page (http://localhost:3999) writes.
const CONFIG_FILE = path.join(__dirname, 'config.json');
const SETUP_PORT = 3999;
let cfg, API, CAMERA, TOKEN = '';

function loadConfig() {
  let fileCfg = {};
  if (fs.existsSync(CONFIG_FILE)) {
    try { fileCfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); }
    catch (e) { console.error('config.json is not valid JSON:', e.message); }
  }
  cfg = {
    printerIp: process.env.PRINTER_IP || fileCfg.printerIp || '',
    serialNumber: process.env.PRINTER_SERIAL || fileCfg.serialNumber || '',
    checkCode: process.env.PRINTER_CHECK_CODE || fileCfg.checkCode || '',
    port: Number(process.env.PORT || fileCfg.port || 3000),
    password: process.env.PASSWORD || fileCfg.password || '',
    apiPort: Number(fileCfg.apiPort || 8898),
    cameraUrl: fileCfg.cameraUrl || '',
    // Websites allowed to use this app from the internet (the page on your GitHub site).
    allowedOrigins: fileCfg.allowedOrigins || ['https://kostabm.github.io'],
  };
  API = `http://${cfg.printerIp}:${cfg.apiPort}`;
  CAMERA = cfg.cameraUrl || `http://${cfg.printerIp}:8080/?action=stream`;
  if (secret) TOKEN = cfg.password ? crypto.createHmac('sha256', secret).update(cfg.password).digest('hex') : '';
}
// A password is always required, so the app is never open to the internet.
const isSetUp = () => !!(cfg.printerIp && cfg.serialNumber && cfg.checkCode && cfg.password);

// ---------- printer API ----------
async function printer(endpoint, extra = {}, timeoutMs = 8000) {
  const res = await fetch(API + endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ serialNumber: cfg.serialNumber, checkCode: cfg.checkCode, ...extra }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`Printer sent an unexpected reply (${res.status})`); }
  if (data.code !== 0 && data.code !== undefined) throw new Error(data.message || `Printer error code ${data.code}`);
  return data;
}

const control = (cmd, args) => printer('/control', { payload: { cmd, args } });

async function getDetail() {
  return (await printer('/detail', {}, 5000)).detail || {};
}

async function listFiles() {
  const data = await printer('/gcodeList');
  // Newer firmware returns gcodeListDetail with objects; older returns plain names.
  if (Array.isArray(data.gcodeListDetail) && data.gcodeListDetail.length) {
    return data.gcodeListDetail.map(f => ({ name: f.gcodeFileName || f.fileName || f.name, printTime: f.printingTime, filament: f.totalFilamentWeight }));
  }
  return (data.gcodeList || []).map(name => ({ name }));
}

async function startPrint(fileName, leveling) {
  return printer('/printGcode', { fileName, levelingBeforePrint: !!leveling });
}

// Upload a file to the printer. Built by hand so the request has a Content-Length,
// which the printer's firmware expects.
function uploadToPrinter(fileName, buf, { printNow, leveling }) {
  return new Promise((resolve, reject) => {
    const boundary = '----PrinterWatch' + crypto.randomBytes(12).toString('hex');
    const safeName = fileName.replace(/["\r\n]/g, '_');
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="gcodeFile"; filename="${safeName}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`);
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const body = Buffer.concat([head, buf, tail]);
    const req = http.request(API + '/uploadGcode', {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': body.length,
        serialNumber: cfg.serialNumber,
        checkCode: cfg.checkCode,
        fileSize: String(buf.length),
        printNow: String(!!printNow),
        levelingBeforePrint: String(!!leveling),
        // Headers newer firmware reads; older firmware ignores them.
        flowCalibration: 'false',
        useMatlStation: 'false',
        gcodeToolCnt: '0',
        materialMappings: Buffer.from('[]').toString('base64'),
      },
      timeout: 120000,
    }, res => {
      let text = '';
      res.on('data', c => text += c);
      res.on('end', () => {
        try {
          const data = JSON.parse(text);
          if (data.code !== 0 && data.code !== undefined) return reject(new Error(data.message || `Upload failed (code ${data.code})`));
          resolve(data);
        } catch { reject(new Error(`Upload failed (${res.statusCode})`)); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Upload timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const IDLE = new Set(['ready', 'completed', 'cancel']);
const ACTIVE = new Set(['printing', 'paused', 'pausing', 'heating', 'busy', 'calibrate_doing']);

async function waitForIdle(maxMs = 90000) {
  const end = Date.now() + maxMs;
  while (Date.now() < end) {
    const d = await getDetail().catch(() => ({}));
    if (IDLE.has(d.status)) return d;
    await sleep(2000);
  }
  throw new Error('The printer did not finish stopping in time. Try starting the print again in a moment.');
}

// ---------- print queue (saved to queue.json) ----------
const QUEUE_FILE = path.join(__dirname, 'queue.json');
let queue = [];
try { queue = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8')); } catch { queue = []; }
const saveQueue = () => fs.writeFileSync(QUEUE_FILE, JSON.stringify(queue, null, 2));

// ---------- web server ----------
function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, limit = 512 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('File too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
const readJson = async req => { const b = await readBody(req, 1024 * 1024); return b.length ? JSON.parse(b) : {}; };

// ---------- password, login tokens and lockout ----------
// The token is made from the password plus a random secret kept on this computer,
// so changing the password signs everyone out.
const SECRET_FILE = path.join(__dirname, '.secret');
var secret;
try { secret = fs.readFileSync(SECRET_FILE, 'utf8').trim(); } catch {}
if (!secret) { secret = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(SECRET_FILE, secret); }
loadConfig();

const same = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

function clientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
}

// After 8 wrong passwords from one address, wait 15 minutes.
const failures = new Map();
function lockedOut(ip) {
  const f = failures.get(ip);
  if (f && Date.now() - f.first > 15 * 60 * 1000) { failures.delete(ip); return false; }
  return !!f && f.count >= 8;
}
function recordFailure(ip) {
  const f = failures.get(ip) || { count: 0, first: Date.now() };
  f.count++; failures.set(ip, f);
}

// Returns null if OK, or [status, message] if not.
// Returns 'owner' (full control), 'viewer' (the spectator link) or null.
function roleOf(req, url) {
  const token = req.headers['x-token'] || url.searchParams.get('token') || '';
  if (!token) return null;
  if (TOKEN && same(token, TOKEN)) return 'owner';
  if (settings.viewerKey && same(token, settings.viewerKey)) return 'viewer';
  return null;
}

async function login(req, res) {
  const ip = clientIp(req);
  if (lockedOut(ip)) return send(res, 429, { error: 'Too many wrong passwords. Try again in 15 minutes.' });
  let body = {};
  try { body = await readJson(req); } catch {}
  if (!same(body.password || '', cfg.password)) {
    recordFailure(ip);
    await sleep(800);
    return send(res, 401, { error: 'Wrong password' });
  }
  failures.delete(ip);
  send(res, 200, { token: TOKEN });
}

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && cfg.allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Token');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}

function proxyCamera(req, res) {
  const up = http.get(CAMERA, { timeout: 8000 }, upRes => {
    res.writeHead(upRes.statusCode, {
      'Content-Type': upRes.headers['content-type'] || 'multipart/x-mixed-replace',
      'Cache-Control': 'no-store',
      Connection: 'close',
    });
    upRes.pipe(res);
  });
  up.on('timeout', () => up.destroy(new Error('timeout')));
  up.on('error', () => { if (!res.headersSent) { res.writeHead(502); res.end('Camera offline'); } else res.end(); });
  req.on('close', () => up.destroy());
}

const routes = {
  'GET /api/status': async () => {
    const detail = await getDetail();
    return { detail: publicDetail(detail), queue };
  },
  'POST /api/control': async (req) => {
    const { action } = await readJson(req);
    const map = { pause: 'pause', resume: 'continue', cancel: 'cancel' };
    if (!map[action]) throw Object.assign(new Error('Unknown action'), { status: 400 });
    if (action === 'pause') userPausedAt = Date.now();
    if (action === 'cancel') userCancelledAt = Date.now();
    await control('jobCtl_cmd', { jobID: '', action: map[action] });
    return { ok: true };
  },
  'POST /api/light': async (req) => {
    const { on } = await readJson(req);
    await control('lightControl_cmd', { status: on ? 'open' : 'close' });
    return { ok: true };
  },
  'POST /api/camera-on': async () => {
    await control('streamCtrl_cmd', { action: 'open' });
    return { ok: true };
  },
  'GET /api/files': async () => ({ files: await listFiles() }),
  'POST /api/print': async (req) => {
    const { file, leveling, replace } = await readJson(req);
    if (!file) throw Object.assign(new Error('No file chosen'), { status: 400 });
    const d = await getDetail();
    if (ACTIVE.has(d.status)) {
      if (!replace) throw Object.assign(new Error('The printer is busy. Use "Switch to this" to cancel the current print first.'), { status: 409 });
      userCancelledAt = Date.now();
      await control('jobCtl_cmd', { jobID: '', action: 'cancel' });
      await sleep(3000);
      await waitForIdle();
    }
    await startPrint(file, leveling);
    return { ok: true };
  },
  'POST /api/upload': async (req, url) => {
    const name = (url.searchParams.get('name') || '').trim();
    if (!/\.(gcode|gx|3mf)$/i.test(name)) throw Object.assign(new Error('Pick a .gcode, .gx or .3mf file'), { status: 400 });
    const printNow = url.searchParams.get('printNow') === 'true';
    const leveling = url.searchParams.get('leveling') === 'true';
    const addToQueue = url.searchParams.get('queue') === 'true';
    const buf = await readBody(req);
    if (printNow) {
      const d = await getDetail();
      if (ACTIVE.has(d.status)) throw Object.assign(new Error('The printer is busy, so it can\'t print this now. Add it to the queue instead.'), { status: 409 });
    }
    await uploadToPrinter(name, buf, { printNow, leveling });
    if (addToQueue) { queue.push({ id: crypto.randomUUID(), file: name, leveling }); saveQueue(); }
    return { ok: true, queue };
  },
  'POST /api/queue': async (req) => {
    const { file, leveling } = await readJson(req);
    if (!file) throw Object.assign(new Error('No file chosen'), { status: 400 });
    queue.push({ id: crypto.randomUUID(), file, leveling: !!leveling }); saveQueue();
    return { queue };
  },
  'POST /api/queue/remove': async (req) => {
    const { id } = await readJson(req);
    queue = queue.filter(q => q.id !== id); saveQueue();
    return { queue };
  },
  'POST /api/queue/move': async (req) => {
    const { id, dir } = await readJson(req);
    const i = queue.findIndex(q => q.id === id), j = i + (dir === 'up' ? -1 : 1);
    if (i >= 0 && j >= 0 && j < queue.length) { [queue[i], queue[j]] = [queue[j], queue[i]]; saveQueue(); }
    return { queue };
  },
  'POST /api/queue/next': async () => {
    if (!queue.length) throw Object.assign(new Error('The queue is empty'), { status: 400 });
    const d = await getDetail();
    if (ACTIVE.has(d.status)) throw Object.assign(new Error('Wait until the current print is done'), { status: 409 });
    const next = queue[0];
    await startPrint(next.file, next.leveling);
    queue.shift(); saveQueue();
    return { ok: true, started: next.file, queue };
  },
};

const thumbCache = new Map();
async function thumb(res, file) {
  try {
    let buf = thumbCache.get(file);
    if (!buf) {
      const data = await printer('/gcodeThumb', { fileName: file });
      if (!data.imageData) throw new Error('no thumbnail');
      buf = Buffer.from(data.imageData, 'base64');
      if (thumbCache.size > 200) thumbCache.clear();
      thumbCache.set(file, buf);
    }
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=3600' });
    res.end(buf);
  } catch { res.writeHead(404); res.end(); }
}

// ---------- phone alerts (Web Push) ----------
// The home computer watches the printer and sends a notification to your phone when a
// print finishes, pauses by itself, or hits an error. It uses the standard Web Push
// system (Apple's on iPhone), encrypted so only your phone can read it.
const VAPID_FILE = path.join(__dirname, 'vapid.json');
const SUBS_FILE = path.join(__dirname, 'push.json');
const b64u = buf => Buffer.from(buf).toString('base64url');

let vapid;
try { vapid = JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8')); } catch {}
if (!vapid) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  vapid = { privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }), publicKey: b64u(publicKey.export({ type: 'spki', format: 'der' }).subarray(-65)) };
  fs.writeFileSync(VAPID_FILE, JSON.stringify(vapid, null, 2));
}
let subs = [];
try { subs = JSON.parse(fs.readFileSync(SUBS_FILE, 'utf8')); } catch {}
const saveSubs = () => fs.writeFileSync(SUBS_FILE, JSON.stringify(subs, null, 2));

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

// Encrypt a message for one phone (RFC 8291, aes128gcm).
function encryptPush(sub, payload) {
  const uaPublic = Buffer.from(sub.keys.p256dh, 'base64url');
  const authSecret = Buffer.from(sub.keys.auth, 'base64url');
  const ecdh = crypto.createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const salt = crypto.randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(0, 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21); salt.copy(header, 0); header.writeUInt32BE(4096, 16); header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, body]);
}

// Prove to the push service that this computer is the one the phone signed up with (RFC 8292).
function vapidAuth(endpoint) {
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://kostabm.github.io/printer/' }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key: vapid.privateKey, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${vapid.publicKey}`;
}

async function sendPush(sub, message) {
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: vapidAuth(sub.endpoint), TTL: '86400', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream' },
    body: encryptPush(sub, JSON.stringify(message)),
    signal: AbortSignal.timeout(15000),
  });
  return res.status;
}

async function notifyAll(message) {
  if (!subs.length) return 0;
  let sent = 0;
  for (const sub of [...subs]) {
    try {
      const status = await sendPush(sub, message);
      if (status === 404 || status === 410) { subs = subs.filter(s => s.endpoint !== sub.endpoint); saveSubs(); }
      else if (status < 300) sent++;
      else console.error(`Alert not sent (push service said ${status})`);
    } catch (e) { console.error('Alert not sent:', e.message); }
  }
  console.log(`Sent alert "${message.title}" to ${sent} phone(s)`);
  return sent;
}

// ---------- settings (settings.json) ----------
const SETTINGS_FILE = path.join(__dirname, 'settings.json');
let settings = { almostDoneMinutes: 10, viewerKey: '' };
try { settings = { ...settings, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) }; } catch {}
const saveSettings = () => fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
if (!settings.viewerKey) { settings.viewerKey = crypto.randomBytes(16).toString('hex'); saveSettings(); }

// ---------- camera snapshots ----------
// Grab one picture from the camera's live video.
function snapshot(timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0), done = false;
    const finish = (err, img) => { if (done) return; done = true; req.destroy(); err ? reject(err) : resolve(img); };
    const req = http.get(CAMERA, { timeout: timeoutMs }, res => {
      if (res.statusCode !== 200) return finish(new Error(`camera ${res.statusCode}`));
      if (/image\/jpeg/i.test(res.headers['content-type'] || '')) { // a plain picture, not video
        const parts = []; res.on('data', c => parts.push(c)); res.on('end', () => finish(null, Buffer.concat(parts))); return;
      }
      res.on('data', c => {
        buf = Buffer.concat([buf, c]);
        const start = buf.indexOf(Buffer.from([0xff, 0xd8]));
        if (start < 0) { if (buf.length > 4e6) finish(new Error('no picture')); return; }
        // Use the frame's Content-Length if the camera sends one; otherwise look for the end marker.
        const head = buf.subarray(Math.max(0, start - 300), start).toString('latin1');
        const len = /Content-Length:\s*(\d+)/i.exec(head);
        if (len && buf.length >= start + +len[1]) return finish(null, buf.subarray(start, start + +len[1]));
        if (!len) { const end = buf.indexOf(Buffer.from([0xff, 0xd9]), start + 2); if (end > 0) return finish(null, buf.subarray(start, end + 2)); }
        if (buf.length > 8e6) finish(new Error('picture too big'));
      });
      res.on('end', () => finish(new Error('camera stream ended')));
    });
    req.on('timeout', () => finish(new Error('camera timeout')));
    req.on('error', e => finish(e));
  });
}

// ---------- print history, photos and timelapse ----------
const DATA_DIR = path.join(__dirname, 'data');
const PRINTS_DIR = path.join(DATA_DIR, 'prints');
fs.mkdirSync(PRINTS_DIR, { recursive: true });
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const JOB_FILE = path.join(DATA_DIR, 'job.json');
let history = [], job = null;
try { history = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')); } catch {}
try { job = JSON.parse(fs.readFileSync(JOB_FILE, 'utf8')); } catch {}
const saveHistory = () => fs.writeFileSync(HISTORY_FILE, JSON.stringify(history, null, 2));
const saveJob = () => job ? fs.writeFileSync(JOB_FILE, JSON.stringify(job)) : fs.rmSync(JOB_FILE, { force: true });
const jobDir = id => path.join(PRINTS_DIR, id);
const MAX_FRAMES = 360, KEEP_PRINTS = 50;

function startJob(d) {
  const id = Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
  job = {
    id, file: d.printFileName, startedAt: Date.now() - (+d.printDuration || 0) * 1000,
    frames: [], frameGap: 4000, lastFrameAt: 0, lastLayer: -1, almostSent: false, hadError: false,
  };
  fs.mkdirSync(jobDir(id), { recursive: true });
  saveJob();
}

let capturing = false;
async function captureFrame(d) {
  if (capturing || !job) return;
  const now = Date.now(), layer = +d.printLayer || 0;
  const newLayer = layer > job.lastLayer;
  // One picture per layer (at most every few seconds), or every 30s if the printer doesn't report layers.
  if (!(newLayer && now - job.lastFrameAt >= job.frameGap) && !(layer === 0 && now - job.lastFrameAt >= Math.max(30000, job.frameGap))) return;
  capturing = true;
  try {
    const img = await snapshot();
    const j = job; if (!j) return;
    const name = `f${String(j.frames.length ? +j.frames[j.frames.length - 1].slice(1, 7) + 1 : 1).padStart(6, '0')}.jpg`;
    fs.writeFileSync(path.join(jobDir(j.id), name), img);
    j.frames.push(name); j.lastFrameAt = now; j.lastLayer = layer;
    if (j.frames.length > MAX_FRAMES) { // too many: keep every other picture and take them half as often
      const keep = [];
      j.frames.forEach((f, i) => { if (i % 2 === 0 || i === j.frames.length - 1) keep.push(f); else fs.rmSync(path.join(jobDir(j.id), f), { force: true }); });
      j.frames = keep; j.frameGap *= 2;
    }
    saveJob();
  } catch { /* camera busy or off: try again next time */ }
  finally { capturing = false; }
}

async function finishJob(result, d) {
  const j = job; job = null; saveJob();
  let hasPhoto = false;
  try {
    await sleep(3000); // let the print head move out of the way
    const img = await snapshot();
    fs.writeFileSync(path.join(jobDir(j.id), 'photo.jpg'), img);
    const name = `f${String(j.frames.length ? +j.frames[j.frames.length - 1].slice(1, 7) + 1 : 1).padStart(6, '0')}.jpg`;
    fs.writeFileSync(path.join(jobDir(j.id), name), img); j.frames.push(name);
    hasPhoto = true;
  } catch {}
  const entry = {
    id: j.id, file: j.file, startedAt: j.startedAt, endedAt: Date.now(), result,
    durationSec: Math.round((Date.now() - j.startedAt) / 1000),
    printSec: +d.printDuration || 0,
    filamentG: Math.round(((+d.estimatedLeftWeight || 0) + (+d.estimatedRightWeight || 0)) * 10) / 10 || null,
    layers: +d.targetPrintLayer || +d.printLayer || null,
    frames: j.frames, hasPhoto,
  };
  history.unshift(entry);
  for (const old of history.splice(KEEP_PRINTS)) fs.rmSync(jobDir(old.id), { recursive: true, force: true });
  saveHistory();
  return entry;
}

// ---------- temperature log (last 2 hours) ----------
const temps = [];
function logTemps(d) {
  temps.push([Date.now(), +d.leftTemp || 0, +d.leftTargetTemp || 0, +d.platTemp || 0, +d.platTargetTemp || 0, +d.chamberTemp || 0]);
  while (temps.length && temps[0][0] < Date.now() - 2 * 3600 * 1000) temps.shift();
}

// ---------- the watcher: runs every 5 seconds ----------
const PRINTING = new Set(['printing', 'heating', 'busy', 'calibrate_doing', 'pausing', 'paused']);
let lastStatus = null, lastFile = '', userPausedAt = 0, userCancelledAt = 0, watching = false;
const niceName = f => f ? `"${f.replace(/\.(gcode|gx|3mf)$/i, '').trim()}"` : 'Your print';

async function monitor() {
  if (!isSetUp() || watching) return;
  watching = true;
  try {
    let d;
    try { d = await getDetail(); } catch { return; } // printer off or unreachable: try again later
    logTemps(d);
    const st = d.status, active = PRINTING.has(st);
    const name = niceName(d.printFileName || lastFile);

    // Print tracking for history and timelapse.
    if (active && d.printFileName && job && job.file !== d.printFileName) await finishJob('cancelled', d);
    if (active && d.printFileName && !job) startJob(d);
    if (job && st === 'error') job.hadError = true;
    if (job && st === 'printing') await captureFrame(d);
    let ended = null;
    if (job && (st === 'completed' || st === 'cancel' || st === 'ready')) {
      ended = finishJob(st === 'completed' ? 'finished' : st === 'cancel' ? 'cancelled' : job.hadError ? 'failed' : 'stopped', d);
    }

    // "Almost done" alert.
    const mins = +settings.almostDoneMinutes || 0;
    if (job && st === 'printing' && mins > 0 && !job.almostSent && +d.estimatedTime > 0 && +d.estimatedTime <= mins * 60 &&
        (+d.printProgress || 0) > 0.05 && Date.now() - job.startedAt > 3 * 60 * 1000) {
      job.almostSent = true; saveJob();
      const left = Math.max(1, Math.round(+d.estimatedTime / 60));
      notifyAll({ title: '⏳ Almost done', body: `${name} has about ${left} minute${left === 1 ? '' : 's'} left.` }).catch(() => {});
    }

    // Alerts when the status changes.
    if (lastStatus && st !== lastStatus) {
      if (st === 'completed' && PRINTING.has(lastStatus)) {
        await ended;
        notifyAll({ title: '✅ Print finished!', body: `${name} is done. Open Printer Watch to see a photo of it.` }).catch(() => {});
      } else if (st === 'paused' && lastStatus === 'printing' && Date.now() - userPausedAt > 60000) {
        notifyAll({ title: '⏸️ Print paused', body: `${name} paused by itself. The filament may have run out.` }).catch(() => {});
      } else if (st === 'error') {
        notifyAll({ title: '⚠️ Printer problem', body: `${name} stopped with an error. Check the printer's screen.` }).catch(() => {});
      } else if (st === 'cancel' && PRINTING.has(lastStatus) && Date.now() - userCancelledAt > 60000) {
        notifyAll({ title: '✋ Print cancelled', body: `${name} was cancelled.` }).catch(() => {});
      }
    }
    await ended;
    lastStatus = st; if (d.printFileName) lastFile = d.printFileName;
  } finally { watching = false; }
}
setInterval(() => monitor().catch(e => console.error('watcher:', e.message)), 5000);

// ---------- live adjustments ----------
// Speed and fans go through the printer's web API; temperatures through its other port (8899).
function printerCommands(cmds, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: cfg.printerIp, port: 8899, timeout: timeoutMs });
    const queue = ['~M601 S1', ...cmds, '~M602']; let text = '', waiting = false;
    const next = () => {
      if (!queue.length) { sock.end(); return resolve(text); }
      waiting = true; sock.write(queue.shift() + '\r\n');
    };
    sock.on('connect', next);
    sock.on('data', d => { text += d; if (waiting && /ok\s*$/i.test(text.trimEnd())) { waiting = false; next(); } });
    sock.on('timeout', () => { sock.destroy(); reject(new Error('The printer didn\'t answer the temperature change')); });
    sock.on('error', e => reject(e));
  });
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(+v)));

// What spectators may see: no registration codes or network details.
const PRIVATE_FIELDS = ['flashRegisterCode', 'polarRegisterCode', 'ipAddr', 'macAddr', 'location', 'pid'];
const publicDetail = d => Object.fromEntries(Object.entries(d).filter(([k]) => !PRIVATE_FIELDS.includes(k)));

const summary = h => ({ ...h, frames: h.frames.length });
Object.assign(routes, {
  'GET /api/temps': async () => ({ points: temps }),
  'GET /api/history': async () => ({
    current: job ? { id: job.id, file: job.file, startedAt: job.startedAt, frames: job.frames.length, result: 'printing' } : null,
    items: history.map(summary),
  }),
  'POST /api/history/delete': async (req) => {
    const { id } = await readJson(req);
    const i = history.findIndex(h => h.id === id);
    if (i < 0) throw Object.assign(new Error('Not found'), { status: 404 });
    history.splice(i, 1); saveHistory();
    fs.rmSync(jobDir(id), { recursive: true, force: true });
    return { ok: true };
  },
  'GET /api/settings': async () => ({ almostDoneMinutes: settings.almostDoneMinutes }),
  'POST /api/settings': async (req) => {
    const b = await readJson(req);
    if (b.almostDoneMinutes !== undefined) settings.almostDoneMinutes = clamp(b.almostDoneMinutes, 0, 120);
    saveSettings();
    return { almostDoneMinutes: settings.almostDoneMinutes };
  },
  'POST /api/adjust': async (req) => {
    const b = await readJson(req);
    const d = await getDetail();
    if (b.speed !== undefined || b.coolingFan !== undefined || b.chamberFan !== undefined) {
      await control('printerCtl_cmd', {
        zAxisCompensation: +d.zAxisCompensation || 0,
        speed: b.speed !== undefined ? clamp(b.speed, 10, 200) : (+d.printSpeedAdjust || 100),
        chamberFan: b.chamberFan !== undefined ? clamp(b.chamberFan, 0, 100) : (+d.chamberFanSpeed || 0),
        coolingFan: b.coolingFan !== undefined ? clamp(b.coolingFan, 0, 100) : (+d.coolingFanSpeed || 0),
        coolingLeftFan: +d.coolingFanLeftSpeed || 0,
      });
    }
    const cmds = [];
    if (b.nozzle !== undefined) cmds.push(`~M104 S${clamp(b.nozzle, 0, 280)}`);
    if (b.bed !== undefined) cmds.push(`~M140 S${clamp(b.bed, 0, 110)}`);
    if (cmds.length) await printerCommands(cmds);
    return { ok: true };
  },
  'GET /api/viewer': async () => ({ key: settings.viewerKey, address: await tailscaleAddress() }),
  'POST /api/viewer/reset': async () => {
    settings.viewerKey = crypto.randomBytes(16).toString('hex'); saveSettings();
    return { key: settings.viewerKey, address: await tailscaleAddress() };
  },
});

// Pictures: a print's finish photo or one timelapse frame.
function media(res, url) {
  const id = url.searchParams.get('id') || '', n = url.searchParams.get('n');
  const entry = history.find(h => h.id === id) || (job && job.id === id ? job : null);
  if (!entry || !/^[a-z0-9]+$/.test(id)) { res.writeHead(404); return res.end(); }
  let file;
  if (n === null || n === 'photo') file = entry.hasPhoto ? 'photo.jpg' : entry.frames[entry.frames.length - 1];
  else file = entry.frames[+n];
  if (!file) { res.writeHead(404); return res.end(); }
  fs.readFile(path.join(jobDir(id), file), (err, data) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' });
    res.end(data);
  });
}

// Spectators (the share link) may only watch.
const VIEWER_OK = new Set(['GET /api/status', 'GET /api/temps']);


Object.assign(routes, {
  'GET /api/push/key': async () => ({ publicKey: vapid.publicKey }),
  'POST /api/push/subscribe': async (req) => {
    const { subscription } = await readJson(req);
    if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth || !/^https:\/\//.test(subscription.endpoint)) throw Object.assign(new Error('Bad subscription'), { status: 400 });
    subs = subs.filter(s => s.endpoint !== subscription.endpoint);
    subs.push({ endpoint: subscription.endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } });
    saveSubs();
    return { ok: true };
  },
  'POST /api/push/unsubscribe': async (req) => {
    const { endpoint } = await readJson(req);
    subs = subs.filter(s => s.endpoint !== endpoint); saveSubs();
    return { ok: true };
  },
  'POST /api/push/test': async (req) => {
    const { endpoint } = await readJson(req);
    const sub = subs.find(s => s.endpoint === endpoint);
    if (!sub) throw Object.assign(new Error('Alerts aren\'t turned on for this phone. Turn them on again.'), { status: 404 });
    const status = await sendPush(sub, { title: '🔔 Test alert', body: 'Alerts work! You\'ll get one like this when a print finishes.' });
    if (status >= 300) throw new Error(`The notification service refused it (${status}). Turn alerts off and on again.`);
    return { ok: true };
  },
});

// Only these files are ever served, so config.json and the rest stay private.
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  cors(req, res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const stat = req.method === 'GET' && STATIC[url.pathname];
  if (stat) {
    return fs.readFile(path.join(__dirname, stat[0]), (err, data) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': stat[1], 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }
  if (url.pathname === '/api/ping') return send(res, 200, { ok: true, app: 'printer-watch', needsPassword: !!cfg.password });
  if (url.pathname === '/api/login' && req.method === 'POST') {
    if (!isSetUp()) return send(res, 503, { error: 'Printer Watch isn\'t set up yet. On the home computer, open http://localhost:3999 to set it up.' });
    return login(req, res);
  }

  if (!isSetUp()) return send(res, 503, { error: 'Printer Watch isn\'t set up yet. On the home computer, open http://localhost:3999 to set it up.' });

  const role = roleOf(req, url);
  if (!role) {
    if (lockedOut(clientIp(req))) return send(res, 429, { error: 'Too many wrong passwords. Try again in 15 minutes.' });
    return send(res, 401, { error: 'Password needed' });
  }
  const key = `${req.method} ${url.pathname}`;
  if (role === 'viewer' && url.pathname !== '/camera' && url.pathname !== '/api/thumb' && !VIEWER_OK.has(key)) {
    return send(res, 403, { error: 'This link can only watch the printer.' });
  }

  if (url.pathname === '/camera') return proxyCamera(req, res);
  if (url.pathname === '/api/thumb') return thumb(res, url.searchParams.get('file') || '');
  if (url.pathname === '/api/media') return media(res, url);
  const route = routes[key];
  if (route) {
    try {
      const out = await route(req, url);
      if (role === 'viewer' && out.detail) return send(res, 200, { detail: publicDetail(out.detail), queue: [], role });
      send(res, 200, { ...out, role });
    }
    catch (e) {
      const offline = e.name === 'TimeoutError' || e.cause?.code === 'ECONNREFUSED' || e.cause?.code === 'EHOSTUNREACH' || e.message === 'fetch failed';
      send(res, e.status || (offline ? 504 : 500), { error: offline ? `Can't reach the printer at ${cfg.printerIp}. Is it on and on the same Wi-Fi?` : e.message });
    }
    return;
  }
  res.writeHead(404); res.end('Not found');
});

// ---------- setup page (only on this computer, port 3999) ----------
// It listens on 127.0.0.1 only, so nothing from your Wi-Fi or the internet can reach it.

// Ask a printer for its info over its other port (8899).
function askPrinter(ip, timeoutMs = 2500) {
  return new Promise(resolve => {
    const sock = net.connect({ host: ip, port: 8899, timeout: 700 });
    let text = '', done = false;
    const finish = () => {
      if (done) return; done = true;
      try { sock.write('~M602\r\n'); } catch {}
      sock.destroy();
      const sn = /SN:\s*(\S+)/i.exec(text), name = /Machine Name:\s*(.+)/i.exec(text), type = /Machine Type:\s*(.+)/i.exec(text);
      resolve(sn || type ? { ip, serialNumber: sn ? sn[1].trim() : '', name: name ? name[1].trim() : '', type: type ? type[1].trim() : '' } : null);
    };
    sock.on('connect', () => {
      sock.setTimeout(timeoutMs);
      sock.write('~M601 S1\r\n');
      setTimeout(() => { try { sock.write('~M115\r\n'); } catch {} }, 300);
      setTimeout(finish, timeoutMs);
    });
    sock.on('data', d => { text += d; if (/SN:\s*\S+[\s\S]*ok/i.test(text)) finish(); });
    sock.on('timeout', finish);
    sock.on('error', () => { if (!done) { done = true; resolve(null); } });
    sock.on('close', finish);
  });
}

// Look for the printer on every home network this computer is on.
async function findPrinters() {
  const bases = new Set();
  for (const i of Object.values(os.networkInterfaces()).flat()) {
    if (!i || i.family !== 'IPv4' || i.internal) continue;
    if (/^(100\.|169\.254\.)/.test(i.address)) continue; // skip Tailscale and no-network addresses
    bases.add(i.address.split('.').slice(0, 3).join('.'));
  }
  const open = [];
  await Promise.all([...bases].flatMap(b => Array.from({ length: 254 }, (_, k) => `${b}.${k + 1}`)).map(ip =>
    new Promise(r => {
      const s = net.connect({ host: ip, port: 8899, timeout: 800 });
      s.on('connect', () => { open.push(ip); s.destroy(); r(); });
      s.on('timeout', () => { s.destroy(); r(); });
      s.on('error', () => r());
    })));
  const found = [];
  for (const ip of open) found.push((await askPrinter(ip)) || { ip, serialNumber: '', name: '', type: '' });
  return found;
}

const TS_EXE = process.platform === 'win32' ? 'C:\\Program Files\\Tailscale\\tailscale.exe'
  : process.platform === 'darwin' ? '/Applications/Tailscale.app/Contents/MacOS/Tailscale' : 'tailscale';
function tailscaleAddress() {
  return new Promise(resolve => {
    execFile(fs.existsSync(TS_EXE) ? TS_EXE : 'tailscale', ['status', '--json'], { timeout: 5000 }, (err, out) => {
      try { resolve(JSON.parse(out).Self.DNSName.replace(/\.$/, '') || ''); } catch { resolve(''); }
    });
  });
}

// Start Printer Watch hidden whenever this computer starts (Windows: Startup folder; Mac: login item).
function setAutostart() {
  try {
    if (process.platform === 'win32') {
      const dir = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
      const q = s => '""' + s + '""';
      const vbs = 'Set sh = CreateObject("WScript.Shell")\r\n' +
        `sh.CurrentDirectory = "${__dirname}"\r\n` +
        `sh.Run "${q(process.execPath)} ${q(path.join(__dirname, 'server.js'))}", 0, False\r\n`;
      fs.writeFileSync(path.join(dir, 'PrinterWatch.vbs'), vbs);
      return true;
    }
    if (process.platform === 'darwin') {
      const file = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.printerwatch.plist');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>com.printerwatch</string>
<key>ProgramArguments</key><array><string>${process.execPath}</string><string>${path.join(__dirname, 'server.js')}</string></array>
<key>RunAtLoad</key><true/></dict></plist>`);
      return true;
    }
  } catch (e) { console.error('Could not set up auto-start:', e.message); }
  return false;
}

const bad = msg => Object.assign(new Error(msg), { status: 400 });
const setupRoutes = {
  'GET /api/setup': async () => ({
    printerIp: cfg.printerIp, serialNumber: cfg.serialNumber, checkCode: cfg.checkCode,
    hasPassword: !!cfg.password, setUp: isSetUp(), address: await tailscaleAddress(),
  }),
  'POST /api/setup/find': async () => ({ printers: await findPrinters() }),
  'POST /api/setup/save': async (req) => {
    const b = await readJson(req);
    const printerIp = String(b.printerIp || '').trim();
    let serialNumber = String(b.serialNumber || '').trim();
    const checkCode = String(b.checkCode || '').trim();
    const password = String(b.password || '') || cfg.password;
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(printerIp)) throw bad('The printer address should look like 192.168.1.124');
    if (!checkCode) throw bad('Type in the check code. It\'s the "Printer ID" on the printer\'s Network Mode screen.');
    if (password.length < 6) throw bad('Make up a password with at least 6 characters.');
    if (!serialNumber) {
      serialNumber = (await askPrinter(printerIp))?.serialNumber || '';
      if (!serialNumber) throw bad('Couldn\'t read the serial number from the printer. Type it in (it starts with SN).');
    }
    // Check the details actually work before saving them.
    let detail;
    try {
      const r = await fetch(`http://${printerIp}:${cfg.apiPort}/detail`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serialNumber, checkCode }), signal: AbortSignal.timeout(6000),
      });
      const data = await r.json();
      if (data.code !== 0) throw bad(`The printer didn't accept that (${data.message || 'wrong check code or serial number'}). Check the code on the printer's Network Mode screen.`);
      detail = data.detail || {};
    } catch (e) {
      if (e.status) throw e;
      throw bad(`Couldn't reach the printer at ${printerIp}. Make sure it's on. If it still fails, turn on LAN Only on the printer (gear, Wi-Fi tab, Network Mode) and try again.`);
    }
    let existing = {};
    try { existing = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch {}
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ ...existing, printerIp, serialNumber, checkCode, password, port: cfg.port }, null, 2));
    loadConfig();
    const autostart = b.autostart !== false ? setAutostart() : false;
    return { ok: true, printerName: detail.name || '', serialNumber, autostart, address: await tailscaleAddress() };
  },
};

const LOCAL_HOST = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
const setupServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  // Only answer requests made on this computer, to this computer's own address.
  const origin = req.headers.origin;
  if (!LOCAL_HOST.test(req.headers.host || '') || (origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) {
    res.writeHead(403); return res.end('Open http://localhost:3999 on the computer running Printer Watch.');
  }
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/setup')) {
    return fs.readFile(path.join(__dirname, 'setup.html'), (err, data) => {
      if (err) { res.writeHead(404); return res.end('setup.html is missing'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(data);
    });
  }
  if (req.method === 'GET' && url.pathname === '/icon-192.png') {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    return fs.createReadStream(path.join(__dirname, 'icon-192.png')).pipe(res);
  }
  const route = setupRoutes[`${req.method} ${url.pathname}`];
  if (!route) { res.writeHead(404); return res.end(); }
  try { send(res, 200, await route(req, url)); }
  catch (e) { send(res, e.status || 500, { error: e.message }); }
});

function openBrowser(url) {
  if (process.env.NO_BROWSER) return;
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

// If Printer Watch is already running, just open it instead of starting a second copy.
function inUse(err, what) {
  if (err.code === 'EADDRINUSE') {
    console.log('Printer Watch is already running. Opening it in your browser.');
    openBrowser(isSetUp() ? `http://localhost:${cfg.port}` : `http://localhost:${SETUP_PORT}`);
    setTimeout(() => process.exit(0), 1500);
  } else { console.error(`Could not start ${what}:`, err.message); process.exit(1); }
}
server.on('error', e => inUse(e, 'Printer Watch'));
setupServer.on('error', e => inUse(e, 'the setup page'));

setupServer.listen(SETUP_PORT, '127.0.0.1', () => {
  server.listen(cfg.port, () => {
    const ips = Object.values(os.networkInterfaces()).flat()
      .filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
    console.log('Printer Watch is running.');
    console.log(`  Setup page (this computer only): http://localhost:${SETUP_PORT}`);
    console.log(`  On this computer:   http://localhost:${cfg.port}`);
    for (const ip of ips) console.log(`  On your phone/other: http://${ip}:${cfg.port}`);
    if (!isSetUp()) {
      console.log('  Not set up yet. Opening the setup page in your browser...');
      openBrowser(`http://localhost:${SETUP_PORT}`);
    } else console.log(`  Printer: ${cfg.printerIp}`);
  });
});
