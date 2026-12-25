// Player UI, Arc Scrubber, Queue Tray (with pointer drag reorder), Printed CD sync, and Audio/Demo Playback.

const audio = $('audioPlayer');
const miniPlayer = $('miniPlayer');
const seekBar = $('seekBar');
const fullPlayer = $('full-player');
const queueDrop = $('queueDrop');
const queueToggleBtn = $('queue-toggle-btn');

let isPlaying = false;
let demoActive = false;
let demoDuration = 180;
let demoElapsed = 0;
let demoTimer = null;
let audioCtx = null;

function stopDemoPlayback() {
  demoActive = false;
  clearInterval(demoTimer);
  demoTimer = null;
}

function playWarmPreviewChime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const now = audioCtx.currentTime;
    [261.63, 329.63, 392.0].forEach((freq, idx) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + idx * 0.06);
      gain.gain.exponentialRampToValueAtTime(0.035, now + idx * 0.06 + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.06 + 0.55);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + idx * 0.06);
      osc.stop(now + idx * 0.06 + 0.6);
    });
  } catch (_) {}
}

function startDemoPlayback(track) {
  stopDemoPlayback();
  audio.removeAttribute('src');
  demoActive = true;
  demoDuration = Number(track && track.durationSec) || 180;
  demoElapsed = 0;
  isPlaying = true;
  playWarmPreviewChime();
  syncPlayStateUI();
  updateProgressUI(0, demoDuration);

  demoTimer = setInterval(() => {
    if (!demoActive || !isPlaying) return;
    demoElapsed += 0.5;
    if (demoElapsed >= demoDuration) {
      stopDemoPlayback();
      playNextTrack();
      return;
    }
    updateProgressUI(demoElapsed, demoDuration);
  }, 500);
}

function getPlaybackCurrentTime() {
  return demoActive ? demoElapsed : (audio.currentTime || 0);
}

function getPlaybackDuration() {
  return demoActive ? demoDuration : (Number.isFinite(audio.duration) ? audio.duration : 0);
}

function seekToSeconds(sec) {
  const dur = getPlaybackDuration();
  const clamped = Math.max(0, Math.min(dur || sec, sec));
  if (demoActive) {
    demoElapsed = clamped;
    updateProgressUI(demoElapsed, demoDuration);
  } else if (audio.src) {
    audio.currentTime = clamped;
  }
}

function togglePlayPause() {
  const cur = currentTrack();
  if (!cur) return;
  if (demoActive) {
    isPlaying = !isPlaying;
    syncPlayStateUI();
    return;
  }
  if (!audio.src) {
    startCurrent();
    return;
  }
  if (audio.paused) {
    audio.play().catch(() => {});
  } else {
    audio.pause();
  }
}

function stopPlayback() {
  stopDemoPlayback();
  audio.pause();
  audio.removeAttribute('src');
  isPlaying = false;
  $('currentTitle').textContent = 'Select a song to play';
  $('currentArtist').textContent = '--';
  $('currentThumb').dataset.fbDone = '';
  $('currentThumb').src = GENERIC_CD_POSTER;
  $('fpTitle').textContent = 'Nothing playing';
  $('fpArtist').textContent = '--';
  $('fpCdArt').style.backgroundImage = `url("${GENERIC_CD_POSTER}")`;
  updateProgressUI(0, 0);
  syncPlayStateUI();
}

function setStatusTitle(msg) {
  $('currentArtist').textContent = msg;
  $('fpArtist').textContent = msg;
}

function setNowPlaying(track, statusOverride) {
  if (!track) return;
  const pic = thumbOf(track);
  const rgb = getTrackPosterRgbSync(track);

  const ct = $('currentThumb');
  ct.dataset.fbDone = '';
  ct.onerror = function () { vtmFallbackImg(this, track.title); };
  ct.src = pic;
  ct.alt = track.title || '';
  $('currentTitle').textContent = track.title || 'Untitled';
  $('currentArtist').textContent = statusOverride || track.artist || '--';

  $('fpTitle').textContent = track.title || 'Untitled';
  $('fpArtist').textContent = statusOverride || track.artist || '--';
  $('fpCdArt').style.backgroundImage = `url("${pic.replace(/"/g, '%22')}"), url("${GENERIC_CD_POSTER}")`;
  $('uCover').style.setProperty('--poster-rgb', rgb);

  extractPosterColor(track, extracted => {
    const cur = currentTrack();
    if (cur && cur.id === track.id) {
      $('uCover').style.setProperty('--poster-rgb', extracted);
    }
  });

  syncPlayerActionButtons();
  syncPlayStateUI();
  syncNativeAndroid();
}

function syncPlayerActionButtons() {
  const cur = currentTrack();
  const liked = cur && isLiked(cur.id);
  const fpLike = $('fpLikeBtn');
  if (fpLike) {
    fpLike.classList.toggle('liked', !!liked);
    fpLike.innerHTML = icon(liked ? 'heart-fill' : 'heart');
  }
  const shuf = $('shuffleBtn');
  if (shuf) shuf.classList.toggle('active', shuffleOn);

  const rep = $('repeatBtn');
  if (rep) {
    rep.classList.toggle('active', repeatMode !== 'off');
    rep.title = `Repeat: ${repeatMode}`;
  }
}

function syncPlayStateUI() {
  const playIco = icon(isPlaying ? 'pause' : 'play');
  $('playPauseBtn').innerHTML = playIco;
  $('fpPlayBtn').innerHTML = playIco;

  const miniWrap = miniPlayer.querySelector('.mini-cd-wrap');
  if (miniWrap) miniWrap.classList.toggle('spinning', isPlaying && !!currentTrack());

  const fpDisc = $('fpCdDisc');
  if (fpDisc) {
    fpDisc.classList.toggle('spinning', !!currentTrack());
    fpDisc.classList.toggle('paused', !isPlaying);
  }
  document.querySelectorAll('.env-cd-disc.spinning, .song-thumb-cd.spinning').forEach(disc => {
    disc.classList.toggle('paused', !isPlaying);
  });
  syncBeatGlowState();
  syncNativeAndroid();
}

// ---- Native Android Bridge + Beat Glow behind Full-Player CD ----

function syncNativeAndroid() {
  if (!window.VtmAndroid || typeof window.VtmAndroid.updateTrack !== 'function') return;
  const cur = currentTrack();
  try {
    window.VtmAndroid.updateTrack(
      cur ? (cur.title || 'VTM') : 'VTM',
      cur ? (cur.artist || '--') : 'Ready to play',
      cur ? thumbOf(cur) : '',
      !!(isPlaying && cur)
    );
  } catch (_) {}
}

window.vtmIsPlaying = () => !!(isPlaying && currentTrack());

window.vtmNativeControl = cmd => {
  switch (cmd) {
    case 'play':
      if (!isPlaying) togglePlayPause();
      break;
    case 'pause':
      if (isPlaying) {
        if (demoActive) { isPlaying = false; syncPlayStateUI(); }
        else audio.pause();
      }
      break;
    case 'toggle':
      togglePlayPause();
      break;
    case 'next':
      playNextTrack();
      break;
    case 'prev':
      playPreviousTrack();
      break;
  }
};

let beatRafId = 0;
let lastBeatFrame = 0;
let smoothEnergy = 0.2;

function syncBeatGlowState() {
  const glowEl = $('fpBeatGlow');
  if (!glowEl) return;
  const active = fullPlayer.classList.contains('open') && isPlaying && !!currentTrack();
  if (!active) {
    if (beatRafId) {
      cancelAnimationFrame(beatRafId);
      beatRafId = 0;
    }
    glowEl.style.transform = 'scale3d(0.97, 0.97, 1)';
    glowEl.style.opacity = '0.20';
    return;
  }
  if (beatRafId) return;

  const step = now => {
    if (!fullPlayer.classList.contains('open') || !isPlaying || !currentTrack()) {
      beatRafId = 0;
      return;
    }
    // Pure compositor transform + opacity breathing synced gently to playback clock
    if (now - lastBeatFrame >= 24) {
      lastBeatFrame = now;
      const t = getPlaybackCurrentTime();
      const waveA = 0.5 + 0.5 * Math.sin(t * 2.2);
      const waveB = 0.5 + 0.5 * Math.sin(t * 4.4 + 0.9);
      const target = waveA * 0.72 + waveB * 0.28;
      smoothEnergy += (target - smoothEnergy) * 0.1;

      const scale = (0.97 + smoothEnergy * 0.08).toFixed(3);
      glowEl.style.transform = `scale3d(${scale}, ${scale}, 1)`;
      glowEl.style.opacity = (0.26 + smoothEnergy * 0.30).toFixed(3);
    }
    beatRafId = requestAnimationFrame(step);
  };
  beatRafId = requestAnimationFrame(step);
}

// ---- Seek Bar + Straight Full-Player Scrubber ----

function updateArcUI(pct) {
  const clamped = Math.max(0, Math.min(100, pct));
  const arcProg = $('arcProgress');
  const knob = $('arcKnob');
  if (arcProg) arcProg.setAttribute('stroke-dasharray', `${clamped} 100`);

  // Straight horizontal seek line from x=14 to x=306 at y=14
  if (knob) {
    const cx = 14 + (clamped / 100) * 292;
    knob.setAttribute('cx', cx.toFixed(2));
    knob.setAttribute('cy', '14');
  }
}

function updateProgressUI(curSec, durSec) {
  const pct = durSec > 0 ? Math.min(100, (curSec / durSec) * 100) : 0;
  seekBar.value = pct.toFixed(1);
  seekBar.style.setProperty('--seek', `${pct.toFixed(1)}%`);
  $('fpTime').textContent = `${formatTime(curSec)} / ${formatTime(durSec)}`;
  updateArcUI(pct);
}

audio.addEventListener('play', () => { isPlaying = true; syncPlayStateUI(); });
audio.addEventListener('pause', () => { if (!demoActive) { isPlaying = false; syncPlayStateUI(); } });
audio.addEventListener('ended', () => { if (!demoActive) playNextTrack(); });
audio.addEventListener('timeupdate', () => {
  if (!demoActive) updateProgressUI(audio.currentTime || 0, audio.duration || 0);
});
audio.addEventListener('error', () => {
  if (demoActive || !audio.getAttribute('src')) return;
  if (audio.error && audio.error.code === 1) return; // Ignore aborted fetches when switching tracks fast
  const cur = currentTrack();
  if (!cur) return;
  if (typeof streamUrlCache !== 'undefined') streamUrlCache.delete(cur.id);

  // Automatic failsafe retry through refreshed local audio proxy / alt sources before skipping track
  if (!cur._proxyFallbackTried && typeof isDownloaded === 'function' && !isDownloaded(cur.id)) {
    cur._proxyFallbackTried = true;
    const proxyUrl = typeof apiAudioFallbackUrl === 'function'
      ? apiAudioFallbackUrl(cur, true)
      : `/api/audio/${encodeURIComponent(cur.id)}?refresh=1`;
    setNowPlaying(cur, 'Switching source...');
    audio.src = proxyUrl;
    audio.load();
    audio.play().catch(() => {});
    return;
  }

  isPlaying = false;
  syncPlayStateUI();
  setNowPlaying(cur, 'Stream unavailable');
  toast(queue.length > 1 ? 'Stream error — trying next track' : 'Stream error on this track');
  if (queue.length > 1) {
    setTimeout(() => {
      if (!isPlaying && !demoActive && currentTrack() === cur) playNextTrack();
    }, 850);
  }
});

seekBar.addEventListener('input', () => {
  const dur = getPlaybackDuration();
  const pct = Number(seekBar.value) || 0;
  seekBar.style.setProperty('--seek', `${pct}%`);
  if (dur > 0) seekToSeconds((pct / 100) * dur);
});

// Pointer drag on straight SVG seek track
(function setupArcDrag() {
  const arc = $('arc');
  if (!arc) return;
  let dragging = false;

  const seekFromPointer = e => {
    const rect = arc.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 320;
    const clampedX = Math.max(14, Math.min(306, x));
    const pct = ((clampedX - 14) / 292) * 100;
    const dur = getPlaybackDuration();
    updateArcUI(pct);
    if (dur > 0) seekToSeconds((pct / 100) * dur);
  };

  arc.addEventListener('pointerdown', e => {
    dragging = true;
    arc.setPointerCapture(e.pointerId);
    seekFromPointer(e);
  });
  arc.addEventListener('pointermove', e => { if (dragging) seekFromPointer(e); });
  arc.addEventListener('pointerup', () => { dragging = false; });
  arc.addEventListener('pointercancel', () => { dragging = false; });
})();

// ---- Full Player Open / Close ----

function openFullPlayer() {
  fullPlayer.classList.add('open');
  fullPlayer.setAttribute('aria-hidden', 'false');
  syncPlayerActionButtons();
  syncBeatGlowState();
}

function closeFullPlayer() {
  fullPlayer.classList.remove('open');
  fullPlayer.setAttribute('aria-hidden', 'true');
  syncBeatGlowState();
}

miniPlayer.addEventListener('click', e => {
  if (e.target.closest('button, input, .queue-drop')) return;
  openFullPlayer();
});

$('fpClose').addEventListener('click', closeFullPlayer);

// ---- Player Buttons ----

$('playPauseBtn').addEventListener('click', e => { e.stopPropagation(); togglePlayPause(); });
$('fpPlayBtn').addEventListener('click', togglePlayPause);
$('prevBtn').addEventListener('click', e => { e.stopPropagation(); playPreviousTrack(); });
$('fpPrevBtn').addEventListener('click', playPreviousTrack);
$('nextBtn').addEventListener('click', e => { e.stopPropagation(); playNextTrack(); });
$('fpNextBtn').addEventListener('click', playNextTrack);

$('fpLikeBtn').addEventListener('click', () => {
  const cur = currentTrack();
  if (!cur) return;
  toggleLike(cur);
  syncPlayerActionButtons();
  renderActiveScreen();
});

$('fpPlaylistBtn').addEventListener('click', () => {
  const cur = currentTrack();
  if (!cur) { toast('Nothing playing yet'); return; }
  openPickSheet({ kind: 'track', id: cur.id });
});

$('shuffleBtn').addEventListener('click', () => {
  shuffleOn = !shuffleOn;
  syncPlayerActionButtons();
  toast(shuffleOn ? 'Shuffle ON' : 'Shuffle OFF');
});

$('repeatBtn').addEventListener('click', () => {
  repeatMode = repeatMode === 'off' ? 'all' : repeatMode === 'all' ? 'one' : 'off';
  syncPlayerActionButtons();
  toast(`Repeat: ${repeatMode.toUpperCase()}`);
});

// ---- Queue Tray (#queueDrop) + Reordering (data-index) ----

function toggleQueueDrop(force) {
  const open = typeof force === 'boolean' ? force : !queueDrop.classList.contains('open');
  queueDrop.classList.toggle('open', open);
  queueToggleBtn.setAttribute('aria-expanded', String(open));
}

queueToggleBtn.addEventListener('click', e => {
  e.stopPropagation();
  toggleQueueDrop();
});

$('auto-queue-btn').addEventListener('click', e => {
  e.stopPropagation();
  setAutoQueue(!autoQueueEnabled);
  syncAutoQueueBtn();
  if (autoQueueEnabled) maybeAutoQueue();
});

function syncAutoQueueBtn() {
  const btn = $('auto-queue-btn');
  btn.classList.toggle('active', autoQueueEnabled);
  btn.setAttribute('aria-pressed', String(autoQueueEnabled));
  const lbl = btn.querySelector('.toggle-label');
  if (lbl) lbl.textContent = `Auto Queue: ${autoQueueEnabled ? 'ON' : 'OFF'}`;
}

function renderQueueUI() {
  const upNextCount = Math.max(0, queue.length - 1);
  $('queue-count').textContent = upNextCount;
  $('queue-meta').textContent = `${queue.length}/${QUEUE_MAX}`;

  const listEl = $('queue-list');
  if (queue.length <= 1) {
    listEl.innerHTML = '<div class="empty" style="padding:18px;border:0">Up Next is empty</div>';
    return;
  }

  const upNext = queue.slice(1);
  listEl.innerHTML = upNext.map((t, offset) => {
    const i = offset + 1;
    const rgb = getTrackPosterRgbSync(t);
    const stackZ = Math.max(1, upNext.length - offset);
    return `
      <div class="qd-row" data-index="${i}" data-track-id="${escapeHtml(t.id)}" style="--poster-rgb:${rgb};--stack-z:${stackZ}">
        <span class="qd-grip" aria-label="Drag to reorder" title="Drag to reorder">${icon('grip')}</span>
        <span class="qd-n">${i}</span>
        <div class="qd-main" data-action="queue-play" data-index="${i}">
          <img src="${escapeHtml(thumbOf(t))}" onerror="vtmFallbackImg(this)" alt="">
          <div class="song-info">
            <div class="song-title">${escapeHtml(t.title)}${t.manual ? '' : '<span class="qd-tag">Auto</span>'}</div>
            <div class="song-artist">${escapeHtml(t.artist || '')}</div>
          </div>
        </div>
        <button class="qd-x" data-action="queue-remove" data-index="${i}" aria-label="Remove from queue">
          ${icon('x')}
        </button>
      </div>`;
  }).join('');

  upNext.forEach(t => {
    extractPosterColor(t, rgb => {
      const row = listEl.querySelector(`.qd-row[data-track-id="${CSS.escape(t.id)}"]`);
      if (row) row.style.setProperty('--poster-rgb', rgb);
    });
  });
}

// Pointer-based drag-to-reorder on #queue-list using data-index
(function setupQueueReorder() {
  const listEl = $('queue-list');
  if (!listEl) return;
  let dragRow = null;
  let fromIndex = -1;
  let startY = 0;

  listEl.addEventListener('pointerdown', e => {
    const grip = e.target.closest('.qd-grip');
    if (!grip) return;
    const row = grip.closest('.qd-row');
    if (!row) return;
    e.preventDefault();
    dragRow = row;
    fromIndex = Number(row.dataset.index);
    startY = e.clientY;
    row.classList.add('dragging');
    grip.setPointerCapture(e.pointerId);
  });

  listEl.addEventListener('pointermove', e => {
    if (!dragRow) return;
    const dy = e.clientY - startY;
    dragRow.style.transform = `translateY(${dy}px)`;
  });

  const finishDrag = e => {
    if (!dragRow) return;
    const rows = Array.from(listEl.querySelectorAll('.qd-row'));
    const rect = dragRow.getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    let toIndex = fromIndex;
    rows.forEach(r => {
      if (r === dragRow) return;
      const rr = r.getBoundingClientRect();
      const rMid = rr.top + rr.height / 2;
      const idx = Number(r.dataset.index);
      if (fromIndex < idx && midY > rMid) toIndex = Math.max(toIndex, idx);
      if (fromIndex > idx && midY < rMid) toIndex = Math.min(toIndex, idx);
    });
    dragRow.classList.remove('dragging');
    dragRow.style.transform = '';
    dragRow = null;
    if (toIndex !== fromIndex) moveInUpNext(fromIndex, toIndex);
  };

  listEl.addEventListener('pointerup', finishDrag);
  listEl.addEventListener('pointercancel', finishDrag);
})();

// Close queue drop on outside click
document.addEventListener('click', e => {
  if (queueDrop.classList.contains('open') && !e.target.closest('#miniPlayer')) {
    toggleQueueDrop(false);
  }
});

// ---- MediaSession API ----
function updateMediaSession(track) {
  if (!('mediaSession' in navigator) || !track) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title || 'VTM',
      artist: track.artist || '',
      artwork: [{ src: thumbOf(track), sizes: '512x512', type: 'image/png' }]
    });
    navigator.mediaSession.setActionHandler('play', togglePlayPause);
    navigator.mediaSession.setActionHandler('pause', togglePlayPause);
    navigator.mediaSession.setActionHandler('previoustrack', playPreviousTrack);
    navigator.mediaSession.setActionHandler('nexttrack', playNextTrack);
  } catch (_) {}
}
