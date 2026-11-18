// M4 · imagen anotada con leyenda (RF-23, RNF-USA-02).
// Los estados nunca dependen solo del color: cada uno tiene trazo y etiqueta propios.
import sharp from 'sharp';
import { ExportError } from '../../shared/errors';
import type { AnalysisDetail, BandDetail, LaneDetail, LaneType, ReviewStatus } from '../../shared/types';
import { renderPng8Buffer } from '../m3/images';

export const EXPORT_MAX_SIDE = 3000;
const FONT = "Arial, Helvetica, 'DejaVu Sans', sans-serif";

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
const REVIEW_TAG: Record<ReviewStatus, string> = {
  automatico: '',
  pendiente: '[?]',
  confirmado: '[OK]',
  descartado: '[X]',
  corregido: '[C]',
};
const REVIEW_DASH: Record<ReviewStatus, string> = {
  automatico: '',
  pendiente: '10 6',
  confirmado: '',
  descartado: '2 5',
  corregido: '',
};
const REVIEW_COLOR: Record<ReviewStatus, string> = {
  automatico: '#00b894',
  pendiente: '#e17055',
  confirmado: '#0984e3',
  descartado: '#636e72',
  corregido: '#6c5ce7',
};

export const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function formatWeight(b: BandDetail): string {
  return b.molecularWeight
    ? `${Number(b.molecularWeight.value.toPrecision(4))} ${b.molecularWeight.unit}`
    : '—';
}

function laneOverlay(l: LaneDetail, k: number): string {
  const x = l.box.x * k;
  const y = l.box.y * k;
  const w = l.box.width * k;
  const h = l.box.height * k;
  const sw = Math.max(2, 2.5 * k);
  const fs = Math.max(14, 18 * k);
  const style: Record<LaneType, string> = {
    marker: `stroke="#fdcb6e" stroke-width="${sw * 1.6}"`,
    control: `stroke="#00cec9" stroke-width="${sw}" stroke-dasharray="${8 * k + 4} ${4 * k + 3}"`,
    sample: `stroke="#74b9ff" stroke-width="${sw}"`,
    empty: `stroke="#b2bec3" stroke-width="${sw}" stroke-dasharray="2 6"`,
    excluded: `stroke="#636e72" stroke-width="${sw}" fill="url(#hatch)"`,
  };
  const fill = l.type === 'excluded' ? '' : 'fill="none"';
  const flag = l.questionable ? ' [?]' : '';
  const full = `${LANE_LETTER[l.type]}${l.index} ${LANE_TYPE_LABEL[l.type]}${flag}${l.signal === 'absent' ? ' · sin bandas' : ''}`;
  const label = full.length * fs * 0.6 + 12 <= w ? full : `${LANE_LETTER[l.type]}${l.index}${flag}`;
  const strike =
    l.type === 'excluded'
      ? `<line x1="${x}" y1="${y}" x2="${x + w}" y2="${y + h}" stroke="#636e72" stroke-width="${sw}"/>
         <line x1="${x + w}" y1="${y}" x2="${x}" y2="${y + h}" stroke="#636e72" stroke-width="${sw}"/>`
      : '';
  return `<g>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" ${fill} ${style[l.type]}/>
    ${strike}
    <rect x="${x}" y="${Math.max(0, y - fs * 1.6)}" width="${Math.min(w, label.length * fs * 0.62 + 12)}" height="${fs * 1.5}" fill="#111" fill-opacity="0.78"/>
    <text x="${x + 6}" y="${Math.max(0, y - fs * 1.6) + fs * 1.1}" font-family="${FONT}" font-size="${fs}" fill="#fff">${esc(label)}</text>
  </g>`;
}

function bandOverlay(b: BandDetail, laneBox: LaneDetail['box'], k: number): string {
  const st = b.reviewStatus;
  const x = b.box.x * k;
  const y = b.box.y * k;
  const w = b.box.width * k;
  const h = Math.max(b.box.height * k, 6);
  const sw = Math.max(2, 2.2 * k);
  const fs = Math.max(13, 16 * k);
  const dash = REVIEW_DASH[st] ? `stroke-dasharray="${REVIEW_DASH[st]}"` : '';
  const double =
    st === 'corregido'
      ? `<rect x="${x - 4}" y="${y - 4}" width="${w + 8}" height="${h + 8}" fill="none" stroke="${REVIEW_COLOR[st]}" stroke-width="${sw * 0.7}"/>`
      : '';
  const text = `${REVIEW_TAG[st] ? REVIEW_TAG[st] + ' ' : ''}${formatWeight(b)}`;
  const tx = (laneBox.x + laneBox.width) * k - 4;
  const ty = b.yCenter * k;
  const strike = st === 'descartado' ? `<line x1="${x}" y1="${y + h / 2}" x2="${x + w}" y2="${y + h / 2}" stroke="${REVIEW_COLOR[st]}" stroke-width="${sw}"/>` : '';
  return `<g>
    ${double}
    <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${REVIEW_COLOR[st]}" stroke-width="${sw}" ${dash}/>
    ${strike}
    <text x="${tx}" y="${ty - 3}" text-anchor="end" font-family="${FONT}" font-size="${fs}" font-weight="bold" fill="#fff" stroke="#000" stroke-width="${fs * 0.22}" paint-order="stroke">${esc(text)}</text>
  </g>`;
}

const LEGEND_ITEMS = 9;
const legendColumns = (width: number): number => (width >= 1800 ? 3 : width >= 900 ? 2 : 1);

function legendSvg(width: number, height: number, k: number, d: AnalysisDetail): string {
  const fs = Math.max(14, 16 * k);
  const row = fs * 1.9;
  const sw = Math.max(2, 2.2 * k);
  const items: { label: string; draw: (x: number, y: number) => string }[] = [
    { label: 'Banda automática', draw: (x, y) => `<rect x="${x}" y="${y}" width="40" height="14" fill="none" stroke="${REVIEW_COLOR.automatico}" stroke-width="${sw}"/>` },
    { label: '[?] Dudosa (pendiente de revisión)', draw: (x, y) => `<rect x="${x}" y="${y}" width="40" height="14" fill="none" stroke="${REVIEW_COLOR.pendiente}" stroke-width="${sw}" stroke-dasharray="10 6"/>` },
    { label: '[OK] Confirmada por el analista', draw: (x, y) => `<rect x="${x}" y="${y}" width="40" height="14" fill="none" stroke="${REVIEW_COLOR.confirmado}" stroke-width="${sw}"/>` },
    { label: '[X] Descartada (trazo punteado y tachada)', draw: (x, y) => `<rect x="${x}" y="${y}" width="40" height="14" fill="none" stroke="${REVIEW_COLOR.descartado}" stroke-width="${sw}" stroke-dasharray="2 5"/><line x1="${x}" y1="${y + 7}" x2="${x + 40}" y2="${y + 7}" stroke="${REVIEW_COLOR.descartado}" stroke-width="${sw}"/>` },
    { label: '[C] Corregida por el analista (doble trazo)', draw: (x, y) => `<rect x="${x - 3}" y="${y - 3}" width="46" height="20" fill="none" stroke="${REVIEW_COLOR.corregido}" stroke-width="${sw * 0.7}"/><rect x="${x}" y="${y}" width="40" height="14" fill="none" stroke="${REVIEW_COLOR.corregido}" stroke-width="${sw}"/>` },
    { label: 'M = carril marcador (trazo grueso)', draw: (x, y) => `<rect x="${x}" y="${y}" width="40" height="14" fill="none" stroke="#fdcb6e" stroke-width="${sw * 1.6}"/>` },
    { label: 'C = control (discontinuo) · S = muestra', draw: (x, y) => `<rect x="${x}" y="${y}" width="40" height="14" fill="none" stroke="#00cec9" stroke-width="${sw}" stroke-dasharray="8 4"/>` },
    { label: 'V = vacío (puntos) · X = excluido (tachado)', draw: (x, y) => `<rect x="${x}" y="${y}" width="40" height="14" fill="url(#hatch)" stroke="#636e72" stroke-width="${sw}"/>` },
    { label: 'Zona de ruido (rayado)', draw: (x, y) => `<rect x="${x}" y="${y}" width="40" height="14" fill="url(#hatch)" stroke="#d63031" stroke-width="${sw}"/>` },
  ];
  const cols = legendColumns(width);
  const colW = (width - 40) / cols;
  const cells = items
    .map((it, i) => {
      const cx = 20 + (i % cols) * colW;
      const cy = 14 + Math.floor(i / cols) * row + 6;
      return `${it.draw(cx, cy)}<text x="${cx + 52}" y="${cy + 12}" font-family="${FONT}" font-size="${fs}" fill="#222">${esc(it.label)}</text>`;
    })
    .join('');
  const a = d.analysis;
  const foot = `Gelscope · Muestra ${a.sampleCode} · Analista ${a.analyst} · ${a.createdAt.slice(0, 10)} · Modelo ${d.result?.model.name ?? '—'} ${d.result?.model.version ?? ''}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="8" stroke="#636e72" stroke-width="2"/></pattern></defs>
    <rect width="${width}" height="${height}" fill="#fff"/>
    ${cells}
    <text x="20" y="${height - 10}" font-family="${FONT}" font-size="${fs * 0.9}" fill="#555">${esc(foot)}</text>
  </svg>`;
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
    const spec = detail.spec;
    const parts: string[] = [];
    if (spec.crop) {
      const c = spec.crop;
      parts.push(`<rect x="${c.x * k}" y="${c.y * k}" width="${c.width * k}" height="${c.height * k}" fill="none" stroke="#dfe6e9" stroke-width="${Math.max(1.5, 2 * k)}" stroke-dasharray="14 8"/>`);
    }
    if (spec.noiseZone) {
      const n = spec.noiseZone;
      parts.push(`<rect x="${n.x * k}" y="${n.y * k}" width="${n.width * k}" height="${n.height * k}" fill="url(#hatch)" fill-opacity="0.7" stroke="#d63031" stroke-width="${Math.max(2, 2.5 * k)}"/>
        <text x="${n.x * k + 4}" y="${Math.max(n.y * k - 6, Math.max(13, 16 * k) + 2)}" font-family="${FONT}" font-size="${Math.max(13, 16 * k)}" fill="#fff" stroke="#000" stroke-width="3" paint-order="stroke">Zona de ruido</text>`);
    }
    for (const l of detail.result.lanes) {
      parts.push(laneOverlay(l, k));
      for (const b of l.bands) parts.push(bandOverlay(b, l.box, k));
    }
    const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
      <defs><pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="8" stroke="#636e72" stroke-width="2"/></pattern></defs>
      ${parts.join('\n')}</svg>`;
    const legendH = Math.round(Math.max(14, 16 * k) * 1.9 * Math.ceil(LEGEND_ITEMS / legendColumns(w)) + 56);
    return await sharp(base)
      .extend({ bottom: legendH, background: '#ffffff' })
      .composite([
        { input: Buffer.from(overlay), top: 0, left: 0 },
        { input: Buffer.from(legendSvg(w, legendH, k, detail)), top: h, left: 0 },
      ])
      .png()
      .toBuffer();
  } catch (e) {
    if (e instanceof ExportError) throw e;
    throw new ExportError(`No se pudo generar la imagen anotada: ${(e as Error).message}`);
  }
}
