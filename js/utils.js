// Helper umum + lapisan keamanan input/output (escape, validasi URL, validasi upload, sanitasi state).
import { COLORS } from './config.js';

export const $ = (id) => document.getElementById(id);

/** Escape HTML untuk teks DAN nilai atribut. */
export const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/`/g, '&#96;');

/** Serialisasi argumen aksi ke atribut data-args (aman untuk atribut HTML). */
export const A = (...args) => esc(JSON.stringify(args));

export const initialsOf = (name) => (name || 'P').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || 'P';
export const getCol = (id) => COLORS.find((c) => c.id === id) || COLORS[0];
export const fmtSize = (b) => b < 1048576 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1048576).toFixed(1) + ' MB';

export const svgCard = (title, c1, c2) => 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs><rect width="600" height="600" fill="url(#g)"/><text x="300" y="310" fill="#fff" font-family="Inter,sans-serif" font-size="38" font-weight="800" text-anchor="middle">${esc(title)}</text></svg>`
);

// ---------- Validasi URL ----------
const MEDIA_HOST = /^https:\/\/(firebasestorage\.googleapis\.com|[\w-]+\.googleusercontent\.com)\//i;
const MEDIA_DATA = /^data:(image\/(png|jpe?g|gif|webp|svg\+xml)|audio\/[\w.+-]+|video\/[\w.+-]+|application\/pdf)[;,]/i;

/** URL media yang boleh dipakai di src= (hanya Firebase Storage, foto Google, data: media, blob:). Selain itu -> ''. */
export const safeMedia = (u) => (typeof u === 'string' && (MEDIA_HOST.test(u) || MEDIA_DATA.test(u) || /^blob:/i.test(u))) ? u : '';

/** URL tautan yang boleh dipakai di href= (hanya https). */
export const safeLink = (u) => {
  if (typeof u !== 'string') return '';
  try { return new URL(u).protocol === 'https:' ? u : ''; } catch (_) { return ''; }
};

export function ytEmbed(u) {
  const m = String(u || '').match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
  return m ? 'https://www.youtube-nocookie.com/embed/' + m[1] : '';
}

// ---------- Validasi upload ----------
const IMG_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif'];
const DOC_EXT = ['pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'txt', 'zip', ...IMG_EXT];
const IMG_MIME = /^image\/(png|jpe?g|gif|webp|heic|heif)$/i;
const BLOCKED_EXT = ['svg', 'html', 'htm', 'xhtml', 'js', 'mjs', 'exe', 'bat', 'cmd', 'sh', 'msi', 'jar', 'apk', 'php'];
const extOf = (n) => (String(n || '').split('.').pop() || '').toLowerCase();

/**
 * Validasi file sebelum diunggah. kind: 'image' | 'video' | 'doc' | 'chat'.
 * Untuk 'chat' mengembalikan 'image' | 'video' | 'pdf'. Melempar Error bila tidak diizinkan.
 */
export function assertUpload(file, kind) {
  const ext = extOf(file && file.name), mime = String((file && file.type) || '').toLowerCase();
  const no = (m) => { throw new Error(m || 'File type not allowed'); };
  if (!file) no('No file selected');
  if (BLOCKED_EXT.includes(ext) || mime === 'image/svg+xml' || mime === 'text/html') no();
  const isImg = IMG_MIME.test(mime) || (!mime && IMG_EXT.includes(ext));
  const isVid = mime.startsWith('video/');
  const isPdf = mime === 'application/pdf' || (!mime && ext === 'pdf');
  if (kind === 'image') { if (!isImg) no('Only PNG, JPG, GIF or WEBP images are allowed'); return 'image'; }
  if (kind === 'video') { if (!isVid) no('Only video files are allowed'); return 'video'; }
  if (kind === 'doc') { if (!DOC_EXT.includes(ext)) no('Allowed: PDF, Office, TXT, ZIP, images'); return 'doc'; }
  if (kind === 'chat') {
    if (isImg) return 'image';
    if (isVid) return 'video';
    if (isPdf) return 'pdf';
    no('Only images, videos and PDF can be sent');
  }
  no();
}

/** Content-Type aman untuk Storage (mencegah HTML/SVG tersimpan sebagai tipe aktif). */
export function safeContentType(t) {
  t = String(t || '').toLowerCase();
  if (IMG_MIME.test(t) || /^(video|audio)\/[\w.+-]+$/.test(t)) return t;
  if (/^(application\/(pdf|zip|msword|vnd\.[\w.+-]+)|text\/plain)$/.test(t)) return t;
  return 'application/octet-stream';
}

// ---------- Blob / gambar ----------
export function dataUrlToBlob(dataUrl) {
  const i = dataUrl.indexOf(',');
  const meta = dataUrl.slice(0, i), body = dataUrl.slice(i + 1);
  const mime = (meta.match(/^data:([^;,]+)/) || [])[1] || 'application/octet-stream';
  if (!/;base64/.test(meta)) return new Blob([decodeURIComponent(body)], { type: mime });
  const bin = atob(body), arr = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) arr[k] = bin.charCodeAt(k);
  return new Blob([arr], { type: mime });
}
export const blobToDataUrl = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });

/** Kompres gambar ke JPEG. Gagal membaca gambar => reject (tidak pernah meneruskan data mentah). */
export function compressImageFile(file, maxDim = 900, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image'));
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let w = img.width, h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) { h = Math.round(h * maxDim / w); w = maxDim; }
          else { w = Math.round(w * maxDim / h); h = maxDim; }
        }
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => reject(new Error('Unsupported or corrupt image'));
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}

// ---------- Sanitasi state (dari localStorage / Firestore) ----------
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function clean(v, depth = 0) {
  if (depth > 12) return undefined;
  if (Array.isArray(v)) return v.map((x) => clean(x, depth + 1)).filter((x) => x !== undefined);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) { if (BAD_KEYS.has(k)) continue; const c = clean(v[k], depth + 1); if (c !== undefined) o[k] = c; }
    return o;
  }
  if (typeof v === 'function' || typeof v === 'symbol' || typeof v === 'undefined') return undefined;
  return v;
}
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const LISTS = ['folders', 'files', 'notes', 'photos', 'videos', 'events', 'trash', 'groups'];

/** Gabungkan data tidak tepercaya ke state dasar dengan tipe yang dipaksa; buang kunci berbahaya. */
export function sanitizeWorkspace(raw, base) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const c = clean(raw);
  const p = c.profile && typeof c.profile === 'object' ? c.profile : {};
  base.profile = {
    name: str(p.name, 80) || base.profile.name, email: str(p.email, 320) || base.profile.email,
    nim: str(p.nim, 80), note: str(p.note, 60), bio: str(p.bio, 160),
    avatar: str(p.avatar, 2_000_000) || base.profile.avatar, cover: str(p.cover, 2_000_000),
    theme: p.theme === 'dark' ? 'dark' : (p.theme === 'light' ? 'light' : base.profile.theme)
  };
  base.members = {};
  if (c.members && typeof c.members === 'object' && !Array.isArray(c.members)) {
    for (const k of Object.keys(c.members)) if (c.members[k] && typeof c.members[k] === 'object') base.members[k] = c.members[k];
  }
  for (const k of LISTS) base[k] = Array.isArray(c[k]) ? c[k].filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : [];
  base.groups = base.groups.map((g) => ({ ...g, messages: Array.isArray(g.messages) ? g.messages.filter((m) => m && typeof m === 'object') : [] }));
  return base;
}
