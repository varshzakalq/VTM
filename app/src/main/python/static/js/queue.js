// Queue state machine: queue[0] is currently playing; queue[1..] is Up Next.

const QUEUE_MAX = 30;
const AUTO_FILL_WHEN_AT_OR_BELOW = 5;
const PLAYED_MAX = 25;

let queue = [];
let playedStack = [];
const recentIds = new Set();
let playToken = 0;

const relatedInFlight = new Map();
const relatedFetched = new Set();
let queueEpoch = 0;

function entry(track, manual) { return { ...track, manual: !!manual }; }
function currentTrack() { return queue[0] || null; }
function inQueue(id) { return queue.some(t => t.id === id); }

function nextManualSlot() {
  let i = 1;
  while (i < queue.length && queue[i].manual) i++;
  return i;
}

function pushPlayed(track) {
  if (!track) return;
  playedStack.push(track);
  if (playedStack.length > PLAYED_MAX) playedStack.shift();
  recentIds.add(track.id);
}

function prefetchNextTrack() {
  if (queue.length > 1 && queue[1] && queue[1].id && typeof apiPrefetchStream === 'function') {
    apiPrefetchStream(queue[1].id);
  }
}

function queueChanged(skipPrefetch = false) {
  if (typeof renderQueueUI === 'function') renderQueueUI();
  if (typeof syncTrackListUI === 'function') syncTrackListUI();
  else if (typeof renderActiveScreen === 'function') renderActiveScreen();
  if (!skipPrefetch) prefetchNextTrack();
}

// ---- Adding ----

function addToQueue(track) {
  if (!track || !track.id) return false;
  remember(track);

  const cur = currentTrack();
  if (!cur) {
    queue = [entry(track, false)];
    startCurrent();
    return true;
  }
  if (cur.id === track.id) { toast('That song is playing now'); return false; }

  const existing = queue.findIndex(t => t.id === track.id);
  if (existing > 0) {
    if (queue[existing].manual) { toast('Already in your queue'); return false; }
    queue.splice(existing, 1);
  } else if (queue.length >= QUEUE_MAX) {
    let drop = -1;
    for (let i = queue.length - 1; i >= 1; i--) {
      if (!queue[i].manual) { drop = i; break; }
    }
    if (drop < 0) { toast(`Queue is full (${QUEUE_MAX} songs max)`); return false; }
    queue.splice(drop, 1);
  }

  queue.splice(nextManualSlot(), 0, entry(track, true));
  queueChanged();
  toast('Added to play next');
  return true;
}

function playNow(track) {
  if (!track || !track.id) return;
  remember(track);
  const cur = currentTrack();
  if (cur && cur.id === track.id) { startCurrent(); return; }

  const keep = queue.slice(1).filter(t => t.manual && t.id !== track.id);
  if (cur) pushPlayed(cur);
  queue = [entry(track, false), ...keep].slice(0, QUEUE_MAX);

  queueEpoch++;
  relatedFetched.delete(track.id);
  if (autoQueueEnabled) loadRelatedTracks(track.id);
  startCurrent();
}

function playList(tracks) {
  const seen = new Set();
  const list = [];
  (tracks || []).forEach(t => {
    if (t && t.id && !seen.has(t.id)) {
      seen.add(t.id);
      remember(t);
      list.push(entry(t, true));
    }
  });
  if (!list.length) return;
  if (queue[0]) pushPlayed(queue[0]);
  queue = list.slice(0, QUEUE_MAX);
  queueEpoch++;
  if (list.length > QUEUE_MAX) toast(`Queue holds ${QUEUE_MAX} songs, loaded first ${QUEUE_MAX}`);
  startCurrent();
}

// ---- Up Next Management ----

function removeFromUpNext(index) {
  if (index < 1 || index >= queue.length) return;
  queue.splice(index, 1);
  queueChanged();
  maybeAutoQueue();
}

function playFromUpNext(index) {
  if (index < 1 || index >= queue.length) return;
  const [picked] = queue.splice(index, 1);
  pushPlayed(queue.shift());
  queue.unshift(picked);
  startCurrent();
}

function clearUpNext() {
  queue = queue.slice(0, 1);
  queueEpoch++;
  queueChanged();
}

function moveInUpNext(from, to) {
  if (from < 1 || to < 1 || from >= queue.length || to >= queue.length || from === to) return;
  const [moved] = queue.splice(from, 1);
  queue.splice(to, 0, entry(moved, true));
  queueChanged();
}

// ---- Track Navigation ----

async function playNextTrack() {
  const finished = currentTrack();
  if (!finished) return;

  if (repeatMode === 'one') {
    startCurrent();
    return;
  }

  if (shuffleOn && queue.length > 2) {
    const j = 1 + Math.floor(Math.random() * (queue.length - 1));
    const [t] = queue.splice(j, 1);
    queue.splice(1, 0, t);
  }

  if (queue.length > 1) {
    pushPlayed(queue.shift());
    startCurrent();
    return;
  }

  if (autoQueueEnabled) {
    setStatusTitle('Finding similar songs...');
    await loadRelatedTracks(finished.id);
    if (currentTrack() !== finished) return;
    if (queue.length > 1) {
      pushPlayed(queue.shift());
      startCurrent();
      return;
    }
  }

  if (repeatMode === 'all' && playedStack.length) {
    const replayed = [...playedStack, finished].slice(0, QUEUE_MAX);
    playedStack = [];
    queue = replayed.map(t => entry(t, true));
    startCurrent();
    return;
  }

  pushPlayed(queue.shift());
  playToken++;
  stopPlayback();
  queueChanged();
}

function playPreviousTrack() {
  const elapsed = typeof getPlaybackCurrentTime === 'function' ? getPlaybackCurrentTime() : audio.currentTime;
  if (elapsed > 3 || !playedStack.length) {
    if (currentTrack()) seekToSeconds(0);
    return;
  }
  queue.unshift(playedStack.pop());
  if (queue.length > QUEUE_MAX) queue.length = QUEUE_MAX;
  startCurrent();
}

// ---- Auto Queue ----

function loadRelatedTracks(videoId) {
  if (!videoId) return Promise.resolve(0);
  if (relatedInFlight.has(videoId)) return relatedInFlight.get(videoId);
  if (relatedFetched.has(videoId)) return Promise.resolve(0);

  const epoch = queueEpoch;
  const promise = (async () => {
    let added = 0;
    try {
      const tracks = await apiRelated(videoId);
      if (epoch !== queueEpoch) return 0;
      relatedFetched.add(videoId);

      const room = () => QUEUE_MAX - queue.length;
      const take = skipRecent => {
        for (const t of tracks) {
          if (room() <= 0) break;
          if (inQueue(t.id) || (skipRecent && recentIds.has(t.id))) continue;
          remember(t);
          queue.push(entry(t, false));
          added++;
        }
      };
      take(true);
      if (!added) take(false);
      if (added) queueChanged();
    } catch (err) {
      console.error('Auto queue error:', err);
    }
    return added;
  })().finally(() => { relatedInFlight.delete(videoId); });

  relatedInFlight.set(videoId, promise);
  return promise;
}

function maybeAutoQueue() {
  if (!autoQueueEnabled || !queue.length) return;
  if (relatedInFlight.size) return;
  if (queue.length > AUTO_FILL_WHEN_AT_OR_BELOW || queue.length >= QUEUE_MAX) return;
  const seed = [...queue].reverse().find(t => !relatedFetched.has(t.id));
  if (seed) loadRelatedTracks(seed.id);
}

// ---- Start Playing queue[0] ----

async function startCurrent() {
  const track = currentTrack();
  if (!track) return;
  track._proxyFallbackTried = false;
  remember(track);
  recentIds.add(track.id);
  const myToken = ++playToken;

  setNowPlaying(track, 'Loading...');
  queueChanged(true);
  maybeAutoQueue();

  try {
    const data = await apiStream(track.id, track);
    if (myToken !== playToken) return;

    if (data && data.demo) {
      setNowPlaying(track);
      startDemoPlayback(track);
      updateMediaSession(track);
      prefetchNextTrack();
      return;
    }

    const playSrc = async src => {
      stopDemoPlayback();
      audio.src = src;
      await audio.play();
    };

    if (data && data.stream_url) {
      setNowPlaying(track);
      try {
        await playSrc(data.stream_url);
        if (myToken !== playToken) return;
        updateMediaSession(track);
        prefetchNextTrack();
        return;
      } catch (playErr) {
        if (myToken !== playToken) return;
        if (playErr && playErr.name === 'AbortError') return;
        if (playErr && playErr.name === 'NotAllowedError') {
          isPlaying = false;
          syncPlayStateUI();
          toast('Tap play to start audio');
          return;
        }
        // Fallback once through refreshed local Flask audio proxy if direct CDN URL failed
        if (!track._proxyFallbackTried && !data.offline) {
          track._proxyFallbackTried = true;
          if (typeof streamUrlCache !== 'undefined') streamUrlCache.delete(track.id);
          const fbUrl = typeof apiAudioFallbackUrl === 'function'
            ? apiAudioFallbackUrl(track, true)
            : `/api/audio/${encodeURIComponent(track.id)}?refresh=1`;
          setNowPlaying(track, 'Switching source...');
          await playSrc(fbUrl);
          if (myToken !== playToken) return;
          setNowPlaying(track);
          updateMediaSession(track);
          prefetchNextTrack();
          return;
        }
        throw playErr;
      }
    }

    // Even if /api/stream returned an error payload, attempt refreshed local proxy once
    if (!track._proxyFallbackTried) {
      track._proxyFallbackTried = true;
      const fbUrl = typeof apiAudioFallbackUrl === 'function'
        ? apiAudioFallbackUrl(track, true)
        : `/api/audio/${encodeURIComponent(track.id)}?refresh=1`;
      setNowPlaying(track, 'Switching source...');
      await playSrc(fbUrl);
      if (myToken !== playToken) return;
      setNowPlaying(track);
      updateMediaSession(track);
      prefetchNextTrack();
      return;
    }

    setNowPlaying(track, 'Error playing track');
    toast("Couldn't play this song");
    skipAfterError(track);
  } catch (err) {
    if (myToken !== playToken) return;
    if (err && err.name === 'AbortError') return;
    console.error('Playback error:', err);
    setNowPlaying(track, 'Error playing track');
    toast(err && err.message ? err.message : 'Error playing track');
    skipAfterError(track);
  }
}

function skipAfterError(track) {
  setTimeout(() => {
    if (currentTrack() === track && queue.length > 1) playNextTrack();
  }, 1500);
}
