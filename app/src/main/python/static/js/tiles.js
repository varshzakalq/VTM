// HTML builders for CD discs, search envelopes, bookshelf spines, folder envelopes, and track rows.

function cdDiscHTML(art, extraClass = '', spinning = false) {
  const cls = `cd-disc ${extraClass} ${spinning ? 'spinning' : ''}`.trim();
  let artHtml = '';
  if (Array.isArray(art)) {
    const imgs = art.slice(0, 4);
    while (imgs.length < 4) imgs.push(imgs[0] || GENERIC_CD_POSTER);
    artHtml = `<div class="cd-art mosaic-art">${imgs.map(src => `<img src="${escapeHtml(src || GENERIC_CD_POSTER)}" onerror="vtmFallbackImg(this)" alt="">`).join('')}</div>`;
  } else {
    const src = art || GENERIC_CD_POSTER;
    artHtml = `<div class="cd-art" style="background-image:url('${escapeHtml(GENERIC_CD_POSTER)}')"><img class="cd-art-img" src="${escapeHtml(src)}" onerror="vtmFallbackImg(this)" alt=""></div>`;
  }
  return `
    <div class="${cls}">
      ${artHtml}
      <div class="cd-sheen"></div>
      <div class="cd-hub"></div>
    </div>`;
}

// ---- Home: You May Also Like ----
function discoverCardHTML(item) {
  const id = escapeHtml(item.id);
  const rgb = getTrackPosterRgbSync(item);
  const pic = thumbOf(item);
  const isTrack = !!item.artist;
  const actionAttr = isTrack
    ? `data-action="play" data-id="${id}"`
    : `data-action="play-remote-playlist" data-pid="${id}" data-title="${escapeHtml(item.title || '')}"`;
  return `
    <button class="disc-card" ${actionAttr} data-poster-id="${id}" style="--poster-rgb:${rgb}">
      <div class="disc-card-visual">
        <img class="disc-card-bg" src="${escapeHtml(pic)}" onerror="vtmFallbackImg(this)" alt="" aria-hidden="true">
        ${cdDiscHTML(pic)}
        <span class="disc-card-play" aria-hidden="true">${icon('play')}</span>
      </div>
      <div class="dc-meta">
        <b>${escapeHtml(item.title)}</b>
        <span>${escapeHtml(item.artist || 'Curated Playlist')}</span>
      </div>
    </button>`;
}

// ---- Home: Playlist Tiles ----
function playlistCoverImages(p) {
  if (p.customCover && p.customCover.mode === 'single' && p.customCover.image) {
    return [p.customCover.image];
  }
  if (p.customCover && p.customCover.mode === 'mosaic' && Array.isArray(p.customCover.images)) {
    const valid = p.customCover.images.filter(Boolean);
    if (valid.length) return valid.slice(0, 4);
  }
  return (p.tracks || []).slice(0, 4).map(thumbOf);
}

function playlistTileHTML(p) {
  const pid = escapeHtml(p.id);
  const pics = playlistCoverImages(p);
  let coverInner = icon('playlist-add');
  let coverCls = 'pl-cover';
  if (pics.length >= 4) {
    coverCls += ' mosaic';
    coverInner = pics.slice(0, 4).map(src => `<img src="${escapeHtml(src)}" onerror="vtmFallbackImg(this)" alt="">`).join('');
  } else if (pics.length >= 1) {
    coverCls += ' single';
    coverInner = `<img src="${escapeHtml(pics[0])}" onerror="vtmFallbackImg(this)" alt="">`;
  }
  const cdBadge = cdDiscHTML(pics.length >= 4 ? pics : (pics[0] || fallbackPoster({ title: p.name, artist: 'Playlist' })), 'cd-badge');
  const n = (p.tracks || []).length;
  return `
    <button class="pl-tile" data-action="open-playlist" data-pid="${pid}">
      <div class="${coverCls}">${coverInner}${cdBadge}</div>
      <div class="pl-name">${escapeHtml(p.name)}</div>
      <div class="pl-sub">${n} song${n === 1 ? '' : 's'}</div>
    </button>`;
}

function newPlaylistTileHTML() {
  return `
    <button class="pl-tile add" data-action="new-playlist">
      <div class="pl-cover">${icon('plus')}</div>
      <div class="pl-name">New playlist</div>
      <div class="pl-sub">Press a new collection</div>
    </button>`;
}

// ---- Search: Stacked Envelopes with Sliding Printed CD ----
function searchEnvelopeHTML(track, ctx = {}, index = 0) {
  const id = escapeHtml(track.id);
  const pic = thumbOf(track);
  const rgb = getTrackPosterRgbSync(track);
  const cur = typeof currentTrack === 'function' ? currentTrack() : null;
  const playing = cur && cur.id === track.id;
  const liked = isLiked(track.id);
  const queued = inQueue(track.id);
  const downloaded = isDownloaded(track.id);
  const highlighted = ctx.highlightedIndex === index;
  const total = Number(ctx.total) || 100;
  const stackZ = Math.max(1, total - index);

  const isBuilder = !!ctx.builderId;
  const inBuilderPl = isBuilder && playlistHas(ctx.builderId, track.id);

  return `
    <article class="env-card ${highlighted ? 'highlighted' : ''} ${playing ? 'playing' : ''}"
             data-env-index="${index}"
             data-track-id="${id}"
             data-action="play"
             data-id="${id}"
             style="--poster-rgb:${rgb};--stack-z:${stackZ}">
      <div class="env-tab" aria-hidden="true"></div>
      <div class="env-inner">
        <div class="env-body">
          <div>
            <div class="env-title">${escapeHtml(track.title)}</div>
            <div class="env-artist">${escapeHtml(track.artist || 'Unknown Artist')}</div>
          </div>
          <div class="env-actions actions">
            <button class="${queued ? 'done' : ''}" data-action="queue" data-id="${id}" aria-label="Add to queue" title="Add to queue">
              ${icon(queued ? 'check' : 'queue-add')}
            </button>
            <button class="like-btn ${liked ? 'liked' : ''}" data-action="like" data-id="${id}" aria-label="Toggle like" title="Like">
              ${icon(liked ? 'heart-fill' : 'heart')}
            </button>
            ${isBuilder ? `
              <button class="${inBuilderPl ? 'done' : ''}" data-action="builder-toggle" data-id="${id}" aria-label="Add to playlist" title="Add to playlist">
                ${icon(inBuilderPl ? 'check' : 'plus')}
              </button>
            ` : `
              <button data-action="pick-playlist" data-id="${id}" aria-label="Add to playlist" title="Add to playlist">
                ${icon('playlist-add')}
              </button>
            `}
            ${downloadButtonHTML(id)}
          </div>
        </div>

        <!-- 3D Envelope Pocket containing a single printed CD -->
        <div class="env-cd-pocket" data-action="play" data-id="${id}">
          <div class="env-pocket-recess" aria-hidden="true"></div>
          ${cdDiscHTML(pic, 'env-cd-disc', playing)}
          <div class="env-pocket-front" aria-hidden="true">
            <span class="env-pocket-slit"></span>
            <span class="env-pocket-stamp">VTM</span>
          </div>
        </div>
      </div>
    </article>`;
}

// ---- Standard Track Row (Liked, Playlist Detail, Genres, Downloads) ----
function downloadButtonHTML(id) {
  const downloading = typeof isDownloading === 'function' && isDownloading(id);
  const downloaded = isDownloaded(id);
  if (downloading) {
    const pct = typeof getDownloadProgress === 'function' ? getDownloadProgress(id) : 0;
    return `
      <button class="downloading" data-action="download" data-id="${id}" aria-label="Downloading ${pct}%" title="Downloading ${pct}%">
        <svg class="dl-ring" viewBox="0 0 24 24" aria-hidden="true">
          <circle class="dl-ring-bg" cx="12" cy="12" r="9.5" />
          <circle class="dl-ring-fg" cx="12" cy="12" r="9.5" pathLength="100" stroke-dasharray="${pct} 100" />
        </svg>
        <span class="dl-pct">${pct}</span>
      </button>`;
  }
  return `
    <button class="${downloaded ? 'done' : ''}" data-action="download" data-id="${id}" aria-label="Download" title="Download">
      ${icon(downloaded ? 'check' : 'download')}
    </button>`;
}

function trackTileHTML(track, ctx = {}, index = 0) {
  const id = escapeHtml(track.id);
  const pic = thumbOf(track);
  const rgb = getTrackPosterRgbSync(track);
  const cur = typeof currentTrack === 'function' ? currentTrack() : null;
  const playing = cur && cur.id === track.id;
  const liked = isLiked(track.id);
  const queued = inQueue(track.id);
  const downloading = typeof isDownloading === 'function' && isDownloading(track.id);
  const pct = downloading && typeof getDownloadProgress === 'function' ? getDownloadProgress(track.id) : (track.progress || 0);
  const blurPx = downloading ? Math.max(0, 12 * (1 - pct / 100)).toFixed(2) : '0';
  const allowHoldDelete = !!ctx.allowDelete;
  const total = Number(ctx.total) || 100;
  const stackZ = Math.max(1, total - index);

  return `
    <div class="song-card ${playing ? 'playing' : ''} ${downloading ? 'downloading' : ''}" data-track-id="${id}" data-action="play" data-id="${id}" ${allowHoldDelete ? 'data-allow-hold-delete="1"' : ''} style="--poster-rgb:${rgb};--stack-z:${stackZ};--dl-pct:${pct};--dl-blur:${blurPx}px">
      <div class="song-main">
        ${cdDiscHTML(pic, 'song-thumb-cd', playing)}
        <div class="song-info">
          <div class="song-title">${escapeHtml(track.title)}</div>
          <div class="song-artist">${escapeHtml(track.artist || 'Unknown Artist')}</div>
        </div>
      </div>
      ${downloading ? `
      <div class="dl-prog-pill" aria-hidden="true">
        <span class="dl-prog-label">Downloading ${pct}%</span>
        <div class="dl-prog-track"><div class="dl-prog-fill" style="width:${pct}%"></div></div>
      </div>` : ''}
      ${allowHoldDelete ? `
      <button class="dl-hold-del-btn" data-action="delete-download" data-id="${id}" aria-label="Delete download" title="Delete download">
        ${icon('trash')}
        <span>Delete</span>
      </button>` : ''}
      <div class="actions">
        <button class="${queued ? 'done' : ''}" data-action="queue" data-id="${id}" aria-label="Add to queue" title="Add to queue">
          ${icon(queued ? 'check' : 'queue-add')}
        </button>
        <button class="like-btn ${liked ? 'liked' : ''}" data-action="like" data-id="${id}" aria-label="Toggle like" title="Like">
          ${icon(liked ? 'heart-fill' : 'heart')}
        </button>
        <button data-action="pick-playlist" data-id="${id}" aria-label="Add to playlist" title="Add to playlist">
          ${icon('playlist-add')}
        </button>
        ${ctx.playlistId ? `
          <button data-action="remove-from-playlist" data-pid="${escapeHtml(ctx.playlistId)}" data-id="${id}" aria-label="Remove from playlist" title="Remove">
            ${icon('x')}
          </button>
        ` : downloadButtonHTML(id)}
      </div>
    </div>`;
}

// ---- Library: Bookshelf Standing Spine ----
const SPINE_STYLES = [
  { color: '#FF4F38', ink: '#FFFFFF', h: 182, w: 34, tilt: '-1.5deg' },
  { color: '#1D5BFF', ink: '#FFFFFF', h: 168, w: 30, tilt: '0deg' },
  { color: '#FFD400', ink: '#14120D', h: 188, w: 38, tilt: '1.2deg' },
  { color: '#12B76A', ink: '#FFFFFF', h: 160, w: 28, tilt: '-0.8deg' },
  { color: '#FFFDF8', ink: '#121214', h: 192, w: 40, tilt: '0deg' },
  { color: '#FF2E3B', ink: '#FFFFFF', h: 174, w: 32, tilt: '1.6deg' },
  { color: '#FF7A00', ink: '#FFFFFF', h: 178, w: 34, tilt: '-1deg' }
];

function bookshelfSpineHTML(playlist, index, isOpen) {
  const pid = escapeHtml(playlist.id);
  const pics = playlistCoverImages(playlist);
  const pic = pics[0] || fallbackPoster({ title: playlist.name, artist: 'Playlist' });
  const st = SPINE_STYLES[index % SPINE_STYLES.length];
  const num = String(index + 1).padStart(2, '0');
  const count = (playlist.tracks || []).length;
  return `
    <button class="book-spine ${isOpen ? 'open' : ''}"
            data-action="shelf-open-playlist"
            data-pid="${pid}"
            style="--sp-color:${st.color};--sp-ink:${st.ink};--sp-h:${st.h}px;--sp-w:${st.w}px;--sp-tilt:${st.tilt}">
      <span class="spine-idx">${num}</span>
      <span class="spine-label">${escapeHtml(playlist.name)}</span>
      <div class="book-front">
        <img src="${escapeHtml(pic)}" onerror="vtmFallbackImg(this)" alt="">
        <span class="book-front-play" aria-hidden="true">${icon('play')}</span>
        <div class="book-front-overlay">
          <div class="book-front-title">${escapeHtml(playlist.name)}</div>
          <div class="book-front-artist">${count} song${count === 1 ? '' : 's'}</div>
        </div>
      </div>
    </button>`;
}

function bookshelfAddSpineHTML() {
  return `
    <button class="shelf-add-spine" data-action="shelf-add" aria-label="Add playlist to shelf" title="Add playlist to shelf">
      ${icon('plus')}
      <span>Add</span>
    </button>`;
}

// ---- Library: Folder Envelope Card (Liked Songs & Saved Playlists) ----
function envelopeCollectionHTML({ action, pid = '', title, countLabel, images, color, ink = '#FFFFFF', iconName }) {
  const peekPics = (images || []).slice(0, 3);
  const peekCards = peekPics.map(src => `<div class="fe-peek-card"><img src="${escapeHtml(src)}" onerror="vtmFallbackImg(this)" alt=""></div>`).join('');
  const peekCd = cdDiscHTML(peekPics[0] || fallbackPoster({ title, artist: 'VTM' }), 'fe-peek-cd');

  return `
    <button class="folder-env"
            data-action="${escapeHtml(action)}"
            ${pid ? `data-pid="${escapeHtml(pid)}"` : ''}
            style="--fe-color:${color};--fe-ink:${ink}">
      <div class="fe-back" aria-hidden="true"></div>
      <div class="fe-peek" aria-hidden="true">
        ${peekCards || '<div class="fe-peek-card"></div>'}
        ${peekCd}
      </div>
      <div class="fe-pocket">
        <div class="fe-title">${escapeHtml(title)}</div>
        <div class="fe-count">${escapeHtml(countLabel)}</div>
        <span class="fe-badge" aria-hidden="true">${icon(iconName)}</span>
      </div>
    </button>`;
}
