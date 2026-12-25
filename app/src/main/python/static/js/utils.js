// Utilities: DOM helpers, escaping, SVG icon helper, toast, and poster color extraction.

const $ = id => document.getElementById(id);

function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

function icon(name) {
  return `<svg class="ico" aria-hidden="true"><use href="#i-${escapeHtml(name)}"/></svg>`;
}

let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r < 10 ? '0' : ''}${r}`;
}

// Crisp, punchy color pairs (no muddy muted colors or dark purple) for deterministic fallbacks & poster art.
const EDITORIAL_PALETTES = [
  { rgb: '255, 77, 28',   bg: '#FF4D1C', fg: '#FFFFFF', accent: '#FFD600' }, // Poppy Vermilion
  { rgb: '24, 91, 255',   bg: '#185BFF', fg: '#FFFFFF', accent: '#5CE1E6' }, // Electric Cobalt
  { rgb: '255, 183, 3',   bg: '#FFB703', fg: '#14120D', accent: '#FF4D1C' }, // Sun Marigold
  { rgb: '16, 185, 104',  bg: '#10B968', fg: '#FFFFFF', accent: '#B8F7D4' }, // Fresh Kelly Mint
  { rgb: '244, 63, 94',   bg: '#F43F5E', fg: '#FFFFFF', accent: '#FFE066' }, // Poppy Coral Crimson
  { rgb: '0, 149, 255',   bg: '#0095FF', fg: '#FFFFFF', accent: '#FFE066' }, // Crisp Sky Cerulean
  { rgb: '249, 115, 22',  bg: '#F97316', fg: '#FFFFFF', accent: '#FFF0C2' }, // Tangerine Pop
  { rgb: '5, 150, 105',   bg: '#059669', fg: '#FFFFFF', accent: '#A7F3D0' }  // Deep Jade
];

function hashSeed(str) {
  let h = 2166136261;
  const s = String(str || 'vtm');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function paletteFor(seed) {
  return EDITORIAL_PALETTES[hashSeed(seed) % EDITORIAL_PALETTES.length];
}

// Generates a crisp editorial poster SVG data URI when a track has no external thumbnail.
function fallbackPoster(track) {
  const pal = paletteFor((track && (track.id || track.title)) || 'vtm');
  const title = escapeHtml((track && track.title) || 'VTM').slice(0, 18);
  const artist = escapeHtml((track && track.artist) || 'Archive').slice(0, 18);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300">
    <rect width="300" height="300" fill="${pal.bg}"/>
    <circle cx="215" cy="95" r="78" fill="${pal.accent}" opacity="0.88"/>
    <rect x="28" y="34" width="110" height="12" rx="6" fill="${pal.fg}" opacity="0.85"/>
    <text x="28" y="232" font-family="Helvetica,Arial,sans-serif" font-size="24" font-weight="800" fill="${pal.fg}">${title}</text>
    <text x="28" y="262" font-family="Helvetica,Arial,sans-serif" font-size="16" font-weight="600" fill="${pal.fg}" opacity="0.8">${artist}</text>
  </svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

function thumbOf(track) {
  if (track && track.thumbnail) return track.thumbnail;
  return fallbackPoster(track);
}

const GENERIC_CD_POSTER = fallbackPoster({ id: 'vtm-generic-cd', title: 'VTM', artist: 'Edition' });

function vtmFallbackImg(img, seed) {
  if (!img || img.dataset.fbDone) return;
  img.dataset.fbDone = '1';
  img.src = seed ? fallbackPoster({ title: seed, artist: 'VTM' }) : GENERIC_CD_POSTER;
}
window.vtmFallbackImg = vtmFallbackImg;

// Dominant poster RGB cache & canvas extractor (with graceful fallback when CORS blocks pixel reads).
const posterRgbCache = new Map();

function getTrackPosterRgbSync(track) {
  const key = (track && (track.thumbnail || track.id || track.title)) || 'vtm';
  if (posterRgbCache.has(key)) return posterRgbCache.get(key);
  if (track && track.majorRgb) {
    posterRgbCache.set(key, track.majorRgb);
    return track.majorRgb;
  }
  return paletteFor((track && (track.id || track.title)) || 'vtm').rgb;
}

function boostVibrantRgb(r, g, b) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  if (d < 0.08) return null; // Neutral grey/tan -> use crisp palette color

  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (s < 0.24) return null; // Reject muddy low-chroma brown/beige

  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;

  // Reject dark purple / violet hues so UI strictly avoids AI-slop purples
  if (h >= 0.71 && h <= 0.86) return null;

  // Normalize to punchy chroma & readable mid-luminance
  const ns = Math.max(s, 0.84);
  const nl = 0.44;
  const q = nl < 0.5 ? nl * (1 + ns) : nl + ns - nl * ns;
  const p = 2 * nl - q;
  const hue2rgb = t => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  const nr = Math.round(hue2rgb(h + 1 / 3) * 255);
  const ng = Math.round(hue2rgb(h) * 255);
  const nb = Math.round(hue2rgb(h - 1 / 3) * 255);
  return `${nr}, ${ng}, ${nb}`;
}

function extractPosterColor(track, onColor) {
  if (!track) return;
  const url = thumbOf(track);
  const key = track.thumbnail || track.id || track.title || url;
  if (posterRgbCache.has(key)) {
    onColor(posterRgbCache.get(key));
    return;
  }

  const fallback = getTrackPosterRgbSync(track);
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    try {
      const c = document.createElement('canvas');
      c.width = 16;
      c.height = 16;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, 16, 16);
      const data = ctx.getImageData(0, 0, 16, 16).data;
      let r = 0, g = 0, b = 0, weight = 0;
      for (let i = 0; i < data.length; i += 4) {
        const pr = data[i], pg = data[i + 1], pb = data[i + 2], pa = data[i + 3];
        if (pa < 120) continue;
        const max = Math.max(pr, pg, pb);
        const min = Math.min(pr, pg, pb);
        if (max < 28 || min > 230) continue; // Skip near-black & near-white washout
        const sat = max === 0 ? 0 : (max - min) / max;
        const w = 0.06 + Math.pow(sat, 2.2) * 3.0;
        r += pr * w;
        g += pg * w;
        b += pb * w;
        weight += w;
      }
      if (weight > 0) {
        const boosted = boostVibrantRgb(r / weight, g / weight, b / weight);
        const rgb = boosted || fallback;
        posterRgbCache.set(key, rgb);
        onColor(rgb);
        return;
      }
    } catch (_) {}
    posterRgbCache.set(key, fallback);
    onColor(fallback);
  };
  img.onerror = () => {
    posterRgbCache.set(key, fallback);
    onColor(fallback);
  };
  img.src = url;
}
