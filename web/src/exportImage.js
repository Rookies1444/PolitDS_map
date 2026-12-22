// «Зберегти картинку»: the map as a PNG file, bigger and sharper than the screen.
// A second, hidden map is drawn with the same style at a higher pixel ratio, then saved with a small caption.
import maplibregl from 'maplibre-gl';

const HIDDEN_LAYERS = new Set(['draw-fill', 'draw-line', 'draw-points', 'picked-line', 'sectors-selected']);

const mercY = (lat) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
const latOf = (y) => (360 / Math.PI) * Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) - 90;

function maxCanvasSide() {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    return Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_TEXTURE_SIZE), 16384);
  } catch {
    return 4096;
  }
}

/** kind: 'view' (what is on screen, 2-3 times sharper) or 'world' (the whole world, about 8000 px wide). */
export async function exportMapImage(map, kind, { lang = 'uk' } = {}) {
  const limit = maxCanvasSide();
  let width, height, ratio, view;
  if (kind === 'world') {
    // zoom 3 is exactly 4096 CSS pixels around the world; from the far north down to 60° south
    width = 4096;
    const top = mercY(84), bottom = mercY(-60);
    height = Math.round((bottom - top) * width);
    ratio = Math.max(1, Math.min(2, Math.floor(limit / width)));
    view = { center: [0, latOf((top + bottom) / 2)], zoom: 3 };
  } else {
    const c = map.getContainer();
    width = c.clientWidth;
    height = c.clientHeight;
    ratio = Math.max(1, Math.min(3, Math.floor(limit / Math.max(width, height))));
    view = { center: map.getCenter(), zoom: map.getZoom() };
  }

  const style = map.getStyle();
  style.layers = style.layers.filter((l) => !HIDDEN_LAYERS.has(l.id));

  const box = document.createElement('div');
  Object.assign(box.style, { position: 'fixed', left: '-30000px', top: '0', width: `${width}px`, height: `${height}px` });
  document.body.appendChild(box);
  const copy = new maplibregl.Map({
    container: box, style, ...view,
    interactive: false, attributionControl: false, fadeDuration: 0,
    pixelRatio: ratio, preserveDrawingBuffer: true, renderWorldCopies: kind !== 'world',
  });
  // the occupation hatching and other images were added to the main map by code, not by the style
  copy.on('styleimagemissing', (e) => {
    const img = map.getImage?.(e.id);
    if (img && !copy.hasImage(e.id)) copy.addImage(e.id, img.data, { pixelRatio: img.pixelRatio ?? 1 });
  });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Карта довго малюється, спробуй ще раз.')), 120000);
      copy.once('idle', () => { clearTimeout(timer); resolve(); });
    });

    const src = copy.getCanvas();
    const out = document.createElement('canvas');
    out.width = src.width;
    out.height = src.height;
    const ctx = out.getContext('2d');
    ctx.drawImage(src, 0, 0);

    // caption in the bottom right corner
    const date = new Date().toLocaleDateString(lang === 'uk' ? 'uk-UA' : 'en-GB');
    const text = `PolitDS Map · ${date} · by nazyxxs · © OpenStreetMap, OpenFreeMap, geoBoundaries`;
    const fs = Math.round(11 * ratio * (kind === 'world' ? 1.6 : 1));
    ctx.font = `600 ${fs}px system-ui, sans-serif`;
    const pad = Math.round(fs * 0.6);
    const tw = ctx.measureText(text).width;
    ctx.fillStyle = 'rgba(20, 24, 31, 0.75)';
    ctx.fillRect(out.width - tw - pad * 3, out.height - fs - pad * 3, tw + pad * 2, fs + pad * 2);
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'top';
    ctx.fillText(text, out.width - tw - pad * 2, out.height - fs - pad * 2);

    const blob = await new Promise((resolve, reject) => {
      try {
        out.toBlob((b) => (b ? resolve(b) : reject(new Error('Браузер не зміг зберегти картинку.'))), 'image/png');
      } catch (e) {
        // a picture from a server that does not allow it «taints» the canvas (the satellite)
        reject(new Error('У цьому режимі карти картинку зберегти не можна. Переключись на «Політичну» або «Рельєф».'));
      }
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `politds-map-${kind === 'world' ? 'world' : 'view'}-${new Date().toISOString().slice(0, 10)}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    return { width: out.width, height: out.height };
  } finally {
    copy.remove();
    box.remove();
  }
}
