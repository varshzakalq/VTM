// Screens: Home, Search (Stacked Envelopes + CD Slide), Genres, Library (Bookshelf + Envelopes + Downloads + CD Cover Creator + Settings), Liked, Playlist Detail.

let currentScreen = 'home';
let openPlaylistId = null;
let lastResults = [];
let searched = false;
let searchToken = 0;
let highlightedSearchIdx = -1;
const screenHistory = [];

let activeGenreKey = GENRE_CATALOG[0].key;
let genreTracksCache = {};
let activeShelfTrackId = null;
let discoverCache = null;

function greeting() {
  const h = new Date().getHours();
  const timeSalutation = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  const el = $('greeting');
  const raw = el && el.dataset ? String(el.dataset.username || '').trim() : '';
  const name = raw.startsWith('{{') && raw.endsWith('}}') ? '' : raw;
  return name ? `${timeSalutation}, ${name}` : timeSalutation;
}

// ---------- Router ----------

function showScreen(name, playlistId, pushHistory = true) {
  if (pushHistory && (name !== currentScreen || (name === 'playlist' && playlistId !== openPlaylistId))) {
    screenHistory.push({ name: currentScreen, playlistId: openPlaylistId });
    if (screenHistory.length > 25) screenHistory.shift();
  }
  if (name !== 'search') builderPlaylistId = null;
  if (name === 'playlist') openPlaylistId = playlistId;
  currentScreen = name;

  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === 'screen-' + name));
  const navKey = name === 'playlist'
    ? 'home'
    : (name === 'liked' || name === 'downloads')
      ? 'library'
      : (name === 'genre' ? 'genres' : name);
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.nav === navKey));
  const navOrder = { home: 0, search: 1, genres: 2, library: 3 };
  const navBar = document.querySelector('.bottom-nav');
  if (navBar && navKey in navOrder) {
    navBar.style.setProperty('--nav-index', String(navOrder[navKey]));
  }

  renderActiveScreen();
  window.scrollTo(0, 0);
}

function goBackInApp() {
  if (screenHistory.length) {
    const prev = screenHistory.pop();
    showScreen(prev.name, prev.playlistId, false);
    return true;
  }
  if (currentScreen !== 'home') {
    showScreen('home', null, false);
    return true;
  }
  return false;
}

function renderActiveScreen() {
  switch (currentScreen) {
    case 'home':      renderHome(); break;
    case 'search':    renderSearch(); break;
    case 'genres':    renderGenres(); break;
    case 'genre':     renderGenreDetail(); break;
    case 'library':   renderLibrary(); break;
    case 'liked':     renderLiked(); break;
    case 'downloads': renderDownloads(); break;
    case 'playlist':  renderPlaylistDetail(); break;
  }
}

// Updates card playing/liked/queued/downloaded states in place without rebuilding DOM & breaking CSS transitions
function syncTrackListUI() {
  const cur = typeof currentTrack === 'function' ? currentTrack() : null;
  const paused = typeof isPlaying === 'boolean' ? !isPlaying : false;
  document.querySelectorAll('.env-card[data-track-id], .song-card[data-track-id]').forEach(card => {
    const id = card.dataset.trackId;
    if (!id) return;
    const playing = !!(cur && cur.id === id);
    card.classList.toggle('playing', playing);
    const disc = card.querySelector('.env-cd-disc, .song-thumb-cd');
    if (disc) {
      disc.classList.toggle('spinning', playing);
      disc.classList.toggle('paused', playing && paused);
    }

    const qBtn = card.querySelector('[data-action="queue"]');
    if (qBtn) {
      const queued = inQueue(id);
      qBtn.classList.toggle('done', queued);
      qBtn.innerHTML = icon(queued ? 'check' : 'queue-add');
    }

    const lBtn = card.querySelector('[data-action="like"]');
    if (lBtn) {
      const liked = isLiked(id);
      lBtn.classList.toggle('liked', liked);
      lBtn.innerHTML = icon(liked ? 'heart-fill' : 'heart');
    }

    const dBtn = card.querySelector('[data-action="download"]');
    if (dBtn) {
      const downloading = typeof isDownloading === 'function' && isDownloading(id);
      const downloaded = isDownloaded(id);
      if (downloading) {
        const pct = typeof getDownloadProgress === 'function' ? getDownloadProgress(id) : 0;
        dBtn.classList.remove('done');
        dBtn.classList.add('downloading');
        dBtn.setAttribute('aria-label', `Downloading ${pct}%`);
        dBtn.setAttribute('title', `Downloading ${pct}%`);
        dBtn.innerHTML = `
          <svg class="dl-ring" viewBox="0 0 24 24" aria-hidden="true">
            <circle class="dl-ring-bg" cx="12" cy="12" r="9.5" />
            <circle class="dl-ring-fg" cx="12" cy="12" r="9.5" pathLength="100" stroke-dasharray="${pct} 100" />
          </svg>
          <span class="dl-pct">${pct}</span>`;
      } else {
        dBtn.classList.remove('downloading');
        dBtn.classList.toggle('done', downloaded);
        dBtn.setAttribute('aria-label', 'Download');
        dBtn.setAttribute('title', 'Download');
        dBtn.innerHTML = icon(downloaded ? 'check' : 'download');
      }
    }

    const bBtn = card.querySelector('[data-action="builder-toggle"]');
    if (bBtn && builderPlaylistId) {
      const added = playlistHas(builderPlaylistId, id);
      bBtn.classList.toggle('done', added);
      bBtn.innerHTML = icon(added ? 'check' : 'plus');
    }
  });
}

// ---------- Home ----------

let discoverRefreshStarted = false;

function paintRemoteGrid(remoteGrid, list) {
  if (!list || !list.length) {
    remoteGrid.innerHTML = '<div class="empty" style="width:100%">No recommendations loaded yet.</div>';
    return;
  }
  remoteGrid.innerHTML = list.map(discoverCardHTML).join('');
  list.forEach(t => {
    extractPosterColor(t, rgb => {
      const card = remoteGrid.querySelector(`[data-poster-id="${CSS.escape(t.id)}"]`);
      if (card) card.style.setProperty('--poster-rgb', rgb);
    });
  });
}

async function renderHome() {
  $('greeting').textContent = greeting();
  $('playlist-count').textContent = playlists.length;
  $('playlist-grid').innerHTML = playlists.map(playlistTileHTML).join('') + newPlaylistTileHTML();

  const remoteGrid = $('remote-grid');
  if (!discoverCache) {
    const cached = typeof getCachedDiscover === 'function' ? getCachedDiscover() : [];
    if (cached.length) {
      discoverCache = cached;
      paintRemoteGrid(remoteGrid, discoverCache);
    } else {
      remoteGrid.innerHTML = '<div class="loading" style="width:100%">Loading curated pressings...</div>';
    }
  } else {
    paintRemoteGrid(remoteGrid, discoverCache);
  }

  if (!discoverRefreshStarted) {
    discoverRefreshStarted = true;
    const fresh = await apiDiscover();
    if (fresh && fresh.length) {
      discoverCache = fresh;
      if (currentScreen === 'home') paintRemoteGrid($('remote-grid'), discoverCache);
    } else if (!discoverCache || !discoverCache.length) {
      discoverCache = [];
      if (currentScreen === 'home') paintRemoteGrid($('remote-grid'), discoverCache);
    }
  }
}

// ---------- Search + Stacked Envelopes ----------

function enterBuilder(pid) {
  showScreen('search');
  builderPlaylistId = pid;
  renderSearch();
  $('searchInput').focus();
}

function exitBuilder() {
  builderPlaylistId = null;
  showScreen('home');
}

function renderBuilderBanner() {
  const el = $('builderBanner');
  const p = builderPlaylistId ? getPlaylist(builderPlaylistId) : null;
  if (!p) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  const qn = queue.length;
  el.innerHTML = `
    <div class="bb-info">
      <span class="bb-label">Adding to</span>
      <span class="bb-name">${escapeHtml(p.name)}<span class="bb-count">${p.tracks.length} song${p.tracks.length === 1 ? '' : 's'}</span></span>
    </div>
    <div class="bb-actions">
      <button class="pill" data-action="pl-add-queue" ${qn ? '' : 'disabled'}>${icon('queue-add')}Add queue${qn ? ` (${qn})` : ''}</button>
      <button class="pill primary" data-action="builder-done">Done</button>
    </div>`;
}

function hydrateEnvelopeColors(tracks) {
  const container = $('search-results');
  if (!container) return;
  tracks.forEach(t => {
    extractPosterColor(t, rgb => {
      const card = container.querySelector(`.env-card[data-track-id="${CSS.escape(t.id)}"]`);
      if (card) card.style.setProperty('--poster-rgb', rgb);
    });
  });
}

function setHighlightedEnvelope(idx) {
  highlightedSearchIdx = idx;
  const cards = document.querySelectorAll('#search-results .env-card');
  cards.forEach((c, i) => c.classList.toggle('highlighted', i === idx));
}

function renderSearchResults() {
  const el = $('search-results');
  const hint = $('searchStackHint');
  if (!searched) {
    if (hint) hint.hidden = true;
    el.innerHTML = '';
    return;
  }

  const list = lastResults || [];
  if (!list.length) {
    if (hint) hint.hidden = true;
    el.innerHTML = '<div class="empty">No songs found. Try another search.</div>';
    return;
  }

  if (hint) hint.hidden = false;
  if (highlightedSearchIdx >= list.length) highlightedSearchIdx = -1;
  const ctx = {
    builderId: builderPlaylistId,
    highlightedIndex: highlightedSearchIdx,
    total: list.length
  };
  el.innerHTML = list.map((t, i) => searchEnvelopeHTML(t, ctx, i)).join('');
  hydrateEnvelopeColors(list);
}

function renderSearch() {
  renderBuilderBanner();
  renderSearchResults();
}

async function doSearch() {
  const query = $('searchInput').value.trim();
  if (!query) {
    searched = false;
    lastResults = [];
    highlightedSearchIdx = -1;
    renderSearchResults();
    return;
  }
  const my = ++searchToken;
  $('search-results').innerHTML = '<div class="loading">Searching archive...</div>';
  try {
    const songs = await apiSearch(query);
    if (my !== searchToken) return;
    lastResults = songs;
    searched = true;
    highlightedSearchIdx = -1;
    renderSearchResults();
  } catch (err) {
    if (my !== searchToken) return;
    $('search-results').innerHTML = `<div class="error">Search failed: ${escapeHtml(err.message)}</div>`;
  }
}

// ---------- Genres ----------

function hydrateSongStackColors(container, tracks) {
  if (!container || !tracks) return;
  tracks.forEach(t => {
    extractPosterColor(t, rgb => {
      const card = container.querySelector(`.song-card[data-track-id="${CSS.escape(t.id)}"]`);
      if (card) card.style.setProperty('--poster-rgb', rgb);
    });
  });
}

function renderGenres() {
  const container = $('genres-content');
  const sleevesHTML = GENRE_CATALOG.map(g => {
    const discArt = fallbackPoster({ id: g.key, title: g.label, artist: 'Genre' });
    return `
      <button class="genre-sleeve"
              data-genre="${escapeHtml(g.key)}"
              style="--g-color:${g.color}">
        <div class="genre-swatch"></div>
        <div>
          <div class="genre-name">${escapeHtml(g.label)}</div>
          <div class="genre-count">${escapeHtml(g.desc)}</div>
        </div>
        ${cdDiscHTML(discArt, 'genre-mini-cd')}
      </button>`;
  }).join('');

  container.innerHTML = `<div class="genre-grid">${sleevesHTML}</div>`;
}

async function renderGenreDetail() {
  const screenEl = $('screen-genre');
  const activeGenre = GENRE_CATALOG.find(g => g.key === activeGenreKey) || GENRE_CATALOG[0];

  screenEl.innerHTML = `
    <div class="screen-head">
      <button class="icon-circle" data-action="go-genres" aria-label="Back to Genres">${icon('back')}</button>
      <div>
        <span class="section-eyebrow">Genre Pressing</span>
        <h2 class="screen-title">${escapeHtml(activeGenre.label)}</h2>
        <p class="screen-sub">${escapeHtml(activeGenre.desc)}</p>
      </div>
    </div>
    <div id="genre-detail-body"><div class="loading">Loading ${escapeHtml(activeGenre.label)} tracks...</div></div>`;

  if (!genreTracksCache[activeGenreKey]) {
    genreTracksCache[activeGenreKey] = await apiGenreTracks(activeGenreKey);
    if (currentScreen !== 'genre') return;
  }

  const tracks = genreTracksCache[activeGenreKey] || [];
  const body = $('genre-detail-body');
  if (!body) return;
  body.innerHTML = `
    ${tracks.length ? `<div class="head-actions"><button class="pill primary" data-action="play-genre" data-genre-key="${escapeHtml(activeGenre.key)}">${icon('play')}Play all</button></div>` : ''}
    <div class="song-list">
      ${tracks.length ? tracks.map((t, i) => trackTileHTML(t, { total: tracks.length }, i)).join('') : '<div class="empty">No tracks found for this genre yet.</div>'}
    </div>`;
  hydrateSongStackColors(body, tracks);
}

// ---------- Library (Bookshelf + Envelope Collections + Downloads + CD Cover Creator + Settings) ----------

const ENVELOPE_PALETTE = [
  { color: '#FFD400', ink: '#14120D' },
  { color: '#1D5BFF', ink: '#FFFFFF' },
  { color: '#FF5500', ink: '#FFFFFF' },
  { color: '#12B76A', ink: '#FFFFFF' },
  { color: '#FF2E3B', ink: '#FFFFFF' }
];

function getLibraryArtPool() {
  const map = new Map();
  [...downloadedTracks, ...likedSongs].forEach(t => {
    if (t && t.id && !map.has(t.id)) map.set(t.id, t);
  });
  playlists.forEach(p => (p.tracks || []).forEach(t => {
    if (t && t.id && !map.has(t.id)) map.set(t.id, t);
  }));
  return Array.from(map.values());
}

function getCdCreatorArt() {
  const pool = getLibraryArtPool().map(thumbOf);
  const fallback = pool[0] || fallbackPoster({ title: 'VTM', artist: 'Custom CD' });
  if (cdCreatorState.mode === 'single') {
    return cdCreatorState.slots[0] || fallback;
  }
  return [0, 1, 2, 3].map(i => cdCreatorState.slots[i] || pool[i % Math.max(1, pool.length)] || fallback);
}

function openShelfPlaylist(pid) {
  if (!pid) return;
  const p = getPlaylist(pid);
  if (!p) return;
  activeShelfTrackId = pid;

  const shelf = $('library-bookshelf');
  const target = shelf ? shelf.querySelector(`.book-spine[data-pid="${CSS.escape(pid)}"]`) : null;
  if (shelf && target) {
    shelf.querySelectorAll('.book-spine[data-pid]').forEach(sp => {
      sp.classList.toggle('open', sp.dataset.pid === pid);
    });
    target.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }

  if (p.tracks && p.tracks.length) {
    playList(p.tracks);
  }
  setTimeout(() => {
    showScreen('playlist', pid);
  }, 260);
}

let ytdlpStatusCache = { version: 'checking...', source: '', ytmusicapi_version: '', ytmusicapi_source: '' };

function formatEngineStatus(st) {
  const s = st || ytdlpStatusCache;
  const yt = `yt-dlp ${s.version || 'unknown'}${s.source === 'runtime-update' ? ' (auto)' : ''}`;
  const ym = s.ytmusicapi_version ? ` · ytmusicapi ${s.ytmusicapi_version}${s.ytmusicapi_source === 'runtime-update' ? ' (auto)' : ''}` : '';
  return yt + ym;
}

function preferencesHTML() {
  const usedMB = getStorageUsageMB();
  const usagePct = Math.min(100, Math.round((usedMB / storageQuotaMB) * 100));

  const themeChips = Object.entries(VALID_THEMES).map(([key, cfg]) => `
    <button type="button" class="theme-chip ${currentTheme === key ? 'active' : ''}" data-action="set-theme" data-theme-name="${key}">
      <span class="theme-dot" style="background:${cfg.swatch}"></span>
      <span>${escapeHtml(cfg.label)}</span>
    </button>`).join('');

  const quotaButtons = STORAGE_CAP_OPTIONS.map(mb => `
    <button type="button" class="seg-btn ${storageQuotaMB === mb ? 'active' : ''}" data-action="set-quota" data-mb="${mb}">
      ${mb >= 1000 ? '1 GB' : `${mb} MB`}
    </button>`).join('');

  return `
    <div class="settings-card" style="padding:4px 0 0;border:0;background:transparent">
      <div class="setting-row">
        <div class="setting-label">
          <span>Appearance Theme</span>
          <span>${escapeHtml(VALID_THEMES[currentTheme].label)}</span>
        </div>
        <div class="theme-pills">${themeChips}</div>
      </div>
      <div class="setting-row">
        <div class="setting-label">
          <span>Local Storage Quota</span>
          <span>${usedMB} MB / ${storageQuotaMB >= 1000 ? '1 GB' : storageQuotaMB + ' MB'} used</span>
        </div>
        <div class="quota-bar"><div class="quota-fill" style="width:${usagePct}%"></div></div>
        <div class="segmented" role="group" aria-label="Storage quota cap">
          ${quotaButtons}
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-label">
          <span>Auto-Updating Engines</span>
          <span id="ytdlpVersionLabel">${escapeHtml(formatEngineStatus(ytdlpStatusCache))}</span>
        </div>
        <button type="button" class="pill" data-action="update-ytdlp" id="ytdlpUpdateBtn">
          Check &amp; Update Engines
        </button>
      </div>
      ${window.VtmAndroid ? `
      <div class="setting-row">
        <div class="setting-label">
          <span>Floating Dynamic Island</span>
          <span>${window.VtmAndroid.canDrawOverlays() ? 'Overlay Allowed' : 'Permission Needed'}</span>
        </div>
        <div style="display:flex;gap:8px">
          <button type="button" class="pill primary" style="flex:1" data-action="show-island">Show / Enable Island</button>
          <button type="button" class="pill" data-action="hide-island">Hide</button>
        </div>
      </div>` : ''}
    </div>`;
}

function openPreferencesSheet() {
  openSheet('Preferences', preferencesHTML());
  if (typeof apiYtdlpStatus === 'function') {
    apiYtdlpStatus().then(st => {
      ytdlpStatusCache = st || ytdlpStatusCache;
      const lbl = $('ytdlpVersionLabel');
      if (lbl) lbl.textContent = formatEngineStatus(ytdlpStatusCache);
    });
  }
}

function renderLibrary() {
  const container = $('library-content');

  // 1. Bookshelf (initially empty; populated by playlists added via +)
  const shelfPlaylists = shelfPlaylistIds.map(getPlaylist).filter(Boolean);
  const spinesHTML = shelfPlaylists.length
    ? shelfPlaylists.map((p, i) => bookshelfSpineHTML(p, i, p.id === activeShelfTrackId)).join('') + bookshelfAddSpineHTML()
    : bookshelfAddSpineHTML() + '<p class="bookshelf-empty-note">Your shelf is empty. Tap + to add playlists.</p>';

  // 2. 3D Envelope Collections (Liked Songs + Downloaded Files + Saved Playlists)
  const likedImages = likedSongs.slice(0, 3).map(thumbOf);
  const likedEnvelope = envelopeCollectionHTML({
    action: 'open-liked',
    title: 'Liked Songs',
    countLabel: `${likedSongs.length} song${likedSongs.length === 1 ? '' : 's'}`,
    images: likedImages,
    color: '#FF3B30',
    ink: '#FFFFFF',
    iconName: 'heart-fill'
  });

  const dlAll = typeof getAllDownloadsForView === 'function' ? getAllDownloadsForView() : downloadedTracks;
  const dlImages = dlAll.slice(0, 3).map(thumbOf);
  const downloadsEnvelope = envelopeCollectionHTML({
    action: 'open-downloads',
    title: 'Downloaded Files',
    countLabel: `${dlAll.length} file${dlAll.length === 1 ? '' : 's'}`,
    images: dlImages,
    color: '#0EA86B',
    ink: '#FFFFFF',
    iconName: 'download'
  });

  const playlistEnvelopes = playlists.map((p, idx) => {
    const pal = ENVELOPE_PALETTE[idx % ENVELOPE_PALETTE.length];
    return envelopeCollectionHTML({
      action: 'open-playlist',
      pid: p.id,
      title: p.name,
      countLabel: `${p.tracks.length} song${p.tracks.length === 1 ? '' : 's'}`,
      images: playlistCoverImages(p),
      color: pal.color,
      ink: pal.ink,
      iconName: 'folder'
    });
  }).join('');

  // 3. Custom CD Cover Creator (Single Art OR 2x2 4-quadrant Mosaic)
  const previewArt = getCdCreatorArt();
  const slotCount = cdCreatorState.mode === 'single' ? 1 : 4;
  const slotsPool = getLibraryArtPool().map(thumbOf);
  const slotsHTML = Array.from({ length: slotCount }, (_, i) => {
    const img = cdCreatorState.slots[i] || slotsPool[i % Math.max(1, slotsPool.length)] || '';
    return `
      <button type="button" class="cd-slot-btn ${img ? 'has-img' : ''}" data-action="cd-cycle-slot" data-slot="${i}" title="Tap to cycle artwork">
        ${img ? `<img src="${escapeHtml(img)}" alt="">` : ''}
        <span>${cdCreatorState.mode === 'single' ? 'Cover Art' : `Q${i + 1}`}</span>
      </button>`;
  }).join('');

  if (!cdCreatorState.targetPlaylistId && playlists[0]) {
    cdCreatorState.targetPlaylistId = playlists[0].id;
  }
  const playlistOptions = playlists.length
    ? playlists.map(p => `<option value="${escapeHtml(p.id)}" ${p.id === cdCreatorState.targetPlaylistId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')
    : '<option value="">Create a playlist first</option>';

  container.innerHTML = `
    <!-- Bookshelf Section -->
    <section class="bookshelf-wrap" aria-label="Curated bookshelf">
      <div class="bookshelf-header">
        <h3>Playlist Bookshelf</h3>
        <button type="button" class="mini-pill" data-action="shelf-add" aria-label="Add playlist to shelf">+ Add</button>
      </div>
      <div class="bookshelf-scroll" id="library-bookshelf">${spinesHTML}</div>
      <div class="shelf-ledge" aria-hidden="true"></div>
    </section>

    <!-- 3D Envelopes Section (Liked Songs + Downloaded Files + Saved Playlists) -->
    <div class="section-head">
      <div>
        <span class="section-eyebrow">Saved Envelopes</span>
        <h3>Collections &amp; Downloads</h3>
      </div>
      <button class="mini-pill" data-action="new-playlist">+ New</button>
    </div>
    <div class="envelope-grid">
      ${likedEnvelope}
      ${downloadsEnvelope}
      ${playlistEnvelopes}
    </div>

    <!-- Custom CD Cover Creator Interface -->
    <div class="section-head">
      <div>
        <span class="section-eyebrow">Press Lab</span>
        <h3>Custom CD Cover Creator</h3>
      </div>
    </div>
    <div class="cd-creator-card" id="cdCreator">
      <div class="cd-creator-top">
        ${cdDiscHTML(previewArt, 'cd-creator-preview', false)}
        <div class="cd-creator-controls">
          <div class="segmented" role="group" aria-label="CD cover layout">
            <button type="button" class="seg-btn ${cdCreatorState.mode === 'single' ? 'active' : ''}" data-action="cd-mode" data-mode="single">
              ${icon('image')}Single Art
            </button>
            <button type="button" class="seg-btn ${cdCreatorState.mode === 'mosaic' ? 'active' : ''}" data-action="cd-mode" data-mode="mosaic">
              ${icon('collage')}2×2 Mosaic
            </button>
          </div>
          <div class="cd-slots-grid ${cdCreatorState.mode === 'single' ? 'single-mode' : ''}">
            ${slotsHTML}
          </div>
          <label class="mini-pill" style="display:inline-flex;align-items:center;gap:6px;width:max-content;cursor:pointer">
            ${icon('plus')} Upload custom image
            <input type="file" id="cdUploadInput" accept="image/*" hidden>
          </label>
        </div>
      </div>
      <div class="cd-creator-footer">
        <select class="cd-select" id="cdTargetPlaylist" aria-label="Target playlist">
          ${playlistOptions}
        </select>
        <button type="button" class="pill primary" data-action="cd-apply" ${playlists.length ? '' : 'disabled'}>
          Apply CD Cover
        </button>
      </div>
    </div>
  `;
}

// ---------- Downloaded Files Detail ----------

function syncDownloadProgressUI(id, pct, status) {
  if (!id) return;
  const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  const blurPx = Math.max(0, 12 * (1 - clamped / 100)).toFixed(2);
  const safeId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/"/g, '\\"');

  document.querySelectorAll(`[data-action="download"][data-id="${safeId}"]`).forEach(btn => {
    if (status === 'downloading') {
      btn.classList.remove('done');
      btn.classList.add('downloading');
      btn.setAttribute('aria-label', `Downloading ${clamped}%`);
      btn.setAttribute('title', `Downloading ${clamped}%`);
      const fg = btn.querySelector('.dl-ring-fg');
      const pctEl = btn.querySelector('.dl-pct');
      if (fg && pctEl) {
        fg.setAttribute('stroke-dasharray', `${clamped} 100`);
        pctEl.textContent = String(clamped);
      } else {
        btn.innerHTML = `
          <svg class="dl-ring" viewBox="0 0 24 24" aria-hidden="true">
            <circle class="dl-ring-bg" cx="12" cy="12" r="9.5" />
            <circle class="dl-ring-fg" cx="12" cy="12" r="9.5" pathLength="100" stroke-dasharray="${clamped} 100" />
          </svg>
          <span class="dl-pct">${clamped}</span>`;
      }
    }
  });

  document.querySelectorAll(`.song-card[data-track-id="${safeId}"]`).forEach(card => {
    if (status === 'downloading') {
      card.classList.add('downloading');
      card.style.setProperty('--dl-pct', String(clamped));
      card.style.setProperty('--dl-blur', `${blurPx}px`);
      const lbl = card.querySelector('.dl-prog-label');
      if (lbl) lbl.textContent = `Downloading ${clamped}%`;
      const fill = card.querySelector('.dl-prog-fill');
      if (fill) fill.style.width = `${clamped}%`;
    } else {
      card.classList.remove('downloading');
      card.style.removeProperty('--dl-blur');
      card.style.removeProperty('--dl-pct');
    }
  });
}
window.syncDownloadProgressUI = syncDownloadProgressUI;

function renderDownloads() {
  const list = typeof getAllDownloadsForView === 'function' ? getAllDownloadsForView() : downloadedTracks;
  const n = list.length;
  const dlCount = downloadedTracks.length;
  const usedMB = getStorageUsageMB();
  $('screen-downloads').innerHTML = `
    <div class="screen-head">
      <button class="icon-circle" data-action="go-library" aria-label="Back to Library">${icon('back')}</button>
      <div>
        <span class="section-eyebrow">Envelope</span>
        <h2 class="screen-title">Downloaded Files</h2>
        <p class="screen-sub">${n} file${n === 1 ? '' : 's'} · ${usedMB} MB / ${storageQuotaMB >= 1000 ? '1 GB' : storageQuotaMB + ' MB'}${n ? ' · Hold any song to delete' : ''}</p>
      </div>
    </div>
    ${dlCount ? `<div class="head-actions"><button class="pill primary" data-action="play-downloads">${icon('play')}Play all</button></div>` : ''}
    <div class="song-list">
      ${n ? list.map((t, i) => trackTileHTML(t, { total: n, allowDelete: true }, i)).join('') : '<div class="empty">No downloaded files yet. Tap the download icon on any song.</div>'}
    </div>`;
  hydrateSongStackColors($('screen-downloads'), list);
}

// ---------- Liked Songs Detail ----------

function renderLiked() {
  const n = likedSongs.length;
  $('screen-liked').innerHTML = `
    <div class="screen-head">
      <button class="icon-circle" data-action="go-library" aria-label="Back to Library">${icon('back')}</button>
      <div>
        <span class="section-eyebrow">Envelope</span>
        <h2 class="screen-title">Liked Songs</h2>
        <p class="screen-sub">${n} song${n === 1 ? '' : 's'}</p>
      </div>
    </div>
    ${n ? `<div class="head-actions"><button class="pill primary" data-action="play-liked">${icon('play')}Play all</button></div>` : ''}
    <div class="song-list">
      ${n ? likedSongs.map((t, i) => trackTileHTML(t, { total: n }, i)).join('') : '<div class="empty">No liked songs yet. Tap the heart on any song.</div>'}
    </div>`;
  hydrateSongStackColors($('screen-liked'), likedSongs);
}

// ---------- Playlist Detail ----------

function renderPlaylistDetail() {
  const p = getPlaylist(openPlaylistId);
  if (!p) { showScreen('home'); return; }
  const n = p.tracks.length;
  const pid = escapeHtml(p.id);
  const coverPics = playlistCoverImages(p);
  const cdBadge = cdDiscHTML(coverPics.length >= 4 ? coverPics : (coverPics[0] || fallbackPoster({ title: p.name, artist: 'Playlist' })), 'song-thumb-cd');

  $('screen-playlist').innerHTML = `
    <div class="screen-head">
      <button class="icon-circle" data-action="go-home" aria-label="Back">${icon('back')}</button>
      ${cdBadge}
      <div style="min-width:0">
        <span class="section-eyebrow">Playlist Pressing</span>
        <h2 class="screen-title">${escapeHtml(p.name)}</h2>
        <p class="screen-sub">${n} song${n === 1 ? '' : 's'}</p>
      </div>
    </div>
    <div class="head-actions">
      ${n ? `<button class="pill primary" data-action="play-playlist" data-pid="${pid}">${icon('play')}Play all</button>` : ''}
      <button class="pill" data-action="builder-open" data-pid="${pid}">${icon('plus')}Add songs</button>
      <button class="pill danger" data-action="delete-playlist" data-pid="${pid}" aria-label="Delete playlist">${icon('trash')}Delete</button>
    </div>
    <div class="song-list">
      ${n ? p.tracks.map((t, i) => trackTileHTML(t, { playlistId: p.id, total: n }, i)).join('') : '<div class="empty">This playlist is empty. Tap “Add songs”.</div>'}
    </div>`;
  hydrateSongStackColors($('screen-playlist'), p.tracks);
}
