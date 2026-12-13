#!/usr/bin/env node
// Printer Watch: a small web app for the FlashForge Adventurer 5M Pro.
// Run it on a computer on the same network as the printer:  node server.js
// No packages to install; needs Node.js 18 or newer.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- config ----------
const CONFIG_FILE = path.join(__dirname, 'config.json');
let fileCfg = {};
if (fs.existsSync(CONFIG_FILE)) {
  try { fileCfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); }
  catch (e) { console.error('config.json is not valid JSON:', e.message); process.exit(1); }
}
const cfg = {
  printerIp: process.env.PRINTER_IP || fileCfg.printerIp,
  serialNumber: process.env.PRINTER_SERIAL || fileCfg.serialNumber,
  checkCode: process.env.PRINTER_CHECK_CODE || fileCfg.checkCode,
  port: Number(process.env.PORT || fileCfg.port || 3000),
  password: process.env.PASSWORD || fileCfg.password || '',
  apiPort: Number(fileCfg.apiPort || 8898),
  cameraUrl: fileCfg.cameraUrl || '',
};
const missing = ['printerIp', 'serialNumber', 'checkCode'].filter(k => !cfg[k]);
if (missing.length) {
  console.error(`Missing ${missing.join(', ')}. Copy config.example.json to config.json and fill it in (see README.md).`);
  process.exit(1);
}
const API = `http://${cfg.printerIp}:${cfg.apiPort}`;
const CAMERA = cfg.cameraUrl || `http://${cfg.printerIp}:8080/?action=stream`;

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

function authorized(req) {
  if (!cfg.password) return true;
  const m = /^Basic (.+)$/.exec(req.headers.authorization || '');
  if (!m) return false;
  const pass = Buffer.from(m[1], 'base64').toString().split(':').slice(1).join(':');
  const a = crypto.createHash('sha256').update(pass).digest();
  const b = crypto.createHash('sha256').update(cfg.password).digest();
  return crypto.timingSafeEqual(a, b);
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
    return { detail, queue };
  },
  'POST /api/control': async (req) => {
    const { action } = await readJson(req);
    const map = { pause: 'pause', resume: 'continue', cancel: 'cancel' };
    if (!map[action]) throw Object.assign(new Error('Unknown action'), { status: 400 });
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

const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

const server = http.createServer(async (req, res) => {
  if (!authorized(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Printer Watch"' });
    return res.end('Password needed');
  }
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/camera') return proxyCamera(req, res);
  if (url.pathname === '/api/thumb') return thumb(res, url.searchParams.get('file') || '');
  const route = routes[`${req.method} ${url.pathname}`];
  if (route) {
    try { send(res, 200, await route(req, url)); }
    catch (e) {
      const offline = e.name === 'TimeoutError' || e.cause?.code === 'ECONNREFUSED' || e.cause?.code === 'EHOSTUNREACH' || e.message === 'fetch failed';
      send(res, e.status || (offline ? 504 : 500), { error: offline ? `Can't reach the printer at ${cfg.printerIp}. Is it on and on the same Wi-Fi?` : e.message });
    }
    return;
  }
  if (req.method !== 'GET') { res.writeHead(404); return res.end(); }
  const file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(404); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

server.listen(cfg.port, () => {
  const ips = Object.values(require('os').networkInterfaces()).flat()
    .filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log(`Printer Watch is running.`);
  console.log(`  On this computer:   http://localhost:${cfg.port}`);
  for (const ip of ips) console.log(`  On your phone/other: http://${ip}:${cfg.port}`);
  console.log(`  Printer: ${cfg.printerIp}${cfg.password ? '   (password on)' : ''}`);
});
