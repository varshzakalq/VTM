// Main bootstrap & delegated event bindings.

// ---- Navigation ----
document.querySelectorAll('.nav-btn[data-nav]').forEach(btn => {
  btn.addEventListener('click', () => {
    showScreen(btn.dataset.nav);
  });
});

// ---- Search triggers ----
$('searchBtn').addEventListener('click', doSearch);
$('searchInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') doSearch();
});

// ---- Delegated Genre & Action Handlers ----
document.addEventListener('click', e => {
  // 1. Genre selection ([data-genre]) -> open dedicated Genre detail window
  const genreEl = e.target.closest('[data-genre]');
  if (genreEl) {
    activeGenreKey = genreEl.dataset.genre;
    showScreen('genre');
    return;
  }

  // 2. Action buttons / triggers ([data-action])
  const actEl = e.target.closest('[data-action]');
  if (actEl) {
    const action = actEl.dataset.action;
    const id = actEl.dataset.id;
    const pid = actEl.dataset.pid;

    switch (action) {
      case 'play': {
        e.stopPropagation();
        const envCard = actEl.closest('.env-card[data-env-index]');
        if (envCard) {
          const idx = Number(envCard.dataset.envIndex);
          if (!Number.isNaN(idx)) setHighlightedEnvelope(idx);
        }
        const t = trackCache[id];
        if (t) {
          const cur = currentTrack();
          if (cur && cur.id === t.id) togglePlayPause();
          else playNow(t);
        }
        return;
      }
      case 'queue': {
        e.stopPropagation();
        const t = trackCache[id];
        if (t) addToQueue(t);
        return;
      }
      case 'like': {
        e.stopPropagation();
        const t = trackCache[id] || id;
        toggleLike(t);
        syncPlayerActionButtons();
        if (currentScreen === 'liked' || currentScreen === 'library') renderActiveScreen();
        else syncTrackListUI();
        return;
      }
      case 'pick-playlist': {
        e.stopPropagation();
        if (id) openPickSheet({ kind: 'track', id });
        return;
      }
      case 'download': {
        e.stopPropagation();
        const t = trackCache[id] || id;
        toggleDownload(t);
        if (currentScreen === 'downloads' || currentScreen === 'library') renderActiveScreen();
        else syncTrackListUI();
        return;
      }
      case 'delete-download': {
        e.stopPropagation();
        if (id && typeof removeDownloadById === 'function') removeDownloadById(id);
        return;
      }
      case 'builder-toggle': {
        e.stopPropagation();
        if (!builderPlaylistId || !id) return;
        if (playlistHas(builderPlaylistId, id)) {
          removeTrackFromPlaylist(builderPlaylistId, id);
          toast('Removed from playlist');
        } else {
          addTracksToPlaylist(builderPlaylistId, [trackCache[id]]);
          toast('Added to playlist');
        }
        renderBuilderBanner();
        syncTrackListUI();
        return;
      }
      case 'builder-open': {
        if (pid) enterBuilder(pid);
        return;
      }
      case 'builder-done': {
        const target = builderPlaylistId;
        builderPlaylistId = null;
        if (target) showScreen('playlist', target);
        else showScreen('home');
        return;
      }
      case 'pl-add-queue': {
        if (builderPlaylistId && queue.length) {
          const added = addTracksToPlaylist(builderPlaylistId, queue);
          toast(added ? `Added ${added} song${added === 1 ? '' : 's'} from queue` : 'All queue songs already added');
          renderBuilderBanner();
          syncTrackListUI();
        }
        return;
      }
      case 'remove-from-playlist': {
        e.stopPropagation();
        if (pid && id) {
          removeTrackFromPlaylist(pid, id);
          renderPlaylistDetail();
          toast('Removed from playlist');
        }
        return;
      }
      case 'new-playlist': {
        openNewPlaylistSheet();
        return;
      }
      case 'open-playlist': {
        if (pid) showScreen('playlist', pid);
        return;
      }
      case 'open-liked': {
        showScreen('liked');
        return;
      }
      case 'open-downloads': {
        showScreen('downloads');
        return;
      }
      case 'go-home': {
        showScreen('home');
        return;
      }
      case 'go-genres': {
        showScreen('genres');
        return;
      }
      case 'go-library': {
        showScreen('library');
        return;
      }
      case 'delete-playlist': {
        if (pid) {
          deletePlaylist(pid);
          toast('Playlist deleted');
          showScreen('home');
        }
        return;
      }
      case 'play-playlist': {
        const p = getPlaylist(pid);
        if (p && p.tracks.length) playList(p.tracks);
        return;
      }
      case 'play-liked': {
        if (likedSongs.length) playList(likedSongs);
        return;
      }
      case 'play-downloads': {
        if (downloadedTracks.length) playList(downloadedTracks);
        return;
      }
      case 'play-genre': {
        const gk = actEl.dataset.genreKey || activeGenreKey;
        const tracks = genreTracksCache[gk];
        if (tracks && tracks.length) playList(tracks);
        return;
      }
      case 'play-remote-playlist': {
        if (!pid) return;
        const label = actEl.dataset.title || 'playlist';
        toast(`Loading ${label}...`);
        apiRemotePlaylist(pid)
          .then(tracks => {
            if (tracks && tracks.length) playList(tracks);
            else toast('No playable tracks found in playlist');
          })
          .catch(() => toast('Could not load playlist'));
        return;
      }
      case 'quick-search': {
        const q = actEl.dataset.query || '';
        if (q) {
          $('searchInput').value = q;
          doSearch();
        }
        return;
      }
      case 'shelf-add': {
        openShelfAddSheet();
        return;
      }
      case 'shelf-open-playlist': {
        if (pid) openShelfPlaylist(pid);
        return;
      }
      case 'open-settings': {
        openPreferencesSheet();
        return;
      }
      case 'cd-mode': {
        const mode = actEl.dataset.mode;
        if (mode === 'single' || mode === 'mosaic') {
          cdCreatorState.mode = mode;
          renderLibrary();
        }
        return;
      }
      case 'cd-cycle-slot': {
        const slot = Number(actEl.dataset.slot) || 0;
        const pool = getLibraryShelfTracks().map(thumbOf);
        if (pool.length) {
          const curImg = cdCreatorState.slots[slot];
          const curIdx = pool.indexOf(curImg);
          cdCreatorState.slots[slot] = pool[(curIdx + 1) % pool.length];
          renderLibrary();
        }
        return;
      }
      case 'cd-apply': {
        const select = $('cdTargetPlaylist');
        const targetPid = select ? select.value : cdCreatorState.targetPlaylistId;
        if (!targetPid) return;
        const art = getCdCreatorArt();
        const spec = cdCreatorState.mode === 'single'
          ? { mode: 'single', image: Array.isArray(art) ? art[0] : art }
          : { mode: 'mosaic', images: Array.isArray(art) ? art : [art, art, art, art] };
        setPlaylistCustomCover(targetPid, spec);
        toast('Custom CD cover applied to playlist');
        renderLibrary();
        return;
      }
      case 'set-theme': {
        const themeName = actEl.dataset.themeName;
        if (themeName) {
          applyTheme(themeName);
          if ($('sheet').classList.contains('open')) $('sheetBody').innerHTML = preferencesHTML();
          if (currentScreen === 'library') renderLibrary();
        }
        return;
      }
      case 'toggle-mode': {
        toggleLightNightMode();
        if ($('sheet').classList.contains('open')) $('sheetBody').innerHTML = preferencesHTML();
        if (currentScreen === 'library') renderLibrary();
        return;
      }
      case 'set-quota': {
        const mb = Number(actEl.dataset.mb);
        if (mb) {
          setStorageQuota(mb);
          if ($('sheet').classList.contains('open')) $('sheetBody').innerHTML = preferencesHTML();
          if (currentScreen === 'library') renderLibrary();
        }
        return;
      }
      case 'update-ytdlp': {
        const btn = $('ytdlpUpdateBtn');
        if (btn) { btn.disabled = true; btn.textContent = 'Checking GitHub & PyPI...'; }
        apiYtdlpUpdate()
          .then(res => {
            ytdlpStatusCache = {
              version: res.version || 'unknown',
              source: res.source || '',
              ytmusicapi_version: res.ytmusicapi_version || '',
              ytmusicapi_source: res.ytmusicapi_source || ''
            };
            const lbl = $('ytdlpVersionLabel');
            if (lbl) lbl.textContent = formatEngineStatus(ytdlpStatusCache);
            toast(res.message || 'Checked engines');
          })
          .catch(err => toast(`Update failed: ${err.message || 'Offline'}`))
          .finally(() => {
            if (btn) { btn.disabled = false; btn.textContent = 'Check & Update Engines'; }
          });
        return;
      }
      case 'show-island': {
        if (window.VtmAndroid) {
          const hadPerm = window.VtmAndroid.canDrawOverlays();
          window.VtmAndroid.toggleDynamicIsland(true);
          toast(hadPerm ? 'Floating Dynamic Island enabled' : 'Grant Display Over Other Apps permission');
        }
        return;
      }
      case 'hide-island': {
        if (window.VtmAndroid) {
          window.VtmAndroid.toggleDynamicIsland(false);
          toast('Dynamic Island hidden');
        }
        return;
      }
      case 'save-queue': {
        if (!queue.length) { toast('Queue is empty'); return; }
        openPickSheet({ kind: 'queue' });
        return;
      }
      case 'clear-queue': {
        clearUpNext();
        toast('Cleared Up Next');
        return;
      }
      case 'queue-play': {
        const idx = Number(actEl.dataset.index);
        if (!Number.isNaN(idx)) playFromUpNext(idx);
        return;
      }
      case 'queue-remove': {
        e.stopPropagation();
        const idx = Number(actEl.dataset.index);
        if (!Number.isNaN(idx)) removeFromUpNext(idx);
        return;
      }
    }
  }

  // 3. Fallback click on an envelope card highlights it & plays
  const envCard = e.target.closest('.env-card[data-env-index]');
  if (envCard && !e.target.closest('button')) {
    const idx = Number(envCard.dataset.envIndex);
    if (!Number.isNaN(idx)) setHighlightedEnvelope(idx);
  }
});

// ---- CD Cover Creator File Upload & Target Playlist Change ----
document.addEventListener('change', e => {
  if (e.target && e.target.id === 'cdTargetPlaylist') {
    cdCreatorState.targetPlaylistId = e.target.value;
    return;
  }
  if (e.target && e.target.id === 'cdUploadInput') {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      if (!dataUrl) return;
      if (cdCreatorState.mode === 'single') {
        cdCreatorState.slots[0] = dataUrl;
      } else {
        const emptyIdx = cdCreatorState.slots.findIndex(s => !s);
        cdCreatorState.slots[emptyIdx >= 0 ? emptyIdx : 0] = dataUrl;
      }
      toast('Uploaded custom art to CD Lab');
      renderLibrary();
    };
    reader.readAsDataURL(file);
  }
});

// ---- Backend Auth Check (Non-blocking in standalone mode) ----
async function checkAuth() {
  const modal = $('login-modal');
  if (!modal) return;
  try {
    const res = await fetch('/api/auth/status');
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.authenticated === false) {
      modal.hidden = false;
    } else {
      modal.hidden = true;
    }
  } catch (_) {
    modal.hidden = true;
  }
}

const loginForm = $('loginForm');
if (loginForm) {
  loginForm.addEventListener('submit', async e => {
    e.preventDefault();
    const username = $('login-username').value;
    const password = $('login-password').value;
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      if (res.ok) {
        $('login-modal').hidden = true;
        location.reload();
      } else {
        const err = await res.json();
        toast(err.error || 'Login failed');
      }
    } catch (_) {
      toast('Server unavailable');
    }
  });
}

// ---- Android In-App Back Navigation Handler ----
window.vtmHandleBack = function () {
  const loginModal = $('login-modal');
  if (loginModal && !loginModal.hidden) {
    loginModal.hidden = true;
    return 'handled';
  }
  if ($('sheet') && $('sheet').classList.contains('open')) {
    closeSheet();
    return 'handled';
  }
  if ($('queueDrop') && $('queueDrop').classList.contains('open')) {
    toggleQueueDrop(false);
    return 'handled';
  }
  if ($('full-player') && $('full-player').classList.contains('open')) {
    closeFullPlayer();
    return 'handled';
  }
  if (typeof goBackInApp === 'function' && goBackInApp()) {
    return 'handled';
  }
  return 'exit';
};

// ---- Boot ----
document.addEventListener('DOMContentLoaded', () => {
  applyTheme(currentTheme);
  purgeLegacyPremadeData();
  syncAutoQueueBtn();
  renderQueueUI();
  initHoldToDeleteDownloads();
  if (!currentTrack()) {
    const thumb = $('currentThumb');
    if (thumb && !thumb.getAttribute('src')) thumb.src = GENERIC_CD_POSTER;
    const fpArt = $('fpCdArt');
    if (fpArt && !fpArt.style.backgroundImage) fpArt.style.backgroundImage = `url("${GENERIC_CD_POSTER}")`;
  }
  showScreen('home');
  checkAuth();
});

function initHoldToDeleteDownloads() {
  let holdTimer = null;
  let holdCard = null;
  let startX = 0;
  let startY = 0;
  let suppressClickUntil = 0;

  function clearHoldTimer() {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
  }

  document.addEventListener('pointerdown', e => {
    if (e.button && e.button !== 0) return;
    if (e.target.closest('button, a, input, [data-action="delete-download"]')) return;
    const card = e.target.closest('.song-card[data-allow-hold-delete="1"]');
    if (!card) {
      document.querySelectorAll('.song-card.hold-delete').forEach(c => c.classList.remove('hold-delete'));
      return;
    }
    holdCard = card;
    startX = e.clientX;
    startY = e.clientY;
    clearHoldTimer();
    holdTimer = setTimeout(() => {
      holdTimer = null;
      if (!holdCard || !holdCard.isConnected) return;
      document.querySelectorAll('.song-card.hold-delete').forEach(c => {
        if (c !== holdCard) c.classList.remove('hold-delete');
      });
      holdCard.classList.toggle('hold-delete');
      suppressClickUntil = Date.now() + 650;
      if (navigator.vibrate) { try { navigator.vibrate(18); } catch {} }
    }, 420);
  }, { passive: true });

  document.addEventListener('pointermove', e => {
    if (!holdTimer) return;
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > 10) {
      clearHoldTimer();
      holdCard = null;
    }
  }, { passive: true });

  const stopHold = () => {
    clearHoldTimer();
    holdCard = null;
  };
  document.addEventListener('pointerup', stopHold, { passive: true });
  document.addEventListener('pointercancel', stopHold, { passive: true });
  document.addEventListener('contextmenu', e => {
    if (e.target.closest('.song-card[data-allow-hold-delete="1"]')) {
      e.preventDefault();
    }
  });
  document.addEventListener('click', e => {
    if (Date.now() < suppressClickUntil && !e.target.closest('[data-action="delete-download"]')) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
}
