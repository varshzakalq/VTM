// Backend API wrapper aligned strictly with Flask routes.py + fast client caching & offline downloads.

const GENRE_CATALOG = [
  { key: 'indie',      label: 'Indie',        color: '#FF5500', desc: 'Indie pop, alt rock & bedroom tapes' },
  { key: 'pop',        label: 'Pop Hits',     color: '#FF2E3B', desc: 'Chart toppers & crisp vocal hooks' },
  { key: 'lofi',       label: 'Lo-Fi Beats',  color: '#FFB000', desc: 'Chill study tapes & dusty chords' },
  { key: 'hiphop',     label: 'Hip-Hop',      color: '#1D5BFF', desc: 'Rap, desi hip-hop & heavy 808s' },
  { key: 'hindi',      label: 'Hindi',        color: '#FF6B1A', desc: 'Latest Bollywood & Hindi indie' },
  { key: 'english',    label: 'English',      color: '#0094FF', desc: 'Global hits & new English releases' },
  { key: 'punjabi',    label: 'Punjabi',      color: '#12B76A', desc: 'Punjabi pop & high-energy bangers' },
  { key: 'rock',       label: 'Rock',         color: '#E6222E', desc: 'Classic riffs & modern rock anthems' },
  { key: 'romantic',   label: 'Romantic',     color: '#FF4F38', desc: 'Love ballads & late-night melodies' },
  { key: 'retro',      label: 'Retro 90s',    color: '#D97706', desc: 'Timeless classics & golden-era cuts' },
  { key: 'tamil',      label: 'Tamil',        color: '#0EA86B', desc: 'Latest Tamil soundtracks & hits' },
  { key: 'telugu',     label: 'Telugu',       color: '#2563EB', desc: 'Trending Telugu hits & scores' },
  { key: 'kpop',       label: 'K-Pop',        color: '#FF3B30', desc: 'Seoul dance pop & idol releases' },
  { key: 'workout',    label: 'Workout',      color: '#FF7A00', desc: 'High-tempo gym & running fuel' },
  { key: 'devotional', label: 'Devotional',   color: '#C67D19', desc: 'Bhakti, chants & peaceful morning ragas' }
];

const DISCOVER_CACHE_KEY = 'vtm_discover_cache';
const STREAM_CACHE_TTL_MS = 35 * 60 * 1000;
const streamUrlCache = new Map(); // id -> { ts, data }
const streamInFlight = new Map(); // id -> Promise

async function fetchJsonSafe(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.fromServer = true;
    throw err;
  }
  return data;
}

async function apiSearch(query) {
  const data = await fetchJsonSafe(`/api/search?q=${encodeURIComponent(query)}`);
  const list = Array.isArray(data) ? data : (data.results || data.tracks || []);
  list.forEach(remember);
  return list;
}

async function apiRelated(videoId) {
  try {
    const data = await fetchJsonSafe(`/api/related?id=${encodeURIComponent(videoId)}`);
    const list = Array.isArray(data) ? data : (data.tracks || data.results || []);
    list.forEach(remember);
    return list;
  } catch (_) {
    return [];
  }
}

function trackQueryParams(videoId, trackMeta) {
  const meta = trackMeta || (typeof trackCache !== 'undefined' ? trackCache[videoId] : null) || {};
  const qs = new URLSearchParams();
  if (meta.title) qs.set('title', meta.title);
  if (meta.artist) qs.set('artist', meta.artist);
  return qs;
}

function apiAudioFallbackUrl(track, refresh = true) {
  const id = typeof track === 'string' ? track : (track && track.id);
  const meta = typeof track === 'object' ? track : null;
  const qs = trackQueryParams(id, meta);
  if (refresh) qs.set('refresh', '1');
  const q = qs.toString();
  return `/api/audio/${encodeURIComponent(id)}${q ? `?${q}` : ''}`;
}

async function apiStream(videoId, trackMeta = null) {
  if (typeof isDownloaded === 'function' && isDownloaded(videoId)) {
    return { stream_url: `/api/offline/${encodeURIComponent(videoId)}`, offline: true };
  }

  const cached = streamUrlCache.get(videoId);
  if (cached && (Date.now() - cached.ts < STREAM_CACHE_TTL_MS)) {
    return cached.data;
  }

  if (streamInFlight.has(videoId)) {
    return streamInFlight.get(videoId);
  }

  const qs = trackQueryParams(videoId, trackMeta);
  qs.set('id', videoId);

  const p = (async () => {
    try {
      const data = await fetchJsonSafe(`/api/stream?${qs.toString()}`);
      if (data && data.stream_url) {
        streamUrlCache.set(videoId, { ts: Date.now(), data });
        return data;
      }
      return { error: (data && data.error) || 'No stream_url returned' };
    } catch (err) {
      return { error: err.message || 'Stream unavailable' };
    } finally {
      streamInFlight.delete(videoId);
    }
  })();

  streamInFlight.set(videoId, p);
  return p;
}

function apiPrefetchStream(videoId) {
  if (!videoId || streamUrlCache.has(videoId) || streamInFlight.has(videoId)) return;
  if (typeof isDownloaded === 'function' && isDownloaded(videoId)) return;
  apiStream(videoId).catch(() => {});
}

function getCachedDiscover() {
  try {
    const raw = localStorage.getItem(DISCOVER_CACHE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    if (Array.isArray(list)) {
      list.forEach(item => { if (item && item.artist) remember(item); });
      return list;
    }
  } catch (_) {}
  return [];
}

async function apiDiscover() {
  try {
    const data = await fetchJsonSafe('/api/discover');
    const list = Array.isArray(data) ? data : (data.tracks || data.results || []);
    list.forEach(item => {
      if (item && item.artist) remember(item);
    });
    if (list.length) {
      try { localStorage.setItem(DISCOVER_CACHE_KEY, JSON.stringify(list)); } catch (_) {}
    }
    return list;
  } catch (_) {
    return getCachedDiscover();
  }
}

async function apiRemotePlaylist(pid) {
  const data = await fetchJsonSafe(`/api/playlist/${encodeURIComponent(pid)}`);
  const tracks = Array.isArray(data.tracks) ? data.tracks : [];
  tracks.forEach(remember);
  return tracks;
}

async function apiGenreTracks(genreKey) {
  try {
    const data = await fetchJsonSafe(`/api/genre/${encodeURIComponent(genreKey)}`);
    const list = Array.isArray(data) ? data : (data.tracks || data.results || []);
    list.forEach(remember);
    return list;
  } catch (_) {
    return [];
  }
}

async function apiDownloadFile(track, isAsync = true) {
  return fetchJsonSafe('/api/download', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: track.id,
      title: track.title || '',
      artist: track.artist || '',
      async: !!isAsync
    })
  });
}

async function apiDownloadProgress(videoId) {
  return fetchJsonSafe(`/api/download/progress/${encodeURIComponent(videoId)}`);
}

async function apiDeleteDownload(videoId) {
  try {
    await fetch(`/api/download/${encodeURIComponent(videoId)}`, { method: 'DELETE' });
  } catch (_) {}
}

async function apiYtdlpStatus() {
  try {
    return await fetchJsonSafe('/api/ytdlp/status');
  } catch (_) {
    return { version: 'offline', source: 'unknown' };
  }
}

async function apiYtdlpUpdate() {
  return fetchJsonSafe('/api/ytdlp/update', { method: 'POST' });
}
