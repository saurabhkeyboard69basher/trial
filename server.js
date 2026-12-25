const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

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
const SECRET_FILE = path.join(DATA_DIR, '.secret');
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
  if (fs.existsSync(DB_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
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
      if (backfilled) {
        fs.writeFileSync(DB_FILE, JSON.stringify(parsed, null, 2));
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
        fs.writeFileSync(DB_FILE, JSON.stringify(parsed, null, 2));
      }
      return parsed;
    } catch (_) {
      // fall through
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

  const initial = { videos, users: [], nextVideoId: videos.length + 1 };
  fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2));
  return initial;
}

let db = loadDb();
let cachedHmacSecret = null;
const loginAttempts = new Map(); // ip -> { count, lockedUntil }
const globalLoginThrottle = { count: 0, lockedUntil: 0 };
const apiRateLimits = new Map(); // key -> { count, resetAt }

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

function ensureVisitorId(req, res) {
  const cookies = parseCookies(req);
  const verifiedUid = cookies.cornhub_uid ? verifySignedValue(cookies.cornhub_uid) : null;
  if (verifiedUid) {
    return verifiedUid;
  }
  const uid = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
  const signedUid = signValue(uid);
  const secureFlag = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `cornhub_uid=${encodeURIComponent(signedUid)}; HttpOnly; Path=/; Max-Age=31536000; SameSite=Lax${secureFlag}`
  );
  return uid;
}

function createSessionToken(username, tokenVersion = 0) {
  const payload = {
    u: username,
    v: Number(tokenVersion || 0),
    exp: Date.now() + 24 * 60 * 60 * 1000,
    csrf: crypto.randomBytes(24).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return { token: signValue(payloadB64), csrf: payload.csrf };
}

function getSessionData(req) {
  const cookies = parseCookies(req);
  if (!cookies.sid) return null;
  const payloadB64 = verifySignedValue(cookies.sid);
  if (!payloadB64) return null;
  try {
    const data = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!data || typeof data.u !== 'string' || typeof data.csrf !== 'string' || Date.now() > Number(data.exp || 0)) {
      return null;
    }
    reloadUsersFromDisk();
    const user = (db.users || []).find((u) => u.username === data.u);
    if (!user || Number(user.tokenVersion || 0) !== Number(data.v || 0)) {
      return null;
    }
    return { username: user.username, csrf: data.csrf };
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
            ? `<span style="color:#94a3b8;">Admin: ${escapeHtml(loggedInUser)}</span><a class="auth-highlight" href="/manage">Manage Videos</a><a href="/logout">Logout</a>`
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

function renderVideoCard(v, uid, showWatchLink = true) {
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
          <span>${v.views || 0} views</span>
          <span>&bull;</span>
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
            ? filtered.map((v) => renderVideoCard(v, uid, true)).join('')
            : '<p style="color:#94a3b8;">No matching videos found.</p>'
        }
      </div>
    </section>
    ${renderSidebar(loggedInUser)}
  </div>
</main>
${renderFooter()}
<script src="/script.js"></script>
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
  <link rel="stylesheet" href="/style.css">
</head>
<body>
${renderHeader('videos', '', '', categories, loggedInUser)}
<main>
  <div class="page-shell">
    <div class="watch-container" style="margin:0; padding:0; max-width:none;">
      <p style="margin-bottom:12px;"><a href="/" style="color:#ff9000; font-weight:bold;">&larr; Back to All Videos</a></p>
      ${renderVideoCard(v, uid, false)}
    </div>
    ${renderSidebar(loggedInUser)}
  </div>
</main>
${renderFooter()}
<script src="/script.js"></script>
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
  <link rel="stylesheet" href="/style.css">
</head>
<body>
${renderHeader('license', '', '', categories, loggedInUser)}
<main>
  <div class="license-box">
    <span class="license-badge">MIT LICENSE</span>
    <h2 style="color:#fff; margin-bottom:6px;">CornHub &mdash; Official License</h2>
    <p style="color:#94a3b8;">Owner &amp; Author: <strong style="color:#fff;">Saurabh Kumar</strong></p>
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

function renderManage(loggedInUser, message = '', csrfToken = '', isError = false) {
  const categories = getAllCategories();
  const noteText = readNote();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Manage Videos - CornHub</title>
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
    table video { max-width: 140px; background: #000; }
    @media (max-width: 768px) { .manage-grid { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
${renderHeader('manage', '', '', categories, loggedInUser)}
<main class="manage-main">
  ${message ? `<p class="message${isError ? ' error' : ''}">${escapeHtml(message)}</p>` : ''}
  <div class="manage-grid">
    <div class="panel">
      <h2>Upload New Video</h2>
      <form id="uploadForm">
        <input type="text" id="videoTitle" placeholder="Video Title" required>
        <select id="videoCategory" required>
          ${categories.map((cat) => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`).join('')}
        </select>
        <textarea id="videoDescription" rows="2" placeholder="Video Description (optional)"></textarea>
        <input type="file" id="videoFile" accept="video/*" required>
        <button type="submit">Upload Video</button>
        <p id="uploadStatus" style="margin-top:10px; color:#ff9000; font-weight:bold;"></p>
      </form>
      <hr style="border:0; border-top:1px solid #2c2c2c; margin:16px 0;">
      <h3 style="color:#ff9000; font-size:14px; margin-bottom:8px;">Or Add Video via Cloudflare R2 / Release URL</h3>
      <form method="post" action="/manage">
        <input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}">
        <input type="text" name="title" placeholder="Video Title" required>
        <select name="category" required>
          ${categories.map((cat) => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`).join('')}
        </select>
        <textarea name="description" rows="2" placeholder="Video Description (optional)"></textarea>
        <input type="url" name="videoUrl" placeholder="https://pub-xxxx.r2.dev/my_video.mp4" required>
        <button type="submit" name="addExternal" value="1">Add External Video</button>
      </form>
    </div>
    <div class="panel" id="note-editor">
      <h2>Edit Sidebar Note</h2>
      <form method="post" action="/manage">
        <input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}">
        <textarea name="noteContent" rows="6" placeholder="Write your public sidebar note...">${escapeHtml(noteText)}</textarea>
        <button type="submit" name="saveNote" value="1">Save Note</button>
      </form>
      <hr style="border:0; border-top:1px solid #2c2c2c; margin:16px 0;">
      <h2 style="font-size:16px; margin-bottom:8px;">Change Maalik Login ID &amp; Password</h2>
      <form method="post" action="/manage">
        <input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}">
        <input type="password" name="currentPassword" placeholder="Current Password" required autocomplete="current-password">
        <input type="text" name="newUsername" value="${escapeHtml(loggedInUser)}" placeholder="New Login ID (min 3 chars)" required minlength="3" autocomplete="username">
        <input type="password" name="newPassword" placeholder="New Password (min 10 chars)" required minlength="10" autocomplete="new-password">
        <input type="password" name="confirmPassword" placeholder="Confirm New Password" required minlength="10" autocomplete="new-password">
        <button type="submit" name="changeCredentials" value="1">Update Login</button>
      </form>
    </div>
  </div>

  <table>
    <tr>
      <th>ID</th><th>Video</th><th>Details (Title / Category / Description)</th><th>Likes</th><th>Comments</th><th>Action</th>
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
              <input type="text" name="title" value="${escapeHtml(row.title)}" style="margin:0; padding:6px; background:#252525; color:#fff; border:1px solid #363636;" required>
              <select name="category" style="margin:0; padding:6px; background:#252525; color:#fff; border:1px solid #363636;">
                ${categories.map((cat) => `<option value="${escapeHtml(cat)}" ${row.category === cat ? 'selected' : ''}>${escapeHtml(cat)}</option>`).join('')}
              </select>
              <textarea name="description" rows="2" placeholder="Description..." style="margin:0; padding:6px; background:#252525; color:#fff; border:1px solid #363636;">${escapeHtml(row.description || '')}</textarea>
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
                          `<span style="display:inline-flex; align-items:center; gap:6px; background:#252525; border:1px solid #363636; padding:2px 6px; margin:2px 4px 2px 0; font-size:11px;">${escapeHtml(cap.label)} <form method="post" action="/manage" style="display:inline; margin:0;"><input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}"><input type="hidden" name="videoId" value="${row.id}"><input type="hidden" name="delCaption" value="${escapeHtml(cap.id)}"><button type="submit" style="background:none; border:none; padding:0; color:#f87171; font-weight:bold; cursor:pointer;" title="Remove caption">&times;</button></form></span>`
                      )
                      .join('')
              }
              <form class="caption-upload-form" data-video-id="${row.id}" style="display:flex; gap:4px; margin-top:6px; flex-wrap:wrap;">
                <input type="text" name="label" placeholder="Label (e.g. Hindi)" style="flex:1; min-width:90px; margin:0; padding:5px; font-size:11px;" required>
                <input type="file" name="captionFile" accept=".vtt,.srt,text/vtt" style="flex:1; min-width:120px; margin:0; padding:4px; font-size:11px;" required>
                <button type="submit" style="padding:5px 8px; font-size:11px; background:#252525; color:#ff9000; border:1px solid #ff9000;">Add .srt/.vtt</button>
              </form>
            </div>
          </td>
          <td>${(row.likedBy || []).length}</td>
          <td style="text-align:left; max-width:260px;">
            <div style="font-weight:bold; margin-bottom:4px;">${(row.comments || []).length} total</div>
            ${(row.comments || [])
              .map(
                (c) =>
                  `<div style="font-size:11px; background:#252525; padding:4px 6px; margin-bottom:4px; border:1px solid #363636; display:flex; justify-content:space-between; gap:6px;"><span><strong>${escapeHtml(c.author)}:</strong> ${escapeHtml(c.text)}</span><form method="post" action="/manage" style="display:inline; margin:0;"><input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}"><input type="hidden" name="videoId" value="${row.id}"><input type="hidden" name="delComment" value="${c.id}"><button type="submit" style="background:none; border:none; padding:0; color:#f87171; font-weight:bold; cursor:pointer;" title="Delete comment">&times;</button></form></div>`
              )
              .join('')}
          </td>
          <td>
            <form method="post" action="/manage" onsubmit="return confirm('Delete this video?')">
              <input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}">
              <input type="hidden" name="deleteVideoId" value="${row.id}">
              <button type="submit" class="delete-btn" style="border:none; cursor:pointer;">Delete</button>
            </form>
          </td>
        </tr>`
      )
      .join('')}
  </table>
</main>
${renderFooter()}
<script>
  const CSRF_TOKEN = ${JSON.stringify(csrfToken)};
  document.getElementById('uploadForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = document.getElementById('videoTitle').value.trim();
    const category = document.getElementById('videoCategory').value.trim();
    const description = document.getElementById('videoDescription').value.trim();
    const file = document.getElementById('videoFile').files[0];
    const status = document.getElementById('uploadStatus');
    if (!file) return;
    status.textContent = 'Uploading (streaming directly to disk)... please wait.';
    const res = await fetch('/api/upload?title=' + encodeURIComponent(title) + '&category=' + encodeURIComponent(category) + '&description=' + encodeURIComponent(description) + '&filename=' + encodeURIComponent(file.name), {
      method: 'POST',
      headers: { 'X-CSRF-Token': CSRF_TOKEN },
      body: file
    });
    const data = await res.json();
    if (data.success) {
      status.textContent = 'Uploaded! Reloading...';
      location.reload();
    } else {
      status.textContent = data.error || 'Upload failed.';
    }
  });
  document.querySelectorAll('.caption-upload-form').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const videoId = form.dataset.videoId;
      const label = form.querySelector('input[name="label"]').value.trim();
      const file = form.querySelector('input[name="captionFile"]').files[0];
      if (!file || !label) return;
      const res = await fetch('/api/caption-upload?videoId=' + encodeURIComponent(videoId) + '&label=' + encodeURIComponent(label) + '&filename=' + encodeURIComponent(file.name), {
        method: 'POST',
        headers: { 'X-CSRF-Token': CSRF_TOKEN },
        body: file
      });
      const data = await res.json();
      if (data.success) location.reload();
      else alert(data.error || 'Caption upload failed');
    });
  });
</script>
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
    const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
    const start = parseInt(startStr, 10);
    const end = endStr ? parseInt(endStr, 10) : Math.min(start + 4 * 1024 * 1024 - 1, stat.size - 1);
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
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;
  const query = Object.fromEntries(parsedUrl.searchParams.entries());
  const sessionData = getSessionData(req);
  const loggedInUser = sessionData ? sessionData.username : null;

  if (pathname === '/' || pathname === '/index.html') {
    const uid = ensureVisitorId(req, res);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(renderIndex(query.search || '', query.category || '', uid, loggedInUser));
  }

  if (pathname === '/watch') {
    const uid = ensureVisitorId(req, res);
    const id = parseInt(query.id || '0', 10);
    const video = db.videos.find((v) => v.id === id);
    if (!video) {
      res.writeHead(404);
      return res.end('Video not found');
    }
    video.views = (video.views || 0) + 1;
    saveDb();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(renderWatch(video, uid, loggedInUser));
  }

  if (pathname === '/license') {
    ensureVisitorId(req, res);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(renderLicensePage(loggedInUser));
  }

  if (pathname === '/access-denied') {
    res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(renderAccessDenied());
  }

  if (pathname === '/assets/denied.jpg') {
    const imgPath = path.join(ASSETS_DIR, 'denied.jpg');
    if (!fs.existsSync(imgPath)) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': 'image/jpeg' });
    return fs.createReadStream(imgPath).pipe(res);
  }

  if (pathname === '/style.css' || pathname === '/script.js') {
    const target = path.join(ROOT_DIR, pathname.slice(1));
    const type = pathname.endsWith('.css') ? 'text/css' : 'application/javascript';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    return fs.createReadStream(target).pipe(res);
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
    res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store' });
    return fs.createReadStream(capPath).pipe(res);
  }

  if (pathname.startsWith('/uploads/')) {
    const rel = decodeURIComponent(pathname.replace('/uploads/', ''));
    const safePath = path.join(UPLOADS_DIR, path.basename(rel));
    return serveStaticVideo(req, res, safePath);
  }

  if (pathname === '/api/like' && req.method === 'POST') {
    if (!checkRateLimit('react:' + getClientIp(req), 60, 60 * 1000)) {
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
    if (!checkRateLimit('react:' + getClientIp(req), 60, 60 * 1000)) {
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
    if (!checkRateLimit('comment:' + getClientIp(req), 10, 60 * 1000)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Too many comments. Please wait a minute.' }));
    }
    ensureVisitorId(req, res);
    const data = await readJsonBody(req);
    const vid = db.videos.find((v) => v.id === Number(data.videoId));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (vid && typeof data.text === 'string' && data.text.trim()) {
      const comment = {
        id: Date.now(),
        author: String(data.author || '').trim().slice(0, 60) || 'Anonymous',
        text: data.text.trim().slice(0, 1000),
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
    if (!safeEqualStr(String(req.headers['x-csrf-token'] || ''), sessionData.csrf)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Invalid CSRF token' }));
    }
    const videoId = parseInt(query.videoId || '0', 10);
    const label = (query.label || 'Captions').trim().slice(0, 40);
    const target = db.videos.find((v) => v.id === videoId);
    if (!target) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Video not found' }));
    }
    const rawText = (await readBody(req, 5 * 1024 * 1024)).toString('utf8');
    const vttText = srtToVtt(rawText);
    const safeSlug = label.toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'track';
    const capId = `${safeSlug}_${Date.now()}`;
    const outFile = `video_${videoId}_${capId}.vtt`;
    fs.writeFileSync(path.join(USER_CAPTIONS_DIR, outFile), vttText, 'utf8');
    target.captions = target.captions || [];
    target.captions.push({ id: capId, label, lang: safeSlug.slice(0, 8), file: outFile });
    saveDb();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: true }));
  }

  if (pathname === '/api/upload' && req.method === 'POST') {
    if (!sessionData) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Unauthorized' }));
    }
    if (!safeEqualStr(String(req.headers['x-csrf-token'] || ''), sessionData.csrf)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Invalid CSRF token' }));
    }
    const title = query.title || 'Untitled Video';
    const category = query.category || 'Featured';
    const description = (query.description || '').trim();
    const rawName = path.basename(query.filename || 'video.mp4').replace(/[^a-zA-Z0-9._-]/g, '_');
    const filename = `${Date.now()}_${rawName}`;
    const destPath = path.join(UPLOADS_DIR, filename);
    const writeStream = fs.createWriteStream(destPath);

    req.pipe(writeStream);
    writeStream.on('finish', () => {
      db.videos.push({
        id: db.nextVideoId++,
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
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true }));
    });
    writeStream.on('error', () => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Write failed' }));
    });
    return;
  }

  if (pathname === '/login') {
    reloadUsersFromDisk();
    if (req.method === 'POST') {
      const ip = getClientIp(req);
      const record = loginAttempts.get(ip) || { count: 0, lockedUntil: 0 };
      if (Date.now() < record.lockedUntil || Date.now() < globalLoginThrottle.lockedUntil) {
        res.writeHead(302, { Location: '/access-denied' });
        return res.end();
      }

      const params = new URLSearchParams((await readBody(req)).toString());
      const username = (params.get('username') || '').trim();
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
        res.writeHead(302, { Location: '/access-denied' });
        return res.end();
      }

      loginAttempts.delete(ip);
      globalLoginThrottle.count = 0;
      const { token } = createSessionToken(user.username, user.tokenVersion || 0);
      const secureFlag = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.writeHead(302, {
        'Set-Cookie': `sid=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400${secureFlag}`,
        Location: '/manage',
      });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(renderLogin());
  }

  if (pathname === '/register') {
    reloadUsersFromDisk();
    if (db.users.length > 0) {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(renderRegister('Registration is permanently closed. An owner account already exists.', true));
    }
    if (!isLocalRequest(req)) {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(renderRegister('Initial owner setup is only allowed from localhost.', true));
    }
    if (req.method === 'POST') {
      const params = new URLSearchParams((await readBody(req)).toString());
      const username = (params.get('username') || '').trim();
      const password = params.get('password') || '';
      const confirm = params.get('confirm') || '';
      if (username.length < 3) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(renderRegister('Login ID must be at least 3 characters.'));
      }
      if (password.length < 10) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(renderRegister('Password must be at least 10 characters long.'));
      }
      if (password !== confirm) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(renderRegister('Passwords do not match!'));
      }
      db.users = [{ username, passwordHash: hashPassword(password), role: 'owner', tokenVersion: 0 }];
      saveDb();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(
        renderRegister("Owner account locked &amp; created! Public signup is now closed. <a href='/login' style='color:#ff9000;'>Login here</a>", true)
      );
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(renderRegister());
  }

  if (pathname === '/logout') {
    if (sessionData) {
      const user = (db.users || []).find((u) => u.username === sessionData.username);
      if (user) {
        user.tokenVersion = Number(user.tokenVersion || 0) + 1;
        saveDb();
      }
    }
    const secureFlag = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.writeHead(302, { 'Set-Cookie': `sid=; HttpOnly; SameSite=Strict; Max-Age=0; Path=/${secureFlag}`, Location: '/login' });
    return res.end();
  }

  if (pathname === '/manage') {
    if (!sessionData) {
      res.writeHead(302, { Location: '/login' });
      return res.end();
    }
    let activeUser = sessionData.username;
    let activeCsrf = sessionData.csrf;
    let newSetCookie = null;
    let msg = '';
    let isError = false;
    if (req.method === 'POST') {
      const params = new URLSearchParams((await readBody(req)).toString());
      if (!safeEqualStr(params.get('csrf') || '', sessionData.csrf)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Forbidden: Invalid CSRF token');
      }
      if (params.get('saveNote')) {
        fs.writeFileSync(NOTE_FILE, params.get('noteContent') || '', 'utf8');
        msg = 'Sidebar note updated!';
      }
      if (params.get('changeCredentials')) {
        reloadUsersFromDisk();
        const user = (db.users || []).find((u) => u.username === sessionData.username);
        const currentPassword = params.get('currentPassword') || '';
        const newUsername = (params.get('newUsername') || '').trim();
        const newPassword = params.get('newPassword') || '';
        const confirmPassword = params.get('confirmPassword') || '';
        if (!user || !verifyPassword(currentPassword, user.passwordHash)) {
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
          const secureFlag = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
          newSetCookie = `sid=${encodeURIComponent(refreshed.token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400${secureFlag}`;
          activeUser = user.username;
          activeCsrf = refreshed.csrf;
          msg = 'Login ID & password updated! Other sessions signed out.';
        }
      }
      if (params.get('addExternal')) {
        const title = (params.get('title') || '').trim();
        const category = (params.get('category') || 'Featured').trim();
        const description = (params.get('description') || '').trim();
        const videoUrl = (params.get('videoUrl') || '').trim();
        if (title && /^https?:\/\/.+/i.test(videoUrl)) {
          db.videos.push({
            id: db.nextVideoId++,
            title,
            description,
            filename: path.basename(videoUrl.split('?')[0]) || 'video.mp4',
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
          msg = 'External video added!';
        }
      }
      if (params.get('updateVideo')) {
        const vidId = parseInt(params.get('videoId') || '0', 10);
        const target = db.videos.find((v) => v.id === vidId);
        if (target) {
          target.title = (params.get('title') || target.title).trim();
          target.category = (params.get('category') || target.category).trim();
          target.description = (params.get('description') || '').trim();
          saveDb();
          msg = 'Video details updated!';
        }
      }
      if (params.get('delComment') && params.get('videoId')) {
        const vidId = parseInt(params.get('videoId'), 10);
        const cmtId = parseInt(params.get('delComment'), 10);
        const target = db.videos.find((v) => v.id === vidId);
        if (target) {
          target.comments = (target.comments || []).filter((c) => c.id !== cmtId);
          saveDb();
          msg = 'Comment deleted!';
        }
      }
      if (params.get('delCaption') && params.get('videoId')) {
        const vidId = parseInt(params.get('videoId'), 10);
        const delCapId = params.get('delCaption');
        const target = db.videos.find((v) => v.id === vidId);
        if (target) {
          const cap = (target.captions || []).find((c) => c.id === delCapId);
          if (cap && cap.file) {
            const capFilePath = path.join(USER_CAPTIONS_DIR, path.basename(cap.file));
            if (fs.existsSync(capFilePath)) fs.unlinkSync(capFilePath);
          }
          target.captions = (target.captions || []).filter((c) => c.id !== delCapId);
          saveDb();
          msg = 'Caption track removed!';
        }
      }
      if (params.get('deleteVideoId')) {
        const delId = parseInt(params.get('deleteVideoId'), 10);
        const target = db.videos.find((v) => v.id === delId);
        if (target) {
          const filePath = path.join(UPLOADS_DIR, path.basename(target.filename));
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
          for (const cap of target.captions || []) {
            if (cap && cap.file) {
              const capFilePath = path.join(USER_CAPTIONS_DIR, path.basename(cap.file));
              if (fs.existsSync(capFilePath)) fs.unlinkSync(capFilePath);
            }
          }
          db.videos = db.videos.filter((v) => v.id !== delId);
          saveDb();
          msg = 'Video deleted successfully!';
        }
      }
    }
    const manageHeaders = { 'Content-Type': 'text/html; charset=utf-8' };
    if (newSetCookie) manageHeaders['Set-Cookie'] = newSetCookie;
    res.writeHead(200, manageHeaders);
    return res.end(renderManage(activeUser, msg, activeCsrf, isError));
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
