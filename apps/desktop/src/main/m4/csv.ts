// M4 · exportación CSV (RF-22): UTF-8, encabezados, una fila por banda y una por cada carril sin bandas (D-87).
import type { AnalysisDetail, CsvDialect, Signal } from '../../shared/types';
import { LANE_TYPE_LABEL, REVIEW_LABEL } from './annotate';

export const CSV_HEADERS = [
  'codigo_muestra',
  'analista',
  'carril',
  'tipo_carril',
  'presencia',
  'banda',
  'posicion_y_px',
  'peso_molecular',
  'unidad',
  'confianza',
  'cuestionable',
  'revision',
  'origen',
  'revisado_por',
  'fecha_revision',
  'peso_automatico',
] as const;

const SIGNAL_LABEL: Record<Signal, string> = {
  present: 'presente',
  absent: 'ausente',
  empty: 'vacío',
  excluded: 'excluido',
};

/** Escapa un campo (RFC 4180) y neutraliza fórmulas en texto ingresado por personas. */
export function csvField(v: string | number | boolean | null | undefined, userText = false): string {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'boolean' ? (v ? 'sí' : 'no') : String(v);
  if (userText && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",;\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export interface CsvOptions {
  /** BOM UTF-8 para que Excel detecte la codificación. */
  bom?: boolean;
  /**
   * Agrega una fila (con banda vacía) por cada carril sin bandas, para que se vea su presencia
   * (ausente, vacío, excluido). Por defecto, sí (D-87); `false` deja solo las filas de banda.
   */
  includeEmptyLanes?: boolean;
  /**
   * `excel-es`: separador `;` y coma decimal, como espera Excel configurado en español (D-86).
   * Por defecto `standard` (RFC 4180: coma y punto decimal).
   */
  dialect?: CsvDialect;
}

/** exportCsv (RF-22): contenido del CSV como Buffer UTF-8. */
export function buildCsv(detail: AnalysisDetail, opts: CsvOptions = {}): Buffer {
  const a = detail.analysis;
  const excel = opts.dialect === 'excel-es';
  const sep = excel ? ';' : ',';
  const cell = (x: string | number): string => (typeof x === 'string' ? x : excel ? String(x).replace('.', ',') : String(x));
  const lines: string[] = [CSV_HEADERS.join(sep)];
  for (const lane of detail.result?.lanes ?? []) {
    const base = [
      csvField(a.sampleCode, true),
      csvField(a.analyst, true),
      lane.index,
      LANE_TYPE_LABEL[lane.type],
      SIGNAL_LABEL[lane.signal],
    ];
    if (lane.bands.length === 0 && (opts.includeEmptyLanes ?? true)) {
      lines.push([...base, '', '', '', '', '', '', csvField(REVIEW_LABEL[lane.reviewStatus]), '', '', '', ''].map(cell).join(sep));
    }
    lane.bands.forEach((b, i) => {
      const dec = b.decision;
      const origin = b.reviewStatus === 'automatico' || b.reviewStatus === 'pendiente' ? 'automático' : `humano (${REVIEW_LABEL[b.reviewStatus].toLowerCase()})`;
      const old = (dec?.oldValue as { molecularWeight?: { value: number; unit: string } | null } | undefined)?.molecularWeight;
      lines.push(
        [
          ...base,
          i + 1,
          Number(b.yCenter.toFixed(2)),
          b.molecularWeight ? Number(b.molecularWeight.value.toPrecision(6)) : '',
          b.molecularWeight?.unit ?? '',
          Number(b.confidence.toFixed(4)),
          csvField(b.questionable),
          REVIEW_LABEL[b.reviewStatus],
          origin,
          csvField(dec?.analyst, true),
          dec?.decidedAt ?? '',
          b.reviewStatus === 'corregido' && old ? Number(old.value.toPrecision(6)) : '',
        ]
          .map(cell)
          .join(sep),
      );
    });
  }
  const body = Buffer.from(lines.join('\r\n') + '\r\n', 'utf8');
  return opts.bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]) : body;
}
