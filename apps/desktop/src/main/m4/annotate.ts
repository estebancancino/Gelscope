// M4 · imagen anotada con leyenda (RF-23, RNF-USA-02). Diseño: D-87, ajustes D-88.
// Los estados nunca dependen solo del color: cada uno tiene trazo y palabra propios (D-88: la palabra
// completa reemplaza a las letras ?, OK, X, C; «OK» se leía como «banda encontrada»).
// La leyenda dibuja cada muestra sobre un recuadro oscuro, como el gel, para que los colores
// claros (amarillo del marcador, cian del control) se vean igual que en la imagen.
import sharp from 'sharp';
import { ExportError } from '../../shared/errors';
import type { AnalysisDetail, BandDetail, LaneDetail, LaneType, ReviewStatus } from '../../shared/types';
import { renderPng8Buffer } from '../m3/images';
import { matchTarget, reportExtras, targetLabel, targetText } from './extras';

export const EXPORT_MAX_SIDE = 3000;
const FONT = "'Segoe UI', Arial, Helvetica, 'DejaVu Sans', sans-serif";

export const LANE_TYPE_LABEL: Record<LaneType, string> = {
  marker: 'Marcador',
  control: 'Control',
  sample: 'Muestra',
  empty: 'Vacío',
  excluded: 'Excluido',
};
const LANE_LETTER: Record<LaneType, string> = { marker: 'M', control: 'C', sample: 'S', empty: 'V', excluded: 'X' };

export const REVIEW_LABEL: Record<ReviewStatus, string> = {
  automatico: 'Automático',
  pendiente: 'Dudosa',
  confirmado: 'Confirmada',
  descartado: 'Descartada',
  corregido: 'Corregida',
};
/** Palabra del estado sobre la banda (no depende del color). La automática no lleva etiqueta. */
const REVIEW_TAG: Record<ReviewStatus, string> = {
  automatico: '',
  pendiente: 'Dudosa',
  confirmado: 'Confirmada',
  descartado: 'Descartada',
  corregido: 'Corregida',
};
const REVIEW_DASH: Record<ReviewStatus, string> = {
  automatico: '',
  pendiente: '10 6',
  confirmado: '',
  descartado: '2 5',
  corregido: '',
};
// Colores pensados para verse sobre el gel oscuro (contraste ≥ 3:1 contra #111).
const REVIEW_COLOR: Record<ReviewStatus, string> = {
  automatico: '#00b894',
  pendiente: '#ff7f50',
  confirmado: '#4dabf7',
  descartado: '#8d99a6',
  corregido: '#9775fa',
};
const LANE_COLOR: Record<LaneType, string> = {
  marker: '#fdcb6e',
  control: '#00cec9',
  sample: '#74b9ff',
  empty: '#b2bec3',
  excluded: '#8d99a6',
};
const NOISE_COLOR = '#ff6b6b';
const CHIP_BG = '#0f141b';
const INK = '#1b2330';
const MUTED = '#5b6676';
const ACCENT = '#1f4e8c';
/** Banda buscada (D-88): relleno, esquinas gruesas y etiqueta «Buscada» en amarillo intenso. */
const TARGET_COLOR = '#ffd43b';

export const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function formatWeight(b: BandDetail): string {
  return b.molecularWeight
    ? `${Number(b.molecularWeight.value.toPrecision(4))} ${b.molecularWeight.unit}`
    : '—';
}

/** Ancho aproximado de un texto (sans-serif) para dimensionar las etiquetas. */
const textW = (s: string, fs: number, bold = false): number => s.length * fs * (bold ? 0.6 : 0.55);

const hatch = (id: string, color: string) =>
  `<pattern id="${id}" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="8" stroke="${color}" stroke-width="2"/></pattern>`;

function laneStroke(type: LaneType, sw: number, k: number): string {
  const c = LANE_COLOR[type];
  switch (type) {
    case 'marker':
      return `stroke="${c}" stroke-width="${sw * 1.7}"`;
    case 'control':
      return `stroke="${c}" stroke-width="${sw}" stroke-dasharray="${8 * k + 4} ${4 * k + 3}"`;
    case 'empty':
      return `stroke="${c}" stroke-width="${sw}" stroke-dasharray="2 6" stroke-linecap="round"`;
    case 'excluded':
      return `stroke="${c}" stroke-width="${sw}" fill="url(#hatch)"`;
    default:
      return `stroke="${c}" stroke-width="${sw}"`;
  }
}

function laneOverlay(l: LaneDetail, k: number, s: number): string {
  const x = l.box.x * k;
  const y = l.box.y * k;
  const w = l.box.width * k;
  const h = l.box.height * k;
  const sw = Math.max(2, 2.4 * k);
  const fs = Math.max(12, 15 * s);
  const r = Math.min(6 * s, w / 6);
  const fill = l.type === 'excluded' ? '' : 'fill="none"';
  const flag = l.questionable ? ' ?' : '';
  const short = `${LANE_LETTER[l.type]}${l.index}${flag}`;
  const full = `${short}  ${LANE_TYPE_LABEL[l.type]}${l.signal === 'absent' ? ' · sin bandas' : ''}`;
  const padX = fs * 0.55;
  const dot = fs * 0.55;
  const fits = (t: string) => padX * 2 + dot + fs * 0.4 + textW(t, fs, true) <= w;
  const label = fits(full) ? full : short;
  const cw = Math.min(w, padX * 2 + dot + fs * 0.4 + textW(label, fs, true));
  const ch = fs * 1.6;
  const cy = Math.max(2, y - ch - 4 * s);
  const strike =
    l.type === 'excluded'
      ? `<line x1="${x}" y1="${y}" x2="${x + w}" y2="${y + h}" stroke="${LANE_COLOR.excluded}" stroke-width="${sw}"/>
         <line x1="${x + w}" y1="${y}" x2="${x}" y2="${y + h}" stroke="${LANE_COLOR.excluded}" stroke-width="${sw}"/>`
      : '';
  return `<g>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" ${fill} ${laneStroke(l.type, sw, k)}/>
    ${strike}
    <rect x="${x}" y="${cy}" width="${cw}" height="${ch}" rx="${ch / 2}" fill="${CHIP_BG}" fill-opacity="0.85"/>
    <circle cx="${x + padX + dot / 2}" cy="${cy + ch / 2}" r="${dot / 2}" fill="${LANE_COLOR[l.type]}"/>
    <text x="${x + padX + dot + fs * 0.4}" y="${cy + ch / 2 + fs * 0.36}" font-family="${FONT}" font-size="${fs}" font-weight="600" fill="#fff">${esc(label)}</text>
  </g>`;
}

function bandOverlay(b: BandDetail, laneBox: LaneDetail['box'], k: number, s: number, isTarget = false): string {
  const st = b.reviewStatus;
  const color = REVIEW_COLOR[st];
  const x = b.box.x * k;
  const y = b.box.y * k;
  const w = b.box.width * k;
  const h = Math.max(b.box.height * k, 6);
  const sw = Math.max(2, 2.2 * k);
  const fs = Math.max(11, 13 * s);
  const dash = REVIEW_DASH[st] ? `stroke-dasharray="${REVIEW_DASH[st]}"` : '';
  const double =
    st === 'corregido'
      ? `<rect x="${x - 4}" y="${y - 4}" width="${w + 8}" height="${h + 8}" rx="4" fill="none" stroke="${color}" stroke-width="${sw * 0.7}"/>`
      : '';
  const strike = st === 'descartado' ? `<line x1="${x}" y1="${y + h / 2}" x2="${x + w}" y2="${y + h / 2}" stroke="${color}" stroke-width="${sw}"/>` : '';

  // Etiqueta: cápsula oscura con el peso sobre la banda; si hay estado humano o dudosa, una cápsula
  // de color con la palabra va encima, alineada a la derecha (dos líneas: caben en carriles angostos).
  const tag = REVIEW_TAG[st];
  const weight = formatWeight(b);
  const ch = fs * 1.5;
  const pad = fs * 0.5;
  const ww = pad * 2 + textW(weight, fs, true);
  const right = (laneBox.x + laneBox.width) * k - 3 * s;
  const left = laneBox.x * k + 2;
  const wx = Math.max(left, right - ww);
  const wy = Math.max(1, y - ch - 3 * s);
  let tagSvg = '';
  if (tag) {
    const tfs = fs * 0.85;
    const tch = tfs * 1.45;
    const tw = tfs * 1.0 + textW(tag, tfs, true);
    const tx = Math.max(left, right - tw);
    const ty = Math.max(1, wy - tch - 2 * s);
    tagSvg = `<rect x="${tx}" y="${ty}" width="${tw}" height="${tch}" rx="${tch / 2}" fill="${color}"/>
       <text x="${tx + tw / 2}" y="${ty + tch / 2 + tfs * 0.36}" text-anchor="middle" font-family="${FONT}" font-size="${tfs}" font-weight="700" fill="${CHIP_BG}">${esc(tag)}</text>`;
  }
  let target = '';
  if (isTarget) {
    // Relleno translúcido + esquinas tipo visor + etiqueta «Buscada» bajo la banda: se ve a primera vista
    // y su forma no se confunde con ningún estado.
    const m = 5 * s;
    const L = Math.min(w / 3, 16 * s);
    const tsw = Math.max(3, 3.6 * s);
    const x0 = x - m;
    const y0 = y - m;
    const x1 = x + w + m;
    const y1 = y + h + m;
    const c = (px: number, py: number, dx: number, dy: number) =>
      `<path d="M${px + dx * L} ${py} L${px} ${py} L${px} ${py + dy * L}" fill="none" stroke="${TARGET_COLOR}" stroke-width="${tsw}" stroke-linecap="round"/>`;
    const lfs = fs * 0.85;
    const lch = lfs * 1.45;
    const lw = lfs * 1.0 + textW('Buscada', lfs, true);
    const lx = Math.max(laneBox.x * k + 2, x);
    const ly = y1 + 3 * s;
    target =
      `<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" rx="3" fill="${TARGET_COLOR}" fill-opacity="0.22"/>` +
      c(x0, y0, 1, 1) + c(x1, y0, -1, 1) + c(x0, y1, 1, -1) + c(x1, y1, -1, -1) +
      `<rect x="${lx}" y="${ly}" width="${lw}" height="${lch}" rx="${lch / 2}" fill="${TARGET_COLOR}"/>` +
      `<text x="${lx + lw / 2}" y="${ly + lch / 2 + lfs * 0.36}" text-anchor="middle" font-family="${FONT}" font-size="${lfs}" font-weight="800" fill="${CHIP_BG}">Buscada</text>`;
  }
  const ring = isTarget ? ` stroke="${TARGET_COLOR}" stroke-width="${Math.max(1.2, 1.4 * s)}"` : '';
  return `<g>
    ${double}
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="none" stroke="${color}" stroke-width="${sw}" ${dash}/>
    ${strike}
    ${target}
    <rect x="${wx}" y="${wy}" width="${ww}" height="${ch}" rx="${ch / 2}" fill="${CHIP_BG}" fill-opacity="0.85"${ring}/>
    ${tagSvg}
    <text x="${wx + pad}" y="${wy + ch / 2 + fs * 0.36}" font-family="${FONT}" font-size="${fs}" font-weight="600" fill="#fff"${st === 'descartado' ? ' text-decoration="line-through"' : ''}>${esc(weight)}</text>
  </g>`;
}

interface LegendItem {
  label: string;
  /** Dibuja la muestra dentro de un recuadro (x, y, ancho, alto) en coordenadas absolutas. */
  draw: (x: number, y: number, w: number, h: number, sw: number) => string;
}

const bandSwatch = (st: ReviewStatus) => (x: number, y: number, w: number, h: number, sw: number) => {
  const c = REVIEW_COLOR[st];
  const bx = x + w * 0.18;
  const bw = w * 0.64;
  const bh = h * 0.36;
  const by = y + (h - bh) / 2;
  const dash = REVIEW_DASH[st] ? `stroke-dasharray="${st === 'pendiente' ? '6 4' : '2 4'}"` : '';
  let out = `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="2" fill="#e9ecef" fill-opacity="0.35" stroke="${c}" stroke-width="${sw}" ${dash}/>`;
  if (st === 'descartado') out += `<line x1="${bx}" y1="${by + bh / 2}" x2="${bx + bw}" y2="${by + bh / 2}" stroke="${c}" stroke-width="${sw}"/>`;
  if (st === 'corregido') out += `<rect x="${bx - 3}" y="${by - 3}" width="${bw + 6}" height="${bh + 6}" rx="3" fill="none" stroke="${c}" stroke-width="${sw * 0.7}"/>`;
  return out;
};

const laneSwatch = (t: LaneType) => (x: number, y: number, w: number, h: number, sw: number) => {
  const lx = x + w * 0.3;
  const lw = w * 0.4;
  const ly = y + h * 0.14;
  const lh = h * 0.72;
  const st =
    t === 'marker'
      ? `stroke="${LANE_COLOR[t]}" stroke-width="${sw * 1.7}" fill="none"`
      : t === 'control'
        ? `stroke="${LANE_COLOR[t]}" stroke-width="${sw}" stroke-dasharray="5 3" fill="none"`
        : t === 'empty'
          ? `stroke="${LANE_COLOR[t]}" stroke-width="${sw}" stroke-dasharray="1.5 4" stroke-linecap="round" fill="none"`
          : t === 'excluded'
            ? `stroke="${LANE_COLOR[t]}" stroke-width="${sw}" fill="url(#lg-hatch)"`
            : `stroke="${LANE_COLOR[t]}" stroke-width="${sw}" fill="none"`;
  let out = `<rect x="${lx}" y="${ly}" width="${lw}" height="${lh}" rx="2" ${st}/>`;
  if (t === 'excluded') {
    out += `<line x1="${lx}" y1="${ly}" x2="${lx + lw}" y2="${ly + lh}" stroke="${LANE_COLOR[t]}" stroke-width="${sw * 0.8}"/><line x1="${lx + lw}" y1="${ly}" x2="${lx}" y2="${ly + lh}" stroke="${LANE_COLOR[t]}" stroke-width="${sw * 0.8}"/>`;
  }
  return out;
};

const BASE_GROUPS: { title: string; items: LegendItem[] }[] = [
  {
    title: 'BANDAS',
    items: [
      { label: 'Automática (detectada por el modelo)', draw: bandSwatch('automatico') },
      { label: 'Dudosa: pendiente de revisión (discontinua)', draw: bandSwatch('pendiente') },
      { label: 'Confirmada por el analista', draw: bandSwatch('confirmado') },
      { label: 'Descartada por el analista (punteada y tachada)', draw: bandSwatch('descartado') },
      { label: 'Corregida por el analista (doble borde)', draw: bandSwatch('corregido') },
    ],
  },
  {
    title: 'CARRILES',
    items: [
      { label: 'M  Marcador de peso (borde grueso)', draw: laneSwatch('marker') },
      { label: 'C  Control (discontinuo)', draw: laneSwatch('control') },
      { label: 'S  Muestra', draw: laneSwatch('sample') },
      { label: 'V  Vacío (puntos)  ·  X  Excluido (tachado)', draw: (x, y, w, h, sw) => laneSwatch('empty')(x - w * 0.14, y, w, h, sw) + laneSwatch('excluded')(x + w * 0.14, y, w, h, sw) },
      {
        label: 'Zona de ruido (rayado rojo)',
        draw: (x, y, w, h, sw) => `<rect x="${x + w * 0.15}" y="${y + h * 0.2}" width="${w * 0.7}" height="${h * 0.6}" rx="2" fill="url(#lg-noise)" stroke="${NOISE_COLOR}" stroke-width="${sw}"/>`,
      },
    ],
  },
];

const targetSwatch = (x: number, y: number, w: number, h: number, sw: number) => {
  const bx = x + w * 0.24;
  const bw = w * 0.52;
  const bh = h * 0.3;
  const by = y + (h - bh) / 2;
  const m = 3;
  const L = 5;
  const c = (px: number, py: number, dx: number, dy: number) =>
    `<path d="M${px + dx * L} ${py} L${px} ${py} L${px} ${py + dy * L}" fill="none" stroke="${TARGET_COLOR}" stroke-width="${sw * 1.1}" stroke-linecap="round"/>`;
  return (
    `<rect x="${bx - m}" y="${by - m}" width="${bw + 2 * m}" height="${bh + 2 * m}" rx="2" fill="${TARGET_COLOR}" fill-opacity="0.22"/>` +
    `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="2" fill="#e9ecef" fill-opacity="0.35" stroke="${REVIEW_COLOR.automatico}" stroke-width="${sw}"/>` +
    c(bx - m, by - m, 1, 1) +
    c(bx + bw + m, by - m, -1, 1) +
    c(bx - m, by + bh + m, 1, -1) +
    c(bx + bw + m, by + bh + m, -1, -1)
  );
};

function legendGroups(targetLabel?: string): { title: string; items: LegendItem[] }[] {
  if (!targetLabel) return BASE_GROUPS;
  return [{ ...BASE_GROUPS[0], items: [...BASE_GROUPS[0].items, { label: targetLabel, draw: targetSwatch }] }, BASE_GROUPS[1]];
}

interface LegendLayout {
  s: number;
  fs: number;
  pad: number;
  headH: number;
  row: number;
  sideBySide: boolean;
  subCols: number;
  height: number;
}

function legendLayout(width: number, groups: { items: LegendItem[] }[]): LegendLayout {
  const s = Math.max(0.55, Math.min(2.5, width / 1200));
  const fs = Math.max(11, 14 * s);
  const pad = Math.max(14, 24 * s);
  const headH = fs * 3.4;
  const row = fs * 2.3;
  const sideBySide = width >= 820;
  const groupW = sideBySide ? (width - pad * 3) / 2 : width - pad * 2;
  const subCols = groupW >= 1100 ? 2 : 1;
  const rowsPer = (n: number) => Math.ceil(n / subCols);
  const groupH = (n: number) => fs * 1.9 + rowsPer(n) * row;
  const body = sideBySide
    ? Math.max(...groups.map((g) => groupH(g.items.length)))
    : groups.reduce((acc, g) => acc + groupH(g.items.length) + fs * 0.8, 0);
  return { s, fs, pad, headH, row, sideBySide, subCols, height: Math.round(headH + body + pad * 0.9) };
}

function legendSvg(width: number, d: AnalysisDetail, targetLabel?: string): { svg: string; height: number } {
  const groups = legendGroups(targetLabel);
  const L = legendLayout(width, groups);
  const { fs, pad, row, s } = L;
  const sw = Math.max(1.6, 2 * s);
  const tileW = fs * 3.2;
  const tileH = fs * 1.75;
  const a = d.analysis;
  const groupW = L.sideBySide ? (width - pad * 3) / 2 : width - pad * 2;
  const subW = groupW / L.subCols;
  const parts: string[] = [];

  // Encabezado: marca y datos del análisis.
  const hy = pad * 0.55;
  parts.push(`<rect x="0" y="0" width="${width}" height="${L.height}" fill="#ffffff"/>`);
  parts.push(`<rect x="0" y="0" width="${width}" height="${Math.max(3, 4 * s)}" fill="${ACCENT}"/>`);
  parts.push(
    `<text x="${pad}" y="${hy + fs * 1.3}" font-family="${FONT}" font-size="${fs * 0.95}" font-weight="700" letter-spacing="${fs * 0.18}" fill="${ACCENT}">GELSCOPE</text>`,
  );
  const meta = `Muestra ${a.sampleCode}  ·  Analista ${a.analyst}  ·  ${a.createdAt.slice(0, 10)}  ·  Modelo ${d.result?.model.name ?? '—'} ${d.result?.model.version ?? ''}`;
  const metaX = pad + textW('GELSCOPE', fs * 0.95, true) + 8 * fs * 0.18 + fs * 1.6;
  const metaFs = Math.max(10, Math.min(fs * 0.95, ((width - metaX - pad) / Math.max(1, meta.length)) / 0.55));
  parts.push(`<text x="${metaX}" y="${hy + fs * 1.3}" font-family="${FONT}" font-size="${metaFs}" fill="${MUTED}">${esc(meta)}</text>`);
  parts.push(`<line x1="${pad}" y1="${L.headH - fs * 0.6}" x2="${width - pad}" y2="${L.headH - fs * 0.6}" stroke="#dfe4eb" stroke-width="1"/>`);

  let gy = L.headH;
  groups.forEach((g, gi) => {
    const gx = L.sideBySide ? pad + gi * (groupW + pad) : pad;
    const top = L.sideBySide ? L.headH : gy;
    parts.push(
      `<text x="${gx}" y="${top + fs * 0.95}" font-family="${FONT}" font-size="${fs * 0.78}" font-weight="700" letter-spacing="${fs * 0.08}" fill="${MUTED}">${g.title}</text>`,
    );
    g.items.forEach((it, i) => {
      const cx = gx + (i % L.subCols) * subW;
      const cy = top + fs * 1.9 + Math.floor(i / L.subCols) * row;
      parts.push(`<rect x="${cx}" y="${cy}" width="${tileW}" height="${tileH}" rx="${tileH * 0.22}" fill="#14181e"/>`);
      parts.push(it.draw(cx, cy, tileW, tileH, sw));
      parts.push(
        `<text x="${cx + tileW + fs * 0.75}" y="${cy + tileH / 2 + fs * 0.36}" font-family="${FONT}" font-size="${fs}" fill="${INK}">${esc(it.label)}</text>`,
      );
    });
    if (!L.sideBySide) gy += fs * 1.9 + Math.ceil(g.items.length / L.subCols) * row + fs * 0.8;
  });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${L.height}">
    <defs>${hatch('lg-hatch', LANE_COLOR.excluded)}${hatch('lg-noise', NOISE_COLOR)}</defs>
    ${parts.join('\n')}
  </svg>`;
  return { svg, height: L.height };
}

/**
 * renderAnnotated (RF-23, RNF-USA-02): PNG con carriles, bandas, marcador, controles, zona de ruido
 * y leyenda. Requiere un resultado vigente (el llamador verifica `stale`).
 *
 * Nota (D-74): con rotación ≠ 0 la API devuelve las coordenadas en la imagen original; la caja del
 * carril es aproximada en los extremos (la tira inclinada se aproxima por su cruce con la fila central).
 */
export async function renderAnnotated(detail: AnalysisDetail): Promise<Buffer> {
  if (!detail.result) throw new ExportError('El análisis no tiene resultados para anotar.');
  try {
    const base = await renderPng8Buffer(detail.image.localPath, EXPORT_MAX_SIDE);
    const meta = await sharp(base).metadata();
    const w = meta.width!;
    const h = meta.height!;
    const k = w / detail.image.width;
    // Escala del texto según el tamaño de la imagen exportada (no según el original).
    const s = Math.max(0.55, Math.min(2.5, Math.max(w, h) / 1200));
    const spec = detail.spec;
    const parts: string[] = [];
    if (spec.crop) {
      const c = spec.crop;
      parts.push(
        `<rect x="${c.x * k}" y="${c.y * k}" width="${c.width * k}" height="${c.height * k}" fill="none" stroke="#dfe6e9" stroke-opacity="0.8" stroke-width="${Math.max(1.5, 2 * k)}" stroke-dasharray="14 8"/>`,
      );
    }
    if (spec.noiseZone) {
      const n = spec.noiseZone;
      const fs = Math.max(11, 13 * s);
      const label = 'Zona de ruido';
      const ch = fs * 1.5;
      const cy = Math.max(1, n.y * k - ch - 3 * s);
      parts.push(`<rect x="${n.x * k}" y="${n.y * k}" width="${n.width * k}" height="${n.height * k}" rx="3" fill="url(#noise)" fill-opacity="0.75" stroke="${NOISE_COLOR}" stroke-width="${Math.max(2, 2.4 * k)}"/>
        <rect x="${n.x * k}" y="${cy}" width="${textW(label, fs, true) + fs}" height="${ch}" rx="${ch / 2}" fill="${CHIP_BG}" fill-opacity="0.85"/>
        <text x="${n.x * k + fs * 0.5}" y="${cy + ch / 2 + fs * 0.36}" font-family="${FONT}" font-size="${fs}" font-weight="600" fill="${NOISE_COLOR}">${label}</text>`);
    }
    for (const l of detail.result.lanes) parts.push(laneOverlay(l, k, s));
    // Las bandas después de todos los carriles: sus etiquetas quedan encima.
    const targets = new Set(matchTarget(detail, reportExtras(detail)).map((m) => m.band?.itemId));
    for (const l of detail.result.lanes) for (const b of l.bands) parts.push(bandOverlay(b, l.box, k, s, targets.has(b.itemId)));
    const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
      <defs>${hatch('hatch', LANE_COLOR.excluded)}${hatch('noise', NOISE_COLOR)}</defs>
      ${parts.join('\n')}</svg>`;
    const t = detail.spec.target;
    const legend = legendSvg(w, detail, t ? `${targetLabel(detail.spec.analysisType, t)}: ${targetText(t)}` : undefined);
    return await sharp(base)
      .extend({ bottom: legend.height, background: '#ffffff' })
      .composite([
        { input: Buffer.from(overlay), top: 0, left: 0 },
        { input: Buffer.from(legend.svg), top: h, left: 0 },
      ])
      .png()
      .toBuffer();
  } catch (e) {
    if (e instanceof ExportError) throw e;
    throw new ExportError(`No se pudo generar la imagen anotada: ${(e as Error).message}`);
  }
}

/**
 * Foto base sin anotaciones (D-88), a color o en escala de grises. Se exporta tal como se analizó
 * (mismo tamaño máximo que la anotada), para publicarla o adjuntarla aparte.
 */
export async function renderBase(detail: AnalysisDetail, opts: { grayscale?: boolean } = {}): Promise<Buffer> {
  try {
    const base = await renderPng8Buffer(detail.image.localPath, EXPORT_MAX_SIDE);
    return opts.grayscale ? await sharp(base).toColourspace('b-w').png().toBuffer() : base;
  } catch (e) {
    throw new ExportError(`No se pudo generar la foto base: ${(e as Error).message}`);
  }
}
