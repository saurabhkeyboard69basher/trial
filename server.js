const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const PORT = process.env.PORT || 8085;
const HOST = process.env.HOST || '0.0.0.0';
const ROOT_DIR = __dirname;
const UPLOADS_DIR = path.join(ROOT_DIR, 'uploads');
const CAPTIONS_DIR = path.join(ROOT_DIR, 'captions');
const ASSETS_DIR = path.join(ROOT_DIR, 'assets');
const SEED_DATA_DIR = path.join(ROOT_DIR, 'data');
const DATA_DIR = process.env.DATA_DIR || SEED_DATA_DIR;
const USER_CAPTIONS_DIR = path.join(DATA_DIR, 'captions');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const BACKUP_DB_FILE = `${DB_FILE}.bak`;
const SECRET_FILE = path.join(DATA_DIR, '.secret');
const SECURITY_LOG_FILE = path.join(DATA_DIR, 'security.log');
const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_SESSION_MS = 12 * 60 * 60 * 1000;
const MAX_VIDEO_UPLOAD_BYTES = 1900 * 1024 * 1024;
const ALLOWED_VIDEO_EXTS = new Set(['.mp4', '.webm', '.ogg']);
const ALLOWED_CAPTION_EXTS = new Set(['.vtt', '.srt']);
const SEED_NOTE_FILE = path.join(ROOT_DIR, 'note.txt');
const NOTE_FILE = process.env.DATA_DIR ? path.join(DATA_DIR, 'note.txt') : SEED_NOTE_FILE;
const LICENSE_FILE = path.join(ROOT_DIR, 'LICENSE');
const VIDEO_BASE_URL = (process.env.VIDEO_BASE_URL || '').replace(/\/+$/, '');
const DEFAULT_CATEGORIES = ['Featured', 'Epstein Files'];

function getAllCategories() {
  return [...new Set([...DEFAULT_CATEGORIES, ...db.videos.map((v) => v.category).filter(Boolean)])];
}

function getVideoSrc(video) {
  if (video.url) return video.url;
  if (VIDEO_BASE_URL) return `${VIDEO_BASE_URL}/${encodeURIComponent(video.filename)}`;
  return '/uploads/' + encodeURIComponent(video.filename);
}

if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
if (!fs.existsSync(CAPTIONS_DIR)) fs.mkdirSync(CAPTIONS_DIR, { recursive: true });
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(USER_CAPTIONS_DIR)) fs.mkdirSync(USER_CAPTIONS_DIR, { recursive: true });

function srtToVtt(raw) {
  const clean = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  if (clean.startsWith('WEBVTT')) return clean + '\n';
  const blocks = clean
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block.split('\n');
      const timeIdx = lines.findIndex((l) => l.includes('-->'));
      if (timeIdx === -1) return '';
      const timing = lines[timeIdx].replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
      const text = lines.slice(timeIdx + 1).join('\n').trim();
      return text ? `${timing}\n${text}` : '';
    })
    .filter(Boolean);
  return 'WEBVTT\n\n' + blocks.join('\n\n') + '\n';
}
const seedDb = path.join(SEED_DATA_DIR, 'db.seed.json');
if (!fs.existsSync(DB_FILE) && fs.existsSync(seedDb)) {
  fs.copyFileSync(seedDb, DB_FILE);
}
if (DATA_DIR !== SEED_DATA_DIR && !fs.existsSync(NOTE_FILE) && fs.existsSync(SEED_NOTE_FILE)) {
  fs.copyFileSync(SEED_NOTE_FILE, NOTE_FILE);
}

function formatTitleFromFilename(filename) {
  return filename
    .replace(/\.[^/.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .trim();
}

function loadDb() {
  const parseAndMigrate = (rawText) => {
    const parsed = JSON.parse(rawText);
    let seedDescriptions = {};
    let seedCaptions = {};
    if (fs.existsSync(seedDb)) {
      try {
        const seedParsed = JSON.parse(fs.readFileSync(seedDb, 'utf8'));
        for (const sv of seedParsed.videos || []) {
          if (sv.description) {
            seedDescriptions[sv.filename] = sv.description;
          }
          if (Array.isArray(sv.captions) && sv.captions.length > 0) {
            seedCaptions[sv.filename] = sv.captions;
          }
        }
      } catch (_) {}
    }
    const defaultOrderMap = { 3: 1, 2: 2, 1: 3 };
    let backfilled = false;
    parsed.videos = (parsed.videos || []).map((v) => {
      let filename = v.filename;
      let url = v.url;
      if (
        v.id === 3 &&
        (filename === 'Module1_FullHD_HQ.mp4' || (typeof url === 'string' && url.includes('Module1_FullHD_HQ.mp4')))
      ) {
        filename = 'Module1_DirectorsCut_1080p.mp4';
        if (typeof url === 'string') {
          url = url.replace('Module1_FullHD_HQ.mp4', 'Module1_DirectorsCut_1080p.mp4');
        }
        backfilled = true;
      }
      let order = v.order;
      if (order === undefined) {
        order = defaultOrderMap[v.id] ?? v.id;
        backfilled = true;
      }
      const desc = v.description || seedDescriptions[filename] || '';
      const captions =
        Array.isArray(v.captions) && v.captions.length > 0
          ? v.captions
          : seedCaptions[filename] || [];
      if ((!v.description && desc) || ((!v.captions || v.captions.length === 0) && captions.length > 0)) {
        backfilled = true;
      }
      const updated = {
        ...v,
        order,
        filename,
        description: desc,
        captions,
        likedBy: Array.isArray(v.likedBy) ? v.likedBy : [],
        dislikedBy: Array.isArray(v.dislikedBy) ? v.dislikedBy : [],
        likes: Array.isArray(v.likedBy) ? v.likedBy.length : Number(v.likes || 0),
        unlikes: Array.isArray(v.dislikedBy) ? v.dislikedBy.length : Number(v.unlikes || 0),
        views: Number(v.views || 0),
        comments: Array.isArray(v.comments) ? v.comments : [],
      };
      if (url) updated.url = url;
      return updated;
    });
    parsed.visitors =
      parsed.visitors && typeof parsed.visitors === 'object' && !Array.isArray(parsed.visitors) ? parsed.visitors : {};
    for (const v of parsed.videos) {
      for (const uid of [...(v.likedBy || []), ...(v.dislikedBy || [])]) {
        if (uid && !parsed.visitors[uid]) {
          parsed.visitors[uid] = {
            firstSeen: v.uploaded_at || 'Before tracking',
            lastSeen: v.uploaded_at || 'Before tracking',
            lastSeenTs: 0,
            visits: 1,
            source: 'before',
          };
          backfilled = true;
        }
      }
    }
    if (process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD && (!parsed.users || parsed.users.length === 0)) {
      parsed.users = [
        {
          username: process.env.ADMIN_USERNAME.trim(),
          passwordHash: hashPassword(process.env.ADMIN_PASSWORD),
          role: 'owner',
          tokenVersion: 0,
        },
      ];
      backfilled = true;
    }
    if (backfilled) {
      const tmpFile = `${DB_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(parsed, null, 2));
      fs.renameSync(tmpFile, DB_FILE);
    }
    return parsed;
  };

  if (fs.existsSync(DB_FILE)) {
    try {
      return parseAndMigrate(fs.readFileSync(DB_FILE, 'utf8'));
    } catch (_) {
      try {
        fs.copyFileSync(DB_FILE, `${DB_FILE}.corrupt.${Date.now()}`);
      } catch (_) {}
      if (fs.existsSync(BACKUP_DB_FILE)) {
        try {
          const recovered = parseAndMigrate(fs.readFileSync(BACKUP_DB_FILE, 'utf8'));
          const tmpFile = `${DB_FILE}.${process.pid}.tmp`;
          fs.writeFileSync(tmpFile, JSON.stringify(recovered, null, 2));
          fs.renameSync(tmpFile, DB_FILE);
          return recovered;
        } catch (_) {}
      }
    }
  }

  const files = fs.existsSync(UPLOADS_DIR)
    ? fs.readdirSync(UPLOADS_DIR).filter((f) => /\.(mp4|webm|ogg)$/i.test(f))
    : [];

  const videos = files.map((filename, idx) => ({
    id: idx + 1,
    title:
      filename === 'Market_Street_Statistics_Studio_1080p.mp4'
        ? 'Statistics Module 1 Draft 1'
        : formatTitleFromFilename(filename),
    filename,
    category: 'Featured',
    likes: 0,
    likedBy: [],
    unlikes: 0,
    dislikedBy: [],
    views: 0,
    comments: [],
    uploaded_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
  }));

  const initial = { videos, users: [], visitors: {}, nextVideoId: videos.length + 1 };
  fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2));
  return initial;
}

let db = loadDb();
let cachedHmacSecret = null;
const loginAttempts = new Map(); // ip -> { count, lockedUntil }
const globalLoginThrottle = { count: 0, lockedUntil: 0 };
const apiRateLimits = new Map(); // key -> { count, resetAt }
const consumedConfirmNonces = new Set();

function cleanText(str, maxLen = 1000) {
  return String(str || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function logSecurityEvent(eventType, details = '', req = null) {
  try {
    const entry = {
      ts: new Date().toISOString().slice(0, 19).replace('T', ' '),
      ip: req ? getClientIp(req) : '-',
      event: String(eventType || 'unknown').slice(0, 60),
      details: cleanText(details, 180),
    };
    fs.appendFileSync(SECURITY_LOG_FILE, JSON.stringify(entry) + '\n', 'utf8');
    const stat = fs.statSync(SECURITY_LOG_FILE);
    if (stat.size > 512 * 1024) {
      const lines = fs.readFileSync(SECURITY_LOG_FILE, 'utf8').trim().split('\n');
      fs.writeFileSync(SECURITY_LOG_FILE, lines.slice(-400).join('\n') + '\n', 'utf8');
    }
  } catch (_) {}
}

function readRecentSecurityEvents(limit = 15) {
  try {
    if (!fs.existsSync(SECURITY_LOG_FILE)) return [];
    const lines = fs.readFileSync(SECURITY_LOG_FILE, 'utf8').trim().split('\n').filter(Boolean);
    return lines
      .slice(-limit)
      .reverse()
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch (_) {
          return null;
        }
      })
      .filter(Boolean);
  } catch (_) {
    return [];
  }
}

function isHttpsRequest(req) {
  return req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket && req.socket.encrypted);
}

function isSameOriginRequest(req) {
  const secSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (secSite === 'cross-site') return false;
  const host = String(req.headers.host || '').toLowerCase();
  if (!host) return false;
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.trim() && origin !== 'null') {
    try {
      if (new URL(origin).host.toLowerCase() !== host) return false;
    } catch (_) {
      return false;
    }
  } else if (typeof req.headers.referer === 'string' && req.headers.referer.trim()) {
    try {
      if (new URL(req.headers.referer).host.toLowerCase() !== host) return false;
    } catch (_) {
      return false;
    }
  }
  return true;
}

function validateVideoSignature(buf, ext) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  if (ext === '.mp4') {
    return buf.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  if (ext === '.webm') {
    return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
  }
  if (ext === '.ogg') {
    return buf.subarray(0, 4).toString('ascii') === 'OggS';
  }
  return false;
}

function isValidExternalVideoUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 500) return false;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (
      !h ||
      h === 'localhost' ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      h === '::1' ||
      h === '[::1]' ||
      /^127\./.test(h) ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^169\.254\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
      /^fc|^fd/i.test(h)
    ) {
      return false;
    }
    return /\.(mp4|webm|ogg)$/i.test(u.pathname);
  } catch (_) {
    return false;
  }
}

function createDestructiveConfirmToken(username, csrf, intent, videoId, targetId) {
  if (consumedConfirmNonces.size > 1000) consumedConfirmNonces.clear();
  const nonce = crypto.randomBytes(12).toString('hex');
  const payload = {
    u: username,
    csrf,
    intent,
    vid: Number(videoId || 0),
    tid: String(targetId || ''),
    nonce,
    exp: Date.now() + 2 * 60 * 1000,
  };
  return signValue(Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url'));
}

function verifyDestructiveConfirmToken(token, username, csrf) {
  const payloadB64 = verifySignedValue(token);
  if (!payloadB64) return null;
  try {
    const data = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (
      !data ||
      data.u !== username ||
      !safeEqualStr(String(data.csrf || ''), csrf) ||
      Date.now() > Number(data.exp || 0) ||
      !data.nonce ||
      consumedConfirmNonces.has(data.nonce)
    ) {
      return null;
    }
    return data;
  } catch (_) {
    return null;
  }
}

function sendCompressedResponse(req, res, statusCode, headers, bodyBufOrStr) {
  const buf = Buffer.isBuffer(bodyBufOrStr) ? bodyBufOrStr : Buffer.from(String(bodyBufOrStr), 'utf8');
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  const outHeaders = { ...headers, Vary: 'Accept-Encoding' };
  if (acceptEnc.includes('gzip') && buf.length >= 512) {
    const zipped = zlib.gzipSync(buf, { level: 6 });
    outHeaders['Content-Encoding'] = 'gzip';
    outHeaders['Content-Length'] = zipped.length;
    res.writeHead(statusCode, outHeaders);
    return res.end(zipped);
  }
  outHeaders['Content-Length'] = buf.length;
  res.writeHead(statusCode, outHeaders);
  return res.end(buf);
}

function getHmacSecret() {
  if (cachedHmacSecret) return cachedHmacSecret;
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    cachedHmacSecret = process.env.SESSION_SECRET;
    return cachedHmacSecret;
  }
  try {
    if (fs.existsSync(SECRET_FILE)) {
      const stored = fs.readFileSync(SECRET_FILE, 'utf8').trim();
      if (stored.length >= 32) {
        cachedHmacSecret = stored;
        return cachedHmacSecret;
      }
    }
  } catch (_) {}
  const fresh = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(SECRET_FILE, fresh, { mode: 0o600 });
  } catch (_) {}
  cachedHmacSecret = fresh;
  return cachedHmacSecret;
}

function hmacSign(value) {
  return crypto.createHmac('sha256', getHmacSecret()).update(String(value)).digest('base64url');
}

function safeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function signValue(raw) {
  const val = String(raw);
  return `${val}.${hmacSign(val)}`;
}

function verifySignedValue(signed) {
  if (typeof signed !== 'string') return null;
  const dotIdx = signed.lastIndexOf('.');
  if (dotIdx <= 0) return null;
  const raw = signed.slice(0, dotIdx);
  const sig = signed.slice(dotIdx + 1);
  if (!safeEqualStr(sig, hmacSign(raw))) return null;
  return raw;
}

function checkRateLimit(key, maxRequests, windowMs) {
  const now = Date.now();
  if (apiRateLimits.size > 5000) {
    for (const [k, v] of apiRateLimits.entries()) {
      if (now >= v.resetAt) apiRateLimits.delete(k);
    }
  }
  const entry = apiRateLimits.get(key);
  if (!entry || now >= entry.resetAt) {
    apiRateLimits.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) {
    return false;
  }
  entry.count += 1;
  return true;
}

function getClientIp(req) {
  const realIp = req.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim();
  }
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    const parts = fwd.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return req.socket.remoteAddress || 'unknown';
}

function isLocalRequest(req) {
  const ip = req.socket.remoteAddress || '';
  return (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') && !req.headers['x-forwarded-for'];
}

function reloadUsersFromDisk() {
  if (!fs.existsSync(DB_FILE)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (Array.isArray(parsed.users)) {
      db.users = parsed.users;
    }
  } catch (_) {
    // ignore read error
  }
}

function saveDb() {
  const tmpFile = `${DB_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2));
  if (fs.existsSync(DB_FILE)) {
    try {
      fs.copyFileSync(DB_FILE, BACKUP_DB_FILE);
    } catch (_) {}
  }
  fs.renameSync(tmpFile, DB_FILE);
}

function readNote() {
  if (!fs.existsSync(NOTE_FILE)) {
    return 'Welcome to CornHub!\nEdit this note in note.txt or from Manage Videos.';
  }
  return fs.readFileSync(NOTE_FILE, 'utf8');
}

function readLicense() {
  if (!fs.existsSync(LICENSE_FILE)) {
    return 'MIT License\n\nCopyright (c) 2026 Saurabh Kumar';
  }
  return fs.readFileSync(LICENSE_FILE, 'utf8');
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const cookies = {};
  header.split(';').forEach((part) => {
    const trimmed = part.trim();
    if (!trimmed) return;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) return;
    const k = trimmed.slice(0, eqIdx).trim();
    const rawV = trimmed.slice(eqIdx + 1);
    try {
      cookies[k] = decodeURIComponent(rawV);
    } catch (_) {
      cookies[k] = rawV;
    }
  });
  return cookies;
}

function formatIstTime(tsOrStr) {
  const num = Number(tsOrStr);
  if (Number.isFinite(num) && num > 0) {
    return new Date(num).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }) + ' IST';
  }
  if (typeof tsOrStr === 'string' && tsOrStr && tsOrStr !== 'Before tracking' && tsOrStr !== 'Unknown') {
    const parsed = Date.parse(tsOrStr.replace(' ', 'T') + 'Z');
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      }) + ' IST';
    }
    return tsOrStr;
  }
  return tsOrStr || 'Prior';
}

function parseDeviceSummary(uaRaw) {
  const ua = String(uaRaw || '');
  if (!ua) return 'Unknown Device';
  if (/bot|crawler|spider|curl|wget|python|node|headless/i.test(ua)) {
    const m = ua.match(/(Googlebot|bingbot|curl|python-requests|node|Wget)/i);
    return `Script/Bot (${m ? m[1] : 'Automated'})`;
  }
  const type = /ipad|tablet/i.test(ua) ? 'Tablet' : /mobi|android|iphone/i.test(ua) ? 'Mobile' : 'Desktop';
  let os = 'Other OS';
  if (/iphone|ipad|ipod/i.test(ua)) os = 'iOS';
  else if (/android/i.test(ua)) os = 'Android';
  else if (/windows/i.test(ua)) os = 'Windows';
  else if (/mac os x|macintosh/i.test(ua)) os = 'macOS';
  else if (/linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/edg\//i.test(ua)) browser = 'Edge';
  else if (/samsungbrowser/i.test(ua)) browser = 'Samsung Internet';
  else if (/opr\/|opera/i.test(ua)) browser = 'Opera';
  else if (/chrome|crios/i.test(ua)) browser = 'Chrome';
  else if (/firefox|fxios/i.test(ua)) browser = 'Firefox';
  else if (/safari/i.test(ua)) browser = 'Safari';

  return `${type} • ${browser} (${os})`;
}

function extractReferrerSource(req) {
  const ref = String(req.headers.referer || '').trim();
  if (!ref) return 'Direct';
  try {
    const u = new URL(ref);
    const reqHost = String(req.headers.host || '').toLowerCase();
    if (u.host.toLowerCase() === reqHost) return 'Internal';
    return cleanText(u.hostname, 60) || 'External';
  } catch (_) {
    return 'Direct';
  }
}

function recordVisitorVisit(uid, req, opts = {}) {
  if (!uid) return;
  const now = Date.now();
  const isoNow = new Date(now).toISOString().slice(0, 19).replace('T', ' ');
  const ip = req ? getClientIp(req) : 'unknown';
  const device = req ? parseDeviceSummary(req.headers['user-agent']) : 'Unknown';
  const refSource = req ? extractReferrerSource(req) : 'Direct';
  const country = req ? cleanText(req.headers['cf-ipcountry'] || req.headers['x-country-code'] || '', 8) : '';
  const page = opts.page ? cleanText(opts.page, 40) : '';

  db.visitors = db.visitors && typeof db.visitors === 'object' && !Array.isArray(db.visitors) ? db.visitors : {};
  const existing = db.visitors[uid];
  let dirty = false;

  if (!existing) {
    db.visitors[uid] = {
      firstSeen: isoNow,
      firstSeenTs: now,
      lastSeen: isoNow,
      lastSeenTs: now,
      visits: 1,
      source: 'now',
      ip,
      ips: ip ? [ip] : [],
      device,
      referrer: refSource,
      ...(country ? { country } : {}),
      pages: page ? [page] : [],
    };
    dirty = true;
  } else {
    if (!existing.ip && ip) {
      existing.ip = ip;
      dirty = true;
    } else if (ip && ip !== existing.ip) {
      existing.ip = ip;
      dirty = true;
    }
    existing.ips = Array.isArray(existing.ips) ? existing.ips : existing.ip ? [existing.ip] : [];
    if (ip && !existing.ips.includes(ip) && existing.ips.length < 10) {
      existing.ips.push(ip);
      dirty = true;
    }
    if (device && device !== 'Unknown Device' && existing.device !== device) {
      existing.device = device;
      dirty = true;
    }
    if (!existing.referrer || (existing.referrer === 'Direct' && refSource !== 'Direct' && refSource !== 'Internal')) {
      existing.referrer = refSource === 'Internal' ? 'Direct' : refSource;
      dirty = true;
    }
    if (country && !existing.country) {
      existing.country = country;
      dirty = true;
    }
    existing.pages = Array.isArray(existing.pages) ? existing.pages : [];
    if (page && !existing.pages.includes(page) && existing.pages.length < 12) {
      existing.pages.push(page);
      dirty = true;
    }
    if (!existing.lastSeenTs || now - Number(existing.lastSeenTs) > 5 * 60 * 1000) {
      existing.visits = Number(existing.visits || 1) + 1;
      existing.lastSeen = isoNow;
      existing.lastSeenTs = now;
      dirty = true;
    }
  }
  if (dirty && !opts.deferSave) saveDb();
}

function ensureVisitorId(req, res, opts = {}) {
  const cookies = parseCookies(req);
  const verifiedUid = cookies.cornhub_uid ? verifySignedValue(cookies.cornhub_uid) : null;
  if (verifiedUid) {
    if (opts.trackVisit) recordVisitorVisit(verifiedUid, req, opts);
    return verifiedUid;
  }
  const uid = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
  const signedUid = signValue(uid);
  const secureFlag = isHttpsRequest(req) ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `cornhub_uid=${encodeURIComponent(signedUid)}; HttpOnly; Path=/; Max-Age=31536000; SameSite=Lax${secureFlag}`
  );
  if (opts.trackVisit) recordVisitorVisit(uid, req, opts);
  return uid;
}

function createSessionToken(username, tokenVersion = 0, overrides = {}) {
  const now = Date.now();
  const payload = {
    u: username,
    v: Number(tokenVersion || 0),
    iat: overrides.iat || now,
    idleExp: now + IDLE_TIMEOUT_MS,
    exp: overrides.exp || now + MAX_SESSION_MS,
    csrf: overrides.csrf || crypto.randomBytes(24).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return { token: signValue(payloadB64), csrf: payload.csrf, idleExp: payload.idleExp, exp: payload.exp };
}

function buildSidCookieHeader(token, req, clear = false) {
  const secureFlag = isHttpsRequest(req) ? '; Secure' : '';
  if (clear) {
    return `sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureFlag}`;
  }
  return `sid=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(MAX_SESSION_MS / 1000)}${secureFlag}`;
}

function getSessionData(req, auditOnExpire = false) {
  const cookies = parseCookies(req);
  if (!cookies.sid) return null;
  const payloadB64 = verifySignedValue(cookies.sid);
  if (!payloadB64) return null;
  try {
    const data = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    const now = Date.now();
    if (!data || typeof data.u !== 'string' || typeof data.csrf !== 'string') {
      return null;
    }
    if (now > Number(data.exp || 0)) {
      if (auditOnExpire) logSecurityEvent('session_max_expired', `user=${data.u}`, req);
      return null;
    }
    if (data.idleExp && now > Number(data.idleExp)) {
      if (auditOnExpire) logSecurityEvent('session_idle_expired', `user=${data.u}`, req);
      return null;
    }
    reloadUsersFromDisk();
    const user = (db.users || []).find((u) => u.username === data.u);
    if (!user || Number(user.tokenVersion || 0) !== Number(data.v || 0)) {
      return null;
    }
    const refreshed = createSessionToken(user.username, user.tokenVersion || 0, {
      iat: data.iat,
      exp: data.exp,
      csrf: data.csrf,
    });
    return { username: user.username, csrf: data.csrf, refreshedToken: refreshed.token };
  } catch (_) {
    return null;
  }
}

function getSessionUser(req) {
  const session = getSessionData(req);
  return session ? session.username : null;
}

function readBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Payload too large'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  try {
    const raw = (await readBody(req)).toString();
    return raw ? JSON.parse(raw) : {};
  } catch (_) {
    return {};
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

function renderHeader(activeTab, search = '', categoryFilter = '', categories = [], loggedInUser = null) {
  return `
  <div class="network-bar">
    <a href="/">ALL VIDEOS</a>
    <a href="/license">MIT LICENSE</a>
    <a href="/manage">STUDIO MANAGER</a>
  </div>
  <header>
    <div class="header-top">
      <a class="brand-logo" href="/">
        <span class="logo-corn">Corn</span><span class="logo-hub">Hub</span>
      </a>
      <form class="search-form" method="get" action="/">
        <input type="text" name="search" placeholder="Search CornHub" value="${escapeHtml(search)}">
        <select name="category">
          <option value="">All Categories</option>
          ${categories
            .map(
              (cat) =>
                `<option value="${escapeHtml(cat)}" ${categoryFilter === cat ? 'selected' : ''}>${escapeHtml(cat)}</option>`
            )
            .join('')}
        </select>
        <button type="submit">Search</button>
      </form>
      <div class="header-auth">
        ${
          loggedInUser
            ? `<span style="color:#94a3b8;">Admin: ${escapeHtml(loggedInUser)}</span><a class="auth-highlight" href="/stats">Visitor Stats</a><a class="auth-highlight" href="/manage">Manage Videos</a><a href="/logout">Logout</a>`
            : db.users.length > 0
              ? `<a href="/login">Maalik Ji Ka Login</a><a class="auth-highlight" href="/manage">Manage</a>`
              : `<a href="/login">Maalik Ji Ka Login</a><a href="/register">Admin Setup</a><a class="auth-highlight" href="/manage">Manage</a>`
        }
      </div>
    </div>
    <div class="header-bottom">
      <nav class="header-nav">
        <a href="/" class="${activeTab === 'home' ? 'active' : ''}">HOME</a>
        <a href="/#all-videos" class="${activeTab === 'videos' ? 'active' : ''}">ALL VIDEOS</a>
        <a href="/manage" class="${activeTab === 'manage' ? 'active' : ''}">MANAGE VIDEOS</a>
        <a href="/license" class="${activeTab === 'license' ? 'active' : ''}">LICENSE</a>
      </nav>
    </div>
  </header>`;
}

function renderFooter() {
  return `
  <footer>
    <div class="footer-inner">
      <div class="footer-col">
        <h4>Information</h4>
        <a href="/">All Videos</a>
        <a href="/license">MIT License</a>
      </div>
      <div class="footer-col">
        <h4>Creator</h4>
        <p>Naam Jaanke Kya Karoge</p>
      </div>
      <div class="footer-col">
        <h4>Studio</h4>
        <a href="/manage">Upload &amp; Manage Videos</a>
        <a href="/login">Maalik Ji Ka Login</a>
      </div>
    </div>
    <div class="footer-bottom">
      &copy; 2026 CornHub. All rights reserved under the MIT License.
    </div>
  </footer>`;
}

function renderSidebar(loggedInUser) {
  const noteText = readNote();
  return `
  <aside class="sidebar">
    <div class="sidebar-card">
      <h3>
        <span>Author&apos;s Note</span>
        ${loggedInUser ? '<a href="/manage#note-editor" style="font-size:11px; color:#ff9000;">Edit</a>' : ''}
      </h3>
      <div class="note-body">${escapeHtml(noteText)}</div>
      <p class="sidebar-meta">Written by <strong>someone</strong> &bull; Edit in <code>note.txt</code> or Studio Manager.</p>
    </div>
    <div class="sidebar-card">
      <h3>License</h3>
      <span class="license-badge">MIT LICENSE</span>
      <p style="color:#e5e7eb; line-height:1.5; font-size:12px;">
        Copyright &copy; 2026 <strong>Saurabh Kumar</strong>.<br>
        All content, branding, and source code on this platform are published under Saurabh Kumar&apos;s MIT License.
      </p>
      <a class="sidebar-link" href="/license">Read Full License &rarr;</a>
    </div>
  </aside>`;
}

function renderCommentsBlock(v) {
  const comments = v.comments || [];
  return `
    <div class="comments-section">
      <h4>Public Comments (<span class="comments-count-${v.id}">${comments.length}</span>)</h4>
      <div class="comments-list comments-list-${v.id}">
        ${
          comments.length === 0
            ? '<p class="comment-empty">No comments yet. Leave a public comment below!</p>'
            : comments
                .map(
                  (c) => `
          <div class="comment-item">
            <strong>${escapeHtml(c.author)}</strong>
            <span class="comment-time">${escapeHtml(c.created_at)}</span>
            <p>${escapeHtml(c.text)}</p>
          </div>`
                )
                .join('')
        }
      </div>
      <form class="comment-form" data-id="${v.id}">
        <input type="text" name="author" placeholder="Your name" required>
        <textarea name="text" placeholder="Write a public comment..." required></textarea>
        <button type="submit">Post Comment</button>
      </form>
    </div>
  `;
}

function renderVideoCard(v, uid, showWatchLink = true, loggedInUser = null) {
  const videoPath = getVideoSrc(v);
  const liked = (v.likedBy || []).includes(uid);
  const disliked = (v.dislikedBy || []).includes(uid);
  const likesCount = (v.likedBy || []).length;
  const unlikesCount = (v.dislikedBy || []).length;
  const commentsCount = (v.comments || []).length;
  const captions = Array.isArray(v.captions) ? v.captions : [];
  const defaultOpenTranscript = !showWatchLink && captions.length > 0;

  return `
    <article class="video-card">
      <div class="video-media-box">
        <video controls preload="metadata" data-video-id="${v.id}">
          <source src="${videoPath}" type="video/mp4">
          ${captions
            .map(
              (c) =>
                `<track kind="subtitles" srclang="${escapeHtml(c.lang || 'en')}" label="${escapeHtml(c.label)}" src="/captions/${encodeURIComponent(c.file)}">`
            )
            .join('')}
          Your browser does not support HTML5 video.
        </video>
        <div class="caption-overlay" data-video-id="${v.id}" hidden></div>
        <span class="hd-badge">HD</span>
      </div>
      ${
        captions.length > 0
          ? `<div class="transcript-toolbar">
        <select class="caption-select" aria-label="Choose captions or transcript">
          <option value="">Transcript / Captions: Off</option>
          ${captions
            .map(
              (c) =>
                `<option value="/captions/${encodeURIComponent(c.file)}">${escapeHtml(c.label)} Transcript &amp; Captions</option>`
            )
            .join('')}
        </select>
        <button type="button" class="transcript-toggle-btn ${defaultOpenTranscript ? 'active' : ''}">Transcript</button>
        <button type="button" class="fullscreen-box-btn" title="Fullscreen with Captions">&#x26F6; Full</button>
      </div>
      <div class="transcript-panel" ${defaultOpenTranscript ? '' : 'hidden'}>
        <input type="text" class="transcript-search" placeholder="Search spoken transcript...">
        <div class="transcript-list"><p class="transcript-empty">Loading transcript...</p></div>
      </div>`
          : ''
      }
      <div class="video-meta">
        <div class="video-title-row">
          <a class="video-title" href="/watch?id=${v.id}">${escapeHtml(v.title)}</a>
          ${showWatchLink ? `<a class="watch-btn" href="/watch?id=${v.id}">Watch</a>` : ''}
        </div>
        <div class="creator-line">
          <svg class="verified-icon" viewBox="0 0 24 24" fill="#3b82f6" aria-hidden="true">
            <circle cx="12" cy="12" r="10"/>
            <path d="M9 12.5l2 2 4.5-4.5" stroke="#fff" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <span>Saurabh Kumar &bull; ${escapeHtml(v.category)}</span>
        </div>
        ${v.description ? `<p class="video-desc">${escapeHtml(v.description)}</p>` : ''}
        <div class="stats-line">
          ${loggedInUser ? `<span><strong>${v.views || 0}</strong> views</span><span>&bull;</span>` : ''}
          <span><strong class="likes-count-${v.id}">${likesCount}</strong> likes</span>
          <span>&bull;</span>
          <span><strong class="unlikes-count-${v.id}">${unlikesCount}</strong> unlikes</span>
          <span>&bull;</span>
          <span><strong class="comments-count-${v.id}">${commentsCount}</strong> comments</span>
        </div>
      </div>
      <div class="reaction-bar">
        <button class="like-btn ${liked ? 'is-liked' : ''}" data-id="${v.id}">
          &#128077; <span class="like-label">${liked ? 'Liked' : 'Like'}</span> (<span class="likes-count-${v.id}">${likesCount}</span>)
        </button>
        <button class="unlike-btn ${disliked ? 'is-disliked' : ''}" data-id="${v.id}">
          &#128078; <span class="unlike-label">${disliked ? 'Unliked' : 'Unlike'}</span> (<span class="unlikes-count-${v.id}">${unlikesCount}</span>)
        </button>
      </div>
      ${renderCommentsBlock(v)}
    </article>
  `;
}

function renderExitPopupBanner() {
  return `
  <div id="exitHolidayModal" class="exit-overlay" role="dialog" aria-modal="true" aria-labelledby="exitHolidayHeading" hidden>
    <div class="exit-banner-modal">
      <svg class="exit-garland-svg" viewBox="0 0 680 54" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 0 Q170 42 340 16 Q510 42 680 0 L680 0 L0 0 Z" fill="#0f3d24"/>
        <path d="M0 4 Q170 46 340 18 Q510 46 680 4" fill="none" stroke="#166534" stroke-width="10" stroke-linecap="round"/>
        <circle cx="95" cy="24" r="4" fill="#ef4444"/><circle cx="104" cy="27" r="3.5" fill="#dc2626"/>
        <circle cx="240" cy="28" r="4" fill="#ef4444"/><circle cx="249" cy="24" r="3.5" fill="#fde047"/>
        <circle cx="430" cy="26" r="4" fill="#ef4444"/><circle cx="439" cy="29" r="3.5" fill="#fde047"/>
        <circle cx="578" cy="24" r="4" fill="#ef4444"/><circle cx="587" cy="21" r="3.5" fill="#dc2626"/>
      </svg>
      <div class="exit-lights-bar" aria-hidden="true">
        <div class="exit-lights-wire"></div>
        <span class="exit-bulb gold"></span><span class="exit-bulb red"></span><span class="exit-bulb green"></span>
        <span class="exit-bulb white"></span><span class="exit-bulb red"></span><span class="exit-bulb gold"></span>
        <span class="exit-bulb green"></span><span class="exit-bulb red"></span><span class="exit-bulb white"></span>
        <span class="exit-bulb gold"></span><span class="exit-bulb green"></span><span class="exit-bulb gold"></span>
      </div>
      <button type="button" id="exitModalClose" class="exit-close-x" aria-label="Close popup">&times;</button>

      <span class="exit-sparkle" style="top:42px; left:20px; font-size:18px;" aria-hidden="true">&#10022;</span>
      <span class="exit-snowflake" style="top:84px; left:24px; font-size:16px;" aria-hidden="true">&#10052;</span>
      <span class="exit-sparkle" style="top:52px; right:40px; font-size:17px;" aria-hidden="true">&#10022;</span>
      <span class="exit-snowflake" style="top:98px; right:22px; font-size:18px;" aria-hidden="true">&#10052;</span>
      <span class="exit-sparkle" style="bottom:86px; left:20px; font-size:15px;" aria-hidden="true">&#10022;</span>
      <span class="exit-snowflake" style="bottom:44px; left:42px; font-size:16px;" aria-hidden="true">&#10052;</span>
      <span class="exit-sparkle" style="bottom:74px; right:24px; font-size:18px;" aria-hidden="true">&#10022;</span>
      <span class="exit-snowflake" style="bottom:34px; right:48px; font-size:15px;" aria-hidden="true">&#10052;</span>

      <div class="exit-holiday-header">
        <svg width="30" height="30" viewBox="0 0 64 64" aria-hidden="true">
          <defs>
            <linearGradient id="exitBellGold" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#fffbeb"/><stop offset="45%" stop-color="#facc15"/><stop offset="100%" stop-color="#b45309"/>
            </linearGradient>
          </defs>
          <path d="M22 14 C16 6 24 4 32 12 C40 4 48 6 42 14 Z" fill="#dc2626" stroke="#fde047" stroke-width="2"/>
          <circle cx="32" cy="13" r="4" fill="#ef4444" stroke="#fde047" stroke-width="1.5"/>
          <path d="M18 38 C16 24 23 16 32 16 C41 16 48 24 46 38 L52 46 H12 Z" fill="url(#exitBellGold)" stroke="#fef08a" stroke-width="2"/>
          <circle cx="32" cy="50" r="5" fill="#d97706" stroke="#fef08a" stroke-width="1.5"/>
        </svg>
        <span class="exit-ribbon-pill">Merry Christmas &amp; Happy New Year 2027</span>
        <svg width="30" height="30" viewBox="0 0 64 64" aria-hidden="true">
          <path d="M22 14 C16 6 24 4 32 12 C40 4 48 6 42 14 Z" fill="#dc2626" stroke="#fde047" stroke-width="2"/>
          <circle cx="32" cy="13" r="4" fill="#ef4444" stroke="#fde047" stroke-width="1.5"/>
          <path d="M18 38 C16 24 23 16 32 16 C41 16 48 24 46 38 L52 46 H12 Z" fill="url(#exitBellGold)" stroke="#fef08a" stroke-width="2"/>
          <circle cx="32" cy="50" r="5" fill="#d97706" stroke="#fef08a" stroke-width="1.5"/>
        </svg>
      </div>

      <div id="exitHolidayHeading" class="exit-holiday-title">&#x1F514; WAIT! BEFORE YOU LEAVE CORNHUB &#x2728;</div>

      <div class="exit-photo-frame">
        <img src="/assets/exit-banner.jpg" alt="Andar toh aagaye.. baahar kaise jaoge?" loading="lazy">
      </div>

      <div class="exit-banner-copy">
        <p class="exit-lead">Let me know what you think (cuz then only we will bring more otherwise...)</p>
        <p class="exit-private-note">
          If you want to keep it private between you and <span class="exit-underline">Corn Ji</span>, u can drop a text on WhatsApp <span class="exit-underline">(we accept cuss words also)</span>
        </p>
      </div>

      <a class="exit-wa-cta" href="https://wa.me/919262506391?s=t" target="_blank" rel="noopener noreferrer">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 448 512" aria-hidden="true">
          <path d="M380.9 97.1C339 55.1 283.2 32 223.9 32c-122.4 0-222 99.6-222 222 0 39.1 10.2 77.3 29.6 111L0 480l117.7-30.9c32.4 17.7 68.9 27 106.1 27h.1c122.3 0 224.1-99.6 224.1-222 0-59.3-25.2-115-67.1-157zm-157 341.6c-33.2 0-65.7-8.9-94-25.7l-6.7-4-69.8 18.3L72 359.2l-4.4-7c-18.5-29.4-28.2-63.3-28.2-98.2 0-101.7 82.8-184.5 184.6-184.5 49.3 0 95.6 19.2 130.4 54.1 34.8 34.9 56.2 81.2 56.1 130.5 0 101.8-84.9 184.6-186.6 184.6zm101.2-138.2c-5.5-2.8-32.8-16.2-37.9-18-5.1-1.9-8.8-2.8-12.5 2.8-3.7 5.6-14.3 18-17.6 21.8-3.2 3.7-6.5 4.2-12 1.4-32.6-16.3-54-29.1-75.5-66-5.7-9.8 5.7-9.1 16.3-30.3 1.8-3.7.9-6.9-.5-9.7-1.4-2.8-12.5-30.1-17.1-41.2-4.5-10.8-9.1-9.3-12.5-9.5-3.2-.2-6.9-.2-10.6-.2-3.7 0-9.7 1.4-14.8 6.9-5.1 5.6-19.4 19-19.4 46.3 0 27.3 19.9 53.7 22.6 57.4 2.8 3.7 39.1 59.7 94.8 83.8 35.2 15.2 49 16.6 66.4 14 10.7-1.6 32.8-13.4 37.4-26.4 4.6-13 4.6-24.1 3.2-26.4-1.3-2.5-5-3.9-10.5-6.6z"/>
        </svg>
        <span>Chat with Corn Ji on WhatsApp</span>
      </a>

      <button type="button" id="exitModalDismiss" class="exit-dismiss-btn">No thanks, continue leaving</button>
    </div>
  </div>`;
}

function renderIndex(search, categoryFilter, uid, loggedInUser) {
  const categories = getAllCategories();
  const filtered = db.videos
    .filter((v) => !search || v.title.toLowerCase().includes(search.toLowerCase()))
    .filter((v) => !categoryFilter || v.category === categoryFilter)
    .sort((a, b) => (a.order ?? a.id) - (b.order ?? b.id));

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>CornHub</title>
  <link rel="preconnect" href="https://github.com" crossorigin>
  <link rel="preconnect" href="https://objects.githubusercontent.com" crossorigin>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="shortcut icon" href="/favicon.svg">
  <link rel="stylesheet" href="/style.css">
</head>
<body>
${renderHeader('home', search, categoryFilter, categories, loggedInUser)}
<main>
  <div class="page-shell">
    <section id="all-videos">
      <div class="section-heading">
        <span>All Videos</span>
        <span class="section-sub">${filtered.length} video${filtered.length === 1 ? '' : 's'}</span>
      </div>
      <div class="grid">
        ${
          filtered.length > 0
            ? filtered.map((v) => renderVideoCard(v, uid, true, loggedInUser)).join('')
            : `<div class="empty-results">
                <p class="empty-results-msg">No matching videos found.</p>
                ${
                  categoryFilter === 'Epstein Files' || search.toLowerCase().includes('epstein')
                    ? '<p class="epstein-tease">LOGIN KRLIJIYE AUR DEKHLIJIYE</p>'
                    : ''
                }
              </div>`
        }
      </div>
    </section>
    ${renderSidebar(loggedInUser)}
  </div>
</main>
${renderFooter()}
${renderExitPopupBanner()}
<script src="/script.js" defer></script>
</body>
</html>`;
}

function renderWatch(v, uid, loggedInUser) {
  const categories = getAllCategories();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(v.title)} - CornHub</title>
  <link rel="preconnect" href="https://github.com" crossorigin>
  <link rel="preconnect" href="https://objects.githubusercontent.com" crossorigin>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="shortcut icon" href="/favicon.svg">
  <link rel="stylesheet" href="/style.css">
</head>
<body>
${renderHeader('videos', '', '', categories, loggedInUser)}
<main>
  <div class="page-shell">
    <div class="watch-container" style="margin:0; padding:0; max-width:none;">
      <p style="margin-bottom:12px;"><a href="/" style="color:#ff9000; font-weight:bold;">&larr; Back to All Videos</a></p>
      ${renderVideoCard(v, uid, false, loggedInUser)}
    </div>
    ${renderSidebar(loggedInUser)}
  </div>
</main>
${renderFooter()}
${renderExitPopupBanner()}
<script src="/script.js" defer></script>
</body>
</html>`;
}

function renderLicensePage(loggedInUser) {
  const categories = getAllCategories();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>License - CornHub</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="shortcut icon" href="/favicon.svg">
  <link rel="stylesheet" href="/style.css">
</head>
<body>
${renderHeader('license', '', '', categories, loggedInUser)}
<main>
  <div class="license-box">
    <span class="license-badge">MIT LICENSE</span>
    <h2 style="color:#fff; margin-bottom:6px;">CornHub &mdash; Official License &amp; Authorship</h2>
    <p style="color:#94a3b8;">Owner &amp; Author: <strong style="color:#fff;">Saurabh Kumar</strong></p>
    <p style="color:#94a3b8; font-size:12px; margin:6px 0 12px;">Read-only verified notice: all platform source code and original uploaded trial media are published by Saurabh Kumar under the MIT License below.</p>
    <pre>${escapeHtml(readLicense())}</pre>
    <p style="margin-top:16px;"><a href="/" style="color:#ff9000; font-weight:bold;">&larr; Back to All Videos</a></p>
  </div>
</main>
${renderFooter()}
</body>
</html>`;
}

function renderAccessDenied() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Access Denied - CornHub</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="shortcut icon" href="/favicon.svg">
<link rel="stylesheet" href="/style.css">
<style>
  .denied-wrap {
    max-width: 720px;
    margin: 40px auto;
    background: #1b1b1b;
    border: 2px solid #ff9000;
    padding: 28px;
    text-align: center;
  }
  .denied-title {
    font-family: "Arial Black", "Segoe UI Black", Impact, sans-serif;
    font-weight: 900;
    font-size: 30px;
    color: #ff9000;
    margin-bottom: 20px;
    letter-spacing: 0.5px;
    text-transform: uppercase;
  }
  .denied-img {
    width: 100%;
    max-width: 640px;
    height: auto;
    display: block;
    margin: 0 auto 22px;
    border: 2px solid #333333;
  }
  .denied-actions {
    display: flex;
    justify-content: center;
    gap: 14px;
    flex-wrap: wrap;
  }
  .denied-actions a {
    background: #ff9000;
    color: #000000;
    padding: 10px 20px;
    font-weight: 900;
    text-decoration: none;
  }
  .denied-actions a.secondary {
    background: #252525;
    color: #ffffff;
    border: 1px solid #444444;
  }
</style>
</head>
<body>
<main>
  <div class="denied-wrap">
    <h1 class="denied-title">KYA JI BINA PUCHE HI AA JAOGE</h1>
    <img class="denied-img" src="/assets/denied.jpg" alt="KYA JI BINA PUCHE HI AA JAOGE">
    <div class="denied-actions">
      <a href="/">Back to Home</a>
      <a class="secondary" href="/login">Try Again</a>
    </div>
  </div>
</main>
${renderFooter()}
</body>
</html>`;
}

function renderLogin(message = '') {
  const showSetupLink = db.users.length === 0;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Maalik Ji Ka Login - CornHub</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="shortcut icon" href="/favicon.svg">
<link rel="stylesheet" href="/style.css">
<style>
  .auth-wrap { max-width: 380px; margin: 70px auto; background: #1b1b1b; border: 1px solid #2c2c2c; border-top: 3px solid #ff9000; padding: 30px; text-align: center; }
  .auth-wrap h2 { margin-bottom: 18px; color: #ffffff; }
  .auth-wrap input { width: 100%; padding: 11px; margin: 8px 0; background: #252525; color: #ffffff; border: 1px solid #363636; outline: none; }
  .auth-wrap input:focus { border-color: #ff9000; }
  .auth-wrap button { width: 100%; padding: 11px; margin-top: 12px; background: #ff9000; color: #000000; border: none; font-weight: bold; cursor: pointer; }
  .message { color: #f87171; font-weight: bold; margin-bottom: 10px; }
</style>
</head>
<body>
<main>
  <div class="auth-wrap">
    <a class="brand-logo" href="/" style="margin-bottom:20px; display:inline-flex;"><span class="logo-corn">Corn</span><span class="logo-hub">Hub</span></a>
    <h2>Maalik Ji Ka Login</h2>
    <p style="color:#94a3b8; font-size:12px; margin-bottom:14px;">Restricted to Studio Manager</p>
    ${message ? `<p class="message">${message}</p>` : ''}
    <form method="post">
      <input type="text" name="username" placeholder="Maalik Ji Ka Login ID" autocomplete="username" required>
      <input type="password" name="password" placeholder="Password" autocomplete="current-password" required>
      <button type="submit">Login</button>
    </form>
    ${
      showSetupLink
        ? `<p style="margin-top:16px; color:#94a3b8;">First-time setup? <a href="/register" style="color:#ff9000; font-weight:bold;">Create Owner Account</a></p>`
        : ''
    }
  </div>
</main>
${renderFooter()}
</body>
</html>`;
}

function renderRegister(message = '', closed = false) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Owner Setup - CornHub</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="shortcut icon" href="/favicon.svg">
<link rel="stylesheet" href="/style.css">
<style>
  .auth-wrap { max-width: 400px; margin: 70px auto; background: #1b1b1b; border: 1px solid #2c2c2c; border-top: 3px solid #ff9000; padding: 30px; text-align: center; }
  .auth-wrap h2 { margin-bottom: 14px; color: #ffffff; }
  .auth-wrap input { width: 100%; padding: 11px; margin: 8px 0; background: #252525; color: #ffffff; border: 1px solid #363636; outline: none; }
  .auth-wrap input:focus { border-color: #ff9000; }
  .auth-wrap button { width: 100%; padding: 11px; margin-top: 12px; background: #ff9000; color: #000000; border: none; font-weight: bold; cursor: pointer; }
  .message { color: #f87171; font-weight: bold; margin-bottom: 10px; }
</style>
</head>
<body>
<main>
  <div class="auth-wrap">
    <a class="brand-logo" href="/" style="margin-bottom:20px; display:inline-flex;"><span class="logo-corn">Corn</span><span class="logo-hub">Hub</span></a>
    <h2>${closed ? 'Setup Locked' : 'One-Time Owner Setup'}</h2>
    ${message ? `<p class="message">${message}</p>` : ''}
    ${
      closed
        ? `<p style="color:#94a3b8; margin-top:10px;">Only the site owner can access Studio Manager.<br><br><a href="/login" style="color:#ff9000; font-weight:bold;">Go to Owner Login &rarr;</a></p>`
        : `<p style="color:#94a3b8; font-size:12px; margin-bottom:12px;">Create your single private owner ID &amp; password (minimum 10 characters). Public registration closes permanently right after.</p>
    <form method="post">
      <input type="text" name="username" placeholder="Private Login ID" autocomplete="username" required>
      <input type="password" name="password" placeholder="Strong Password (min 10 chars)" minlength="10" autocomplete="new-password" required>
      <input type="password" name="confirm" placeholder="Confirm Password" minlength="10" autocomplete="new-password" required>
      <button type="submit">Lock &amp; Create Owner Account</button>
    </form>`
    }
  </div>
</main>
${renderFooter()}
</body>
</html>`;
}

function renderStats(loggedInUser) {
  if (!loggedInUser) return renderLogin('Owner authentication required.');
  const categories = getAllCategories();
  const visitorsMap = db.visitors && typeof db.visitors === 'object' && !Array.isArray(db.visitors) ? db.visitors : {};
  const visitorEntries = Object.entries(visitorsMap).map(([uid, info]) => ({
    uid,
    firstSeen: info.firstSeen || 'Prior',
    firstSeenTs: Number(info.firstSeenTs || 0),
    lastSeen: info.lastSeen || 'Prior',
    lastSeenTs: Number(info.lastSeenTs || 0),
    visits: Number(info.visits || 1),
    source: info.source === 'before' ? 'before' : 'now',
    ip: info.ip || '',
    ips: Array.isArray(info.ips) ? info.ips : info.ip ? [info.ip] : [],
    device: info.device || (info.source === 'before' ? 'Prior reaction' : 'Unknown'),
    referrer: info.referrer || 'Direct',
    country: info.country || '',
    pages: Array.isArray(info.pages) ? info.pages : [],
  }));

  const ipGroups = new Map();
  for (const v of visitorEntries) {
    if (!v.ip) continue;
    let grp = ipGroups.get(v.ip);
    if (!grp) {
      grp = {
        ip: v.ip,
        uids: new Set(),
        totalVisits: 0,
        devices: new Set(),
        pages: new Set(),
        country: v.country || '',
        firstSeen: v.firstSeen,
        firstSeenTs: v.firstSeenTs || v.lastSeenTs || 0,
        lastSeen: v.lastSeen,
        lastSeenTs: v.lastSeenTs || 0,
      };
      ipGroups.set(v.ip, grp);
    }
    grp.uids.add(v.uid);
    grp.totalVisits += v.visits;
    if (v.device) grp.devices.add(v.device);
    for (const p of v.pages) grp.pages.add(p);
    if (!grp.country && v.country) grp.country = v.country;
    if (v.firstSeenTs && (!grp.firstSeenTs || v.firstSeenTs < grp.firstSeenTs)) {
      grp.firstSeenTs = v.firstSeenTs;
      grp.firstSeen = v.firstSeen;
    }
    if (v.lastSeenTs >= grp.lastSeenTs) {
      grp.lastSeenTs = v.lastSeenTs;
      grp.lastSeen = v.lastSeen;
    }
  }

  const now = Date.now();
  const totalUnique = visitorEntries.length;
  const totalUniqueIps = ipGroups.size;
  const fromBefore = visitorEntries.filter((v) => v.source === 'before').length;
  const newSinceNow = visitorEntries.filter((v) => v.source === 'now').length;
  const returningVisitors = visitorEntries.filter((v) => v.visits > 1).length;
  const active24h = visitorEntries.filter((v) => v.lastSeenTs > 0 && now - v.lastSeenTs <= 24 * 60 * 60 * 1000).length;
  const active5m = visitorEntries.filter((v) => v.lastSeenTs > 0 && now - v.lastSeenTs <= 5 * 60 * 1000).length;
  const totalVisits = visitorEntries.reduce((acc, v) => acc + v.visits, 0);
  const totalViews = db.videos.reduce((acc, v) => acc + Number(v.views || 0), 0);
  const recentVisitors = [...visitorEntries].sort((a, b) => b.lastSeenTs - a.lastSeenTs).slice(0, 60);
  const recentIps = [...ipGroups.values()].sort((a, b) => b.lastSeenTs - a.lastSeenTs).slice(0, 50);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow">
  <title>Owner Visitor Stats - CornHub</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="shortcut icon" href="/favicon.svg">
  <link rel="stylesheet" href="/style.css">
  <style>
    .stats-main { max-width: 1240px; margin: 24px auto; padding: 0 16px 40px; }
    .stats-top { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
    .stats-top h1 { font-size: 22px; color: #ffffff; }
    .stats-guide { background: #141414; border: 1px solid #2c2c2c; border-left: 3px solid #ff9000; padding: 12px 14px; margin-bottom: 18px; color: #cbd5e1; font-size: 12px; line-height: 1.55; }
    .stats-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 14px; margin-bottom: 24px; }
    .stat-card { background: #1b1b1b; border: 1px solid #2c2c2c; border-top: 3px solid #ff9000; padding: 16px; }
    .stat-label { font-size: 11px; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 6px; }
    .stat-value { font-size: 26px; font-weight: 900; color: #ffffff; }
    .stat-value.accent { color: #ff9000; }
    .stat-note { font-size: 11px; color: #6b7280; margin-top: 4px; }
    .panel { background: #1b1b1b; border: 1px solid #2c2c2c; border-top: 3px solid #ff9000; padding: 20px; margin-bottom: 22px; overflow-x: auto; }
    .panel h2 { color: #ffffff; margin-bottom: 12px; font-size: 17px; }
    table { width: 100%; border-collapse: collapse; background: #1b1b1b; border: 1px solid #2c2c2c; }
    th, td { padding: 8px 10px; border: 1px solid #2c2c2c; text-align: center; font-size: 12px; }
    th { background: #252525; color: #ff9000; white-space: nowrap; }
    .badge-before { background: #3f2e12; color: #fbbf24; padding: 2px 6px; font-size: 11px; font-weight: bold; }
    .badge-now { background: #143322; color: #4ade80; padding: 2px 6px; font-size: 11px; font-weight: bold; }
    .badge-shared { background: #3f1d1d; color: #fca5a5; padding: 2px 6px; font-size: 10px; font-weight: bold; margin-left: 4px; }
    .mono-cell { font-family: Consolas, monospace; font-size: 11px; color: #cbd5e1; text-align: left; }
    .stats-btn { background: #ff9000; color: #000000; padding: 8px 14px; font-weight: bold; display: inline-block; }
    .stats-btn.secondary { background: #252525; color: #ff9000; border: 1px solid #ff9000; }
  </style>
</head>
<body>
${renderHeader('stats', '', '', categories, loggedInUser)}
<main class="stats-main">
  <div class="stats-top">
    <h1>Private Owner Stats &mdash; Visitors &amp; IP Addresses</h1>
    <div style="display:flex; gap:10px; flex-wrap:wrap;">
      <a href="/stats" class="stats-btn">Refresh Stats</a>
      <a href="/manage" class="stats-btn secondary">&larr; Studio Manager</a>
    </div>
  </div>

  <div class="stats-guide">
    <strong style="color:#ff9000;">How Unique Tracking Works:</strong>
    Reopening the site in the <strong>same browser</strong> keeps the same signed Visitor ID (<strong>not</strong> counted as a second person; increments Visits after 5 min idle).
    If someone opens Incognito/another browser on the same Wi-Fi/mobile network, it gets a separate Visitor ID, <strong>but matches the same IP Address</strong> below so you can spot repeat access.
  </div>

  <div class="stats-cards">
    <div class="stat-card">
      <div class="stat-label">Unique Cookie IDs</div>
      <div class="stat-value accent">${totalUnique}</div>
      <div class="stat-note">Total unique browser IDs (Before + Now)</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Unique IP Addresses</div>
      <div class="stat-value accent">${totalUniqueIps}</div>
      <div class="stat-note">Distinct IPs tracked (Now)</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Before (Prior Reactions)</div>
      <div class="stat-value">${fromBefore}</div>
      <div class="stat-note">Saved before IP/visit logging</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Now (Tracked Visitors)</div>
      <div class="stat-value">${newSinceNow}</div>
      <div class="stat-note">Full ID + IP + Device tracked</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Active 24h / Online (5m)</div>
      <div class="stat-value">${active24h} <span style="font-size:15px; color:#94a3b8;">/ ${active5m}</span></div>
      <div class="stat-note">${returningVisitors} returning &bull; ${totalVisits} total sessions</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Total Video Views</div>
      <div class="stat-value">${totalViews}</div>
      <div class="stat-note">Across ${db.videos.length} video${db.videos.length === 1 ? '' : 's'}</div>
    </div>
  </div>

  <div class="panel">
    <h2>Visitors Grouped by IP Address (Latest ${recentIps.length} of ${totalUniqueIps})</h2>
    ${
      recentIps.length === 0
        ? '<p style="color:#94a3b8;">No IP addresses captured yet (IP logging starts from visits after this update).</p>'
        : `<table>
            <tr><th>#</th><th>IP Address</th><th>Unique IDs</th><th>Total Visits</th><th>Devices / Browsers</th><th>Pages Visited</th><th>First Seen (IST)</th><th>Last Seen (IST)</th></tr>
            ${recentIps
              .map(
                (g, idx) =>
                  `<tr>
                    <td>${idx + 1}</td>
                    <td class="mono-cell"><strong>${escapeHtml(g.ip)}</strong>${g.country ? ` (${escapeHtml(g.country)})` : ''}</td>
                    <td><strong>${g.uids.size}</strong>${g.uids.size > 1 ? '<span class="badge-shared">Same IP</span>' : ''}</td>
                    <td>${g.totalVisits}</td>
                    <td style="text-align:left; font-size:11px;">${escapeHtml([...g.devices].join(' | '))}</td>
                    <td class="mono-cell">${escapeHtml([...g.pages].join(', ') || '/')}</td>
                    <td style="white-space:nowrap; font-size:11px;">${escapeHtml(formatIstTime(g.firstSeenTs || g.firstSeen))}</td>
                    <td style="white-space:nowrap; font-size:11px;">${escapeHtml(formatIstTime(g.lastSeenTs || g.lastSeen))}</td>
                  </tr>`
              )
              .join('')}
          </table>`
    }
  </div>

  <div class="panel">
    <h2>Per-Video Views &amp; Engagement (Owner Only)</h2>
    <table>
      <tr><th>ID</th><th>Title</th><th>Category</th><th>Views</th><th>Likes</th><th>Unlikes</th><th>Comments</th></tr>
      ${[...db.videos]
        .sort((a, b) => (a.order ?? a.id) - (b.order ?? b.id))
        .map(
          (v) =>
            `<tr>
              <td>${v.id}</td>
              <td style="text-align:left;"><strong>${escapeHtml(v.title)}</strong></td>
              <td>${escapeHtml(v.category)}</td>
              <td style="color:#ff9000; font-weight:bold;">${v.views || 0}</td>
              <td>${(v.likedBy || []).length}</td>
              <td>${(v.dislikedBy || []).length}</td>
              <td>${(v.comments || []).length}</td>
            </tr>`
        )
        .join('')}
    </table>
  </div>

  <div class="panel">
    <h2>Detailed Unique Visitor Log (Latest ${recentVisitors.length} of ${totalUnique})</h2>
    ${
      recentVisitors.length === 0
        ? '<p style="color:#94a3b8;">No unique visitors recorded yet.</p>'
        : `<table>
            <tr><th>#</th><th>Unique Visitor ID</th><th>Origin</th><th>IP Address</th><th>Device &amp; Browser</th><th>Referrer</th><th>Visits</th><th>Pages</th><th>First Seen (IST)</th><th>Last Seen (IST)</th></tr>
            ${recentVisitors
              .map((v, idx) => {
                const ipShareCount = v.ip && ipGroups.has(v.ip) ? ipGroups.get(v.ip).uids.size : 0;
                return `<tr>
                    <td>${idx + 1}</td>
                    <td class="mono-cell">${escapeHtml(v.uid)}</td>
                    <td>${v.source === 'before' ? '<span class="badge-before">Before</span>' : '<span class="badge-now">Now</span>'}</td>
                    <td class="mono-cell">${v.ip ? escapeHtml(v.ip) : '<span style="color:#6b7280;">Not captured</span>'}${ipShareCount > 1 ? `<span class="badge-shared">&times;${ipShareCount}</span>` : ''}</td>
                    <td style="text-align:left; font-size:11px;">${escapeHtml(v.device)}</td>
                    <td style="font-size:11px;">${escapeHtml(v.referrer)}</td>
                    <td><strong>${v.visits}</strong></td>
                    <td class="mono-cell">${escapeHtml(v.pages.join(', ') || '-')}</td>
                    <td style="white-space:nowrap; font-size:11px;">${escapeHtml(formatIstTime(v.firstSeenTs || v.firstSeen))}</td>
                    <td style="white-space:nowrap; font-size:11px;">${escapeHtml(formatIstTime(v.lastSeenTs || v.lastSeen))}</td>
                  </tr>`;
              })
              .join('')}
          </table>`
    }
  </div>
</main>
${renderFooter()}
</body>
</html>`;
}

function renderManage(loggedInUser, message = '', csrfToken = '', isError = false, pendingConfirm = null) {
  const categories = getAllCategories();
  const noteText = readNote();
  const secEvents = readRecentSecurityEvents(15);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="csrf-token" content="${escapeHtml(csrfToken)}">
  <title>Manage Videos - CornHub</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="shortcut icon" href="/favicon.svg">
  <link rel="stylesheet" href="/style.css">
  <style>
    .manage-main { max-width: 1200px; margin: 24px auto; padding: 0 16px 40px; }
    .manage-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-bottom: 24px; }
    .panel { background: #1b1b1b; border: 1px solid #2c2c2c; border-top: 3px solid #ff9000; padding: 20px; }
    .panel h2 { color: #ffffff; margin-bottom: 12px; font-size: 18px; }
    .panel input, .panel select, .panel textarea { width: 100%; padding: 10px; margin: 8px 0; background: #252525; color: #ffffff; border: 1px solid #363636; font-family: inherit; }
    .panel button { background: #ff9000; color: #000000; border: none; padding: 10px 18px; font-weight: bold; cursor: pointer; }
    table { width: 100%; border-collapse: collapse; background: #1b1b1b; border: 1px solid #2c2c2c; }
    th, td { padding: 10px; border: 1px solid #2c2c2c; text-align: center; }
    th { background: #252525; color: #ff9000; }
    .delete-btn { background: #dc2626; color: #ffffff; padding: 5px 10px; font-weight: bold; display: inline-block; }
    .message { margin-bottom: 16px; color: #4ade80; font-weight: bold; }
    .message.error { color: #f87171; }
    .confirm-box { background: #261212; border: 2px solid #dc2626; padding: 18px; margin-bottom: 22px; }
    .confirm-box h3 { color: #fca5a5; margin-bottom: 8px; }
    table video { max-width: 140px; background: #000; }
    @media (max-width: 768px) { .manage-grid { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
${renderHeader('manage', '', '', categories, loggedInUser)}
<main class="manage-main">
  <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:16px;">
    <strong style="color:#ffffff; font-size:16px;">Studio Manager</strong>
    <a href="/stats" style="background:#252525; color:#ff9000; border:1px solid #ff9000; padding:8px 14px; font-weight:bold; font-size:12px;">Owner Visitor Stats &rarr;</a>
  </div>
  ${message ? `<p class="message${isError ? ' error' : ''}">${escapeHtml(message)}</p>` : ''}
  ${
    pendingConfirm
      ? `<div class="confirm-box">
          <h3>Fresh Confirmation Required</h3>
          <p style="color:#fecaca; margin-bottom:12px;">${escapeHtml(pendingConfirm.summary)}</p>
          <form method="post" action="/manage" style="display:flex; flex-direction:column; gap:10px; max-width:460px;">
            <input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}">
            <input type="hidden" name="confirmToken" value="${escapeHtml(pendingConfirm.token)}">
            <label style="display:flex; align-items:center; gap:8px; color:#fff; font-size:12px;">
              <input type="checkbox" name="confirmAck" value="yes" required style="width:auto; margin:0;">
              I confirm this permanent action cannot be undone.
            </label>
            <input type="password" name="confirmPassword" placeholder="Re-enter Maalik Password to confirm" required autocomplete="current-password" style="padding:10px; background:#1b1b1b; color:#fff; border:1px solid #dc2626;">
            <div style="display:flex; gap:10px;">
              <button type="submit" name="executeDestructive" value="1" class="delete-btn" style="border:none; padding:10px 16px; cursor:pointer;">Confirm &amp; Execute</button>
              <a href="/manage" style="padding:10px 16px; background:#252525; color:#fff; border:1px solid #444;">Cancel</a>
            </div>
          </form>
        </div>`
      : ''
  }
  <div class="manage-grid">
    <div class="panel">
      <h2>Upload New Video</h2>
      <form id="uploadForm">
        <input type="text" id="videoTitle" placeholder="Video Title" maxlength="120" required>
        <select id="videoCategory" required>
          ${categories.map((cat) => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`).join('')}
        </select>
        <textarea id="videoDescription" rows="2" placeholder="Video Description (optional)" maxlength="2000"></textarea>
        <input type="file" id="videoFile" accept=".mp4,.webm,.ogg,video/mp4,video/webm,video/ogg" required>
        <button type="submit">Upload Video</button>
        <p id="uploadStatus" style="margin-top:10px; color:#ff9000; font-weight:bold;"></p>
      </form>
      <hr style="border:0; border-top:1px solid #2c2c2c; margin:16px 0;">
      <h3 style="color:#ff9000; font-size:14px; margin-bottom:8px;">Or Add Video via HTTPS Release / CDN URL</h3>
      <form method="post" action="/manage">
        <input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}">
        <input type="text" name="title" placeholder="Video Title" maxlength="120" required>
        <select name="category" required>
          ${categories.map((cat) => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`).join('')}
        </select>
        <textarea name="description" rows="2" placeholder="Video Description (optional)" maxlength="2000"></textarea>
        <input type="url" name="videoUrl" placeholder="https://example.com/my_video.mp4" maxlength="500" required>
        <button type="submit" name="addExternal" value="1">Add External Video</button>
      </form>
    </div>
    <div class="panel" id="note-editor">
      <h2>Edit Sidebar Note</h2>
      <form method="post" action="/manage">
        <input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}">
        <textarea name="noteContent" rows="5" placeholder="Write your public sidebar note..." maxlength="4000">${escapeHtml(noteText)}</textarea>
        <button type="submit" name="saveNote" value="1">Save Note</button>
      </form>
      <hr style="border:0; border-top:1px solid #2c2c2c; margin:16px 0;">
      <h2 style="font-size:16px; margin-bottom:8px;">Change Maalik Login ID &amp; Password</h2>
      <p style="font-size:11px; color:#94a3b8; margin-bottom:6px;">Idle sessions expire automatically after 30 minutes.</p>
      <form method="post" action="/manage">
        <input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}">
        <input type="password" name="currentPassword" placeholder="Current Password" required autocomplete="current-password">
        <input type="text" name="newUsername" value="${escapeHtml(loggedInUser)}" placeholder="New Login ID (min 3 chars)" required minlength="3" maxlength="40" autocomplete="username">
        <input type="password" name="newPassword" placeholder="New Password (min 10 chars)" required minlength="10" autocomplete="new-password">
        <input type="password" name="confirmPassword" placeholder="Confirm New Password" required minlength="10" autocomplete="new-password">
        <button type="submit" name="changeCredentials" value="1">Update Login</button>
      </form>
    </div>
  </div>

  <table>
    <tr>
      <th>ID</th><th>Video</th><th>Details (Title / Category / Description)</th><th>Views</th><th>Likes</th><th>Comments</th><th>Action</th>
    </tr>
    ${[...db.videos]
      .sort((a, b) => (a.order ?? a.id) - (b.order ?? b.id))
      .map(
        (row) => `<tr>
          <td>${row.id}</td>
          <td><video controls preload="metadata"><source src="${escapeHtml(getVideoSrc(row))}" type="video/mp4"></video></td>
          <td style="text-align:left; min-width:260px;">
            <form method="post" action="/manage" style="display:flex; flex-direction:column; gap:6px;">
              <input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}">
              <input type="hidden" name="videoId" value="${row.id}">
              <input type="text" name="title" value="${escapeHtml(row.title)}" maxlength="120" style="margin:0; padding:6px; background:#252525; color:#fff; border:1px solid #363636;" required>
              <select name="category" style="margin:0; padding:6px; background:#252525; color:#fff; border:1px solid #363636;">
                ${categories.map((cat) => `<option value="${escapeHtml(cat)}" ${row.category === cat ? 'selected' : ''}>${escapeHtml(cat)}</option>`).join('')}
              </select>
              <textarea name="description" rows="2" placeholder="Description..." maxlength="2000" style="margin:0; padding:6px; background:#252525; color:#fff; border:1px solid #363636;">${escapeHtml(row.description || '')}</textarea>
              <button type="submit" name="updateVideo" value="1" style="background:#ff9000; color:#000; border:none; padding:6px 10px; font-weight:bold; cursor:pointer; align-self:flex-start;">Save Details</button>
            </form>
            <div style="margin-top:10px; padding-top:8px; border-top:1px solid #2c2c2c;">
              <div style="font-size:11px; color:#94a3b8; margin-bottom:4px;">Captions / Transcripts:</div>
              ${
                (row.captions || []).length === 0
                  ? '<span style="font-size:11px; color:#6b7280;">None yet</span>'
                  : (row.captions || [])
                      .map(
                        (cap) =>
                          `<span style="display:inline-flex; align-items:center; gap:6px; background:#252525; border:1px solid #363636; padding:2px 6px; margin:2px 4px 2px 0; font-size:11px;">${escapeHtml(cap.label)} <form method="post" action="/manage" style="display:inline; margin:0;"><input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}"><input type="hidden" name="requestConfirm" value="1"><input type="hidden" name="intent" value="delCaption"><input type="hidden" name="videoId" value="${row.id}"><input type="hidden" name="targetId" value="${escapeHtml(cap.id)}"><button type="submit" style="background:none; border:none; padding:0; color:#f87171; font-weight:bold; cursor:pointer;" title="Remove caption">&times;</button></form></span>`
                      )
                      .join('')
              }
              <form class="caption-upload-form" data-video-id="${row.id}" style="display:flex; gap:4px; margin-top:6px; flex-wrap:wrap;">
                <input type="text" name="label" placeholder="Label (e.g. Hindi)" maxlength="40" style="flex:1; min-width:90px; margin:0; padding:5px; font-size:11px;" required>
                <input type="file" name="captionFile" accept=".vtt,.srt,text/vtt" style="flex:1; min-width:120px; margin:0; padding:4px; font-size:11px;" required>
                <button type="submit" style="padding:5px 8px; font-size:11px; background:#252525; color:#ff9000; border:1px solid #ff9000;">Add .srt/.vtt</button>
              </form>
            </div>
          </td>
          <td>${row.views || 0}</td>
          <td>${(row.likedBy || []).length}</td>
          <td style="text-align:left; max-width:260px;">
            <div style="font-weight:bold; margin-bottom:4px;">${(row.comments || []).length} total</div>
            ${(row.comments || [])
              .map(
                (c) =>
                  `<div style="font-size:11px; background:#252525; padding:4px 6px; margin-bottom:4px; border:1px solid #363636; display:flex; justify-content:space-between; gap:6px;"><span><strong>${escapeHtml(c.author)}:</strong> ${escapeHtml(c.text)}</span><form method="post" action="/manage" style="display:inline; margin:0;"><input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}"><input type="hidden" name="requestConfirm" value="1"><input type="hidden" name="intent" value="delComment"><input type="hidden" name="videoId" value="${row.id}"><input type="hidden" name="targetId" value="${c.id}"><button type="submit" style="background:none; border:none; padding:0; color:#f87171; font-weight:bold; cursor:pointer;" title="Delete comment">&times;</button></form></div>`
              )
              .join('')}
          </td>
          <td>
            <form method="post" action="/manage">
              <input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}">
              <input type="hidden" name="requestConfirm" value="1">
              <input type="hidden" name="intent" value="deleteVideoId">
              <input type="hidden" name="videoId" value="${row.id}">
              <input type="hidden" name="targetId" value="${row.id}">
              <button type="submit" class="delete-btn" style="border:none; cursor:pointer;">Delete</button>
            </form>
          </td>
        </tr>`
      )
      .join('')}
  </table>

  <div class="panel" style="margin-top:24px;">
    <h2>Security &amp; Suspicious Activity Monitor</h2>
    <p style="font-size:12px; color:#94a3b8; margin-bottom:10px;">Recent authentication, upload validation, CSRF, cross-site, and destructive action events:</p>
    ${
      secEvents.length === 0
        ? '<p style="color:#6b7280; font-size:12px;">No security events logged yet.</p>'
        : `<table>
            <tr><th>Time (UTC)</th><th>Event</th><th>IP</th><th>Details</th></tr>
            ${secEvents
              .map(
                (ev) =>
                  `<tr><td style="font-size:11px; white-space:nowrap;">${escapeHtml(ev.ts)}</td><td style="font-size:11px; color:#ff9000; font-weight:bold;">${escapeHtml(ev.event)}</td><td style="font-size:11px;">${escapeHtml(ev.ip)}</td><td style="font-size:11px; text-align:left;">${escapeHtml(ev.details || '-')}</td></tr>`
              )
              .join('')}
          </table>`
    }
  </div>
</main>
${renderFooter()}
<script src="/manage.js" defer></script>
</body>
</html>`;
}

function serveStaticVideo(req, res, filePath) {
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    return res.end('Not found');
  }
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mime = ext === '.webm' ? 'video/webm' : ext === '.ogg' ? 'video/ogg' : 'video/mp4';
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d+)-(\d*)$/i.exec(String(range).trim());
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return res.end('Range Not Satisfiable');
    }
    const start = parseInt(match[1], 10);
    const parsedEnd = match[2] ? parseInt(match[2], 10) : Math.min(start + 4 * 1024 * 1024 - 1, stat.size - 1);
    const end = Math.min(parsedEnd, stat.size - 1);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= stat.size || end < start) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return res.end('Range Not Satisfiable');
    }
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': mime,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
      'Content-Type': mime,
    });
    fs.createReadStream(filePath).pipe(res);
  }
}

const server = http.createServer(async (req, res) => {
  try {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), interest-cohort=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' https:; connect-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'"
  );
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;
  const query = Object.fromEntries(parsedUrl.searchParams.entries());
  const isAdminPath = pathname === '/manage' || pathname === '/stats' || pathname === '/api/upload' || pathname === '/api/caption-upload';
  const sessionData = getSessionData(req, isAdminPath);
  const loggedInUser = sessionData ? sessionData.username : null;

  if (pathname === '/' || pathname === '/index.html') {
    const uid = ensureVisitorId(req, res, { trackVisit: true, page: '/' });
    return sendCompressedResponse(
      req,
      res,
      200,
      { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      renderIndex(query.search || '', query.category || '', uid, loggedInUser)
    );
  }

  if (pathname === '/watch') {
    const id = parseInt(query.id || '0', 10);
    const uid = ensureVisitorId(req, res, { trackVisit: true, deferSave: true, page: `/watch?id=${id}` });
    const video = db.videos.find((v) => v.id === id);
    if (!video) {
      res.writeHead(404);
      return res.end('Video not found');
    }
    video.views = (video.views || 0) + 1;
    saveDb();
    return sendCompressedResponse(
      req,
      res,
      200,
      { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      renderWatch(video, uid, loggedInUser)
    );
  }

  if (pathname === '/license') {
    ensureVisitorId(req, res, { trackVisit: true, page: '/license' });
    return sendCompressedResponse(
      req,
      res,
      200,
      { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=60' },
      renderLicensePage(loggedInUser)
    );
  }

  if (pathname === '/stats') {
    if (!sessionData) {
      res.writeHead(302, { Location: '/login' });
      return res.end();
    }
    return sendCompressedResponse(
      req,
      res,
      200,
      {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store, private',
        'X-Robots-Tag': 'noindex, nofollow',
        'Set-Cookie': buildSidCookieHeader(sessionData.refreshedToken, req),
      },
      renderStats(sessionData.username)
    );
  }

  if (pathname === '/access-denied') {
    return sendCompressedResponse(
      req,
      res,
      403,
      { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      renderAccessDenied()
    );
  }

  if (pathname === '/favicon.svg' || pathname === '/favicon.ico') {
    const iconPath = path.join(ASSETS_DIR, 'favicon.svg');
    if (!fs.existsSync(iconPath)) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' });
    return fs.createReadStream(iconPath).pipe(res);
  }

  if (pathname === '/assets/denied.jpg' || pathname === '/assets/exit-banner.jpg') {
    const imgPath = path.join(ASSETS_DIR, path.basename(pathname));
    if (!fs.existsSync(imgPath)) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' });
    return fs.createReadStream(imgPath).pipe(res);
  }

  if (pathname === '/style.css' || pathname === '/script.js' || pathname === '/manage.js') {
    const target = path.join(ROOT_DIR, pathname.slice(1));
    if (!fs.existsSync(target)) {
      res.writeHead(404);
      return res.end('Not found');
    }
    const type = pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8';
    return sendCompressedResponse(
      req,
      res,
      200,
      { 'Content-Type': type, 'Cache-Control': 'public, max-age=60, stale-while-revalidate=300' },
      fs.readFileSync(target)
    );
  }

  if (pathname.startsWith('/captions/')) {
    const safeName = path.basename(decodeURIComponent(pathname.replace('/captions/', '')));
    const userCap = path.join(USER_CAPTIONS_DIR, safeName);
    const bundledCap = path.join(CAPTIONS_DIR, safeName);
    const capPath = fs.existsSync(userCap) ? userCap : bundledCap;
    if (!fs.existsSync(capPath)) {
      res.writeHead(404);
      return res.end('Not found');
    }
    return sendCompressedResponse(
      req,
      res,
      200,
      { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'public, max-age=60, stale-while-revalidate=300' },
      fs.readFileSync(capPath)
    );
  }

  if (pathname.startsWith('/uploads/')) {
    const rel = decodeURIComponent(pathname.replace('/uploads/', ''));
    const safePath = path.join(UPLOADS_DIR, path.basename(rel));
    return serveStaticVideo(req, res, safePath);
  }

  if (pathname === '/api/view' && req.method === 'POST') {
    if (!isSameOriginRequest(req) || !String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) {
      logSecurityEvent('cross_site_blocked', 'path=/api/view', req);
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false }));
    }
    if (!checkRateLimit('view:' + getClientIp(req), 30, 60 * 1000)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false }));
    }
    ensureVisitorId(req, res, { trackVisit: true, deferSave: true });
    const data = await readJsonBody(req);
    const vid = db.videos.find((v) => v.id === Number(data.id));
    if (vid) {
      vid.views = Number(vid.views || 0) + 1;
      saveDb();
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: true }));
  }

  if (pathname === '/api/like' && req.method === 'POST') {
    if (!isSameOriginRequest(req) || !String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) {
      logSecurityEvent('cross_site_blocked', 'path=/api/like', req);
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Cross-site request blocked' }));
    }
    if (!checkRateLimit('react:' + getClientIp(req), 60, 60 * 1000)) {
      logSecurityEvent('rate_limit_exceeded', 'path=/api/like', req);
      res.writeHead(429, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Too many requests' }));
    }
    const uid = ensureVisitorId(req, res);
    const data = await readJsonBody(req);
    const vid = db.videos.find((v) => v.id === Number(data.id));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (vid) {
      vid.likedBy = vid.likedBy || [];
      vid.dislikedBy = (vid.dislikedBy || []).filter((id) => id !== uid);
      if (!vid.likedBy.includes(uid)) {
        vid.likedBy.push(uid);
      }
      vid.likes = vid.likedBy.length;
      vid.unlikes = vid.dislikedBy.length;
      saveDb();
      return res.end(
        JSON.stringify({
          success: true,
          likes: vid.likes,
          unlikes: vid.unlikes,
          liked: true,
          disliked: false,
        })
      );
    }
    return res.end(JSON.stringify({ success: false }));
  }

  if (pathname === '/api/unlike' && req.method === 'POST') {
    if (!isSameOriginRequest(req) || !String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) {
      logSecurityEvent('cross_site_blocked', 'path=/api/unlike', req);
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Cross-site request blocked' }));
    }
    if (!checkRateLimit('react:' + getClientIp(req), 60, 60 * 1000)) {
      logSecurityEvent('rate_limit_exceeded', 'path=/api/unlike', req);
      res.writeHead(429, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Too many requests' }));
    }
    const uid = ensureVisitorId(req, res);
    const data = await readJsonBody(req);
    const vid = db.videos.find((v) => v.id === Number(data.id));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (vid) {
      vid.likedBy = vid.likedBy || [];
      vid.dislikedBy = vid.dislikedBy || [];
      if (vid.likedBy.includes(uid)) {
        // Undo existing like
        vid.likedBy = vid.likedBy.filter((id) => id !== uid);
      } else if (!vid.dislikedBy.includes(uid)) {
        // Register unique unlike/dislike
        vid.dislikedBy.push(uid);
      }
      vid.likes = vid.likedBy.length;
      vid.unlikes = vid.dislikedBy.length;
      saveDb();
      return res.end(
        JSON.stringify({
          success: true,
          likes: vid.likes,
          unlikes: vid.unlikes,
          liked: vid.likedBy.includes(uid),
          disliked: vid.dislikedBy.includes(uid),
        })
      );
    }
    return res.end(JSON.stringify({ success: false }));
  }

  if (pathname === '/api/comments' && req.method === 'POST') {
    if (!isSameOriginRequest(req) || !String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) {
      logSecurityEvent('cross_site_blocked', 'path=/api/comments', req);
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Cross-site request blocked' }));
    }
    if (!checkRateLimit('comment:' + getClientIp(req), 10, 60 * 1000)) {
      logSecurityEvent('rate_limit_exceeded', 'path=/api/comments', req);
      res.writeHead(429, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Too many comments. Please wait a minute.' }));
    }
    ensureVisitorId(req, res);
    const data = await readJsonBody(req);
    const vid = db.videos.find((v) => v.id === Number(data.videoId));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const cleanCommentText = typeof data.text === 'string' ? cleanText(data.text, 1000) : '';
    if (vid && cleanCommentText) {
      const comment = {
        id: Date.now(),
        author: cleanText(data.author, 60) || 'Anonymous',
        text: cleanCommentText,
        created_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
      };
      vid.comments = vid.comments || [];
      vid.comments.push(comment);
      saveDb();
      return res.end(JSON.stringify({ success: true, comment, totalComments: vid.comments.length }));
    }
    return res.end(JSON.stringify({ success: false }));
  }

  if (pathname === '/api/caption-upload' && req.method === 'POST') {
    if (!sessionData) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Unauthorized' }));
    }
    if (!isSameOriginRequest(req) || !safeEqualStr(String(req.headers['x-csrf-token'] || ''), sessionData.csrf)) {
      logSecurityEvent('csrf_blocked', 'path=/api/caption-upload', req);
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Invalid CSRF token' }));
    }
    const ext = path.extname(String(query.filename || '')).toLowerCase();
    if (!ALLOWED_CAPTION_EXTS.has(ext)) {
      logSecurityEvent('unsafe_caption_rejected', `ext=${ext}`, req);
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Only .vtt or .srt caption files are allowed.' }));
    }
    const videoId = parseInt(query.videoId || '0', 10);
    const label = cleanText(query.label || 'Captions', 40) || 'Captions';
    const target = db.videos.find((v) => v.id === videoId);
    if (!target) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Video not found' }));
    }
    const rawBuf = await readBody(req, 5 * 1024 * 1024);
    if (rawBuf.includes(0)) {
      logSecurityEvent('unsafe_caption_rejected', 'binary NUL bytes detected', req);
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Invalid caption file content.' }));
    }
    const vttText = srtToVtt(rawBuf.toString('utf8'));
    if (!vttText.startsWith('WEBVTT') || !vttText.includes('-->')) {
      logSecurityEvent('unsafe_caption_rejected', 'missing WEBVTT cues', req);
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Caption file must contain valid .vtt or .srt cues.' }));
    }
    const safeSlug = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'track';
    const capId = `${safeSlug}_${Date.now()}`;
    const outFile = `video_${videoId}_${capId}.vtt`;
    fs.writeFileSync(path.join(USER_CAPTIONS_DIR, outFile), vttText, 'utf8');
    target.captions = target.captions || [];
    target.captions.push({ id: capId, label, lang: safeSlug.slice(0, 8) || 'en', file: outFile });
    saveDb();
    logSecurityEvent('caption_uploaded', `videoId=${videoId} file=${outFile}`, req);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': buildSidCookieHeader(sessionData.refreshedToken, req) });
    return res.end(JSON.stringify({ success: true }));
  }

  if (pathname === '/api/upload' && req.method === 'POST') {
    if (!sessionData) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Unauthorized' }));
    }
    if (!isSameOriginRequest(req) || !safeEqualStr(String(req.headers['x-csrf-token'] || ''), sessionData.csrf)) {
      logSecurityEvent('csrf_blocked', 'path=/api/upload', req);
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Invalid CSRF token' }));
    }
    const title = cleanText(query.title || 'Untitled Video', 120) || 'Untitled Video';
    const requestedCat = cleanText(query.category || 'Featured', 40);
    const category = DEFAULT_CATEGORIES.includes(requestedCat) ? requestedCat : 'Featured';
    const description = cleanText(query.description || '', 2000);
    const ext = path.extname(String(query.filename || '')).toLowerCase();
    if (!ALLOWED_VIDEO_EXTS.has(ext)) {
      logSecurityEvent('unsafe_upload_rejected', `disallowed_ext=${ext}`, req);
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Only .mp4, .webm, or .ogg video files are allowed.' }));
    }

    const filename = `video_${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`;
    const stagingPath = path.join(UPLOADS_DIR, `${filename}.uploading`);
    const finalPath = path.join(UPLOADS_DIR, filename);
    const writeStream = fs.createWriteStream(stagingPath);
    let totalBytes = 0;
    let headerChecked = false;
    let headerChunks = [];
    let aborted = false;

    const abortUpload = (statusCode, errorMsg, auditReason) => {
      if (aborted) return;
      aborted = true;
      req.unpipe(writeStream);
      writeStream.destroy();
      try {
        if (fs.existsSync(stagingPath)) fs.unlinkSync(stagingPath);
      } catch (_) {}
      logSecurityEvent('unsafe_upload_rejected', auditReason, req);
      if (!res.headersSent) {
        res.writeHead(statusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: errorMsg }));
      }
      req.destroy();
    };

    req.on('data', (chunk) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_VIDEO_UPLOAD_BYTES) {
        return abortUpload(413, 'Video exceeds maximum allowed upload size.', `size=${totalBytes}`);
      }
      if (!headerChecked) {
        headerChunks.push(chunk);
        const combined = Buffer.concat(headerChunks);
        if (combined.length >= 16) {
          headerChecked = true;
          if (!validateVideoSignature(combined, ext)) {
            return abortUpload(400, 'File signature does not match a valid video container.', `bad_signature ext=${ext}`);
          }
          headerChunks = [];
        }
      }
    });

    req.pipe(writeStream);
    writeStream.on('finish', () => {
      if (aborted) return;
      if (!headerChecked) {
        const combined = Buffer.concat(headerChunks);
        if (!validateVideoSignature(combined, ext)) {
          try {
            if (fs.existsSync(stagingPath)) fs.unlinkSync(stagingPath);
          } catch (_) {}
          logSecurityEvent('unsafe_upload_rejected', `too_small_or_bad_sig size=${totalBytes}`, req);
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ success: false, error: 'Invalid video file content.' }));
        }
      }
      fs.renameSync(stagingPath, finalPath);
      const nextId = db.nextVideoId++;
      db.videos.push({
        id: nextId,
        order: nextId,
        title,
        description,
        filename,
        category,
        likes: 0,
        likedBy: [],
        unlikes: 0,
        dislikedBy: [],
        views: 0,
        comments: [],
        uploaded_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
      });
      saveDb();
      logSecurityEvent('video_uploaded', `id=${nextId} file=${filename} bytes=${totalBytes}`, req);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': buildSidCookieHeader(sessionData.refreshedToken, req),
      });
      res.end(JSON.stringify({ success: true }));
    });
    writeStream.on('error', () => {
      try {
        if (fs.existsSync(stagingPath)) fs.unlinkSync(stagingPath);
      } catch (_) {}
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Write failed' }));
      }
    });
    return;
  }

  if (pathname === '/login') {
    reloadUsersFromDisk();
    if (req.method === 'POST') {
      const ip = getClientIp(req);
      const record = loginAttempts.get(ip) || { count: 0, lockedUntil: 0 };
      if (Date.now() < record.lockedUntil || Date.now() < globalLoginThrottle.lockedUntil) {
        logSecurityEvent('login_locked', `ip_or_global_lock`, req);
        res.writeHead(302, { Location: '/access-denied' });
        return res.end();
      }

      const params = new URLSearchParams((await readBody(req)).toString());
      const username = cleanText(params.get('username') || '', 60);
      const password = params.get('password') || '';
      const user = db.users.find((u) => u.username === username);

      if (!user || !verifyPassword(password, user.passwordHash)) {
        record.count += 1;
        if (record.count >= 5) {
          record.lockedUntil = Date.now() + 15 * 60 * 1000;
          record.count = 0;
        }
        loginAttempts.set(ip, record);
        globalLoginThrottle.count += 1;
        if (globalLoginThrottle.count >= 15) {
          globalLoginThrottle.lockedUntil = Date.now() + 15 * 60 * 1000;
          globalLoginThrottle.count = 0;
        }
        logSecurityEvent('login_failed', `username=${username}`, req);
        res.writeHead(302, { Location: '/access-denied' });
        return res.end();
      }

      loginAttempts.delete(ip);
      globalLoginThrottle.count = 0;
      const { token } = createSessionToken(user.username, user.tokenVersion || 0);
      logSecurityEvent('login_success', `username=${user.username}`, req);
      res.writeHead(302, {
        'Set-Cookie': buildSidCookieHeader(token, req),
        Location: '/manage',
      });
      return res.end();
    }
    return sendCompressedResponse(
      req,
      res,
      200,
      { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      renderLogin()
    );
  }

  if (pathname === '/register') {
    reloadUsersFromDisk();
    if (db.users.length > 0) {
      logSecurityEvent('register_blocked', 'owner already exists', req);
      return sendCompressedResponse(
        req,
        res,
        403,
        { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
        renderRegister('Registration is permanently closed. An owner account already exists.', true)
      );
    }
    if (!isLocalRequest(req)) {
      logSecurityEvent('register_blocked', 'non-localhost setup blocked', req);
      return sendCompressedResponse(
        req,
        res,
        403,
        { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
        renderRegister('Initial owner setup is only allowed from localhost.', true)
      );
    }
    if (req.method === 'POST') {
      const params = new URLSearchParams((await readBody(req)).toString());
      const username = cleanText(params.get('username') || '', 60);
      const password = params.get('password') || '';
      const confirm = params.get('confirm') || '';
      if (username.length < 3) {
        return sendCompressedResponse(
          req,
          res,
          200,
          { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
          renderRegister('Login ID must be at least 3 characters.')
        );
      }
      if (password.length < 10) {
        return sendCompressedResponse(
          req,
          res,
          200,
          { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
          renderRegister('Password must be at least 10 characters long.')
        );
      }
      if (password !== confirm) {
        return sendCompressedResponse(
          req,
          res,
          200,
          { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
          renderRegister('Passwords do not match!')
        );
      }
      db.users = [{ username, passwordHash: hashPassword(password), role: 'owner', tokenVersion: 0 }];
      saveDb();
      logSecurityEvent('owner_registered', `username=${username}`, req);
      return sendCompressedResponse(
        req,
        res,
        200,
        { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
        renderRegister("Owner account locked &amp; created! Public signup is now closed. <a href='/login' style='color:#ff9000;'>Login here</a>", true)
      );
    }
    return sendCompressedResponse(
      req,
      res,
      200,
      { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      renderRegister()
    );
  }

  if (pathname === '/logout') {
    if (sessionData) {
      const user = (db.users || []).find((u) => u.username === sessionData.username);
      if (user) {
        user.tokenVersion = Number(user.tokenVersion || 0) + 1;
        saveDb();
        logSecurityEvent('logout', `username=${user.username}`, req);
      }
    }
    res.writeHead(302, { 'Set-Cookie': buildSidCookieHeader('', req, true), Location: '/login' });
    return res.end();
  }

  if (pathname === '/manage') {
    if (!sessionData) {
      res.writeHead(302, { Location: '/login' });
      return res.end();
    }
    let activeUser = sessionData.username;
    let activeCsrf = sessionData.csrf;
    let nextSidToken = sessionData.refreshedToken;
    let msg = '';
    let isError = false;
    let pendingConfirm = null;

    if (req.method === 'POST') {
      const params = new URLSearchParams((await readBody(req)).toString());
      if (!isSameOriginRequest(req) || !safeEqualStr(params.get('csrf') || '', sessionData.csrf)) {
        logSecurityEvent('csrf_blocked', 'path=/manage', req);
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Forbidden: Invalid CSRF token');
      }
      if (params.get('saveNote')) {
        fs.writeFileSync(NOTE_FILE, cleanText(params.get('noteContent') || '', 4000), 'utf8');
        logSecurityEvent('note_updated', `by=${activeUser}`, req);
        msg = 'Sidebar note updated!';
      }
      if (params.get('changeCredentials')) {
        reloadUsersFromDisk();
        const user = (db.users || []).find((u) => u.username === sessionData.username);
        const currentPassword = params.get('currentPassword') || '';
        const newUsername = cleanText(params.get('newUsername') || '', 40);
        const newPassword = params.get('newPassword') || '';
        const confirmPassword = params.get('confirmPassword') || '';
        if (!user || !verifyPassword(currentPassword, user.passwordHash)) {
          logSecurityEvent('credentials_change_failed', 'incorrect current password', req);
          msg = 'Current password is incorrect.';
          isError = true;
        } else if (newUsername.length < 3) {
          msg = 'New Login ID must be at least 3 characters.';
          isError = true;
        } else if (newPassword.length < 10) {
          msg = 'New password must be at least 10 characters.';
          isError = true;
        } else if (newPassword !== confirmPassword) {
          msg = 'New passwords do not match.';
          isError = true;
        } else {
          user.username = newUsername;
          user.passwordHash = hashPassword(newPassword);
          user.tokenVersion = Number(user.tokenVersion || 0) + 1;
          saveDb();
          const refreshed = createSessionToken(user.username, user.tokenVersion);
          nextSidToken = refreshed.token;
          activeUser = user.username;
          activeCsrf = refreshed.csrf;
          logSecurityEvent('credentials_changed', `newUsername=${user.username}`, req);
          msg = 'Login ID & password updated! Other sessions signed out.';
        }
      }
      if (params.get('addExternal')) {
        const title = cleanText(params.get('title') || '', 120);
        const requestedCat = cleanText(params.get('category') || 'Featured', 40);
        const category = DEFAULT_CATEGORIES.includes(requestedCat) ? requestedCat : 'Featured';
        const description = cleanText(params.get('description') || '', 2000);
        const videoUrl = String(params.get('videoUrl') || '').trim();
        if (!title || !isValidExternalVideoUrl(videoUrl)) {
          logSecurityEvent('unsafe_external_url_rejected', `url=${cleanText(videoUrl, 120)}`, req);
          msg = 'External URL must be a valid public HTTPS .mp4/.webm/.ogg video link.';
          isError = true;
        } else {
          const nextId = db.nextVideoId++;
          db.videos.push({
            id: nextId,
            order: nextId,
            title,
            description,
            filename: path.basename(new URL(videoUrl).pathname).replace(/[^a-zA-Z0-9._-]/g, '_') || 'video.mp4',
            url: videoUrl,
            category,
            likes: 0,
            likedBy: [],
            unlikes: 0,
            dislikedBy: [],
            views: 0,
            comments: [],
            uploaded_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
          });
          saveDb();
          logSecurityEvent('external_video_added', `id=${nextId}`, req);
          msg = 'External video added!';
        }
      }
      if (params.get('updateVideo')) {
        const vidId = parseInt(params.get('videoId') || '0', 10);
        const target = db.videos.find((v) => v.id === vidId);
        if (target) {
          target.title = cleanText(params.get('title') || target.title, 120) || target.title;
          const requestedCat = cleanText(params.get('category') || target.category, 40);
          target.category = DEFAULT_CATEGORIES.includes(requestedCat) ? requestedCat : target.category;
          target.description = cleanText(params.get('description') || '', 2000);
          saveDb();
          logSecurityEvent('video_updated', `id=${vidId}`, req);
          msg = 'Video details updated!';
        }
      }
      if (params.get('requestConfirm')) {
        const intent = String(params.get('intent') || '');
        const vidId = parseInt(params.get('videoId') || '0', 10);
        const targetId = String(params.get('targetId') || '');
        const vid = db.videos.find((v) => v.id === vidId);
        let summary = '';
        if (vid && intent === 'deleteVideoId') {
          summary = `Permanently delete Video #${vid.id} ("${vid.title}") and all of its comments & captions?`;
        } else if (vid && intent === 'delComment') {
          const cmt = (vid.comments || []).find((c) => String(c.id) === targetId);
          if (cmt) summary = `Permanently delete comment by "${cmt.author}" on Video #${vid.id}?`;
        } else if (vid && intent === 'delCaption') {
          const cap = (vid.captions || []).find((c) => String(c.id) === targetId);
          if (cap) summary = `Permanently remove caption "${cap.label}" from Video #${vid.id}?`;
        }
        if (summary) {
          pendingConfirm = {
            summary,
            token: createDestructiveConfirmToken(activeUser, activeCsrf, intent, vidId, targetId),
          };
        } else {
          msg = 'Target item no longer exists.';
          isError = true;
        }
      } else if (params.get('executeDestructive')) {
        reloadUsersFromDisk();
        const user = (db.users || []).find((u) => u.username === sessionData.username);
        const confirmData = verifyDestructiveConfirmToken(params.get('confirmToken') || '', activeUser, activeCsrf);
        const confirmPassword = params.get('confirmPassword') || '';
        const confirmAck = params.get('confirmAck') === 'yes';
        if (!confirmData || !confirmAck || !user || !verifyPassword(confirmPassword, user.passwordHash)) {
          logSecurityEvent('destructive_confirm_failed', `by=${activeUser}`, req);
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Forbidden: Fresh password confirmation required before destructive action.');
        }
        consumedConfirmNonces.add(confirmData.nonce);
        const target = db.videos.find((v) => v.id === confirmData.vid);
        if (!target) {
          msg = 'Target item not found.';
          isError = true;
        } else if (confirmData.intent === 'delComment') {
          const cmtId = parseInt(confirmData.tid, 10);
          target.comments = (target.comments || []).filter((c) => c.id !== cmtId);
          saveDb();
          logSecurityEvent('destructive_action_executed', `delComment=${cmtId} videoId=${target.id}`, req);
          msg = 'Comment deleted!';
        } else if (confirmData.intent === 'delCaption') {
          const cap = (target.captions || []).find((c) => c.id === confirmData.tid);
          if (cap && cap.file) {
            const capFilePath = path.join(USER_CAPTIONS_DIR, path.basename(cap.file));
            if (fs.existsSync(capFilePath)) fs.unlinkSync(capFilePath);
          }
          target.captions = (target.captions || []).filter((c) => c.id !== confirmData.tid);
          saveDb();
          logSecurityEvent('destructive_action_executed', `delCaption=${confirmData.tid} videoId=${target.id}`, req);
          msg = 'Caption track removed!';
        } else if (confirmData.intent === 'deleteVideoId') {
          const filePath = path.join(UPLOADS_DIR, path.basename(target.filename));
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
          for (const cap of target.captions || []) {
            if (cap && cap.file) {
              const capFilePath = path.join(USER_CAPTIONS_DIR, path.basename(cap.file));
              if (fs.existsSync(capFilePath)) fs.unlinkSync(capFilePath);
            }
          }
          db.videos = db.videos.filter((v) => v.id !== target.id);
          saveDb();
          logSecurityEvent('destructive_action_executed', `deleteVideoId=${target.id}`, req);
          msg = 'Video deleted successfully!';
        }
      } else if (params.get('deleteVideoId') || params.get('delComment') || params.get('delCaption')) {
        logSecurityEvent('destructive_confirm_failed', 'direct_delete_without_confirm_rejected', req);
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Forbidden: Fresh confirmation required.');
      }
    }
    return sendCompressedResponse(
      req,
      res,
      200,
      {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Set-Cookie': buildSidCookieHeader(nextSidToken, req),
      },
      renderManage(activeUser, msg, activeCsrf, isError, pendingConfirm)
    );
  }

  res.writeHead(404);
  res.end('Not found');
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad request');
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`CornHub by Saurabh Kumar running at http://${HOST}:${PORT}`);
});
