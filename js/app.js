// Powder - logika aplikasi utama (ES module). Lihat README.md untuk struktur proyek.
import {
  initializeApp, getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
  onAuthStateChanged, setPersistence, browserLocalPersistence, signOut,
  getFirestore, doc, setDoc, onSnapshot,
  getStorage, sRef, uploadBytesResumable, getDownloadURL, deleteObject
} from '../vendor/firebase-sdk.js';
import { FIREBASE_CONFIG, APP_ID, TRASH_TTL, LIMITS, COLORS, ID_HOLIDAYS } from './config.js';
import {
  $, esc, A, initialsOf, getCol, svgCard, fmtSize, dataUrlToBlob, blobToDataUrl, compressImageFile,
  safeMedia, safeLink, ytEmbed, assertUpload, safeContentType, sanitizeWorkspace
} from './utils.js';
import { initEvents } from './events.js';

// Akun baru mulai KOSONG: hanya nama & foto dari Google yang ikut.
const googlePhoto = (u) => (u && u.photoURL) ? u.photoURL.replace(/=s\d+-c$/, '=s256-c') : '';
const googleName = (u) => (u && (u.displayName || (u.email ? u.email.split('@')[0] : ''))) || '';

function seedState(user) {
  return {
    profile: {
      name: googleName(user),
      email: (user && user.email) || '',
      nim: '',
      note: '',
      bio: '',
      avatar: googlePhoto(user),
      cover: '',
      theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light'
    },
    members: {},
    folders: [],
    files: [],
    notes: [],
    photos: [],
    videos: [],
    events: [],
    trash: [],
    groups: []
  };
}

function fillFromGoogle(user) {
  if (!user) return;
  if (!state.profile.name) state.profile.name = googleName(user);
  if (!state.profile.avatar) state.profile.avatar = googlePhoto(user);
  state.profile.email = user.email || state.profile.email || '';
}

// ---------- App State ----------
let state = seedState(null);
let currentUser = null;
let activeTab = 'home', activeFolderId = null, searchQ = '', activeMonth = 'All';
let calYear = 2026, calMonth = 11, selectedDate = '2026-12-18';
let activeGroupId = null, modalMode = '', editingId = null, pendingConfirm = null;
let pendingGroupAvatar = '', pendingPhotoFile = null, pendingFile = null, pendingVideoFile = null, draggedFileId = null;
let toastTimer = null, undoFn = null;
let mediaRecorder = null, recChunks = [], recTimer = null, recSecs = 0;
let unsubFirestore = null, saveTimer = null, isApplyingRemote = false;
let lastWriteStamp = 0, migrating = false;
let splashFinished = false, authResolved = false, isSigningIn = false;
const vnAudioMap = new Map();
const bc = ('BroadcastChannel' in window) ? new BroadcastChannel('powder_collab_sync') : null;

// ---------- Initialize Firebase Safely ----------
let app = null, auth = null, db = null, storage = null, provider = null;
const appId = APP_ID;

try {
  const firebaseConfig = FIREBASE_CONFIG;
  if (firebaseConfig && firebaseConfig.apiKey) {
    app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    try { storage = getStorage(app); } catch (e) { console.warn('Storage init failed:', e); }
    provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    setPersistence(auth, browserLocalPersistence).catch(() => {});
    getRedirectResult(auth).catch(() => {});
  }
} catch (err) {
  console.warn('Firebase init skipped or failed:', err);
}

// ---------- Splash Animation Controller ----------
function runSplashAnimation() {
  const lockup = $('splash-lockup');
  const splash = $('splash-screen');
  setTimeout(() => {
    lockup.classList.add('reveal-word');
  }, 820);
  setTimeout(() => {
    splashFinished = true;
    if (authResolved) finishSplashReveal();
    else {
      // Safety fallback if auth takes too long
      setTimeout(finishSplashReveal, 600);
    }
  }, 1750);
}

function finishSplashReveal() {
  const splash = $('splash-screen');
  if (!splash || splash.classList.contains('splash-done')) return;
  splash.classList.add('splash-done');
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', document.documentElement.classList.contains('dark') ? '#080B12' : '#EEF3FC');
  // Reveal Login Hero elements smoothly
  if (!currentUser) {
    document.querySelectorAll('.hero-reveal').forEach((el) => el.classList.add('in'));
  }
}

// ---------- Storage & Cross-Device Cloud Sync ----------
function cacheKeyFor(uid) { return uid ? `powder_cache_${uid}` : 'powder_cache_guest'; }

function loadLocalCache(uid) {
  try {
    const raw = localStorage.getItem(cacheKeyFor(uid));
    if (raw) {
      const parsed = JSON.parse(raw);
      state = sanitizeWorkspace(parsed, seedState(currentUser));
    }
  } catch (_) {}
}


const dirtyKey = (uid) => `powder_dirty_${uid}`;
const isDirty = () => { try { return !!(currentUser && localStorage.getItem(dirtyKey(currentUser.uid))); } catch (_) { return false; } };
const setDirty = (v) => {
  try {
    if (!currentUser) return;
    if (v) localStorage.setItem(dirtyKey(currentUser.uid), '1'); else localStorage.removeItem(dirtyKey(currentUser.uid));
  } catch (_) {}
};

function save() {
  try {
    localStorage.setItem(cacheKeyFor(currentUser && currentUser.uid), JSON.stringify(state));
  } catch (_) {}
  if (db && currentUser && !isApplyingRemote) {
    setDirty(true);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(pushToCloud, 550);
  }
}

async function pushToCloud() {
  if (!db || !currentUser) return;
  const uid = currentUser.uid;
  try {
    const clean = JSON.parse(JSON.stringify(state));   // buang nilai undefined (ditolak Firestore)
    if (JSON.stringify(clean).length > 900000) {
      toast('Workspace too large for cloud — moving media to Storage...');
      migrateMediaToStorage();
      return;
    }
    const stamp = Date.now();
    lastWriteStamp = stamp;
    await setDoc(doc(db, 'artifacts', appId, 'users', uid, 'data', 'workspace'), {
      workspace: clean,
      updatedAt: stamp,
      email: currentUser.email || ''
    });
    if (currentUser && currentUser.uid === uid && lastWriteStamp === stamp) setDirty(false);
  } catch (err) {
    console.warn('Cloud sync write skipped:', err);
    toast(err && err.code === 'permission-denied' ? 'Cloud save denied: check Firestore Rules' : 'Cloud save failed, will retry on next change');
  }
}


function startCloudListener(user) {
  if (unsubFirestore) { unsubFirestore(); unsubFirestore = null; }
  if (!db || !user) return;
  const ref = doc(db, 'artifacts', appId, 'users', user.uid, 'data', 'workspace');
  unsubFirestore = onSnapshot(ref, (snap) => {
    if (snap.metadata.hasPendingWrites) return;                       // echo lokal
    if (!snap.exists()) { if (!snap.metadata.fromCache) save(); return; }   // login pertama: buat workspace kosong
    const data = snap.data();
    if (!data || !data.workspace) return;
    if (data.updatedAt && data.updatedAt === lastWriteStamp) return;  // tulisan kita sendiri, jangan ditimpa
    if (isDirty()) {                                                  // ada perubahan lokal belum naik: pertahankan
      migrateMediaToStorage().finally(() => save());
      return;
    }
    isApplyingRemote = true;
    state = sanitizeWorkspace(data.workspace, seedState(user));
    fillFromGoogle(user);
    try { localStorage.setItem(cacheKeyFor(user.uid), JSON.stringify(state)); } catch (_) {}
    applyThemeFromState();
    renderAll();
    isApplyingRemote = false;
    purgeExpiredTrash();
    migrateMediaToStorage();
  }, (err) => {
    console.warn('Cloud listener warning:', err);
    toast(err && err.code === 'permission-denied' ? 'Sync denied: check Firestore Rules' : 'Cloud sync failed: ' + ((err && err.code) || 'error'));
  });
}

function showAuthView(show) {
  $('auth-screen').classList.toggle('hidden', !show);
  $('app-shell').classList.toggle('hidden', show);
  if (show && splashFinished) {
    requestAnimationFrame(() => {
      document.querySelectorAll('.hero-reveal').forEach((el) => el.classList.add('in'));
    });
  }
  lucide.createIcons();
}

// ---------- Auth Actions ----------
const signInWithGoogle = async () => {
  if (isSigningIn) return;
  const errEl = $('auth-error-msg');
  const btnText = $('google-btn-text');
  errEl.classList.add('hidden');

  if (!auth || !provider) {
    errEl.textContent = 'Login tidak tersedia: layanan Firebase gagal dimuat. Periksa koneksi lalu muat ulang halaman.';
    errEl.classList.remove('hidden');
    return;
  }

  isSigningIn = true;
  btnText.textContent = 'Signing in...';
  document.querySelectorAll('.btn-google-trigger').forEach((b) => b.disabled = true);

  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    if (err.code === 'auth/popup-blocked') {
      try { await signInWithRedirect(auth, provider); } catch (e2) {
        errEl.textContent = 'Popup blocked. Please allow popups and try again.';
        errEl.classList.remove('hidden');
      }
    } else if (err.code !== 'auth/popup-closed-by-user' && err.code !== 'auth/cancelled-popup-request') {
      const hints = {
        'auth/unauthorized-domain': 'Domain ini belum diizinkan. Firebase Console → Authentication → Settings → Authorized domains → tambahkan domain tempat web ini dibuka.',
        'auth/operation-not-supported-in-this-environment': 'Login Google tidak jalan dari file:// . Buka lewat http://localhost atau Firebase Hosting.',
        'auth/operation-not-allowed': 'Provider Google belum diaktifkan. Firebase Console → Authentication → Sign-in method → Google → Enable.',
        'auth/network-request-failed': 'Koneksi internet bermasalah, coba lagi.'
      };
      errEl.textContent = hints[err.code] || err.message || 'Could not sign in with Google.';
      errEl.classList.remove('hidden');
    }
  } finally {
    isSigningIn = false;
    btnText.textContent = 'Continue with Google';
    document.querySelectorAll('.btn-google-trigger').forEach((b) => b.disabled = false);
  }
};

const signOutApp = async () => {
  if (unsubFirestore) { unsubFirestore(); unsubFirestore = null; }
  clearTimeout(saveTimer);
  const uid = currentUser && currentUser.uid;
  // Pastikan perubahan terakhir terkirim; cache lokal hanya dihapus bila sudah tersinkron (aman untuk perangkat bersama)
  if (uid && isDirty() && navigator.onLine) await pushToCloud();
  try { if (auth) await signOut(auth); } catch (_) {}
  if (uid && !isDirty()) { try { localStorage.removeItem(cacheKeyFor(uid)); localStorage.removeItem(dirtyKey(uid)); } catch (_) {} }
  vnAudioMap.forEach((a) => a.pause()); vnAudioMap.clear();
  currentUser = null;
  state = seedState(null);
  showAuthView(true);
  toast('Signed out');
};

// Observe Auth State for Instant Auto-Login
if (auth) {
  onAuthStateChanged(auth, (user) => {
    authResolved = true;
    if (user) {
      currentUser = user;
      state = seedState(user);          // workspace kosong + nama/foto Google
      loadLocalCache(user.uid);         // pakai cache perangkat bila ada
      fillFromGoogle(user);
      applyThemeFromState();
      showAuthView(false);
      renderAll();
      startCloudListener(user);
      if (pendingJoinGroupId) {
        joinGroupFromLink(pendingJoinGroupId);
      }
    } else {
      currentUser = null;
      showAuthView(true);
    }
    if (splashFinished) finishSplashReveal();
  });
} else {
  authResolved = true;
  showAuthView(true);
}

// ---------- Multi-Tab Sync ----------
if (bc) {
  bc.onmessage = (ev) => {
    const d = ev.data;
    const okMsg = d && d.type === 'chat' && typeof d.groupId === 'string' && d.msg && typeof d.msg === 'object'
      && typeof d.msg.id === 'string' && typeof d.msg.time === 'string' && typeof d.msg.sender === 'string'
      && (d.msg.text === undefined || typeof d.msg.text === 'string')
      && (d.msg.attType === undefined || ['image', 'video', 'pdf', 'audio'].includes(d.msg.attType));
    if (okMsg) {
      const g = state.groups.find((x) => x.id === d.groupId);
      if (g && !g.messages.some((m) => m.id === d.msg.id)) {
        g.messages.push(JSON.parse(JSON.stringify(d.msg, (k, v) => (k === '__proto__' || k === 'constructor') ? undefined : v)));
        save();
        if (activeTab === 'collab' && activeGroupId === g.id) renderChat();
      }
    }
  };
}

function toast(msg, onUndo) {
  const el = $('toast'), btn = $('toast-undo');
  $('toast-msg').textContent = msg;
  undoFn = typeof onUndo === 'function' ? onUndo : null;
  btn.classList.toggle('hidden', !undoFn);
  btn.onclick = () => { if (undoFn) { const f = undoFn; undoFn = null; f(); } el.classList.add('hidden'); };
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { undoFn = null; el.classList.add('hidden'); }, onUndo ? 6000 : 2800);
}

function updateNetStatus() {
  const on = navigator.onLine;
  const lbl = on ? 'Online' : 'Offline';
  const cls = on ? 'bg-ok' : 'bg-warn';
  $('net-lbl-side').textContent = lbl; $('net-lbl-mob').textContent = lbl;
  $('net-dot-side').className = 'w-2 h-2 rounded-full ' + cls;
  $('net-dot-mob').className = 'w-1.5 h-1.5 rounded-full ' + cls;
}
window.addEventListener('online', () => { updateNetStatus(); toast('Back online · Synced'); });
window.addEventListener('offline', () => { updateNetStatus(); toast('You are offline'); });

function applyThemeFromState() {
  const dark = state.profile.theme === 'dark';
  document.documentElement.classList.toggle('dark', dark);
  $('theme-lbl').textContent = dark ? 'Dark Glass' : 'Light Glass';
}

const toggleTheme = () => {
  const dark = !document.documentElement.classList.contains('dark');
  document.documentElement.classList.toggle('dark', dark);
  state.profile.theme = dark ? 'dark' : 'light';
  $('theme-lbl').textContent = dark ? 'Dark Glass' : 'Light Glass';
  save();
};

const switchTab = (tab) => {
  activeTab = tab;
  document.querySelectorAll('.view-panel').forEach((p) => p.classList.remove('active'));
  $('view-' + tab).classList.add('active');
  document.querySelectorAll('.nav-side').forEach((b) => {
    const on = b.dataset.nav === tab;
    b.className = 'nav-side spring press w-full flex items-center gap-3 px-3.5 py-2.5 rounded-2xl text-[13px] font-semibold ' + (on ? 'bg-white/90 dark:bg-white/15 text-accent shadow-sm' : 'text-2 hover:bg-black/5 dark:hover:bg-white/5');
  });
  document.querySelectorAll('.nav-mob').forEach((b) => {
    const on = b.dataset.navM === tab;
    b.className = 'nav-mob spring press flex flex-col items-center justify-center gap-0.5 py-2 rounded-[20px] text-[10px] font-semibold ' + (on ? 'bg-white/90 dark:bg-white/15 text-accent shadow-sm' : 'text-3');
  });
  if (tab === 'collab') renderCollab();
  lucide.createIcons();
};

// ---------- Media -> Firebase Storage (hindari batas 1 MB dokumen Firestore) ----------
const { MAX_FILE_BYTES, MAX_VIDEO_BYTES, LOCAL_FALLBACK_BYTES } = LIMITS;
const myUid = () => (currentUser && currentUser.uid) || 'local';
const mine = (m) => (m.uid ? m.uid === myUid() : !!m.isMe);
const nowHM = () => new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
const isStorageUrl = (u) => typeof u === 'string' && /^https:\/\/firebasestorage\.googleapis\.com\//.test(u);
const isBigDataUrl = (u) => typeof u === 'string' && u.startsWith('data:') && u.includes(';base64,') && u.length > 20000;
const canUpload = () => !!(storage && currentUser && navigator.onLine);


function storageErrMsg(err) {
  const c = (err && err.code) || '';
  if (c === 'storage/unauthorized') return 'Upload denied: check Storage Rules';
  if (c === 'storage/bucket-not-found' || c === 'storage/project-not-found') return 'Storage is not enabled in Firebase Console';
  if (c === 'storage/quota-exceeded') return 'Storage quota exceeded';
  return 'Upload to Storage failed';
}

async function uploadOnly(blob, folder, name, showProgress) {
  const safe = String(name || 'file').replace(/[^\w.\-]+/g, '_').slice(-80);
  const path = `users/${currentUser.uid}/${folder}/${Date.now()}_${safe}`;
  const task = uploadBytesResumable(sRef(storage, path), blob, { contentType: safeContentType(blob.type) });
  await new Promise((resolve, reject) => {
    task.on('state_changed', (sn) => {
      if (showProgress) toast('Uploading ' + Math.round(100 * sn.bytesTransferred / Math.max(1, sn.totalBytes)) + '%');
    }, reject, resolve);
  });
  return getDownloadURL(task.snapshot.ref);
}

// Kembalikan URL Storage. Kalau Storage tak tersedia, media kecil disimpan inline; yang besar ditolak.
async function persistMedia(blob, folder, name) {
  if (canUpload()) {
    try { return await uploadOnly(blob, folder, name, true); }
    catch (err) { console.warn('Storage upload failed:', err); toast(storageErrMsg(err)); }
  }
  if (blob.size <= LOCAL_FALLBACK_BYTES) return blobToDataUrl(blob);
  throw new Error(canUpload() ? 'Upload failed — please try again' : 'Go online and sign in to upload large files');
}

function mediaUrlsIn(x, out = []) {
  if (typeof x === 'string') { if (isStorageUrl(x)) out.push(x); }
  else if (Array.isArray(x)) x.forEach((v) => mediaUrlsIn(v, out));
  else if (x && typeof x === 'object') Object.values(x).forEach((v) => mediaUrlsIn(v, out));
  return out;
}
function deleteMedia(urls) {
  if (!storage || !currentUser || !urls || !urls.length) return;
  const own = '/users/' + currentUser.uid + '/';
  urls.filter((u) => { try { return decodeURIComponent(u).includes(own); } catch (_) { return false; } })
    .forEach((u) => deleteObject(sRef(storage, u)).catch(() => {}));
}
function purgeExpiredTrash() {
  const now = Date.now();
  const expired = (state.trash || []).filter((t) => t.expiresAt <= now);
  if (!expired.length) return;
  state.trash = state.trash.filter((t) => t.expiresAt > now);
  deleteMedia(mediaUrlsIn(expired));
  save();
}

// Pindahkan media base64 lama (di dalam dokumen Firestore) ke Storage, sekali jalan.
async function migrateMediaToStorage() {
  if (!canUpload() || migrating) return;
  migrating = true;
  let changed = 0;
  const conv = async (obj, key, folder, name) => {
    if (!obj || !isBigDataUrl(obj[key])) return;
    try { obj[key] = await uploadOnly(dataUrlToBlob(obj[key]), folder, name, false); changed++; } catch (_) {}
  };
  try {
    await conv(state.profile, 'avatar', 'profile', 'avatar.jpg');
    await conv(state.profile, 'cover', 'profile', 'cover.jpg');
    for (const p of state.photos || []) await conv(p, 'imageData', 'photos', (p.id || 'photo') + '.jpg');
    for (const k of Object.keys(state.members || {})) {
      await conv(state.members[k], 'avatar', 'members', k + '_avatar.jpg');
      await conv(state.members[k], 'cover', 'members', k + '_cover.jpg');
    }
    for (const g of state.groups || []) {
      await conv(g, 'avatar', 'groups', 'avatar.jpg');
      for (const m of g.messages || []) await conv(m, 'attData', 'chat', m.attName || (m.id + (m.attType === 'audio' ? '.webm' : '')));
    }
  } finally { migrating = false; }
  if (changed) { save(); renderAll(); toast('Media moved to Storage'); }
}

// ---------- Home / Directories / Drag & Drop ----------
const syncSearch = (ctx) => { searchQ = ((ctx && ctx.el && ctx.el.value) || '').trim().toLowerCase(); renderHome(); };
const openDirectory = (id) => {
  activeFolderId = id;
  $('home-root').classList.add('hidden');
  $('home-directory').classList.remove('hidden');
  renderDirectory(); lucide.createIcons();
};
const closeDirectory = () => {
  activeFolderId = null;
  $('home-directory').classList.add('hidden');
  $('home-root').classList.remove('hidden');
  renderHome(); lucide.createIcons();
};

const openMoveModal = (fileId) => {
  const file = state.files.find((f) => f.id === fileId);
  if (!file) return;
  const others = state.folders.filter((d) => d.id !== file.folderId);
  $('move-targets-list').innerHTML = others.length ? others.map((d) => {
    const c = getCol(d.color);
    return `<button type="button" data-click="moveFileTo" data-args="${A(fileId, d.id)}" class="w-full p-3 rounded-2xl glass-sub flex items-center gap-2.5 text-[13px] font-semibold hover:text-accent spring press">
      <span class="w-3 h-3 rounded-full shrink-0" style="background:${c.solid}"></span><span>${esc(d.name)}</span>
    </button>`;
  }).join('') : `<div class="text-[12px] text-3 py-2 text-center">No other directories</div>`;
  $('move-modal').classList.replace('hidden', 'flex');
};
const closeMoveModal = () => $('move-modal').classList.replace('flex', 'hidden');
const moveFileTo = (fid, tid) => {
  closeMoveModal();
  const file = state.files.find((x) => x.id === fid);
  const dir = state.folders.find((x) => x.id === tid);
  if (!file || !dir || file.folderId === tid) return;
  const prev = file.folderId;
  file.folderId = tid; save();
  if (activeFolderId) renderDirectory(); else renderHome();
  toast(`Moved "${file.title}" to ${dir.name}`, () => { file.folderId = prev; save(); if (activeFolderId) renderDirectory(); else renderHome(); });
};

function fileCard(f) {
  return `<div draggable="true" data-file-id="${f.id}" class="p-4 rounded-[22px] glass flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing">
    <div class="flex items-center gap-3 min-w-0">
      <div class="w-10 h-10 rounded-2xl bg-[var(--accent-soft)] text-accent flex items-center justify-center text-[10px] font-extrabold shrink-0">${esc(f.ext || 'FILE')}</div>
      <div class="min-w-0"><div class="text-[13px] font-bold truncate">${esc(f.title)}</div><div class="text-[11px] text-3">${esc(f.date || '')}${f.sizeLabel ? ' · ' + esc(f.sizeLabel) : ''}</div></div>
    </div>
    <div class="flex items-center gap-1 shrink-0">
      ${safeLink(f.fileUrl) ? `<a href="${esc(safeLink(f.fileUrl))}" target="_blank" rel="noopener noreferrer" class="p-2 rounded-xl text-2 hover:text-accent spring" title="Open / download"><i data-lucide="external-link" class="w-4 h-4"></i></a>` : ''}
      <button data-click="openMoveModal" data-args="${A(f.id)}" class="p-2 rounded-xl text-2 hover:text-accent spring" title="Move file"><i data-lucide="folder-input" class="w-4 h-4"></i></button>
      <button data-click="openConfirm" data-args="${A('file', f.id, 'trash')}" class="p-2 rounded-xl text-3 hover:text-err spring" title="Move to Trash"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
    </div>
  </div>`;
}

function renderHome() {
  const folders = state.folders.filter((f) => !searchQ || f.name.toLowerCase().includes(searchQ));
  $('home-folders-grid').innerHTML = folders.length ? folders.map((f) => {
    const c = getCol(f.color);
    const cnt = state.files.filter((x) => x.folderId === f.id).length;
    return `<div data-click="openDirectory" data-args="${A(f.id)}" data-drop-folder-id="${f.id}" class="p-4 rounded-[24px] glass hover:-translate-y-0.5 spring press cursor-pointer flex flex-col gap-3">
      <div class="flex items-start justify-between">
        <div class="w-10 h-10 rounded-2xl flex items-center justify-center" style="background:${c.bg};color:${c.text}"><i data-lucide="folder" class="w-5 h-5"></i></div>
        <button data-click="openConfirm" data-args="${A('folder', f.id, 'trash')}" class="p-1.5 rounded-xl text-3 hover:text-err spring"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>
      </div>
      <div><div class="text-[14px] font-bold truncate">${esc(f.name)}</div><div class="text-[11px] text-2">${cnt} ${cnt === 1 ? 'file' : 'files'} · Sem ${f.semester || 1}</div></div>
    </div>`;
  }).join('') : `<div class="col-span-full p-6 rounded-[24px] glass text-center text-[13px] text-2">No directories found</div>`;

  const mFiles = searchQ ? state.files.filter((f) => f.title.toLowerCase().includes(searchQ)) : [];
  $('home-search-files-wrap').classList.toggle('hidden', !mFiles.length);
  if (mFiles.length) $('home-search-files-grid').innerHTML = mFiles.map(fileCard).join('');

  $('home-notes-grid').innerHTML = state.notes.length ? state.notes.map((n) => `
    <div class="p-4 rounded-[24px] glass flex flex-col justify-between gap-2.5">
      <div><div class="text-[14px] font-bold truncate">${esc(n.title)}</div><p class="text-[12px] text-2 mt-1 whitespace-pre-line">${esc(n.content)}</p></div>
      <div class="pt-2 border-t div-b flex items-center justify-between text-[10px] text-3">
        <span>${esc(n.date || '')}</span>
        <button data-click="openConfirm" data-args="${A('note', n.id, 'trash')}" class="p-1 rounded-lg hover:text-err spring"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>
      </div>
    </div>`).join('') : `<div class="col-span-full p-6 rounded-[24px] glass text-center text-[13px] text-2">No notes yet</div>`;
  renderCalendar();
  renderTrash();
  lucide.createIcons();
}

function renderDirectory() {
  const folder = state.folders.find((f) => f.id === activeFolderId);
  if (!folder) return closeDirectory();
  $('dir-breadcrumb').innerHTML = `<button data-click="closeDirectory" class="p-1.5 rounded-xl glass-sub text-2 hover:text-accent spring"><i data-lucide="chevron-left" class="w-4 h-4"></i></button>
    <button data-click="closeDirectory" class="text-[18px] font-extrabold text-2 hover:text-accent">Home</button><span class="text-3">/</span>
    <span class="text-[18px] font-extrabold truncate">${esc(folder.name)}</span>`;
  const others = state.folders.filter((f) => f.id !== activeFolderId);
  $('dir-drop-strip').classList.toggle('hidden', !others.length);
  $('dir-drop-targets').innerHTML = others.map((f) => `<div data-drop-folder-id="${f.id}" class="px-3 py-1.5 rounded-full glass-sub text-[11px] font-semibold text-2 shrink-0">${esc(f.name)}</div>`).join('');
  const files = state.files.filter((f) => f.folderId === activeFolderId);
  $('dir-files-grid').innerHTML = files.length ? files.map(fileCard).join('') : `<div class="col-span-full p-6 rounded-[24px] glass text-center text-[13px] text-2">Empty directory</div>`;
}

document.addEventListener('dragstart', (e) => {
  const el = e.target.closest('[data-file-id]'); if (!el) return;
  draggedFileId = el.dataset.fileId; el.classList.add('drag-src');
  if (e.dataTransfer) e.dataTransfer.setData('text/plain', draggedFileId);
});
document.addEventListener('dragend', (e) => {
  const el = e.target.closest('[data-file-id]'); if (el) el.classList.remove('drag-src');
  document.querySelectorAll('.drop-active').forEach((x) => x.classList.remove('drop-active'));
});
document.addEventListener('dragover', (e) => {
  const z = e.target.closest('[data-drop-folder-id]'); if (!z) return;
  e.preventDefault(); z.classList.add('drop-active');
});
document.addEventListener('dragleave', (e) => {
  const z = e.target.closest('[data-drop-folder-id]'); if (z && !z.contains(e.relatedTarget)) z.classList.remove('drop-active');
});
document.addEventListener('drop', (e) => {
  const z = e.target.closest('[data-drop-folder-id]'); if (!z) return;
  e.preventDefault(); z.classList.remove('drop-active');
  const fid = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || draggedFileId;
  moveFileTo(fid, z.dataset.dropFolderId);
});

// ---------- Calendar ----------
const stepCalMonth = (d) => { const dt = new Date(calYear, calMonth + d, 1); calYear = dt.getFullYear(); calMonth = dt.getMonth(); renderCalendar(); };
const goCalToday = () => { calYear = 2026; calMonth = 11; selectedDate = '2026-12-18'; renderCalendar(); };
const selectCalDate = (iso) => { selectedDate = iso; renderCalendar(); };

function renderCalendar() {
  const first = new Date(calYear, calMonth, 1);
  $('cal-month-lbl').textContent = first.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const startDay = first.getDay(), daysIn = new Date(calYear, calMonth + 1, 0).getDate();
  let html = '';
  for (let i = 0; i < startDay; i++) html += `<div></div>`;
  const monthHols = [];
  for (let d = 1; d <= daysIn; d++) {
    const iso = `${calYear}-${String(calMonth+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    const hol = ID_HOLIDAYS[iso]; if (hol) monthHols.push({ d, name: hol });
    const hasEv = state.events.some((e) => e.date === iso);
    const sel = iso === selectedDate, tod = iso === '2026-12-18';
    html += `<button data-click="selectCalDate" data-args="${A(iso)}" class="h-10 sm:h-12 rounded-2xl text-[12px] font-bold flex flex-col items-center justify-center relative spring press ${sel ? 'bg-accent text-white shadow-md shadow-accent/25 scale-[1.02]' : hol ? 'bg-err/10 text-err border border-err/20' : tod ? 'bg-[var(--accent-soft)] text-accent ring-1 ring-accent/30' : 'hover:bg-black/5 dark:hover:bg-white/5'}">
      <span>${d}</span>${hasEv ? `<span class="w-1.5 h-1.5 rounded-full mt-0.5 ${sel ? 'bg-white' : 'bg-accent'}"></span>` : ''}
    </button>`;
  }
  $('cal-days-grid').innerHTML = html;
  $('cal-month-holidays').innerHTML = monthHols.length
    ? monthHols.map((h) => `<span class="px-2.5 py-1 rounded-full bg-err/10 text-err text-[10px] font-bold inline-flex items-center gap-1.5"><span class="w-1.5 h-1.5 rounded-full bg-err"></span>${h.d} ${esc(h.name)}</span>`).join('')
    : `<span class="text-[11px] text-3">No national holidays this month</span>`;

  const [sy, sm, sd] = selectedDate.split('-').map(Number);
  $('cal-selected-lbl').textContent = new Date(sy, sm - 1, sd).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
  const sHol = ID_HOLIDAYS[selectedDate];
  $('cal-selected-holiday').classList.toggle('hidden', !sHol);
  if (sHol) $('cal-selected-holiday').innerHTML = `<i data-lucide="calendar-heart" class="w-4 h-4 shrink-0"></i><span>${esc(sHol)}</span>`;
  const evs = state.events.filter((e) => e.date === selectedDate);
  $('cal-events-list').innerHTML = evs.length ? evs.map((e) => `
    <div class="p-3 rounded-2xl glass-sub flex items-center justify-between gap-2">
      <div class="text-[12px] font-semibold truncate">${esc(e.title)}</div>
      <button data-click="openConfirm" data-args="${A('event', e.id, 'trash')}" class="text-3 hover:text-err spring"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>
    </div>`).join('') : `<div class="text-[12px] text-3">No events on this date.</div>`;
  lucide.createIcons();
}

// ---------- Trash ----------
const openConfirm = (kind, id, mode) => {
  pendingConfirm = { kind, id, mode };
  if (mode === 'deleteGroup') {
    const g = state.groups.find((x) => x.id === id);
    $('cf-title').textContent = 'Delete group?';
    $('cf-desc').textContent = g ? `"${g.name}" and all its messages will be permanently deleted.` : 'This group will be permanently deleted.';
  } else {
    $('cf-title').textContent = mode === 'emptyTrash' ? 'Empty Trash?' : mode === 'permanent' ? 'Delete forever?' : 'Move to Trash?';
    $('cf-desc').textContent = mode === 'emptyTrash' ? 'All items in Trash will be permanently deleted.' : mode === 'permanent' ? 'This item cannot be restored.' : 'Item can be restored within 30 days.';
  }
  $('cf-btn').onclick = execConfirm;
  $('confirm-modal').classList.replace('hidden', 'flex');
};
const closeConfirm = () => { pendingConfirm = null; $('confirm-modal').classList.replace('flex', 'hidden'); };
function execConfirm() {
  const { kind, id, mode } = pendingConfirm || {}; closeConfirm();
  if (mode === 'deleteGroup') {
    const target = state.groups.find((x) => x.id === id);
    if (target) {
      deleteMedia(mediaUrlsIn(target));
      state.groups = state.groups.filter((x) => x.id !== id);
      if (activeGroupId === id) activeGroupId = state.groups[0] ? state.groups[0].id : null;
      save(); renderCollab(); toast('Group deleted');
    }
    return;
  }
  if (mode === 'emptyTrash') { deleteMedia(mediaUrlsIn(state.trash)); state.trash = []; save(); renderAll(); return toast('Trash emptied'); }
  if (mode === 'permanent') { deleteMedia(mediaUrlsIn(state.trash.filter((t) => t.trashId === id))); state.trash = state.trash.filter((t) => t.trashId !== id); save(); renderTrash(); return toast('Deleted permanently'); }
  const map = { folder: 'folders', file: 'files', note: 'notes', photo: 'photos', video: 'videos', event: 'events' };
  const col = map[kind]; if (!col) return;
  const item = state[col].find((x) => x.id === id); if (!item) return;
  const cascaded = kind === 'folder' ? state.files.filter((f) => f.folderId === id) : [];
  state[col] = state[col].filter((x) => x.id !== id);
  if (kind === 'folder') state.files = state.files.filter((f) => f.folderId !== id);
  const entry = { trashId: 'tr_' + Date.now(), kind, col, item, cascaded, expiresAt: Date.now() + TRASH_TTL };
  state.trash.unshift(entry); save(); renderAll();
  toast('Moved to Trash (30 days)', () => {
    state.trash = state.trash.filter((t) => t.trashId !== entry.trashId);
    state[col].unshift(item);
    if (cascaded.length) state.files.push(...cascaded);
    save(); renderAll();
  });
}
const restoreTrash = (tid) => {
  const t = state.trash.find((x) => x.trashId === tid); if (!t) return;
  state.trash = state.trash.filter((x) => x.trashId !== tid);
  state[t.col].unshift(t.item);
  if (t.cascaded && t.cascaded.length) state.files.push(...t.cascaded);
  save(); renderAll(); toast('Item restored');
};
function renderTrash() {
  const live = state.trash.filter((t) => t.expiresAt > Date.now());
  const cnt = live.length;
  $('home-trash-badge').textContent = cnt; $('home-trash-badge').classList.toggle('hidden', !cnt);
  $('trash-grid').innerHTML = cnt ? live.map((t) => {
    const days = Math.max(1, Math.ceil((t.expiresAt - Date.now()) / 86400000));
    const title = t.item.title || t.item.name || t.item.caption || 'Item';
    return `<div class="p-4 rounded-[22px] glass flex flex-col gap-2.5">
      <div class="min-w-0">
        <div class="text-[13px] font-bold truncate">${esc(title)}</div>
        <div class="text-[10px] text-3 uppercase mt-0.5">${esc(t.kind)} · ${days} days left</div>
      </div>
      <div class="flex items-center gap-1.5 pt-2 border-t div-b">
        <button data-click="restoreTrash" data-args="${A(t.trashId)}" class="flex-1 py-1.5 rounded-xl bg-[var(--accent-soft)] text-accent text-[11px] font-semibold spring press">Restore</button>
        <button data-click="openConfirm" data-args="${A(null, t.trashId, 'permanent')}" class="px-3 py-1.5 rounded-xl bg-err/10 text-err text-[11px] font-semibold spring press">Delete</button>
      </div>
    </div>`;
  }).join('') : `<div class="col-span-full p-7 rounded-[24px] glass text-center text-[13px] font-medium text-2">Trash is empty</div>`;
}

// ---------- Photos ----------
const photoMonth = (p) => new Date(p.createdAt || new Date(2026, 11, 18)).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
const setPhotoMonth = (m) => { activeMonth = m; renderPhotos(); };
const openLightbox = (id) => {
  const p = state.photos.find((x) => x.id === id); if (!p) return;
  $('lb-img').src = safeMedia(p.imageData); $('lb-caption').textContent = p.caption || 'Photo'; $('lb-meta').textContent = photoMonth(p);
  $('lightbox-modal').classList.replace('hidden', 'flex'); lucide.createIcons();
};
const closeLightbox = () => $('lightbox-modal').classList.replace('flex', 'hidden');

function renderPhotos() {
  const start = new Date(2026, 11, 1), now = new Date();
  const months = ['All'], cur = new Date(start.getFullYear(), start.getMonth(), 1), lim = new Date(now.getFullYear(), now.getMonth(), 1);
  while (cur <= lim) { months.push(cur.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })); cur.setMonth(cur.getMonth() + 1); }
  state.photos.forEach((p) => { const m = photoMonth(p); if (!months.includes(m)) months.push(m); });
  if (!months.includes(activeMonth)) activeMonth = 'All';
  $('photo-month-filters').innerHTML = months.map((m) => `<button data-click="setPhotoMonth" data-args="${A(m)}" class="px-3.5 py-1.5 rounded-full text-[12px] font-semibold shrink-0 spring press ${m===activeMonth ? 'bg-accent text-white shadow-sm' : 'glass-sub text-2 hover:text-accent'}">${esc(m)}</button>`).join('');
  const q = ($('photo-search').value || '').trim().toLowerCase();
  const list = state.photos.filter((p) => (activeMonth === 'All' || photoMonth(p) === activeMonth) && (!q || (p.caption || '').toLowerCase().includes(q) || photoMonth(p).toLowerCase().includes(q)));
  $('photos-grid').innerHTML = list.length ? list.map((p) => `
    <div data-click="openLightbox" data-args="${A(p.id)}" class="group relative rounded-[22px] glass overflow-hidden aspect-square cursor-pointer">
      <img src="${esc(safeMedia(p.imageData))}" alt="${esc(p.caption)}" class="w-full h-full object-cover" />
      <div class="absolute inset-x-0 bottom-0 p-2.5 bg-gradient-to-t from-black/75 to-transparent text-white flex items-end justify-between gap-2">
        <div class="min-w-0"><div class="text-[12px] font-semibold truncate">${esc(p.caption)}</div><div class="text-[10px] text-white/75">${esc(photoMonth(p))}</div></div>
        <button data-click="openConfirm" data-args="${A('photo', p.id, 'trash')}" class="p-1.5 rounded-xl bg-black/40 hover:bg-err text-white"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>
      </div>
    </div>`).join('') : `<div class="col-span-full p-8 rounded-[24px] glass text-center text-[13px] text-2">No photos in ${esc(activeMonth)} yet</div>`;
  lucide.createIcons();
}


function renderVideos() {
  $('videos-grid').innerHTML = state.videos.length ? state.videos.map((v) => {
    const yt = ytEmbed(v.url);
    const media = safeMedia(v.videoUrl)
      ? `<video src="${esc(safeMedia(v.videoUrl))}" controls playsinline preload="metadata" class="w-full aspect-video bg-black"></video>`
      : yt ? `<iframe src="${yt}" sandbox="allow-scripts allow-same-origin allow-presentation" referrerpolicy="strict-origin-when-cross-origin" loading="lazy" allow="fullscreen; picture-in-picture" allowfullscreen class="w-full aspect-video border-0 bg-black"></iframe>` : '';
    const sub = safeLink(v.url) && !yt
      ? `<a href="${esc(safeLink(v.url))}" target="_blank" rel="noopener noreferrer" class="hover:text-accent">${esc(v.url)}</a>`
      : esc(v.sizeLabel || (yt ? 'YouTube' : 'Video clip'));
    return `<div class="rounded-[24px] glass overflow-hidden flex flex-col">${media}
      <div class="p-4 flex items-center justify-between gap-2">
        <div class="min-w-0"><div class="text-[14px] font-bold truncate">${esc(v.title)}</div><div class="text-[11px] text-3 truncate">${sub}</div></div>
        <button data-click="openConfirm" data-args="${A('video', v.id, 'trash')}" class="p-1.5 rounded-xl text-3 hover:text-err"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
      </div></div>`;
  }).join('') : `<div class="col-span-full p-8 rounded-[24px] glass text-center text-[13px] text-2">No videos yet</div>`;
  lucide.createIcons();
}

// ---------- Collaboration ----------
const selectGroup = (id) => { activeGroupId = id; renderCollab(); };

function renderCollab() {
  const g = state.groups.find((x) => x.id === activeGroupId) || state.groups[0];
  const form = document.querySelector('#view-collab form');
  if (!g) {
    activeGroupId = null;
    $('collab-groups-list').innerHTML = `<div class="p-4 rounded-2xl glass-sub text-center text-[12px] text-2">No groups yet.<br/>Create your first group.</div>`;
    $('cg-name').textContent = 'No group yet';
    $('cg-desc').textContent = 'Create a group to start chatting';
    $('cg-avatar').textContent = '+';
    $('collab-messages').innerHTML = `<div class="min-h-[240px] h-full flex flex-col items-center justify-center text-center gap-2 text-2">
      <div class="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-accent flex items-center justify-center"><i data-lucide="messages-square" class="w-5 h-5"></i></div>
      <div class="text-[13px] font-medium">No conversations yet</div>
      <button type="button" data-click="openModal" data-args="${A('newGroup')}" class="px-4 py-1.5 rounded-full bg-accent text-white text-[12px] font-semibold spring press">+ New Group</button></div>`;
    if (form) form.classList.add('opacity-50', 'pointer-events-none');
    lucide.createIcons();
    return;
  }
  if (form) form.classList.remove('opacity-50', 'pointer-events-none');
  activeGroupId = g.id;
  $('collab-groups-list').innerHTML = state.groups.map((x) => {
    const on = x.id === activeGroupId;
    return `<div class="item-anim w-full p-2 rounded-2xl flex items-center gap-2 spring ${on ? 'bg-[var(--accent-soft)] text-accent' : 'hover:bg-black/5 dark:hover:bg-white/5'}">
      <button type="button" data-click="selectGroup" data-args="${A(x.id)}" class="flex-1 min-w-0 flex items-center gap-2.5 text-left press">
        <div class="w-9 h-9 rounded-full overflow-hidden shrink-0 bg-gradient-to-br from-accent to-violet-500 text-white text-[11px] font-bold flex items-center justify-center">${x.avatar ? `<img src="${esc(safeMedia(x.avatar))}" class="w-full h-full object-cover"/>` : initialsOf(x.name)}</div>
        <div class="min-w-0 flex-1"><div class="text-[13px] font-bold truncate">${esc(x.name)}</div><div class="text-[10px] text-3 truncate">${esc(x.desc || '')}</div></div>
      </button>
      <button type="button" data-click="openConfirm" data-args="${A('group', x.id, 'deleteGroup')}" class="p-1.5 rounded-xl text-3 hover:text-err shrink-0 spring press" title="Delete group"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>
    </div>`;
  }).join('');
  $('cg-name').textContent = g.name; $('cg-desc').textContent = g.desc || 'Tap to edit group name & photo';
  $('cg-avatar').innerHTML = g.avatar ? `<img src="${esc(safeMedia(g.avatar))}" class="w-full h-full object-cover"/>` : initialsOf(g.name);
  renderChat();
}

const WAVE_HEIGHTS = [7,13,9,18,12,20,10,16,8,19,14,11,17,9,15,20,12,8,14,10];
function renderChat() {
  const g = state.groups.find((x) => x.id === activeGroupId); if (!g) return;
  const box = $('collab-messages');
  box.innerHTML = g.messages.map((m0) => {
    const m = Object.assign({}, m0, { isMe: mine(m0) });
    let att = '';
    if (m.attType === 'image') att = `<img src="${esc(safeMedia(m.attData))}" class="mt-1.5 rounded-xl max-h-52 object-cover"/>`;
    else if (m.attType === 'video') att = `<video src="${esc(safeMedia(m.attData))}" controls playsinline class="mt-1.5 rounded-xl max-h-52"></video>`;
    else if (m.attType === 'pdf') att = `<a href="${esc(safeMedia(m.attData))}" download="${esc(m.attName || 'file.pdf')}" class="mt-1.5 px-3 py-2 rounded-xl bg-black/10 flex items-center gap-2 text-[12px] font-semibold"><i data-lucide="file-text" class="w-4 h-4"></i><span class="truncate">${esc(m.attName || 'Document.pdf')}</span></a>`;
    else if (m.attType === 'audio') {
      const bars = WAVE_HEIGHTS.map((h, i) => `<span class="vn-bar" data-bar="${i}" style="height:${h}px;background:${m.isMe ? 'rgba(255,255,255,.42)' : 'rgba(0,111,253,.28)'}"></span>`).join('');
      att = `<div class="mt-1 flex items-center gap-2.5 min-w-[195px]" data-vn-id="${m.id}">
        <button type="button" data-click="toggleVN" data-args="${A(m.id)}" class="w-8 h-8 rounded-full flex items-center justify-center shrink-0 spring press ${m.isMe ? 'bg-white text-accent' : 'bg-accent text-white'}"><i data-lucide="play" class="w-3.5 h-3.5 ml-0.5"></i></button>
        <div class="vn-wave" data-click="seekVN" data-args="${A(m.id)}">${bars}</div>
        <span class="text-[11px] font-semibold tabular-nums opacity-90">${esc(m.attDur || '0:03')}</span>
      </div>`;
    }
    return `<div class="flex flex-col ${m.isMe ? 'items-end' : 'items-start'}">
      <button type="button" data-click="openMemberProfile" data-args="${A(m.isMe ? '__me__' : m.sender)}" class="text-[10px] font-semibold text-3 hover:text-accent px-1 mb-0.5 flex items-center gap-1 spring">
        <span>${esc(m.isMe ? (state.profile.name || 'You') : m.sender)}</span>
        <span class="font-normal">· ${esc(m.time)} ${m.isMe ? '✓✓' : ''}</span>
      </button>
      <div class="max-w-[84%] sm:max-w-[70%] px-3.5 py-2.5 rounded-2xl text-[13px] leading-relaxed ${m.isMe ? 'bg-accent text-white rounded-tr-sm' : 'glass-sub rounded-tl-sm'}">${m.text ? `<div>${esc(m.text)}</div>` : ''}${att}</div>
    </div>`;
  }).join('');
  box.scrollTop = box.scrollHeight;
  lucide.createIcons();
}

const toggleVN = (msgId) => {
  const g = state.groups.find((x) => x.id === activeGroupId);
  const m = g && g.messages.find((x) => x.id === msgId); if (!m || !m.attData) return;
  let audio = vnAudioMap.get(msgId);
  const wrap = document.querySelector(`[data-vn-id="${msgId}"]`);
  const isMe = mine(m);
  if (!audio) {
    audio = new Audio(safeMedia(m.attData)); vnAudioMap.set(msgId, audio);
    audio.ontimeupdate = () => {
      const pct = audio.duration ? audio.currentTime / audio.duration : 0;
      const lit = Math.round(pct * WAVE_HEIGHTS.length);
      wrap?.querySelectorAll('.vn-bar').forEach((b, i) => {
        b.style.background = i < lit ? (isMe ? '#fff' : '#006FFD') : (isMe ? 'rgba(255,255,255,.42)' : 'rgba(0,111,253,.28)');
      });
    };
    audio.onended = () => {
      wrap?.querySelectorAll('.vn-bar').forEach((b) => { b.style.background = isMe ? 'rgba(255,255,255,.42)' : 'rgba(0,111,253,.28)'; });
      wrap.querySelector('button').innerHTML = `<i data-lucide="play" class="w-3.5 h-3.5 ml-0.5"></i>`; lucide.createIcons();
    };
  }
  if (audio.paused) {
    vnAudioMap.forEach((a, k) => { if (k !== msgId && !a.paused) a.pause(); });
    audio.play().catch(() => toast('Audio playback unavailable'));
    wrap.querySelector('button').innerHTML = `<i data-lucide="pause" class="w-3.5 h-3.5"></i>`;
  } else {
    audio.pause();
    wrap.querySelector('button').innerHTML = `<i data-lucide="play" class="w-3.5 h-3.5 ml-0.5"></i>`;
  }
  lucide.createIcons();
};
const seekVN = (msgId, ctx) => {
  const audio = vnAudioMap.get(msgId); if (!audio || !audio.duration) return;
  const rect = ctx.el.getBoundingClientRect();
  audio.currentTime = Math.max(0, Math.min(1, (ctx.event.clientX - rect.left) / rect.width)) * audio.duration;
};

function pushMsg(msg) {
  const g = state.groups.find((x) => x.id === activeGroupId); if (!g) return;
  g.messages.push(msg); save(); renderChat();
  syncSharedGroup(g);
  if (bc) bc.postMessage({ type: 'chat', groupId: g.id, msg });
}
const sendChatMessage = (ctx) => {
  ctx.event.preventDefault();
  const inp = $('chat-input'), txt = inp.value.trim(); if (!txt) return;
  inp.value = '';
  const t = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
  pushMsg({ id: 'm_' + Date.now(), sender: state.profile.name || 'User', text: txt, time: t, isMe: true, uid: myUid() });
};

const sendChatAttachment = async (ctx) => {
  const input = ctx.el, file = input.files && input.files[0]; if (!file) return;
  try {
    const attType = assertUpload(file, 'chat');
    let blob = file, name = file.name;
    if (attType === 'image') {
      blob = dataUrlToBlob(await compressImageFile(file, 960, 0.74));
      name = name.replace(/\.[^/.]+$/, '') + '.jpg';
    } else {
      const max = attType === 'video' ? MAX_VIDEO_BYTES : MAX_FILE_BYTES;
      if (file.size > max) throw new Error('File too large (max ' + fmtSize(max) + ')');
    }
    const url = await persistMedia(blob, 'chat', name);
    pushMsg({ id: 'm_' + Date.now(), sender: state.profile.name || 'User', text: '', attType, attData: url, attName: file.name, time: nowHM(), isMe: true, uid: myUid() });
  } catch (err) { toast((err && err.message) || 'Could not send attachment'); }
  input.value = '';
};

const startVoiceNote = async () => {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return toast('Microphone unavailable on this browser');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    mediaRecorder = new MediaRecorder(stream); recChunks = []; recSecs = 0;
    mediaRecorder.ondataavailable = (ev) => { if (ev.data.size) recChunks.push(ev.data); };
    mediaRecorder.start();
    $('vn-rec-bar').classList.remove('hidden'); $('vn-timer').textContent = '0:00';
    recTimer = setInterval(() => { recSecs++; $('vn-timer').textContent = `${Math.floor(recSecs/60)}:${String(recSecs%60).padStart(2,'0')}`; }, 1000);
  } catch (_) { toast('Microphone permission denied'); }
};
const cancelVoiceNote = () => {
  clearInterval(recTimer); $('vn-rec-bar').classList.add('hidden');
  if (mediaRecorder) { mediaRecorder.stream.getTracks().forEach((t) => t.stop()); mediaRecorder = null; }
};

const stopAndSendVoiceNote = () => {
  if (!mediaRecorder) return;
  const rec = mediaRecorder;
  const dur = `${Math.floor(recSecs/60)}:${String(recSecs%60).padStart(2,'0')}`;
  clearInterval(recTimer); $('vn-rec-bar').classList.add('hidden');
  rec.onstop = async () => {
    rec.stream.getTracks().forEach((t) => t.stop());
    if (mediaRecorder === rec) mediaRecorder = null;
    try {
      const mime = rec.mimeType || 'audio/webm';
      const blob = new Blob(recChunks, { type: mime });
      const url = await persistMedia(blob, 'voice', 'vn.' + (mime.includes('mp4') ? 'm4a' : 'webm'));
      pushMsg({ id: 'vn_' + Date.now(), sender: state.profile.name || 'User', text: '', attType: 'audio', attData: url, attDur: dur, time: nowHM(), isMe: true, uid: myUid() });
    } catch (err) { toast((err && err.message) || 'Could not send voice note'); }
  };
  rec.stop();
};

const shareCollabLink = () => {
  if (!activeGroupId) return toast('Create a group first');
  const url = location.href.split('#')[0] + '#group=' + activeGroupId;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(() => toast('Group invite link copied'), () => toast('Copy failed'));
    return;
  }
  const ta = document.createElement('textarea'); ta.value = url; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.focus(); ta.select();
  try { document.execCommand('copy'); toast('Group invite link copied'); } catch (_) { toast('Copy failed'); }
  document.body.removeChild(ta);
};

// ---------- Shared Group Join via Link (#group=...) ----------
let pendingJoinGroupId = (() => {
  const m = location.hash.match(/^#group=([a-zA-Z0-9_-]+)$/);
  return m ? m[1] : null;
})();

const syncSharedGroup = async (group) => {
  if (!db || !currentUser || !group || !group.id) return;
  try {
    await setDoc(doc(db, 'artifacts', APP_ID, 'groups', group.id), {
      id: group.id,
      name: group.name || 'Group',
      desc: group.desc || '',
      avatar: group.avatar || '',
      messages: group.messages || [],
      updatedAt: Date.now()
    }, { merge: true });
  } catch (err) {
    console.warn('Sync shared group failed:', err);
  }
};

const joinGroupFromLink = async (groupId) => {
  if (!db || !currentUser || !groupId) return;
  try {
    const ref = doc(db, 'artifacts', APP_ID, 'groups', groupId);
    const snap = await new Promise((resolve, reject) => {
      const unsub = onSnapshot(ref, (s) => {
        unsub();
        resolve(s);
      }, (err) => {
        unsub();
        reject(err);
      });
    });
    if (!snap.exists()) {
      toast('Group invite link not found');
      return;
    }
    const remote = snap.data();
    let local = state.groups.find((x) => x.id === groupId);
    if (!local) {
      local = {
        id: remote.id || groupId,
        name: remote.name || 'Group',
        desc: remote.desc || '',
        avatar: remote.avatar || '',
        messages: Array.isArray(remote.messages) ? remote.messages : []
      };
      state.groups.push(local);
      save();
    }
    activeGroupId = local.id;
    pendingJoinGroupId = null;
    history.replaceState(null, '', location.pathname + location.search);
    switchTab('collab');
    renderCollab();
    toast('Joined group: ' + local.name);
  } catch (err) {
    console.warn('Join group failed:', err);
    toast('Could not join group');
  }
};

const openMemberProfile = (senderKey) => {
  const isMe = senderKey === '__me__';
  const data = isMe ? state.profile : (Object.prototype.hasOwnProperty.call(state.members, senderKey) && state.members[senderKey] || { name: senderKey, nim: 'Group Member', note: 'No note yet', bio: 'No bio yet.', avatar: '', cover: '' });
  $('mp-name').textContent = data.name || senderKey;
  $('mp-id').textContent = data.nim || '';
  $('mp-note').textContent = data.note || 'No note yet';
  $('mp-bio').textContent = data.bio || 'No bio yet.';
  $('mp-avatar').innerHTML = data.avatar ? `<img src="${esc(safeMedia(data.avatar))}" class="w-full h-full object-cover"/>` : initialsOf(data.name || senderKey);
  $('mp-cover').classList.toggle('hidden', !data.cover);
  if (data.cover) $('mp-cover').src = safeMedia(data.cover);
  $('member-modal').classList.replace('hidden', 'flex'); lucide.createIcons();
};
const closeMemberProfile = () => $('member-modal').classList.replace('flex', 'hidden');

// ---------- Profile ----------
function renderProfile() {
  const p = state.profile, init = initialsOf(p.name);
  ['side-name','mob-name','profile-name'].forEach((id) => $(id).textContent = p.name || 'User');
  $('profile-id').textContent = p.nim || '';
  $('profile-email').textContent = (currentUser && currentUser.email) || p.email || 'Not signed in';
  $('profile-note-text').textContent = (p.note || '').trim() || 'Share a thought...';
  $('profile-bio').textContent = (p.bio || '').trim() || 'No bio yet.';
  $('avatar-img').classList.toggle('hidden', !p.avatar); $('avatar-fb').classList.toggle('hidden', !!p.avatar);
  if (p.avatar) $('avatar-img').src = safeMedia(p.avatar); else $('avatar-fb').textContent = init;
  $('side-avatar').innerHTML = p.avatar ? `<img src="${esc(safeMedia(p.avatar))}" class="w-full h-full object-cover"/>` : init;
  $('mob-avatar').innerHTML = p.avatar ? `<img src="${esc(safeMedia(p.avatar))}" class="w-full h-full object-cover"/>` : init;
  const coverUrl = safeMedia(p.cover);
  $('cover-img').classList.toggle('hidden', !coverUrl);
  if (coverUrl) $('cover-img').src = coverUrl;
  else $('cover-img').removeAttribute('src');
}

const uploadProfileImg = async (kind, ctx) => {
  const input = ctx.el, f = input.files && input.files[0]; if (!f) return;
  try {
    assertUpload(f, 'image');
    const dataUrl = await compressImageFile(f, kind === 'cover' ? 1100 : 400, 0.78);
    const old = state.profile[kind];
    const url = await persistMedia(dataUrlToBlob(dataUrl), 'profile', kind + '.jpg');
    state.profile[kind] = url;
    if (old && old !== url) deleteMedia(mediaUrlsIn(old));
    save(); renderProfile(); toast(kind === 'cover' ? 'Profile background updated' : 'Profile photo updated');
  } catch (err) { toast((err && err.message) || 'Could not update image'); }
  input.value = '';
};

const removeProfileCover = () => {
  const old = state.profile.cover;
  if (!old) return;
  state.profile.cover = '';
  deleteMedia(mediaUrlsIn(old));
  save(); renderProfile(); toast('Profile background reset');
};

// ---------- Modals ----------
const ic = 'w-full px-3.5 py-2.5 rounded-2xl glass-sub outline-none focus:ring-2 focus:ring-accent/40';

const handlePhotoPick = (ctx) => {
  const input = ctx.el;
  const f = input.files && input.files[0]; pendingPhotoFile = f || null; if (!f) return;
  const t = $('m-title'); if (t && !t.value.trim()) t.value = f.name.replace(/\.[^/.]+$/, '');
};
const handleFilePick = (ctx) => {
  const input = ctx.el;
  const f = input.files && input.files[0]; pendingFile = f || null; if (!f) return;
  const t = $('m-title'); if (t && !t.value.trim()) t.value = f.name.replace(/\.[^/.]+$/, '');
  const ext = (f.name.split('.').pop() || '').toUpperCase(), x = $('m-ext');
  if (x && ext && ext.length <= 5) x.value = ext;
  if (f.size > MAX_FILE_BYTES) toast('File too large (max ' + fmtSize(MAX_FILE_BYTES) + ')');
};
const handleVideoPick = (ctx) => {
  const input = ctx.el;
  const f = input.files && input.files[0]; pendingVideoFile = f || null; if (!f) return;
  const t = $('m-title'); if (t && !t.value.trim()) t.value = f.name.replace(/\.[^/.]+$/, '');
  if (f.size > MAX_VIDEO_BYTES) toast('Video too large (max ' + fmtSize(MAX_VIDEO_BYTES) + ')');
};

const handleGroupAvatarPick = async (ctx) => {
  const input = ctx.el;
  const f = input.files && input.files[0];
  if (!f) return;
  try { assertUpload(f, 'image'); pendingGroupAvatar = await compressImageFile(f, 400, 0.76); }
  catch (err) { pendingGroupAvatar = ''; input.value = ''; toast((err && err.message) || 'Could not read image'); }
};

const openModal = (mode, id) => {
  if (mode === 'editGroup' && !state.groups.length) mode = 'newGroup';
  modalMode = mode; editingId = id || (mode === 'editGroup' ? activeGroupId : null);
  pendingGroupAvatar = ''; pendingPhotoFile = null; pendingFile = null; pendingVideoFile = null;
  const f = $('modal-fields');
  if (mode === 'folder') { $('modal-title').textContent = 'New Directory'; f.innerHTML = `<input id="m-name" required placeholder="Directory name" class="${ic}"/><select id="m-sem" class="${ic}"><option value="1">Sem 1</option><option value="2">Sem 2</option><option value="3" selected>Sem 3</option><option value="4">Sem 4</option></select>`; }
  else if (mode === 'file') { $('modal-title').textContent = 'Upload File'; f.innerHTML = `<input id="m-title" required placeholder="File title" class="${ic}"/>
    <div class="space-y-1"><input type="file" accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.zip,image/*" data-change="handleFilePick" class="${ic}"/><div class="text-[10px] text-3 px-1">Optional · max 25 MB · stored in Firebase Storage</div></div>
    <input id="m-ext" value="PDF" placeholder="Type (PDF, DOCX, PPT)" class="${ic}"/>`; }
  else if (mode === 'note') { $('modal-title').textContent = 'New Note'; f.innerHTML = `<input id="m-title" required placeholder="Title" class="${ic}"/><textarea id="m-body" required rows="4" placeholder="Write note..." class="${ic} resize-none"></textarea>`; }
  else if (mode === 'event') { $('modal-title').textContent = 'Add Event'; f.innerHTML = `<input id="m-title" required placeholder="Event title" class="${ic}"/><input id="m-date" type="date" value="${selectedDate}" class="${ic}"/>`; }
  else if (mode === 'photo') { $('modal-title').textContent = 'Upload Photo'; f.innerHTML = `<input id="m-title" required placeholder="Caption" class="${ic}"/><input type="file" accept="image/*" data-change="handlePhotoPick" class="${ic}"/>`; }
  else if (mode === 'video') { $('modal-title').textContent = 'Add Video'; f.innerHTML = `<input id="m-title" required placeholder="Video title" class="${ic}"/>
    <div class="space-y-1"><input type="file" accept="video/*" data-change="handleVideoPick" class="${ic}"/><div class="text-[10px] text-3 px-1">Upload a clip (max 100 MB) or paste a link below</div></div>
    <input id="m-url" placeholder="Or paste link (YouTube / MP4)" class="${ic}"/>`; }
  else if (mode === 'newGroup' || mode === 'editGroup') {
    const g = mode === 'editGroup' ? state.groups.find((x) => x.id === editingId) : null;
    $('modal-title').textContent = g ? 'Edit Group' : 'New Group';
    f.innerHTML = `<input id="m-name" required value="${esc(g ? g.name : '')}" placeholder="Group name" class="${ic}"/>
      <input id="m-desc" value="${esc(g ? g.desc : '')}" placeholder="Description (optional)" class="${ic}"/>
      <div class="space-y-1"><label class="text-[11px] font-semibold text-2 px-1">Group photo</label><input type="file" accept="image/*" data-change="handleGroupAvatarPick" class="${ic}"/></div>
      ${g ? `<button type="button" data-click="openConfirm" data-args="${A('group', g.id, 'deleteGroup')}" class="w-full py-2.5 rounded-2xl bg-err/10 text-err hover:bg-err hover:text-white text-[12px] font-semibold flex items-center justify-center gap-1.5 spring press"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i><span>Delete Group</span></button>` : ''}`;
  } else if (mode === 'editNoteStatus') {
    $('modal-title').textContent = 'Update Note';
    f.innerHTML = `<input id="p-note" maxlength="60" value="${esc(state.profile.note || '')}" placeholder="Share a thought..." class="${ic}"/>
      <p class="text-[11px] text-3 px-1">Shown as a cloud bubble above your avatar (max 60 characters).</p>`;
  } else if (mode === 'editProfile') {
    $('modal-title').textContent = 'Edit Profile';
    f.innerHTML = `<input id="p-name" required value="${esc(state.profile.name)}" placeholder="Name" class="${ic}"/>
      <input id="p-nim" value="${esc(state.profile.nim)}" placeholder="ID / Major" class="${ic}"/>
      <textarea id="p-bio" rows="3" maxlength="160" placeholder="Write a short bio..." class="${ic} resize-none">${esc(state.profile.bio || '')}</textarea>
      ${state.profile.cover ? `<button type="button" data-click="removeProfileCover" class="w-full py-2 rounded-2xl bg-err/10 text-err hover:bg-err hover:text-white text-[12px] font-semibold spring press">Reset Profile Background</button>` : ''}`;
  }
  $('app-modal').classList.replace('hidden', 'flex'); lucide.createIcons();
};
const closeModal = () => $('app-modal').classList.replace('flex', 'hidden');

async function applyModal() {
  const today = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  if (modalMode === 'folder') {
    state.folders.unshift({ id: 'd_' + Date.now(), name: $('m-name').value.trim(), semester: Number($('m-sem').value), color: COLORS[state.folders.length % COLORS.length].id });
  } else if (modalMode === 'file') {
    let fileUrl = '', sizeLabel = '';
    if (pendingFile) {
      if (pendingFile.size > MAX_FILE_BYTES) throw new Error('File too large (max ' + fmtSize(MAX_FILE_BYTES) + ')');
      assertUpload(pendingFile, 'doc');
      fileUrl = await persistMedia(pendingFile, 'files', pendingFile.name);
      sizeLabel = fmtSize(pendingFile.size);
    }
    state.files.unshift({ id: 'f_' + Date.now(), title: $('m-title').value.trim(), folderId: activeFolderId, ext: ($('m-ext').value || 'PDF').toUpperCase(), date: today, fileUrl, sizeLabel });
  } else if (modalMode === 'note') {
    state.notes.unshift({ id: 'n_' + Date.now(), title: $('m-title').value.trim(), content: $('m-body').value.trim(), date: today });
  } else if (modalMode === 'event') {
    state.events.push({ id: 'e_' + Date.now(), title: $('m-title').value.trim(), date: $('m-date').value || selectedDate });
  } else if (modalMode === 'photo') {
    const caption = $('m-title').value.trim();
    let imageData;
    if (pendingPhotoFile) {
      assertUpload(pendingPhotoFile, 'image');
      const dataUrl = await compressImageFile(pendingPhotoFile, 1280, 0.78);
      imageData = await persistMedia(dataUrlToBlob(dataUrl), 'photos', pendingPhotoFile.name.replace(/\.[^/.]+$/, '') + '.jpg');
    } else {
      imageData = svgCard(caption, '#006FFD', '#BF5AF2');
    }
    state.photos.unshift({ id: 'p_' + Date.now(), caption, imageData, createdAt: Date.now() });
  } else if (modalMode === 'video') {
    const url = $('m-url').value.trim();
    if (url && !safeLink(url)) throw new Error('Link must start with https://');
    let videoUrl = '', sizeLabel = '';
    if (pendingVideoFile) {
      if (pendingVideoFile.size > MAX_VIDEO_BYTES) throw new Error('Video too large (max ' + fmtSize(MAX_VIDEO_BYTES) + ')');
      assertUpload(pendingVideoFile, 'video');
      videoUrl = await persistMedia(pendingVideoFile, 'videos', pendingVideoFile.name);
      sizeLabel = fmtSize(pendingVideoFile.size);
    }
    if (!url && !videoUrl) throw new Error('Choose a video file or paste a link');
    state.videos.unshift({ id: 'v_' + Date.now(), title: $('m-title').value.trim(), url, videoUrl, sizeLabel });
  } else if (modalMode === 'newGroup') {
    const id = 'g_' + Date.now();
    const avatar = pendingGroupAvatar ? await persistMedia(dataUrlToBlob(pendingGroupAvatar), 'groups', 'avatar.jpg') : '';
    const createdGroup = { id, name: $('m-name').value.trim(), desc: $('m-desc').value.trim(), avatar, messages: [] };
    state.groups.push(createdGroup);
    activeGroupId = id;
    await syncSharedGroup(createdGroup);
  } else if (modalMode === 'editGroup') {
    const g = state.groups.find((x) => x.id === editingId);
    if (g) {
      g.name = $('m-name').value.trim(); g.desc = $('m-desc').value.trim();
      if (pendingGroupAvatar) {
        const old = g.avatar;
        g.avatar = await persistMedia(dataUrlToBlob(pendingGroupAvatar), 'groups', 'avatar.jpg');
        if (old && old !== g.avatar) deleteMedia(mediaUrlsIn(old));
      }
      await syncSharedGroup(g);
    }
  } else if (modalMode === 'editNoteStatus') {
    state.profile.note = $('p-note').value.trim();
  } else if (modalMode === 'editProfile') {
    state.profile.name = $('p-name').value.trim() || googleName(currentUser) || 'User';
    state.profile.nim = $('p-nim').value.trim();
    state.profile.bio = $('p-bio').value.trim();
  }
}

const submitModal = async (ctx) => {
  const e = ctx.event;
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    await applyModal();
    save(); closeModal(); renderAll(); toast('Saved');
  } catch (err) {
    console.warn(err);
    toast((err && err.message) || 'Could not save');
  } finally {
    if (btn) btn.disabled = false;
  }
};

function renderAll() {
  renderProfile();
  if (activeFolderId) renderDirectory(); else renderHome();
  renderPhotos(); renderVideos(); renderCollab();
  lucide.createIcons();
}

// Whitelist aksi yang boleh dipanggil dari markup (data-click / data-change / data-input / data-submit)
const ACTIONS = Object.freeze({ cancelVoiceNote, closeConfirm, closeDirectory, closeLightbox, closeMemberProfile, closeModal, closeMoveModal, goCalToday, handleFilePick, handleGroupAvatarPick, handlePhotoPick, handleVideoPick, moveFileTo, openConfirm, openDirectory, openLightbox, openMemberProfile, openModal, openMoveModal, removeProfileCover, renderPhotos, restoreTrash, seekVN, selectCalDate, selectGroup, sendChatAttachment, sendChatMessage, setPhotoMonth, shareCollabLink, signInWithGoogle, signOutApp, startVoiceNote, stepCalMonth, stopAndSendVoiceNote, submitModal, switchTab, syncSearch, toggleTheme, toggleVN, uploadProfileImg });
initEvents(ACTIONS);

// Boot
updateNetStatus();
renderAll();
switchTab('home');
runSplashAnimation();
