// Application State: playlists, liked songs, downloads, theme engine, storage cap, CD cover lab.

const STORAGE_KEYS = {
  liked: 'vtm_liked',
  playlists: 'vtm_playlists',
  shelf: 'vtm_shelf_playlists',
  downloads: 'vtm_downloads',
  theme: 'vtm_theme',
  quota: 'vtm_storage_quota_mb',
  autoQueue: 'vtm_auto_queue',
  seeded: 'vtm_seeded_v1'
};

const VALID_THEMES = {
  paper:  { label: 'Tangerine Light', mode: 'light', swatch: '#FF5500' },
  ochre:  { label: 'Solar Light',     mode: 'light', swatch: '#FFB000' },
  cobalt: { label: 'Cobalt Light',    mode: 'light', swatch: '#1D5BFF' },
  night:  { label: 'Crimson Night',   mode: 'dark',  swatch: '#FF2E3B' },
  slate:  { label: 'Ember Night',     mode: 'dark',  swatch: '#FF6B1A' }
};

const STORAGE_CAP_OPTIONS = [50, 150, 500, 1000]; // MB

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

function writeJson(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch (err) {
    console.warn('Storage write warning:', err);
  }
}

// Track cache keyed by track.id
const trackCache = Object.create(null);

function remember(track) {
  if (!track || !track.id) return null;
  const prev = trackCache[track.id] || {};
  const merged = { ...prev, ...track };
  trackCache[track.id] = merged;
  return merged;
}

// Core persistent collections
let likedSongs = readJson(STORAGE_KEYS.liked, []);
let playlists = readJson(STORAGE_KEYS.playlists, []);
let shelfPlaylistIds = readJson(STORAGE_KEYS.shelf, []);
let downloadedTracks = readJson(STORAGE_KEYS.downloads, []);
let currentTheme = localStorage.getItem(STORAGE_KEYS.theme) || 'paper';
if (!VALID_THEMES[currentTheme]) currentTheme = 'paper';

let storageQuotaMB = Number(localStorage.getItem(STORAGE_KEYS.quota)) || 150;
if (!STORAGE_CAP_OPTIONS.includes(storageQuotaMB)) storageQuotaMB = 150;

let autoQueueEnabled = localStorage.getItem(STORAGE_KEYS.autoQueue) !== 'false';
let shuffleOn = false;
let repeatMode = 'off'; // 'off' | 'one' | 'all'

// CD Cover Creator interactive state (single art OR 2x2 4-quadrant mosaic)
const cdCreatorState = {
  mode: 'mosaic', // 'single' | 'mosaic'
  slots: ['', '', '', ''],
  targetPlaylistId: ''
};

// Re-hydrate trackCache from stored items
[...likedSongs, ...downloadedTracks].forEach(remember);
playlists.forEach(p => (p.tracks || []).forEach(remember));

function saveLiked() {
  writeJson(STORAGE_KEYS.liked, likedSongs);
}

function savePlaylists() {
  writeJson(STORAGE_KEYS.playlists, playlists);
}

function saveShelf() {
  writeJson(STORAGE_KEYS.shelf, shelfPlaylistIds);
}

function isOnShelf(pid) {
  return shelfPlaylistIds.includes(pid);
}

function addPlaylistToShelf(pid) {
  if (!pid || shelfPlaylistIds.includes(pid)) return false;
  shelfPlaylistIds.push(pid);
  saveShelf();
  return true;
}

function toggleShelfPlaylist(pid) {
  if (!pid) return false;
  if (shelfPlaylistIds.includes(pid)) {
    shelfPlaylistIds = shelfPlaylistIds.filter(x => x !== pid);
    saveShelf();
    toast('Removed playlist from shelf');
    return false;
  }
  shelfPlaylistIds.push(pid);
  saveShelf();
  toast('Added playlist to shelf');
  return true;
}

function saveDownloads() {
  writeJson(STORAGE_KEYS.downloads, downloadedTracks.filter(t => t && !t.downloading));
}

// One-time purge of any legacy premade demo tracks/playlists from earlier sessions
function purgeLegacyPremadeData() {
  if (localStorage.getItem('vtm_purged_premade_v1')) return;
  const isPremadeTrack = t => t && typeof t.id === 'string' && /^vtm_\d+$/.test(t.id);
  const premadePlaylistIds = new Set(['pl_editorial_1', 'pl_editorial_2']);

  likedSongs = likedSongs.filter(t => !isPremadeTrack(t));
  downloadedTracks = downloadedTracks.filter(t => !isPremadeTrack(t));
  playlists = playlists
    .filter(p => p && !premadePlaylistIds.has(p.id))
    .map(p => ({ ...p, tracks: (p.tracks || []).filter(t => !isPremadeTrack(t)) }));
  shelfPlaylistIds = shelfPlaylistIds.filter(id => !premadePlaylistIds.has(id));

  saveLiked();
  saveDownloads();
  savePlaylists();
  saveShelf();
  localStorage.removeItem(STORAGE_KEYS.seeded);
  localStorage.setItem('vtm_purged_premade_v1', '1');
}

// ---- Likes ----
function isLiked(id) {
  return likedSongs.some(t => t.id === id);
}

function toggleLike(trackOrId) {
  const t = typeof trackOrId === 'string' ? trackCache[trackOrId] : trackOrId;
  if (!t || !t.id) return false;
  remember(t);
  const idx = likedSongs.findIndex(x => x.id === t.id);
  if (idx >= 0) {
    likedSongs.splice(idx, 1);
    saveLiked();
    toast('Removed from Liked Songs');
    return false;
  }
  likedSongs.unshift({
    id: t.id,
    title: t.title,
    artist: t.artist,
    thumbnail: t.thumbnail,
    genre: t.genre,
    majorRgb: t.majorRgb,
    durationSec: t.durationSec
  });
  saveLiked();
  toast('Saved to Liked Songs');
  return true;
}

// ---- Downloads & Storage Quota ----
function trackSizeMB(track) {
  const sec = Number(track && track.durationSec) || 210;
  return Math.max(1.8, Math.round((sec / 60) * 1.4 * 10) / 10);
}

function getStorageUsageMB() {
  const total = downloadedTracks.reduce((sum, t) => sum + (Number(t.sizeMB) || trackSizeMB(t)), 0);
  return Math.round(total * 10) / 10;
}

function isDownloaded(id) {
  return downloadedTracks.some(t => t.id === id && !t.downloading);
}

const downloadsInFlight = new Map(); // id -> { track, progress, status, timer }

function isDownloading(id) {
  return downloadsInFlight.has(id);
}

function getDownloadProgress(id) {
  const job = downloadsInFlight.get(id);
  return job ? Math.max(0, Math.min(100, Number(job.progress) || 0)) : (isDownloaded(id) ? 100 : 0);
}

function getAllDownloadsForView() {
  const active = Array.from(downloadsInFlight.values())
    .map(j => ({ ...j.track, downloading: true, progress: j.progress }))
    .reverse();
  const activeIds = new Set(active.map(t => t.id));
  return [...active, ...downloadedTracks.filter(t => t && !activeIds.has(t.id))];
}

function removeDownloadById(id) {
  if (!id) return false;
  const active = downloadsInFlight.get(id);
  if (active) {
    if (active.timer) clearInterval(active.timer);
    downloadsInFlight.delete(id);
  }
  const idx = downloadedTracks.findIndex(x => x.id === id);
  if (idx >= 0) {
    downloadedTracks.splice(idx, 1);
    saveDownloads();
  }
  if (typeof apiDeleteDownload === 'function') apiDeleteDownload(id);
  toast(active ? 'Download cancelled' : 'Removed downloaded file');
  if (currentScreen === 'downloads' || currentScreen === 'library') renderActiveScreen();
  else if (typeof syncTrackListUI === 'function') syncTrackListUI();
  return true;
}

function finishDownloadJob(t, realSize) {
  const job = downloadsInFlight.get(t.id);
  if (job && job.timer) clearInterval(job.timer);
  downloadsInFlight.delete(t.id);

  if (getStorageUsageMB() + realSize > storageQuotaMB) {
    if (typeof apiDeleteDownload === 'function') apiDeleteDownload(t.id);
    toast(`File (${realSize} MB) exceeds storage cap (${storageQuotaMB} MB)`);
    if (currentScreen === 'downloads' || currentScreen === 'library') renderActiveScreen();
    else if (typeof syncTrackListUI === 'function') syncTrackListUI();
    return;
  }
  if (!isDownloaded(t.id)) {
    downloadedTracks.unshift({
      id: t.id,
      title: t.title,
      artist: t.artist,
      thumbnail: t.thumbnail,
      genre: t.genre,
      majorRgb: t.majorRgb,
      durationSec: t.durationSec,
      sizeMB: realSize
    });
    saveDownloads();
  }
  toast(`Saved offline (${realSize} MB)`);
  if (currentScreen === 'downloads' || currentScreen === 'library') renderActiveScreen();
  else if (typeof syncTrackListUI === 'function') syncTrackListUI();
}

function toggleDownload(trackOrId) {
  const t = typeof trackOrId === 'string' ? trackCache[trackOrId] : trackOrId;
  if (!t || !t.id) return false;
  remember(t);

  if (isDownloaded(t.id) || isDownloading(t.id)) {
    return removeDownloadById(t.id);
  }

  const estMB = trackSizeMB(t);
  if (getStorageUsageMB() + estMB > storageQuotaMB) {
    toast(`Storage cap (${storageQuotaMB} MB) reached — raise cap in Preferences`);
    return false;
  }

  const job = { track: { ...t }, progress: 2, status: 'resolving', timer: null };
  downloadsInFlight.set(t.id, job);
  toast(`Downloading “${t.title}”...`);

  if (currentScreen === 'downloads' || currentScreen === 'library') renderActiveScreen();
  else if (typeof syncTrackListUI === 'function') syncTrackListUI();

  apiDownloadFile(t, true)
    .then(startRes => {
      if (!downloadsInFlight.has(t.id)) return;
      if (startRes && startRes.status === 'done') {
        finishDownloadJob(t, Number(startRes.size_mb) || estMB);
        return;
      }

      let failPollCount = 0;
      job.timer = setInterval(async () => {
        if (!downloadsInFlight.has(t.id)) {
          clearInterval(job.timer);
          return;
        }
        try {
          const st = await apiDownloadProgress(t.id);
          failPollCount = 0;
          if (!downloadsInFlight.has(t.id)) return;
          if (st.status === 'done') {
            finishDownloadJob(t, Number(st.size_mb) || estMB);
            return;
          }
          if (st.status === 'error') {
            clearInterval(job.timer);
            downloadsInFlight.delete(t.id);
            toast(`Download failed: ${st.error || 'Server error'}`);
            if (currentScreen === 'downloads' || currentScreen === 'library') renderActiveScreen();
            else if (typeof syncTrackListUI === 'function') syncTrackListUI();
            return;
          }
          const nextPct = Math.max(job.progress, Math.min(99, Number(st.progress) || 5));
          job.progress = nextPct;
          job.status = st.status || 'downloading';
          if (typeof syncDownloadProgressUI === 'function') syncDownloadProgressUI(t.id, nextPct, job.status);
        } catch (_) {
          if (++failPollCount >= 6) {
            clearInterval(job.timer);
            downloadsInFlight.delete(t.id);
            toast('Download status lost');
            if (currentScreen === 'downloads' || currentScreen === 'library') renderActiveScreen();
            else if (typeof syncTrackListUI === 'function') syncTrackListUI();
          }
        }
      }, 350);
    })
    .catch(err => {
      if (job.timer) clearInterval(job.timer);
      downloadsInFlight.delete(t.id);
      toast(`Download failed: ${err.message || 'Server error'}`);
      if (currentScreen === 'downloads' || currentScreen === 'library') renderActiveScreen();
      else if (typeof syncTrackListUI === 'function') syncTrackListUI();
    });

  return true;
}

function setStorageQuota(mb) {
  const num = Number(mb);
  if (!STORAGE_CAP_OPTIONS.includes(num)) return;
  storageQuotaMB = num;
  localStorage.setItem(STORAGE_KEYS.quota, String(num));
  toast(`Storage cap set to ${num} MB`);
}

// ---- Theme Engine Interface ----
function applyTheme(themeName) {
  const normalized = VALID_THEMES[themeName]
    ? themeName
    : (themeName === 'light' ? 'paper' : themeName === 'dark' ? 'night' : 'paper');

  currentTheme = normalized;
  document.documentElement.dataset.theme = normalized;
  localStorage.setItem(STORAGE_KEYS.theme, normalized);

  const toggleBtn = $('themeQuickToggle');
  if (toggleBtn) {
    const isDark = VALID_THEMES[normalized].mode === 'dark';
    toggleBtn.innerHTML = icon(isDark ? 'sun' : 'moon');
    toggleBtn.setAttribute('aria-label', isDark ? 'Switch to Light mode' : 'Switch to Night mode');
  }
}

function toggleLightNightMode() {
  const isDark = VALID_THEMES[currentTheme] && VALID_THEMES[currentTheme].mode === 'dark';
  applyTheme(isDark ? 'paper' : 'night');
}

function setAutoQueue(enabled) {
  autoQueueEnabled = !!enabled;
  localStorage.setItem(STORAGE_KEYS.autoQueue, String(autoQueueEnabled));
}
