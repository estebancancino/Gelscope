// M4 · informe PDF (RF-21, SRS 3.4): identificación, imagen anotada, resumen, resultados,
// confianza, revisiones, notas, versión del modelo y firma del analista; separa lo automático de lo humano.
// Diseño de la plantilla: D-87. Solo fuentes estándar WinAnsi (D-38): nada de flechas ni íconos de texto;
// los símbolos se dibujan con formas.
import PDFDocument from 'pdfkit';
import type { AnalysisDetail, BandDetail, DnaMode, ReviewDecisionRecord, ReviewStatus } from '../../shared/types';
import { ExportError } from '../../shared/errors';
import { formatWeight, LANE_TYPE_LABEL, REVIEW_LABEL } from './annotate';
import {
  ANALYSIS_TYPE_LABEL,
  contaminatedBlanks,
  fmtDna,
  laneDna,
  markerText,
  matchTarget,
  reportExtras,
  SAMPLE_TYPE_LABEL,
  targetLabel,
  targetText as describeTarget,
} from './extras';

export interface PdfOptions {
  /** Desactivar la compresión solo en pruebas, para poder inspeccionar el texto. */
  compress?: boolean;
  /** Fecha de emisión del informe (por defecto, ahora). */
  issuedAt?: Date;
  /** ADN informado (D-88): de la banda buscada o total del carril. Por defecto, según haya banda buscada. */
  dnaMode?: DnaMode;
}

const ACTION_LABEL = { confirm: 'Confirmó', discard: 'Descartó', correct: 'Corrigió' } as const;
const SIGNAL_LABEL = { present: 'Presente', absent: 'Ausente', empty: 'Vacío', excluded: 'Excluido' } as const;

// Paleta: la misma de la interfaz (styles.css). Todo texto sobre blanco tiene contraste ≥ 4.5:1.
const C = {
  ink: '#1b2330',
  muted: '#5b6676',
  line: '#dfe4eb',
  soft: '#f5f7fa',
  accent: '#1f4e8c',
  accentSoft: '#e9f0f9',
  warn: '#8a5100',
  warnSoft: '#fff6e0',
  warnLine: '#e8b04b',
} as const;

const STATE: Record<ReviewStatus, { color: string; tint: string; dash?: [number, number] }> = {
  automatico: { color: C.muted, tint: '#ffffff' },
  pendiente: { color: '#c2410c', tint: '#fff1e8', dash: [2.2, 1.4] },
  confirmado: { color: '#1971c2', tint: '#e8f2fc' },
  descartado: { color: '#5f6b7a', tint: '#f1f3f5', dash: [0.6, 1.2] },
  corregido: { color: '#6741d9', tint: '#f1edfd' },
};
const ACTION_COLOR = { confirm: STATE.confirmado.color, discard: STATE.descartado.color, correct: STATE.corregido.color } as const;

const PAGE_M = 48;
const TOP_M = 58;
const BOTTOM_M = 62;

function fmtDate(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

function describeItem(detail: AnalysisDetail, itemId: string): string {
  for (const l of detail.result?.lanes ?? []) {
    if (l.itemId === itemId) return `carril ${l.index}`;
    const i = l.bands.findIndex((x) => x.itemId === itemId);
    if (i >= 0) return `carril ${l.index}, banda ${i + 1}`;
  }
  return itemId;
}

function describeChange(d: ReviewDecisionRecord): string {
  if (d.action !== 'correct') return '';
  const nv = (d.newValue ?? {}) as Record<string, unknown>;
  const ov = (d.oldValue ?? {}) as Record<string, unknown>;
  const w = (x: unknown) => {
    const m = x as { value: number; unit: string } | null | undefined;
    return m ? `${Number(m.value.toPrecision(4))} ${m.unit}` : 'sin valor';
  };
  const out: string[] = [];
  if ('molecularWeight' in nv) out.push(`peso de ${w(ov.molecularWeight)} a ${w(nv.molecularWeight)}`);
  if (nv.type) out.push(`tipo de ${String(ov.type ?? '?')} a ${String(nv.type)}`);
  if (typeof nv.yCenter === 'number') out.push(`posición Y de ${String(ov.yCenter ?? '?')} a ${nv.yCenter}`);
  return out.join('; ');
}

// D-88: el estado ya está en su columna; el origen solo dice quién decidió.
const origin = (st: ReviewStatus): string => (st === 'automatico' || st === 'pendiente' ? 'Automático' : 'Analista');

/** exportPdf (RF-21): devuelve el PDF como Buffer. `annotatedPng` es la imagen de renderAnnotated. */
export function buildPdf(detail: AnalysisDetail, annotatedPng: Buffer, opts: PdfOptions = {}): Promise<Buffer> {
  const result = detail.result;
  if (!result) return Promise.reject(new ExportError('El análisis no tiene resultados para exportar.'));
  const a = detail.analysis;
  const extras = reportExtras(detail, opts.dnaMode);
  const matches = matchTarget(detail, extras);
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: TOP_M, bottom: BOTTOM_M, left: PAGE_M, right: PAGE_M },
    bufferPages: true,
    compress: opts.compress ?? true,
    info: {
      Title: `Informe Gelscope · ${a.sampleCode}`,
      Author: a.analyst,
      Subject: 'Análisis de gel de electroforesis',
      Creator: 'Gelscope',
    },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const X = PAGE_M;
  const W = doc.page.width - PAGE_M * 2;
  const bottom = () => doc.page.height - BOTTOM_M;
  const room = () => bottom() - doc.y;
  /** Salta de página si no caben `h` puntos. Devuelve true si saltó. */
  const ensure = (h: number): boolean => {
    if (doc.y + h > bottom()) {
      doc.addPage();
      doc.y = TOP_M;
      return true;
    }
    return false;
  };
  const font = (bold: boolean, size: number, color: string = C.ink) => doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(color);
  /** Texto de una línea en una posición fija (no mueve el cursor de flujo ni crea páginas). */
  const put = (t: string, x: number, y: number, o: PDFKit.Mixins.TextOptions = {}) =>
    doc.text(t, x, y, { lineBreak: false, ...o });

  const section = (title: string, minBody = 40) => {
    ensure(34 + minBody);
    doc.y += 14;
    const y = doc.y;
    doc.roundedRect(X, y + 1, 3, 12, 1.5).fill(C.accent);
    font(true, 12, C.ink);
    put(title, X + 10, y);
    doc.y = y + 22;
  };

  // ---------- Encabezado ----------
  const issued = opts.issuedAt ?? new Date();
  font(true, 8.5, C.accent);
  put('GELSCOPE', X, TOP_M - 10, { characterSpacing: 2 });
  font(false, 8.5, C.muted);
  put(`Emitido el ${fmtDate(issued)}`, X, TOP_M - 10, { width: W, align: 'right' });
  font(true, 20, C.ink);
  doc.text('Informe de análisis de gel de electroforesis', X, TOP_M + 6, { width: W });
  doc.y += 4;
  doc.moveTo(X, doc.y).lineTo(X + 48, doc.y).lineWidth(2.5).strokeColor(C.accent).stroke();
  doc.moveTo(X + 52, doc.y).lineTo(X + W, doc.y).lineWidth(0.6).strokeColor(C.line).stroke();
  doc.y += 10;

  // Aviso de herramienta de apoyo (SRS 3.4)
  {
    const msg = 'Gelscope es una herramienta de apoyo: los resultados automáticos no sustituyen el veredicto del investigador.';
    font(false, 8.5, C.ink);
    const h = doc.heightOfString(msg, { width: W - 30 }) + 12;
    const y = doc.y;
    doc.roundedRect(X, y, W, h, 4).fill(C.accentSoft);
    doc.rect(X, y, 3, h).fill(C.accent);
    doc.circle(X + 14, y + h / 2, 4.2).lineWidth(1).strokeColor(C.accent).stroke();
    font(true, 6.5, C.accent);
    put('i', X + 12.6, y + h / 2 - 2.6);
    font(false, 8.5, C.ink);
    doc.text(msg, X + 24, y + 6, { width: W - 30 });
    doc.y = y + h;
  }

  // ---------- Identificación ----------
  section('Identificación de la muestra', 120);
  const field = (label: string, value: string | undefined, x: number, y: number, w: number): number => {
    font(false, 7.5, C.muted);
    put(label, x, y);
    font(true, 10, C.ink);
    const v = value && value.trim().length ? value : '—';
    doc.text(v, x, y + 11, { width: w });
    return doc.y - y;
  };
  const sp = detail.spec;
  const t = extras.target;
  const targetText = t ? describeTarget(t) : '';
  const targetName = t ? targetLabel(extras.analysisType, t) : 'Banda buscada';
  const colW = (W - 16) / 2;
  const rows: [string, string | undefined, string?, string?][] = [
    ['Código de muestra', a.sampleCode, 'Analista', a.analyst],
    ['Fecha de registro', fmtDate(a.createdAt), 'Versión del modelo', `${result.model.name} ${result.model.version}`],
    ['Descripción', a.description],
    ['Imagen', `${detail.image.format.toUpperCase()} · ${detail.image.width} × ${detail.image.height} px · SHA-256 ${detail.image.sha256.slice(0, 16)}…`],
    // D-88 (orden de la concordancia con Importar): cada dato solo si se capturó; los análisis
    // anteriores no los tienen y no se muestra un «—» engañoso.
    ...(extras.analysisType || extras.sampleType
      ? [
          [
            'Tipo de análisis',
            extras.analysisType ? ANALYSIS_TYPE_LABEL[extras.analysisType] : undefined,
            'Origen de la muestra',
            extras.sampleType ? SAMPLE_TYPE_LABEL[extras.sampleType] : undefined,
          ] as [string, string | undefined, string, string | undefined],
        ]
      : []),
    ['Marcador', sp.marker ? `${markerText(sp.marker)} · ${sp.marker.unit}: ${sp.marker.weights.join(', ')}` : 'Sin marcador: los pesos no son válidos'],
    ...(t ? [[targetName, targetText] as [string, string]] : []),
    ['Umbral de bandas', String(sp.bandThreshold), 'Umbral de cuestionables', String(sp.questionableThreshold)],
  ];
  {
    const y0 = doc.y;
    const pad = 12;
    // Se dibuja primero el texto para medir; el fondo se pinta debajo después.
    const startPage = doc.bufferedPageRange().count;
    let y = y0 + pad;
    for (const [l1, v1, l2, v2] of rows) {
      if (l2 === undefined) {
        y += field(l1, v1, X + pad, y, W - pad * 2) + 7;
      } else {
        const h1 = field(l1, v1, X + pad, y, colW - pad);
        const h2 = field(l2, v2, X + pad + colW + 4, y, colW - pad);
        y += Math.max(h1, h2) + 7;
      }
    }
    const h = y - y0 + pad - 7;
    if (doc.bufferedPageRange().count === startPage) {
      // Marco sutil alrededor del bloque (se dibuja encima con solo trazo para no tapar el texto).
      doc.roundedRect(X, y0, W, h, 5).lineWidth(0.7).strokeColor(C.line).stroke();
    }
    doc.y = y0 + h;
  }

  // ---------- Resumen ----------
  section('Resumen', 70);
  const humans = detail.decisions.filter((d) => !d.undone);
  const kpis: { label: string; value: number; alert?: boolean }[] = [
    { label: 'Carriles detectados', value: result.summary.laneCount },
    { label: 'Bandas detectadas', value: result.summary.bandCount },
    { label: 'Elementos cuestionables', value: result.summary.questionableCount },
    { label: 'Pendientes sin revisar', value: detail.pendingCount, alert: detail.pendingCount > 0 },
    { label: 'Decisiones del analista', value: humans.length },
  ];
  {
    const gap = 8;
    const cw = (W - gap * (kpis.length - 1)) / kpis.length;
    const y = doc.y;
    const ch = 52;
    kpis.forEach((k, i) => {
      const x = X + i * (cw + gap);
      doc.roundedRect(x, y, cw, ch, 5).fillAndStroke(k.alert ? C.warnSoft : C.soft, k.alert ? C.warnLine : C.line);
      font(true, 20, k.alert ? C.warn : C.ink);
      put(String(k.value), x + 10, y + 8);
      font(false, 7.5, k.alert ? C.warn : C.muted);
      doc.text(k.label, x + 10, y + 32, { width: cw - 14, lineBreak: false, ellipsis: true });
    });
    doc.y = y + ch + 8;
  }
  // Banda buscada: en qué carriles se encontró (D-88).
  if (matches.length) {
    const yes = matches.filter((m) => m.band).map((m) => m.laneIndex);
    const no = matches.filter((m) => !m.band).map((m) => m.laneIndex);
    const msg = `${targetName} (${targetText}): encontrada en ${yes.length ? `carril${yes.length > 1 ? 'es' : ''} ${yes.join(', ')}` : 'ningún carril'}${no.length ? ` · no encontrada en carril${no.length > 1 ? 'es' : ''} ${no.join(', ')}` : ''}.`;
    font(true, 8.5, C.ink);
    const h = doc.heightOfString(msg, { width: W - 30 }) + 12;
    ensure(h + 6);
    const y = doc.y;
    doc.roundedRect(X, y, W, h, 4).fill('#fff8db');
    doc.rect(X, y, 3, h).fill('#9a6b00');
    font(true, 8.5, C.ink);
    doc.text(msg, X + 14, y + 6, { width: W - 30 });
    doc.y = y + h + 6;
  }
  // Advertencias: primero la del blanco con bandas (D-88, pedido del laboratorio), destacada en rojo.
  const alerts = [
    ...contaminatedBlanks(detail, extras).map((l) => ({
      strong: true,
      label: 'Posible contaminación: ',
      message: `el blanco (carril ${l.index}) tiene ${l.bands.filter((b) => b.reviewStatus !== 'descartado').length} banda(s). El blanco no lleva ADN y no debería amplificar; revise antes de aceptar los resultados.`,
    })),
    ...result.warnings.map((w) => ({ strong: false, label: `Advertencia (${w.code}): `, message: w.message })),
  ];
  for (const w of alerts) {
    const tone = w.strong ? { soft: '#fdecec', line: '#c92a2a', text: '#a51d1d' } : { soft: C.warnSoft, line: C.warnLine, text: C.warn };
    font(false, 8.5);
    const h = doc.heightOfString(w.label + w.message, { width: W - 34 }) + (w.strong ? 16 : 12);
    ensure(h + 6);
    const y = doc.y;
    doc.roundedRect(X, y, W, h, 4).fill(tone.soft);
    doc.rect(X, y, w.strong ? 4 : 3, h).fill(tone.line);
    if (w.strong) doc.roundedRect(X, y, W, h, 4).lineWidth(0.8).strokeColor(tone.line).stroke();
    // Triángulo de alerta dibujado (WinAnsi no tiene el símbolo).
    const cx = X + 14;
    const cy = y + h / 2;
    doc.polygon([cx, cy - 5], [cx + 5.5, cy + 4.5], [cx - 5.5, cy + 4.5]).lineWidth(1).strokeColor(tone.text).stroke();
    font(true, 6, tone.text);
    put('!', cx - 1, cy - 2.2);
    font(true, 8.5, tone.text);
    doc.text(w.label, X + 26, y + (w.strong ? 8 : 6), { width: W - 34, continued: true });
    font(false, 8.5, C.ink);
    doc.text(w.message);
    doc.y = y + h + 6;
  }

  // ---------- Imagen anotada (D-88: antes de la tabla, como lee el laboratorio) ----------
  {
    // Dimensiones desde la cabecera IHDR del PNG (bytes 16 a 23).
    const img = { width: annotatedPng.readUInt32BE(16), height: annotatedPng.readUInt32BE(20) };
    const natH = (W / img.width) * img.height;
    const maxH = doc.page.height - TOP_M - BOTTOM_M - 40;
    const wantH = Math.min(natH, maxH);
    // Si en lo que queda de la página la imagen saldría muy reducida, empieza en una página nueva.
    if (room() - 36 < Math.min(wantH, 300)) {
      doc.addPage();
      doc.y = TOP_M;
    }
    section('Imagen anotada', 0);
    const h = Math.min(wantH, room() - 4);
    const scale = h / img.height;
    const iw = Math.min(W, img.width * scale);
    const ih = img.height * (iw / img.width);
    const ix = X + (W - iw) / 2;
    const iy = doc.y;
    doc.image(annotatedPng, ix, iy, { width: iw, height: ih });
    doc.roundedRect(ix, iy, iw, ih, 3).lineWidth(0.7).strokeColor(C.line).stroke();
    doc.y = iy + ih + 4;
  }

  // ---------- Resultados ----------
  section('Resultados por carril y banda', 60);
  const dnaByBand = extras.dnaByBand;
  const ngMode = extras.dnaMode;
  const showNg = Object.keys(dnaByBand).length > 0;
  const cols = [
    { t: 'Carril', w: 32 },
    { t: 'Tipo', w: 46 },
    { t: 'Presencia', w: 46 },
    { t: 'Banda', w: 38 },
    { t: 'Pos. Y (px)', w: 44 },
    { t: 'Peso', w: 52 },
    ...(showNg ? [{ t: ngMode === 'total' ? 'ADN total (ng)' : 'ADN (ng)', w: 56 }] : []),
    { t: 'Confianza', w: 58 },
    { t: 'Estado', w: 70 },
    { t: 'Origen', w: 0 },
  ];
  cols[cols.length - 1].w = W - cols.slice(0, -1).reduce((s, c) => s + c.w, 0);
  const colX = cols.map((_, i) => X + cols.slice(0, i).reduce((s, c) => s + c.w, 0));
  const ci = (t: string) => cols.findIndex((c) => c.t.startsWith(t));
  const [cBand, cPos, cW, cNg, cConf, cSt, cOr] = [ci('Banda'), ci('Pos.'), ci('Peso'), ci('ADN'), ci('Confianza'), ci('Estado'), ci('Origen')];
  const ROW = 17;
  const LANE_TINT = '#e4eaf2'; // D-88: fondo de carril alterno más visible que antes (#f5f7fa)
  const TARGET_TINT = '#ffe08a';
  const TARGET_LINE = '#9a6b00';
  const head = () => {
    const y = doc.y;
    font(true, 7, C.muted);
    cols.forEach((c, i) => put(c.t.toUpperCase(), colX[i] + 4, y + 4, { characterSpacing: 0.4 }));
    doc.moveTo(X, y + 15).lineTo(X + W, y + 15).lineWidth(0.9).strokeColor(C.ink).stroke();
    doc.y = y + 17;
  };
  const pill = (st: ReviewStatus, x: number, y: number, w: number) => {
    const s = STATE[st];
    if (st === 'automatico') {
      font(false, 8, C.muted);
      put('—', x + 4, y + 5);
      return;
    }
    const label = REVIEW_LABEL[st];
    font(true, 7.5, s.color);
    const tw = Math.min(w - 8, doc.widthOfString(label) + 14);
    const py = y + 3;
    const ph = 11;
    doc.roundedRect(x + 2, py, tw, ph, ph / 2).fill(s.tint);
    doc.lineWidth(0.8).strokeColor(s.color);
    if (s.dash) doc.dash(s.dash[0], { space: s.dash[1] });
    doc.roundedRect(x + 2, py, tw, ph, ph / 2).stroke();
    doc.undash();
    if (st === 'corregido') doc.roundedRect(x + 0.5, py - 1.5, tw + 3, ph + 3, (ph + 3) / 2).lineWidth(0.5).stroke();
    font(true, 7.5, s.color);
    put(label, x + 2 + 7, py + 2.3);
  };
  const confCell = (v: number, x: number, y: number, low: boolean) => {
    font(false, 8, low ? STATE.pendiente.color : C.ink);
    put(v.toFixed(2), x + 4, y + 5);
    const bx = x + 26;
    const bw = 28;
    doc.roundedRect(bx, y + 7.5, bw, 3, 1.5).fill('#d5dce6');
    doc.roundedRect(bx, y + 7.5, Math.max(1.5, bw * Math.max(0, Math.min(1, v))), 3, 1.5).fill(low ? STATE.pendiente.color : '#4f74a8');
  };
  /** Ícono de banda buscada: esquinas de visor (WinAnsi no tiene símbolos). */
  const targetIcon = (x: number, y: number) => {
    const s = 7;
    const L = 2.6;
    doc.lineWidth(1.1).strokeColor(TARGET_LINE);
    for (const [px, py, dx, dy] of [[x, y, 1, 1], [x + s, y, -1, 1], [x, y + s, 1, -1], [x + s, y + s, -1, -1]] as const) {
      doc.moveTo(px + dx * L, py).lineTo(px, py).lineTo(px, py + dy * L).stroke();
    }
    doc.rect(x + 2.2, y + 3, s - 4.4, 1.2).fill(TARGET_LINE);
  };
  const targetIds = new Set(matches.map((m) => m.band?.itemId).filter(Boolean));
  const blankIdx = new Set(extras.blankLanes);
  head();
  result.lanes.forEach((lane, li) => {
    // D-88: el marcador va en una sola fila (sus pesos son conocidos); se despliega solo si el analista lo revisó.
    const collapse = lane.type === 'marker' && lane.bands.every((b) => b.reviewStatus === 'automatico');
    const n = collapse ? 1 : Math.max(1, lane.bands.length);
    if (doc.y + Math.min(n * ROW, ROW * 3) > bottom()) {
      doc.addPage();
      doc.y = TOP_M;
      head();
    }
    const laneTotal = showNg && ngMode === 'total' ? laneDna(lane, extras) : undefined;
    for (let r = 0; r < n; r++) {
      if (doc.y + ROW > bottom()) {
        doc.addPage();
        doc.y = TOP_M;
        head();
      }
      const y = doc.y;
      const b: BandDetail | undefined = collapse ? undefined : lane.bands[r];
      const isTarget = !!b && targetIds.has(b.itemId);
      if (li % 2 === 1) doc.rect(X, y, W, ROW).fill(LANE_TINT);
      if (isTarget) {
        // D-88: la banda buscada destaca en toda la fila (fondo, borde y barra a la izquierda).
        doc.rect(X, y, W, ROW).fill(TARGET_TINT);
        doc.rect(X + 0.4, y + 0.4, W - 0.8, ROW - 0.8).lineWidth(0.8).strokeColor(TARGET_LINE).stroke();
        doc.rect(X, y, 3.5, ROW).fill(TARGET_LINE);
      }
      if (r === 0) {
        font(true, 8.5);
        put(String(lane.index), colX[0] + 4, y + 4.5);
        font(false, 8);
        put(blankIdx.has(lane.index) ? 'Blanco' : LANE_TYPE_LABEL[lane.type], colX[1] + 4, y + 5);
        font(false, 8, lane.signal === 'present' ? C.ink : C.muted);
        put(SIGNAL_LABEL[lane.signal], colX[2] + 4, y + 5);
      }
      if (collapse) {
        const unit = lane.bands[0]?.molecularWeight?.unit ?? '';
        const ws = lane.bands.map((x) => x.molecularWeight?.value).filter((v): v is number => v != null);
        font(false, 8, C.muted);
        put(
          `${lane.bands.length} bandas de referencia${ws.length ? `: ${ws.join(', ')} ${unit}` : ''}`,
          colX[cBand] + 4,
          y + 5,
          { width: colX[cOr] + cols[cOr].w - colX[cBand] - 8, ellipsis: true },
        );
      } else if (!b) {
        font(false, 8, C.muted);
        for (const i of [cBand, cPos, cW]) put('—', colX[i] + 4, y + 5);
        confCell(lane.confidence, colX[cConf], y, false);
        pill(lane.reviewStatus, colX[cSt], y, cols[cSt].w);
        font(false, 7.5, C.muted);
        put(origin(lane.reviewStatus), colX[cOr] + 4, y + 5.5, { width: cols[cOr].w - 6 });
      } else {
        const dim = b.reviewStatus === 'descartado';
        const tc = dim ? STATE.descartado.color : C.ink;
        font(isTarget, 8, tc);
        put(String(r + 1), colX[cBand] + 6, y + 5);
        if (isTarget) targetIcon(colX[cBand] + 16, y + 5);
        font(false, 8, tc);
        put(b.yCenter.toFixed(1), colX[cPos] + 4, y + 5);
        font(b.reviewStatus === 'corregido' || isTarget, 8, tc);
        const wt = formatWeight(b);
        put(wt, colX[cW] + 4, y + 5);
        if (dim) {
          const ww = doc.widthOfString(wt);
          doc.moveTo(colX[cW] + 3, y + 9).lineTo(colX[cW] + 5 + ww, y + 9).lineWidth(0.7).strokeColor(tc).stroke();
        }
        if (showNg && cNg >= 0) {
          const est = ngMode === 'total' ? (r === 0 ? laneTotal : undefined) : isTarget ? dnaByBand[b.itemId] : undefined;
          font(isTarget, 8, C.ink);
          if (est) put(fmtDna(est), colX[cNg] + 4, y + 5);
        }
        confCell(b.confidence, colX[cConf], y, b.questionable && b.reviewStatus === 'pendiente');
        pill(b.reviewStatus, colX[cSt], y, cols[cSt].w);
        font(false, 7.5, b.reviewStatus === 'automatico' || b.reviewStatus === 'pendiente' ? C.muted : C.ink);
        put(origin(b.reviewStatus), colX[cOr] + 4, y + 5.5, { width: cols[cOr].w - 6 });
      }
      doc.y = y + ROW;
    }
    doc.moveTo(X, doc.y).lineTo(X + W, doc.y).lineWidth(0.9).strokeColor('#9aa6b5').stroke();
  });
  font(false, 7.5, C.muted);
  const notes = [
    'Los estados no dependen solo del color: dudosa con borde discontinuo, descartada con peso tachado, corregida con doble borde.',
    extras.target ? 'La banda buscada se marca con esquinas, fondo amarillo y peso en negrita.' : '',
    showNg
      ? `ADN estimado a partir de la intensidad respecto del marcador; entre paréntesis, el rango probable. ${ngMode === 'total' ? 'Se informa el total de cada carril.' : 'Se informa solo la banda buscada.'}`
      : '',
  ].filter(Boolean);
  ensure(14 * notes.length);
  doc.text(notes.join(' '), X, doc.y + 5, { width: W });

  // ---------- Revisiones ----------
  section('Revisiones del analista', 30);
  if (detail.decisions.length === 0) {
    font(false, 9, C.muted);
    doc.text('No hay decisiones registradas: todos los valores son automáticos.', X, doc.y, { width: W });
  }
  detail.decisions.forEach((d, i) => {
    const ch = describeChange(d);
    const h = 26 + (ch ? 12 : 0);
    ensure(h);
    const y = doc.y;
    const color = d.undone ? C.muted : ACTION_COLOR[d.action];
    if (i < detail.decisions.length - 1) doc.moveTo(X + 5, y + 10).lineTo(X + 5, y + h + 2).lineWidth(0.8).strokeColor(C.line).stroke();
    doc.circle(X + 5, y + 5.5, 4).fill(color);
    font(true, 9, d.undone ? C.muted : C.ink);
    put(`${ACTION_LABEL[d.action]} ${describeItem(detail, d.itemId)}${d.undone ? ' (deshecha)' : ''}`, X + 18, y + 1);
    font(false, 8, C.muted);
    put(`${fmtDate(d.decidedAt)} · ${d.analyst}`, X + 18, y + 13);
    if (ch) {
      font(false, 8.5, C.ink);
      put(ch, X + 18, y + 25);
    }
    doc.y = y + h;
  });

  // ---------- Notas ----------
  section('Notas', 30);
  {
    const text = a.notes?.trim() || 'Sin notas.';
    font(false, 9.5, a.notes?.trim() ? C.ink : C.muted);
    const h = doc.heightOfString(text, { width: W - 24 }) + 18;
    if (h < bottom() - TOP_M) ensure(h);
    const y = doc.y;
    if (y + h <= bottom()) doc.roundedRect(X, y, W, h, 5).fill(C.soft);
    font(false, 9.5, a.notes?.trim() ? C.ink : C.muted);
    doc.text(text, X + 12, y + 9, { width: W - 24 });
    doc.y = Math.max(doc.y, y + h);
  }

  // ---------- Firma del analista ----------
  {
    const blockH = 120;
    ensure(blockH + 20);
    section('Firma del analista', 0);
    font(false, 8.5, C.muted);
    doc.text('Declaro haber revisado los resultados de este informe y asumo el veredicto final.', X, doc.y, { width: W });
    const y = doc.y + 42;
    const gap = 22;
    const cw = (W - gap * 2) / 3;
    const cells: [string, string][] = [
      ['Nombre del analista', a.analyst],
      ['Firma', ''],
      ['Fecha', issued.toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric' })],
    ];
    cells.forEach(([label, value], i) => {
      const x = X + i * (cw + gap);
      if (value) {
        font(true, 10, C.ink);
        put(value, x, y - 14, { width: cw, ellipsis: true });
      }
      doc.moveTo(x, y).lineTo(x + cw, y).lineWidth(0.8).strokeColor(C.ink).stroke();
      font(false, 7.5, C.muted);
      put(label, x, y + 5);
    });
    doc.y = y + 20;
  }

  // ---------- Encabezado continuo y pie de página ----------
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    // Sin margen inferior mientras se escribe el pie: si no, pdfkit crea una página nueva (páginas en blanco).
    const prev = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const fy = doc.page.height - 40;
    doc.moveTo(X, fy - 6).lineTo(X + W, fy - 6).lineWidth(0.5).strokeColor(C.line).stroke();
    font(false, 7.5, C.muted);
    put(`Gelscope · ${a.sampleCode} · Modelo ${result.model.name} ${result.model.version}`, X, fy, { width: W * 0.75, ellipsis: true });
    put(`Página ${i + 1} de ${range.count}`, X, fy, { width: W, align: 'right' });
    if (i > range.start) {
      font(true, 7.5, C.accent);
      put('GELSCOPE', X, 26, { characterSpacing: 2 });
      font(false, 7.5, C.muted);
      put(`Informe de análisis · Muestra ${a.sampleCode}`, X, 26, { width: W, align: 'right' });
      doc.moveTo(X, 38).lineTo(X + W, 38).lineWidth(0.5).strokeColor(C.line).stroke();
    }
    doc.page.margins.bottom = prev;
  }
  doc.end();
  return done;
}
