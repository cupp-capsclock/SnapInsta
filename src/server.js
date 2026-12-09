const express = require('express');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');
const { Readable } = require('stream');
const { spawn } = require('child_process');
const dns = require('dns').promises;
const net = require('net');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '10kb' }));
// Struktur: src/server.js (server), views/index.html (halaman), public/ (aset).
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
let INDEX_HTML = null;
try {
  INDEX_HTML = fs.readFileSync(path.join(__dirname, '..', 'views', 'index.html'), 'utf8');
} catch (e) {
  console.error('[SnapInsta] views/index.html tidak ditemukan');
}

// ---------- Google AdSense ----------
// Diaktifkan HANYA jika ADSENSE_CLIENT diisi di environment (Vercel / shell).
// Format: ca-pub-XXXXXXXXXXXXXXXX (Publisher ID asli dari akun AdSense Anda).
// Slot iklan opsional: ADSENSE_SLOT_1 dan ADSENSE_SLOT_2 (ID unit iklan angka).
const ADSENSE_RAW = (process.env.ADSENSE_CLIENT || '').trim();
const ADSENSE_MATCH = /^(?:ca-)?(pub-\d{10,20})$/.exec(ADSENSE_RAW);
const ADSENSE_PUB = ADSENSE_MATCH ? ADSENSE_MATCH[1] : null; // pub-XXXXXXXXXXXXXXXX
const ADSENSE_CLIENT = ADSENSE_PUB ? `ca-${ADSENSE_PUB}` : null; // ca-pub-XXXXXXXXXXXXXXXX
if (ADSENSE_RAW && !ADSENSE_PUB) {
  console.warn('[SnapInsta] ADSENSE_CLIENT tidak valid, AdSense dinonaktifkan.');
}

function adSlotHtml(slotId) {
  if (!ADSENSE_CLIENT || !/^\d{6,20}$/.test(slotId || '')) return '';
  return (
    '<aside class="ad-wrap" aria-label="Iklan">' +
    '<span class="ad-label">Iklan</span>' +
    `<ins class="adsbygoogle ad-slot" style="display:block" data-ad-client="${ADSENSE_CLIENT}" ` +
    `data-ad-slot="${slotId}" data-ad-format="auto" data-full-width-responsive="true"></ins>` +
    '<script>(adsbygoogle = window.adsbygoogle || []).push({});</script>' +
    '</aside>'
  );
}

// Penanda di views/index.html diganti saat start; kosong jika AdSense belum aktif.
function renderIndex(html) {
  if (!html) return html;
  const headTag = ADSENSE_CLIENT
    ? `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}" crossorigin="anonymous"></script>`
    : '';
  return html
    .replace('<!--ADSENSE_HEAD-->', headTag)
    .replace('<!--ADSENSE_SLOT_1-->', adSlotHtml(process.env.ADSENSE_SLOT_1))
    .replace('<!--ADSENSE_SLOT_2-->', adSlotHtml(process.env.ADSENSE_SLOT_2));
}
INDEX_HTML = renderIndex(INDEX_HTML);

const sendIndex = (res, status = 200) =>
  INDEX_HTML ? res.status(status).type('html').send(INDEX_HTML) : res.status(404).send('Halaman tidak ditemukan');

// Hanya aset spesifik yang dipublikasikan (server.js & package.json tetap privat).
app.get('/css/style.css', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'css', 'style.css')));
app.get('/js/app.js', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'js', 'app.js')));
app.get('/', (req, res) => sendIndex(res));

// SEO: sitemap & robots
app.get('/sitemap.xml', (req, res) => {
  res.type('application/xml');
  res.sendFile(path.join(PUBLIC_DIR, 'sitemap.xml'));
});
app.get('/robots.txt', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'robots.txt')));
// ads.txt dibuat dari Publisher ID asli (env). Tanpa ID valid -> 404, tidak ada isi karangan.
app.get('/ads.txt', (req, res) => {
  if (!ADSENSE_PUB) return res.status(404).type('text/plain').send('ads.txt belum dikonfigurasi');
  res.status(200).type('text/plain; charset=utf-8');
  res.set('Cache-Control', 'public, max-age=3600');
  res.send(`google.com, ${ADSENSE_PUB}, DIRECT, f08c47fec0942fa0\n`);
});

// Aset ikon & PWA
app.use('/icons', express.static(path.join(PUBLIC_DIR, 'icons'), { maxAge: '7d' }));
app.get('/favicon.ico', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'favicon.ico')));
app.get('/manifest.webmanifest', (req, res) => {
  res.type('application/manifest+json');
  res.sendFile(path.join(PUBLIC_DIR, 'manifest.webmanifest'));
});
app.get('/sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.type('application/javascript');
  res.sendFile(path.join(PUBLIC_DIR, 'sw.js'));
});

// ===== Konfigurasi (tanpa file .env) =====
// Isi IG_API_BASE dengan URL provider. Jangan tulis API key di sini jika repo publik:
// untuk key, pakai Environment Variables di dashboard Vercel.
const env = process.env;
const IG_API_BASE = env.IG_API_BASE || ''; // contoh: 'https://provider-kamu.com/api/instagram'
const IG_API_URL_PARAM = env.IG_API_URL_PARAM || 'url';
const IG_API_KEY = env.IG_API_KEY || '';
const IG_API_KEY_HEADER = env.IG_API_KEY_HEADER || 'Authorization';
const IG_API_EXTRA_HEADERS = env.IG_API_EXTRA_HEADERS || '';
const ALLOWED_DOWNLOAD_HOSTS = env.ALLOWED_DOWNLOAD_HOSTS || 'cdninstagram.com,fbcdn.net';
const RATE_LIMIT_MAX = env.RATE_LIMIT_MAX || '30';
const UPSTASH_REDIS_REST_URL = env.UPSTASH_REDIS_REST_URL || '';
const UPSTASH_REDIS_REST_TOKEN = env.UPSTASH_REDIS_REST_TOKEN || '';
const DOWNLOAD_MODE = env.DOWNLOAD_MODE || (env.VERCEL ? 'direct' : 'proxy'); // proxy | direct

const allowedHosts = ALLOWED_DOWNLOAD_HOSTS.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const MAX_REQ = Number(RATE_LIMIT_MAX) || 30;
const LIMIT_MSG = { error: 'Terlalu banyak permintaan. Coba lagi sebentar lagi.' };
const memoryLimiter = rateLimit({ windowMs: 60 * 1000, max: MAX_REQ, standardHeaders: true, legacyHeaders: false, message: LIMIT_MSG });

// Rate limit terpusat via Upstash Redis (cocok untuk Vercel serverless). Fallback ke memori jika tidak diset/gagal.
async function upstashLimiter(req, res, next) {
  try {
    const key = `snapinsta:rl:${req.ip || 'unknown'}:${Math.floor(Date.now() / 60000)}`;
    const r = await fetch(`${UPSTASH_REDIS_REST_URL}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${UPSTASH_REDIS_REST_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify([['INCR', key], ['EXPIRE', key, 70]]),
      signal: AbortSignal.timeout(3000),
    });
    const [{ result: count }] = await r.json();
    if (count > MAX_REQ) return res.status(429).json(LIMIT_MSG);
  } catch {
    return memoryLimiter(req, res, next);
  }
  next();
}
app.use('/api/', UPSTASH_REDIS_REST_URL && UPSTASH_REDIS_REST_TOKEN ? upstashLimiter : memoryLimiter);

const IG_URL = /^https?:\/\/(www\.)?instagram\.com\/(p|reel|reels|tv)\/[A-Za-z0-9_-]+/i;

function pick(sources, keys) {
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    for (const k of keys) {
      if (src[k] !== undefined && src[k] !== null && src[k] !== '') return src[k];
    }
  }
  return null;
}

// Menyeragamkan respons provider ke format internal.
// Sesuaikan daftar key di sini jika provider kamu memakai nama field berbeda.
const httpsOnly = (u) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u : null);

function normalize(raw) {
  const sources = [raw, raw && raw.data, raw && raw.result, raw && raw.data && raw.data.data];
  let video = pick(sources, ['video', 'video_url', 'videoUrl', 'videoNoWatermark', 'download_url', 'url']);
  if (Array.isArray(video)) video = video[0] && (video[0].url || video[0]);
  const audio = pick(sources, ['audio', 'audio_url', 'audioUrl', 'music']);
  const cover = pick(sources, ['cover', 'thumbnail', 'thumb', 'thumbnail_url', 'image']);
  const title = pick(sources, ['title', 'caption', 'description']) || 'Instagram';
  const author = pick(sources, ['author', 'username', 'owner', 'user']);
  const duration = pick(sources, ['duration', 'video_duration']);
  return {
    video: httpsOnly(video),
    audio: httpsOnly(audio),
    cover: httpsOnly(cover),
    title: String(title).slice(0, 200),
    author: author && typeof author === 'object' ? author.username || author.name || null : author,
    duration: duration ? Number(duration) || null : null,
  };
}

// Sumber utama (tanpa API key): saveinsta.to, layanan pihak ketiga tidak resmi (porting dari skrip PHP).
// Bisa berubah/terblokir sewaktu-waktu. Alur: ambil token halaman -> userverify -> ajaxSearch -> parse HTML.
const SI_BASE = 'https://saveinsta.to';
const SI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const decodeEntities = (t) => String(t || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const tagAttr = (tag, name) => { const m = tag.match(new RegExp('\\s' + name + '\\s*=\\s*"([^"]*)"', 'i')); return m ? decodeEntities(m[1]) : ''; };


// Sumber utama baru: fastdl.app (dari scrape-igdl.js, tanpa axios/puppeteer). Payload ditandatangani HMAC.
// Bila engine meminta CAPTCHA (422) atau gagal, otomatis lanjut ke saveinsta.to lalu embed.
// Key/anchor hasil reverse engineering: jika sering gagal, kemungkinan sudah dirotasi (override lewat env).
const crypto = require('crypto');
const FD_CONVERT = 'https://api-wh.fastdl.app/api/convert';
const FD_ANCHOR = Number(env.FASTDL_SIG_ANCHOR || 1792669020566);
const FD_KEY = env.FASTDL_SIG_KEY || '9fbd641b43fa2dbe86acf8681c942b9b3de27530309b78e3064d912d1102460e';
const FD_HEADERS = {
  'content-type': 'application/json',
  origin: 'https://fastdl.app',
  referer: 'https://fastdl.app/',
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  accept: 'application/json, text/plain, */*',
  'accept-language': 'en-US,en;q=0.9',
};
function fdSign(payload) {
  const ts = Date.now();
  const hmac = crypto.createHmac('sha256', Buffer.from(FD_KEY, 'hex')).update(JSON.stringify(payload) + String(ts)).digest('hex');
  return { ...payload, ts, _ts: FD_ANCHOR, _tsc: 0, _sv: 2, _s: hmac };
}
async function extractFromFastDl(url) {
  const target = url.replace(/^https?:\/\/(www\.|m\.)?instagram\.com\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+).*$/i, (m, w, kind, code) => `https://www.instagram.com/${kind.toLowerCase() === 'reels' ? 'reel' : kind.toLowerCase()}/${code}/`);
  let json = null;
  for (let a = 1; a <= 2 && !json; a++) {
    if (a > 1) await sleep(800);
    const r = await fetch(FD_CONVERT, { method: 'POST', headers: FD_HEADERS, body: JSON.stringify(fdSign({ target_url: target })), signal: AbortSignal.timeout(30000) });
    if (r.status === 422) throw new Error('CAPTCHA_REQUIRED');
    if (r.status >= 500) continue;
    const j = await r.json().catch(() => null);
    if (j && Array.isArray(j.url) && j.url.length) json = j;
    else if (j && typeof j.code === 'string' && /invalid_request/.test(j.code)) throw new Error('INVALID_REQUEST');
  }
  if (!json) throw new Error('DATA_KOSONG');
  const isImg = (it) => /^(jpe?g|png|webp)$/i.test(String(it.ext || it.type || ''));
  const vids = json.url.filter((it) => it && it.url && !isImg(it));
  vids.sort((x, y) => (Number(y.quality) || 0) - (Number(x.quality) || 0));
  const meta = json.meta || {};
  const video = vids[0] && vids[0].url;
  if (!video) throw new Error('TIDAK_ADA_VIDEO');
  return { video, audio: null, cover: typeof json.thumb === 'string' ? json.thumb : null, title: typeof meta.title === 'string' && meta.title ? meta.title : 'Instagram', author: meta.username || null, duration: null };
}

function parseSaveInsta(html) {
  let first = null;
  for (const li of html.match(/<li[\s\S]*?<\/li>/gi) || []) {
    const img = (li.match(/<img[^>]*>/i) || [''])[0];
    let thumb = tagAttr(img, 'src');
    if (!thumb || thumb.includes('loader.gif')) thumb = tagAttr(img, 'data-src') || thumb;

    let href = null;
    const anchors = li.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
    for (const a of anchors) {
      const open = a.match(/<a\b[^>]*>/i)[0];
      const text = a.replace(/<[^>]+>/g, '').toLowerCase();
      if (/\svideo(\s|=|>)/i.test(open) || text.includes('download video')) { href = tagAttr(open, 'href'); break; }
    }
    if (!href && /icon-dlvideo/i.test(li) && anchors[0]) href = tagAttr(anchors[0].match(/<a\b[^>]*>/i)[0], 'href');
    let audioHref = null;
    for (const a of anchors) {
      const open = a.match(/<a\b[^>]*>/i)[0];
      const text = a.replace(/<[^>]+>/g, '').toLowerCase();
      const h = tagAttr(open, 'href');
      if (h && (/\.mp3(\?|$)/i.test(h) || /download (mp3|audio)/.test(text) || /icon-dlaudio|icon-dlmusic/i.test(a))) { audioHref = h; break; }
    }
    if (href && !first) first = { video: href, audio: audioHref, cover: thumb || null, title: 'Instagram', author: null, duration: null };
  }
  return first;
}

async function extractFromSaveInsta(url) {
  const base = { 'User-Agent': SI_UA, 'Accept-Language': 'en-US,en;q=0.9' };
  const page = await fetch(`${SI_BASE}/en/highlights`, {
    headers: { ...base, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', Referer: 'https://www.google.com/' },
    signal: AbortSignal.timeout(12000),
  });
  if (!page.ok) { console.warn(`[saveinsta] halaman awal HTTP ${page.status}`); return null; }
  const block = (await page.text()).match(/<script[^>]*>var\s+k_url_search="[^"]+"([\s\S]*?)<\/script>/);
  if (!block) { console.warn('[saveinsta] blok token JS tidak ditemukan (format berubah atau diblokir)'); return null; }
  const jsVar = (n) => { const m = block[1].match(new RegExp(n + '\\s*=\\s*"([^"]+)"')); return m ? m[1] : null; };
  const k_exp = jsVar('k_exp'), k_token = jsVar('k_token');
  if (!k_exp || !k_token) { console.warn('[saveinsta] k_exp/k_token kosong'); return null; }

  const ajax = { ...base, Accept: '*/*', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Origin: SI_BASE, 'X-Requested-With': 'XMLHttpRequest' };
  await sleep(700);
  const v = await fetch(`${SI_BASE}/api/userverify`, {
    method: 'POST', headers: { ...ajax, Referer: `${SI_BASE}/en/video` },
    body: new URLSearchParams({ url }), signal: AbortSignal.timeout(12000),
  });
  const vj = await v.json().catch(() => null);
  if (!vj || !vj.token) { console.warn(`[saveinsta] userverify gagal (HTTP ${v.status})`); return null; }

  await sleep(700);
  const r = await fetch(`${SI_BASE}/api/ajaxSearch`, {
    method: 'POST', headers: { ...ajax, Referer: `${SI_BASE}/en/highlights` },
    body: new URLSearchParams({ k_exp, k_token, q: url, t: 'media', lang: 'en', v: 'v2', cftoken: vj.token }),
    signal: AbortSignal.timeout(20000),
  });
  const rj = await r.json().catch(() => null);
  if (!rj || rj.status !== 'ok' || !rj.data) { console.warn(`[saveinsta] ajaxSearch gagal (HTTP ${r.status})`); return null; }
  const parsed = parseSaveInsta(rj.data);
  if (!parsed) console.warn('[saveinsta] tidak ada video di hasil (mungkin post foto/privat)');
  return parsed;
}

// Ekstraksi cadangan (tanpa provider): membaca halaman embed publik Instagram.
// Best-effort: bisa gagal jika Instagram mengubah format atau memblokir IP server.
const SHORTCODE = /instagram\.com\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i;

function findKey(obj, key, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 12) return null;
  if ((typeof obj[key] === 'string' || typeof obj[key] === 'number') && obj[key]) return obj[key];
  for (const v of Object.values(obj)) {
    const found = findKey(v, key, depth + 1);
    if (found) return found;
  }
  return null;
}

const unescapeStr = (m) => { try { return JSON.parse('"' + m + '"'); } catch { return null; } };

async function extractFromEmbed(url) {
  const code = (url.match(SHORTCODE) || [])[1];
  if (!code) return null;
  const r = await fetch(`https://www.instagram.com/p/${code}/embed/captioned/`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) { console.warn(`[embed] HTTP ${r.status} untuk kode ${code} (kemungkinan IP diblokir atau post privat)`); return null; }
  const html = await r.text();

  let ctx = null;
  const cm = html.match(/"contextJSON":"((?:[^"\\]|\\.)*)"/);
  if (cm) {
    try { ctx = JSON.parse(unescapeStr(cm[1])); } catch { ctx = null; }
  }
  const grab = (key) => {
    if (ctx) { const v = findKey(ctx, key); if (v) return v; }
    const m = html.match(new RegExp('"' + key + '":"((?:[^"\\\\]|\\\\.)*)"'));
    return m ? unescapeStr(m[1]) : null;
  };

  const video = grab('video_url');
  if (!video) {
    console.warn(`[embed] video_url tidak ditemukan (html ${html.length} byte, contextJSON: ${cm ? 'ada' : 'tidak ada'}, login-wall: ${/login/i.test(html.slice(0, 5000))})`);
    return null;
  }
  return {
    video,
    audio: null,
    cover: grab('display_url') || grab('thumbnail_src'),
    title: grab('text') || 'Instagram',
    author: grab('username'),
    duration: Number(grab('video_duration')) || null,
  };
}


// ===== MP3 (cadangan): provider/saveinsta umumnya tidak memberi link audio, jadi audio diekstrak dari video =====
// Memakai ffmpeg-static (npm) bila terpasang, atau ffmpeg sistem. Jika tidak ada, tombol MP3 tetap nonaktif.
let FFMPEG_BIN = null;
try { FFMPEG_BIN = require('ffmpeg-static'); } catch { /* opsional */ }
if (!FFMPEG_BIN) FFMPEG_BIN = process.env.FFMPEG_PATH || 'ffmpeg';
let ffmpegOk = null;
function hasFfmpeg() {
  if (ffmpegOk !== null) return ffmpegOk;
  try { ffmpegOk = require('child_process').spawnSync(FFMPEG_BIN, ['-version'], { timeout: 5000 }).status === 0; } catch { ffmpegOk = false; }
  return ffmpegOk;
}

function isPrivateIp(ip) {
  if (net.isIPv6(ip)) return ip === '::1' || /^f[cd]/i.test(ip) || /^fe80/i.test(ip) || /^::ffff:(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(ip);
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
async function isSafePublicHttps(u) {
  try {
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (net.isIP(host)) return !isPrivateIp(host);
    const addrs = await dns.lookup(host, { all: true });
    return addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  } catch { return false; }
}

app.post('/api/instagram', async (req, res) => {
  const url = String((req.body && req.body.url) || '').trim();
  if (!IG_URL.test(url)) {
    return res.status(400).json({ error: 'URL Instagram tidak valid. Gunakan link post atau Reels.' });
  }
  try {
    let data;
    if (IG_API_BASE) {
      const target = new URL(IG_API_BASE);
      target.searchParams.set(IG_API_URL_PARAM, url);
      const headers = { Accept: 'application/json' };
      if (IG_API_KEY) headers[IG_API_KEY_HEADER] = IG_API_KEY;
      if (IG_API_EXTRA_HEADERS) {
        try { Object.assign(headers, JSON.parse(IG_API_EXTRA_HEADERS)); } catch { /* abaikan JSON tidak valid */ }
      }
      const r = await fetch(target, { headers, signal: AbortSignal.timeout(20000) });
      if (!r.ok) return res.status(502).json({ error: 'Provider ekstraksi sedang bermasalah.' });
      data = normalize(await r.json());
    } else {
      let raw = await extractFromFastDl(url).catch((e) => { console.warn('[fastdl] error:', e.message); return null; });
      let viaSaveInsta = !!raw; // host unduhan fastdl/saveinsta bervariasi -> tombol unduh langsung
      if (!raw) {
        raw = await extractFromSaveInsta(url).catch((e) => { console.warn('[saveinsta] error:', e.message); return null; });
        viaSaveInsta = !!raw;
      }
      if (!raw) raw = await extractFromEmbed(url).catch((e) => { console.warn('[embed] error:', e.message); return null; });
      data = raw ? normalize(raw) : { video: null };
      if (viaSaveInsta) data.forceDirect = true; // host unduhan saveinsta bervariasi, tidak lewat proxy
    }
    if (!data.video) {
      return res.status(404).json({ error: 'Video tidak ditemukan. Pastikan postingan bersifat publik.' });
    }
    const link = (u, type) => (!u ? null : DOWNLOAD_MODE === 'proxy' && !data.forceDirect ? `/api/download?type=${type}&url=${encodeURIComponent(u)}` : u);
    let audioLink = link(data.audio, 'audio');
    let audioConverted = false;
    if (!audioLink && hasFfmpeg()) {
      audioLink = `/api/download?type=audio&convert=1&url=${encodeURIComponent(data.video)}`;
      audioConverted = true;
      data.audio = data.video; // penanda: audio tersedia (hasil konversi dari video)
    }
    res.json({ ...data, videoLink: link(data.video, 'video'), audioLink, audioConverted, direct: DOWNLOAD_MODE !== 'proxy' || !!data.forceDirect });
  } catch (err) {
    const timeout = err && err.name === 'TimeoutError';
    res.status(timeout ? 504 : 500).json({ error: timeout ? 'Permintaan timeout.' : 'Gagal memproses permintaan.' });
  }
});

// Proxy download agar tombol unduh langsung menyimpan file (hanya host CDN yang diizinkan).
app.get('/api/download', async (req, res) => {
  let target;
  try {
    target = new URL(String(req.query.url || ''));
  } catch {
    return res.status(400).json({ error: 'URL tidak valid.' });
  }
  if (req.query.type === 'audio' && req.query.convert === '1') {
    if (!hasFfmpeg()) return res.status(501).json({ error: 'Konversi MP3 tidak tersedia di server ini.' });
    if (!(await isSafePublicHttps(target))) return res.status(400).json({ error: 'URL tidak diizinkan.' });
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Disposition', `attachment; filename="snapinsta-${Date.now()}.mp3"`);
    const ff = spawn(FFMPEG_BIN, [
      '-hide_banner', '-loglevel', 'error',
      '-protocol_whitelist', 'https,tls,tcp,crypto',
      '-user_agent', SI_UA,
      '-i', target.href, '-vn', '-map', 'a:0', '-c:a', 'libmp3lame', '-b:a', '192k', '-f', 'mp3', 'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    const killTimer = setTimeout(() => ff.kill('SIGKILL'), 90000);
    let started = false;
    ff.stderr.on('data', (d) => console.warn('[ffmpeg]', String(d).trim().slice(0, 200)));
    ff.stdout.once('data', () => { started = true; });
    ff.on('error', () => { clearTimeout(killTimer); if (!res.headersSent) res.status(500).json({ error: 'Gagal mengonversi audio.' }); else res.end(); });
    ff.on('close', (code) => {
      clearTimeout(killTimer);
      if (code !== 0 && !started && !res.writableEnded) { res.removeHeader('Content-Disposition'); res.status(502).type('json').send(JSON.stringify({ error: 'Video ini tidak memiliki audio atau gagal dikonversi.' })); }
      else res.end();
    });
    res.on('close', () => ff.kill('SIGKILL'));
    ff.stdout.pipe(res, { end: false });
    return;
  }

  const host = target.hostname.toLowerCase();
  const ok = target.protocol === 'https:' && allowedHosts.some((h) => host === h || host.endsWith('.' + h));
  if (!ok) return res.status(400).json({ error: 'Host tidak diizinkan.' });

  const ext = req.query.type === 'audio' ? 'mp3' : 'mp4';
  try {
    const r = await fetch(target, { signal: AbortSignal.timeout(60000) });
    if (!r.ok || !r.body) return res.status(502).json({ error: 'Gagal mengambil file.' });
    res.setHeader('Content-Type', r.headers.get('content-type') || (ext === 'mp3' ? 'audio/mpeg' : 'video/mp4'));
    res.setHeader('Content-Disposition', `attachment; filename="snapinsta-${Date.now()}.${ext}"`);
    Readable.fromWeb(r.body).pipe(res);
  } catch {
    res.status(500).json({ error: 'Gagal mengunduh file.' });
  }
});

app.use((req, res) => sendIndex(res, 404));

module.exports = app;

if (!process.env.VERCEL) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => {
    console.log(`SnapInsta berjalan di http://localhost:${port}`);
    console.log(IG_API_BASE ? `Provider: ${new URL(IG_API_BASE).host}` : 'Mode: bawaan (saveinsta.to, cadangan embed Instagram), tanpa provider');
  });
}
