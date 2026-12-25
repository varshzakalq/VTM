// Playlists: CRUD operations + bottom sheet (create / add-to-playlist) + builder mode + custom CD cover binding.

let builderPlaylistId = null;
let sheetTarget = null; // { kind: 'track', id } | { kind: 'queue' }

function getPlaylist(id) {
  return playlists.find(p => p.id === id) || null;
}

function playlistHas(pid, trackId) {
  const p = getPlaylist(pid);
  return !!p && p.tracks.some(t => t.id === trackId);
}

function createPlaylist(name) {
  const clean = String(name || '').trim().slice(0, 40) || `Playlist ${playlists.length + 1}`;
  const p = {
    id: 'pl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    name: clean,
    tracks: [],
    customCover: null
  };
  playlists.push(p);
  savePlaylists();
  return p;
}

function deletePlaylist(id) {
  playlists = playlists.filter(p => p.id !== id);
  shelfPlaylistIds = shelfPlaylistIds.filter(pid => pid !== id);
  savePlaylists();
  saveShelf();
}

function setPlaylistCustomCover(pid, coverSpec) {
  const p = getPlaylist(pid);
  if (!p) return false;
  p.customCover = coverSpec;
  savePlaylists();
  return true;
}

function addTracksToPlaylist(pid, tracks) {
  const p = getPlaylist(pid);
  if (!p) return 0;
  let added = 0;
  (tracks || []).forEach(t => {
    if (t && t.id && !p.tracks.some(x => x.id === t.id)) {
      remember(t);
      p.tracks.push({
        id: t.id,
        title: t.title,
        artist: t.artist,
        thumbnail: t.thumbnail,
        genre: t.genre,
        majorRgb: t.majorRgb,
        durationSec: t.durationSec
      });
      added++;
    }
  });
  if (added) savePlaylists();
  return added;
}

function removeTrackFromPlaylist(pid, trackId) {
  const p = getPlaylist(pid);
  if (!p) return;
  p.tracks = p.tracks.filter(t => t.id !== trackId);
  savePlaylists();
}

// ---------- Sheet ----------

const sheetEl = $('sheet');
const sheetBackdrop = $('sheetBackdrop');

function syncSheetKeyboardOffset() {
  if (!sheetEl || !sheetEl.classList.contains('open')) return;
  const vv = window.visualViewport;
  if (sheetEl.classList.contains('top-sheet')) {
    sheetEl.style.bottom = '';
    sheetEl.style.maxHeight = vv ? `${Math.round(vv.height * 0.72)}px` : '';
    return;
  }
  const kb = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
  sheetEl.style.bottom = kb > 0 ? `${Math.round(kb)}px` : '';
  sheetEl.style.maxHeight = vv ? `${Math.round(vv.height * 0.84)}px` : '';
}

if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncSheetKeyboardOffset);
  window.visualViewport.addEventListener('scroll', syncSheetKeyboardOffset);
}

function openSheet(title, html, opts = {}) {
  $('sheetTitle').textContent = title;
  $('sheetBody').innerHTML = html;
  sheetEl.classList.toggle('top-sheet', !!(opts && opts.top));
  sheetEl.classList.add('open');
  sheetBackdrop.classList.add('open');
  sheetEl.setAttribute('aria-hidden', 'false');
  syncSheetKeyboardOffset();
  const input = $('sheetName');
  if (input) {
    input.addEventListener('focus', () => {
      setTimeout(() => {
        syncSheetKeyboardOffset();
        input.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }, 180);
    });
    setTimeout(() => input.focus(), 220);
  }
}

function closeSheet() {
  sheetEl.classList.remove('open');
  sheetEl.classList.remove('top-sheet');
  sheetBackdrop.classList.remove('open');
  sheetEl.setAttribute('aria-hidden', 'true');
  sheetEl.style.bottom = '';
  sheetEl.style.maxHeight = '';
}

function newPlaylistRowHTML(action, label) {
  return `
    <div class="sheet-new">
      <input type="text" id="sheetName" placeholder="Playlist name" maxlength="40" autocomplete="off">
      <button class="pill primary" data-sheet="${action}">${label}</button>
    </div>`;
}

function openNewPlaylistSheet() {
  openSheet('New playlist', newPlaylistRowHTML('create-build', 'Create') +
    '<p style="color:var(--muted);font-size:13px;margin-top:12px">You will jump to Search, where you can add songs or your whole queue.</p>', { top: true });
}

function openPickSheet(target) {
  sheetTarget = target;
  const trackId = target.kind === 'track' ? target.id : null;
  const rows = playlists.map(p => {
    const has = trackId && playlistHas(p.id, trackId);
    const first = p.tracks[0];
    const cover = first ? `<img src="${thumbOf(first)}" alt="">` : icon('playlist-add');
    return `
      <button class="sheet-row" data-sheet="pick" data-pid="${escapeHtml(p.id)}">
        <span class="sr-cover">${cover}</span>
        <span style="display:flex;flex-direction:column;min-width:0">
          <span class="sr-name">${escapeHtml(p.name)}</span>
          <span class="sr-sub">${p.tracks.length} song${p.tracks.length === 1 ? '' : 's'}</span>
        </span>
        ${has ? `<span class="sr-check">${icon('check')}</span>` : ''}
      </button>`;
  }).join('');
  const title = target.kind === 'queue' ? 'Save queue to playlist' : 'Add to playlist';
  openSheet(title, newPlaylistRowHTML('create-pick', 'Create') + rows, { top: true });
}

function openShelfAddSheet() {
  const rows = playlists.length
    ? playlists.map(p => {
        const onShelf = isOnShelf(p.id);
        const first = p.tracks[0];
        const cover = first ? `<img src="${thumbOf(first)}" alt="">` : icon('folder');
        return `
          <button class="sheet-row" data-sheet="shelf-toggle" data-pid="${escapeHtml(p.id)}">
            <span class="sr-cover">${cover}</span>
            <span style="display:flex;flex-direction:column;min-width:0">
              <span class="sr-name">${escapeHtml(p.name)}</span>
              <span class="sr-sub">${p.tracks.length} song${p.tracks.length === 1 ? '' : 's'}</span>
            </span>
            ${onShelf ? `<span class="sr-check">${icon('check')}</span>` : ''}
          </button>`;
      }).join('')
    : '<p style="color:var(--muted);font-size:13px;margin-top:8px">No playlists yet. Create one above to place it on your shelf.</p>';

  openSheet('Add playlist to shelf', newPlaylistRowHTML('create-shelf', 'Create & Add') + rows, { top: true });
}

function applyTargetToPlaylist(pid) {
  const p = getPlaylist(pid);
  if (!p || !sheetTarget) return;
  if (sheetTarget.kind === 'queue') {
    const n = addTracksToPlaylist(pid, queue);
    toast(n ? `Added ${n} song${n === 1 ? '' : 's'} from your queue to “${p.name}”` : `Those songs are already in “${p.name}”`);
  } else {
    const n = addTracksToPlaylist(pid, [trackCache[sheetTarget.id]]);
    toast(n ? `Added to “${p.name}”` : `Already in “${p.name}”`);
  }
  renderActiveScreen();
}

$('sheetBody').addEventListener('click', e => {
  const btn = e.target.closest('[data-sheet]');
  if (!btn) return;
  const kind = btn.dataset.sheet;
  const typed = ($('sheetName') || {}).value;

  if (kind === 'pick') {
    applyTargetToPlaylist(btn.dataset.pid);
    closeSheet();
  } else if (kind === 'create-pick') {
    const p = createPlaylist(typed);
    applyTargetToPlaylist(p.id);
    closeSheet();
  } else if (kind === 'create-build') {
    const p = createPlaylist(typed);
    closeSheet();
    enterBuilder(p.id);
  } else if (kind === 'shelf-toggle') {
    toggleShelfPlaylist(btn.dataset.pid);
    openShelfAddSheet();
    if (currentScreen === 'library') renderLibrary();
  } else if (kind === 'create-shelf') {
    const p = createPlaylist(typed);
    addPlaylistToShelf(p.id);
    closeSheet();
    enterBuilder(p.id);
  }
});

$('sheetBody').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  const primary = $('sheetBody').querySelector('.sheet-new .pill');
  if (primary) primary.click();
});

sheetBackdrop.addEventListener('click', closeSheet);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
