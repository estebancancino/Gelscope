// M4 · exportación. Trabaja solo con datos locales (RNF-DIS-01): no usa la red.
import { randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ExportBlockedError, ExportError, GelscopeError } from '../../shared/errors';
import type { AnalysisDetail, BasePhoto, DnaMode, ExportFormat, ExportReport, ExportRequest, ExportedFile } from '../../shared/types';
import type { Logger } from '../logger';
import { nullLogger } from '../logger';
import type { LocalStore } from '../m3/store';
import { renderAnnotated, renderBase } from './annotate';
import { buildCsv, type CsvOptions } from './csv';
import { buildPdf } from './pdf';

export { renderAnnotated, renderBase } from './annotate';

/** Bloquea exportar resultados obsoletos o inexistentes (RF-17). */
export function assertExportable(detail: AnalysisDetail): void {
  if (detail.analysis.stale) throw new ExportBlockedError();
  if (!detail.result) throw new ExportError('El análisis no tiene resultados para exportar.');
}

async function writeAtomic(dest: string, data: Buffer): Promise<void> {
  const tmp = `${dest}.${randomUUID().slice(0, 8)}.part`; // único: dos exportaciones no comparten temporal
  try {
    await writeFile(tmp, data);
    await rename(tmp, dest);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw new ExportError(`No se pudo escribir ${dest}: ${(e as Error).message}`);
  }
}

/** exportPdf (RF-21): escribe el PDF en la ruta de archivo `dest`. */
export async function exportPdf(
  detail: AnalysisDetail,
  dest: string,
  opts: { compress?: boolean; dnaMode?: DnaMode } = {},
): Promise<string> {
  assertExportable(detail);
  try {
    await writeAtomic(dest, await buildPdf(detail, await renderAnnotated(detail), opts));
  } catch (e) {
    throw e instanceof GelscopeError ? e : new ExportError(`No se pudo generar el PDF: ${(e as Error).message}`);
  }
  return dest;
}

/** exportCsv (RF-22). */
export async function exportCsv(
  detail: AnalysisDetail,
  dest: string,
  opts: CsvOptions = {},
): Promise<string> {
  assertExportable(detail);
  await writeAtomic(dest, buildCsv(detail, opts));
  return dest;
}

/** exportPng (RF-23). */
export async function exportPng(detail: AnalysisDetail, dest: string): Promise<string> {
  assertExportable(detail);
  await writeAtomic(dest, await renderAnnotated(detail));
  return dest;
}

/** Foto base sin anotaciones (D-88): la foto real importada, a color o en escala de grises. */
export async function exportBasePhoto(detail: AnalysisDetail, dest: string, mode: Exclude<BasePhoto, 'none'>): Promise<string> {
  assertExportable(detail);
  await writeAtomic(dest, await renderBase(detail, { grayscale: mode === 'grayscale' }));
  return dest;
}

const safe = (s: string): string => s.replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'analisis';

/**
 * Reserva un nombre libre creándolo de forma exclusiva (`wx`): dos exportaciones simultáneas del
 * mismo análisis no pueden elegir el mismo destino. El archivo vacío se reemplaza al escribir.
 */
async function reserveName(folder: string, base: string, ext: string): Promise<string> {
  for (let i = 1; ; i++) {
    const name = i === 1 ? `${base}.${ext}` : `${base}_${i}.${ext}`;
    try {
      await (await open(join(folder, name), 'wx')).close();
      return name;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
}

/**
 * exportAll (RF-24): crea los formatos pedidos en la carpeta elegida, sin sobrescribir archivos
 * existentes, y registra la exportación (o el error) en la base local.
 */
export async function exportAll(
  req: ExportRequest,
  store: LocalStore,
  logger: Logger = nullLogger,
): Promise<ExportReport> {
  if (req.formats.length === 0 && (req.basePhoto ?? 'none') === 'none') throw new ExportError('Seleccione al menos un formato.');
  if (req.formats.some((f) => !['pdf', 'csv', 'png'].includes(f))) throw new ExportError('Formato de exportación no válido.');
  if (req.csvDialect !== undefined && !['standard', 'excel-es'].includes(req.csvDialect)) throw new ExportError('Dialecto de CSV no válido.');
  if (req.basePhoto !== undefined && !['none', 'color', 'grayscale'].includes(req.basePhoto)) throw new ExportError('Opción de foto base no válida.');
  if (req.dnaMode !== undefined && !['target', 'total'].includes(req.dnaMode)) throw new ExportError('Opción de ADN no válida.');
  const detail = store.getAnalysis(req.analysisId);
  assertExportable(detail);
  const exportedAt = new Date().toISOString();
  const stamp = exportedAt.slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const base = `${safe(detail.analysis.sampleCode)}_${stamp}`;
  const created: ExportedFile[] = [];
  const reserved: string[] = []; // reservas vacías: se borran si la exportación falla
  try {
    await mkdir(req.destFolder, { recursive: true });
    const wanted = [...new Set(req.formats)] as ExportFormat[];
    for (const format of wanted) {
      const fileName = await reserveName(req.destFolder, base, format);
      const path = join(req.destFolder, fileName);
      reserved.push(path);
      if (format === 'pdf') await exportPdf(detail, path, { dnaMode: req.dnaMode });
      else if (format === 'csv') await exportCsv(detail, path, { bom: req.csvBom ?? true, dialect: req.csvDialect });
      else await exportPng(detail, path);
      created.push({ format, fileName, path });
    }
    // D-88: la foto base va como un PNG aparte, con sufijo, solo si se pidió.
    if (req.basePhoto && req.basePhoto !== 'none') {
      const fileName = await reserveName(req.destFolder, `${base}_foto${req.basePhoto === 'grayscale' ? '_grises' : ''}`, 'png');
      const path = join(req.destFolder, fileName);
      reserved.push(path);
      await exportBasePhoto(detail, path, req.basePhoto);
      created.push({ format: 'png', fileName, path });
    }
    store.recordExport(req.analysisId, req.destFolder, created.map(({ format, fileName }) => ({ format, fileName })));
    logger.info('exportación completada', { analysisId: req.analysisId, formats: wanted.join(',') });
    return { destFolder: req.destFolder, files: created, exportedAt };
  } catch (e) {
    for (const p of reserved) await rm(p, { force: true }).catch(() => undefined);
    const message = e instanceof Error ? e.message : String(e);
    try {
      store.recordExport(req.analysisId, req.destFolder, [], message);
    } catch {
      /* el registro del error es opcional */
    }
    logger.error('exportación fallida', { analysisId: req.analysisId, error: e });
    throw e instanceof GelscopeError ? e : new ExportError(message);
  }
}
