// M4 · informe PDF (RF-21, SRS 3.4): identificación, imagen anotada, resumen, resultados,
// confianza, revisiones, notas y versión del modelo; separa lo automático de lo humano.
import PDFDocument from 'pdfkit';
import type { AnalysisDetail, BandDetail, ReviewDecisionRecord } from '../../shared/types';
import { ExportError } from '../../shared/errors';
import { formatWeight, LANE_TYPE_LABEL, REVIEW_LABEL } from './annotate';

export interface PdfOptions {
  /** Desactivar la compresión solo en pruebas, para poder inspeccionar el texto. */
  compress?: boolean;
}

const ACTION_LABEL = { confirm: 'Confirmó', discard: 'Descartó', correct: 'Corrigió' } as const;
const SIGNAL_LABEL = { present: 'Presente', absent: 'Ausente', empty: 'Vacío', excluded: 'Excluido' } as const;
const M = 40;

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'short' });
}

function describeItem(detail: AnalysisDetail, itemId: string): string {
  for (const l of detail.result?.lanes ?? []) {
    if (l.itemId === itemId) return `Carril ${l.index}`;
    const b = l.bands.find((x) => x.itemId === itemId);
    if (b) return `Carril ${l.index}, banda ${b.id}`;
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

/** exportPdf (RF-21): devuelve el PDF como Buffer. `annotatedPng` es la imagen de renderAnnotated. */
export function buildPdf(detail: AnalysisDetail, annotatedPng: Buffer, opts: PdfOptions = {}): Promise<Buffer> {
  const result = detail.result;
  if (!result) return Promise.reject(new ExportError('El análisis no tiene resultados para exportar.'));
  const a = detail.analysis;
  const doc = new PDFDocument({
    size: 'A4',
    margin: M,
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

  const pageW = doc.page.width - M * 2;
  const ensure = (h: number) => {
    if (doc.y + h > doc.page.height - M - 20) doc.addPage();
  };
  const h2 = (t: string) => {
    ensure(40);
    doc.moveDown(0.8).font('Helvetica-Bold').fontSize(12).fillColor('#1f3a5f').text(t);
    doc.moveTo(M, doc.y + 1).lineTo(M + pageW, doc.y + 1).strokeColor('#b2bec3').lineWidth(0.5).stroke();
    doc.moveDown(0.4).fillColor('#000');
  };
  const kv = (k: string, v: string | undefined) => {
    ensure(16);
    const y = doc.y;
    doc.font('Helvetica-Bold').fontSize(9.5).text(`${k}:`, M, y, { width: 130, continued: false });
    doc.font('Helvetica').text(v && v.length ? v : '—', M + 135, y, { width: pageW - 135 });
  };

  // Encabezado
  doc.font('Helvetica-Bold').fontSize(18).fillColor('#1f3a5f').text('Informe de análisis de gel de electroforesis', M, M);
  doc.font('Helvetica').fontSize(9).fillColor('#555').text(
    'Gelscope es una herramienta de apoyo: los resultados automáticos no sustituyen el veredicto del investigador.',
  );
  doc.fillColor('#000');

  h2('Identificación de la muestra');
  kv('Código de muestra', a.sampleCode);
  kv('Analista', a.analyst);
  kv('Fecha de registro', fmtDate(a.createdAt));
  kv('Descripción', a.description);
  kv('Versión del modelo', `${result.model.name} ${result.model.version}`);
  kv('Imagen', `${detail.image.format.toUpperCase()} · ${detail.image.width}×${detail.image.height} px · SHA-256 ${detail.image.sha256.slice(0, 16)}…`);
  const sp = detail.spec;
  kv('Umbrales', `bandas ${sp.bandThreshold} · cuestionables ${sp.questionableThreshold}`);
  kv('Marcador', sp.marker ? `${sp.marker.name} (${sp.marker.unit}): ${sp.marker.weights.join(', ')}` : 'sin marcador');

  // Imagen anotada
  doc.addPage();
  h2('Imagen anotada');
  const maxH = doc.page.height - doc.y - M - 20;
  doc.image(annotatedPng, M, doc.y, { fit: [pageW, maxH], align: 'center' });

  // Resumen
  doc.addPage();
  h2('Resumen');
  const humans = detail.decisions.filter((d) => !d.undone);
  kv('Carriles detectados', String(result.summary.laneCount));
  kv('Bandas detectadas', String(result.summary.bandCount));
  kv('Elementos cuestionables', String(result.summary.questionableCount));
  kv('Pendientes sin revisar', String(detail.pendingCount));
  kv('Decisiones del analista', String(humans.length));
  if (result.warnings.length) {
    doc.moveDown(0.3);
    for (const w of result.warnings) {
      ensure(14);
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#b33').text(`Advertencia (${w.code}): `, { continued: true });
      doc.font('Helvetica').fillColor('#000').text(w.message);
    }
  }

  // Resultados
  h2('Resultados por carril y banda');
  const cols = [
    { t: 'Carril', w: 38 },
    { t: 'Tipo', w: 62 },
    { t: 'Presencia', w: 58 },
    { t: 'Banda', w: 42 },
    { t: 'Pos. Y', w: 44 },
    { t: 'Peso', w: 70 },
    { t: 'Conf.', w: 38 },
    { t: 'Estado', w: 70 },
    { t: 'Origen', w: pageW - 38 - 62 - 58 - 42 - 44 - 70 - 38 - 70 },
  ];
  const head = () => {
    ensure(26);
    let x = M;
    const y = doc.y;
    doc.rect(M, y - 2, pageW, 15).fill('#e8eef5').fillColor('#000');
    doc.font('Helvetica-Bold').fontSize(8.5);
    for (const c of cols) {
      doc.text(c.t, x + 2, y + 1, { width: c.w - 4, lineBreak: false });
      x += c.w;
    }
    doc.y = y + 16;
  };
  const row = (cells: string[], color = '#000') => {
    ensure(14);
    if (doc.y + 14 > doc.page.height - M - 20) {
      doc.addPage();
      head();
    }
    let x = M;
    const y = doc.y;
    doc.font('Helvetica').fontSize(8.5).fillColor(color);
    cells.forEach((t, i) => {
      doc.text(t, x + 2, y, { width: cols[i].w - 4, lineBreak: false, ellipsis: true });
      x += cols[i].w;
    });
    doc.fillColor('#000').y = y + 12.5;
  };
  head();
  for (const lane of result.lanes) {
    const origin = (b: BandDetail) =>
      b.reviewStatus === 'automatico' || b.reviewStatus === 'pendiente'
        ? 'Automático'
        : `Humano: ${REVIEW_LABEL[b.reviewStatus].toLowerCase()}`;
    if (lane.bands.length === 0) {
      row([String(lane.index), LANE_TYPE_LABEL[lane.type], SIGNAL_LABEL[lane.signal], '—', '—', '—', lane.confidence.toFixed(2), REVIEW_LABEL[lane.reviewStatus], 'Automático']);
    }
    lane.bands.forEach((b, i) => {
      row(
        [
          String(lane.index),
          LANE_TYPE_LABEL[lane.type],
          SIGNAL_LABEL[lane.signal],
          String(i + 1),
          b.yCenter.toFixed(1),
          formatWeight(b),
          b.confidence.toFixed(2),
          REVIEW_LABEL[b.reviewStatus],
          origin(b),
        ],
        b.reviewStatus === 'descartado' ? '#777' : '#000',
      );
    });
  }

  // Revisiones
  h2('Revisiones del analista');
  if (detail.decisions.length === 0) {
    doc.font('Helvetica').fontSize(9.5).text('No hay decisiones registradas: todos los valores son automáticos.');
  }
  for (const d of detail.decisions) {
    ensure(26);
    doc.font('Helvetica-Bold').fontSize(9).text(`${fmtDate(d.decidedAt)} · ${d.analyst} · ${ACTION_LABEL[d.action]} ${describeItem(detail, d.itemId)}${d.undone ? ' (deshecha)' : ''}`);
    const ch = describeChange(d);
    if (ch) doc.font('Helvetica').fontSize(9).text(ch, { indent: 12 });
  }

  // Notas
  h2('Notas');
  doc.font('Helvetica').fontSize(9.5).text(a.notes?.trim() || 'Sin notas.');

  // Pie de página
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.font('Helvetica').fontSize(8).fillColor('#666').text(
      `Gelscope · ${a.sampleCode} · Modelo ${result.model.name} ${result.model.version} · Página ${i + 1} de ${range.count}`,
      M,
      doc.page.height - M + 8,
      { width: pageW, align: 'center', lineBreak: false },
    );
  }
  doc.end();
  return done;
}
