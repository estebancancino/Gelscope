// M4 · exportación PDF, CSV y PNG (RF-21 a RF-24, RF-17, RNF-DIS-01, RNF-USA-02).
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { LocalStore } from '../src/main/m3/store';
import { renderAnnotated } from '../src/main/m4/annotate';
import { buildCsv, CSV_HEADERS } from '../src/main/m4/csv';
import { buildPdf } from '../src/main/m4/pdf';
import { exportAll, exportCsv, exportPdf, exportPng } from '../src/main/m4/export';
import { matchTarget, reportExtras } from '../src/main/m4/extras';
import { ExportBlockedError, ExportError } from '../src/shared/errors';
import type { AnalysisDetail } from '../src/shared/types';
import { cleanupTmp, makeResult, newAnalysis, openStore, SPEC, tmpDir } from './helpers';

afterAll(cleanupTmp);
afterEach(() => vi.unstubAllGlobals());

/** Extrae el texto de todas las páginas de un PDF. */
async function pdfText(file: string): Promise<{ pages: number; text: string; perPage: string[] }> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(file)), useSystemFonts: true, verbosity: 0 }).promise;
  const perPage: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    perPage.push(content.items.map((it) => ('str' in it ? it.str : '')).join(' ').replace(/\s+/g, ' '));
  }
  return { pages: doc.numPages, text: perPage.join(' '), perPage };
}

async function reviewed(opts: { sampleCode?: string; withDecisions?: boolean } = {}) {
  const store = openStore();
  const { analysis } = await newAnalysis(store, opts.sampleCode ?? 'SUELO-07', 'Ana Pérez');
  store.updateNotes(analysis.id, { description: 'Gel de suelo antártico', notes: 'Banda tenue en carril 2; repetir con más muestra.' });
  store.saveSpec(analysis.id, { ...SPEC, noiseZone: { x: 340, y: 20, width: 50, height: 40 }, crop: { x: 0, y: 0, width: 400, height: 300 } });
  store.saveResult(analysis.id, makeResult());
  if (opts.withDecisions !== false) {
    const d = store.getAnalysis(analysis.id);
    const now = '2026-10-16T14:05:00.000Z';
    store.saveDecision({ itemId: d.result!.lanes[1].bands[1].itemId, action: 'correct', newValue: { molecularWeight: { value: 4000, unit: 'bp' } }, analyst: 'Luis Soto', decidedAt: now });
    store.saveDecision({ itemId: d.result!.lanes[1].bands[0].itemId, action: 'confirm', analyst: 'Luis Soto', decidedAt: now });
    store.saveDecision({ itemId: d.result!.lanes[2].itemId, action: 'discard', analyst: 'Luis Soto', decidedAt: now });
  }
  return { store, id: analysis.id, detail: () => store.getAnalysis(analysis.id) };
}

describe('CSV (RF-22)', () => {
  it('una fila por banda, encabezados, UTF-8 y datos de revisión', async () => {
    const { detail } = await reviewed();
    const text = buildCsv(detail()).toString('utf8');
    const lines = text.trimEnd().split('\r\n');
    expect(lines[0]).toBe(CSV_HEADERS.join(','));
    expect(lines).toHaveLength(1 + 5 + 1); // 5 bandas + 1 carril sin bandas (D-87)
    const corrected = lines.find((l) => l.includes('4000'))!.split(',');
    const h = [...CSV_HEADERS];
    expect(corrected[h.indexOf('codigo_muestra')]).toBe('SUELO-07');
    expect(corrected[h.indexOf('carril')]).toBe('2');
    expect(corrected[h.indexOf('presencia')]).toBe('presente');
    expect(corrected[h.indexOf('peso_molecular')]).toBe('4000');
    expect(corrected[h.indexOf('unidad')]).toBe('bp');
    expect(corrected[h.indexOf('revision')]).toBe('Corregida');
    expect(corrected[h.indexOf('origen')]).toBe('humano (corregida)');
    expect(corrected[h.indexOf('revisado_por')]).toBe('Luis Soto');
    expect(corrected[h.indexOf('peso_automatico')]).toBe('4200.5');
    const auto = lines[1].split(',');
    expect(auto[h.indexOf('origen')]).toBe('automático');
    expect(auto[h.indexOf('revision')]).toBe('Automático');
  });

  it('BOM opcional y acentos correctos', async () => {
    const { detail } = await reviewed({ sampleCode: 'Muestra ñandú' });
    const withBom = buildCsv(detail(), { bom: true });
    expect([...withBom.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(withBom.toString('utf8')).toContain('Muestra ñandú');
    expect(buildCsv(detail()).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false);
  });

  it('dialecto excel-es: punto y coma, coma decimal y escape de `;` (D-86)', async () => {
    const { detail } = await reviewed({ sampleCode: 'A;B' });
    const lines = buildCsv(detail(), { dialect: 'excel-es' }).toString('utf8').trimEnd().split('\r\n');
    expect(lines[0]).toBe(CSV_HEADERS.join(';'));
    const h = [...CSV_HEADERS];
    const row = lines.find((l) => l.includes('4000'))!;
    expect(row.startsWith('"A;B";')).toBe(true);
    const cols = row.slice('"A;B";'.length).split(';');
    expect(cols[h.indexOf('peso_automatico') - 1]).toBe('4200,5');
    expect(cols[h.indexOf('confianza') - 1]).toMatch(/^\d(,\d+)?$/);
    for (const c of ['posicion_y_px', 'peso_molecular', 'confianza'] as const) expect(cols[h.indexOf(c) - 1]).not.toContain('.');
    // el estándar no cambia
    expect(buildCsv(detail()).toString('utf8').split('\r\n')[0]).toBe(CSV_HEADERS.join(','));
  });

  it('escapa comas y comillas y neutraliza fórmulas', async () => {
    const { detail } = await reviewed({ sampleCode: '=SUMA(A1),"x"' });
    const text = buildCsv(detail()).toString('utf8');
    expect(text).toContain(`"'=SUMA(A1),""x"""`);
  });

  it('incluye por defecto los carriles sin bandas y se pueden omitir (D-87)', async () => {
    const { detail } = await reviewed();
    const lines = buildCsv(detail()).toString().trimEnd().split('\r\n');
    expect(lines).toHaveLength(7);
    expect(lines.some((l) => l.includes('ausente'))).toBe(true);
    expect(buildCsv(detail(), { includeEmptyLanes: false }).toString().trimEnd().split('\r\n')).toHaveLength(6);
  });
});

describe('PNG anotado (RF-23, RNF-USA-02)', () => {
  it('conserva el ancho de la imagen y agrega la leyenda debajo', async () => {
    const { detail } = await reviewed();
    const png = await renderAnnotated(detail());
    const meta = await sharp(png).metadata();
    expect(meta.format).toBe('png');
    expect(meta.width).toBe(400);
    expect(meta.height).toBeGreaterThan(300); // imagen + leyenda
  });

  it('dibuja anotaciones distintas para cada estado (no solo color)', async () => {
    const { detail } = await reviewed();
    const bare = await reviewed({ withDecisions: false });
    const a = await sharp(await renderAnnotated(detail())).raw().toBuffer();
    const b = await sharp(await renderAnnotated(bare.detail())).raw().toBuffer();
    expect(a.equals(b)).toBe(false);
    // En escala de grises siguen distinguiéndose los trazos continuos de los discontinuos
    const gray = await sharp(await renderAnnotated(detail())).grayscale().raw().toBuffer();
    expect(new Set(gray).size).toBeGreaterThan(20);
  });

  it('el resultado sin análisis falla con ExportError', async () => {
    const store = openStore();
    const { analysis } = await newAnalysis(store);
    await expect(renderAnnotated(store.getAnalysis(analysis.id))).rejects.toBeInstanceOf(ExportError);
  });
});

describe('PDF (RF-21, SRS 3.4)', () => {
  it('incluye identificación, resumen, resultados, revisiones, notas y versión del modelo', async () => {
    const { detail } = await reviewed();
    const out = join(tmpDir(), 'informe.pdf');
    await exportPdf(detail(), out);
    expect(readFileSync(out).subarray(0, 5).toString()).toBe('%PDF-');
    const { pages, text } = await pdfText(out);
    expect(pages).toBeGreaterThanOrEqual(2);
    for (const s of [
      'Informe de análisis de gel de electroforesis',
      'SUELO-07',
      'Ana Pérez',
      'Gel de suelo antártico',
      'Versión del modelo',
      'gelscope-classic 0.1.0',
      'Imagen anotada',
      'Resumen',
      'Resultados por carril y banda',
      'Revisiones del analista',
      'Luis Soto',
      'Corrigió',
      'peso de 4201 bp a 4000 bp',
      'Banda tenue en carril 2',
      'no sustituyen el veredicto del investigador',
    ]) {
      expect(text, `falta «${s}»`).toContain(s);
    }
    // diferencia automático de humano
    expect(text).toContain('Analista'); // D-88: el origen humano dice «Analista»; el estado va en su columna
    expect(text).toContain('Corregida');
    expect(text).toContain('Confirmada');
    expect(text).toMatch(/Página 1 de \d/);
  });

  it('no deja páginas en blanco: cada página tiene contenido además del pie (D-87)', async () => {
    const { detail } = await reviewed();
    const out = join(tmpDir(), 'informe.pdf');
    await exportPdf(detail(), out);
    const { pages, perPage } = await pdfText(out);
    perPage.forEach((t, i) => {
      expect(t, `página ${i + 1}`).toContain(`Página ${i + 1} de ${pages}`);
      const body = t
        .replace(/Gelscope · \S+ · Modelo .*? Página \d+ de \d+/, '')
        .replace(/GELSCOPE|Informe de análisis · Muestra \S+/g, '')
        .trim();
      expect(body.length, `la página ${i + 1} solo tiene encabezado y pie`).toBeGreaterThan(10);
    });
  });

  it('termina con el bloque de firma del analista: nombre, firma y fecha (D-87)', async () => {
    const { detail } = await reviewed();
    const out = join(tmpDir(), 'informe.pdf');
    await exportPdf(detail(), out);
    const { perPage } = await pdfText(out);
    const last = perPage[perPage.length - 1];
    for (const s of ['Firma del analista', 'Nombre del analista', 'Firma', 'Fecha', 'Ana Pérez']) expect(last).toContain(s);
  });

  it('la fecha del bloque de firma se completa sola con la fecha de exportación', async () => {
    const { detail } = await reviewed();
    const buf = await buildPdf(detail(), await renderAnnotated(detail()), { issuedAt: new Date(2026, 11, 17, 10, 30) });
    const out = join(tmpDir(), 'informe.pdf');
    writeFileSync(out, buf);
    const { perPage } = await pdfText(out);
    expect(perPage[perPage.length - 1]).toMatch(/17-12-2026 Fecha/);
  });

  it('un análisis sin decisiones lo indica', async () => {
    const { detail } = await reviewed({ withDecisions: false });
    const out = join(tmpDir(), 'informe.pdf');
    await exportPdf(detail(), out);
    expect((await pdfText(out)).text).toContain('No hay decisiones registradas');
  });
});

describe('exportAll (RF-24) y bloqueo por resultado obsoleto (RF-17)', () => {
  it('crea PDF, CSV y PNG, muestra nombres y carpeta y marca el análisis como exportado', async () => {
    const { store, id } = await reviewed();
    const dest = join(tmpDir(), 'salida');
    const report = await exportAll({ analysisId: id, formats: ['pdf', 'csv', 'png'], destFolder: dest }, store);
    expect(report.destFolder).toBe(dest);
    expect(report.files.map((f) => f.format).sort()).toEqual(['csv', 'pdf', 'png']);
    for (const f of report.files) {
      expect(f.fileName).toMatch(/^SUELO-07_\d{8}-\d{6}\.(pdf|csv|png)$/);
      expect(existsSync(f.path)).toBe(true);
    }
    expect(readFileSync(report.files.find((f) => f.format === 'csv')!.path).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);
    const d = store.getAnalysis(id);
    expect(d.analysis.status).toBe('exported');
    expect(d.exports).toHaveLength(1);
    expect(d.exports[0]).toMatchObject({ folder: dest, ok: true });
    expect(d.exports[0].files.map((f) => f.format).sort()).toEqual(['csv', 'pdf', 'png']);
    expect(readdirSync(dest).some((n) => n.endsWith('.part'))).toBe(false);
  });

  it('no sobrescribe archivos existentes', async () => {
    const { store, id } = await reviewed();
    const dest = join(tmpDir(), 'salida');
    const a = await exportAll({ analysisId: id, formats: ['csv'], destFolder: dest }, store);
    const b = await exportAll({ analysisId: id, formats: ['csv'], destFolder: dest }, store);
    expect(a.files[0].path).not.toBe(b.files[0].path);
    expect(readdirSync(dest)).toHaveLength(2);
  });

  it('dos exportaciones simultáneas del mismo análisis no comparten destino ni temporal', async () => {
    const { store, id } = await reviewed();
    const dest = join(tmpDir(), 'salida');
    const req = { analysisId: id, formats: ['csv', 'png'] as ('csv' | 'png')[], destFolder: dest };
    const [a, b] = await Promise.all([exportAll(req, store), exportAll(req, store)]);
    const paths = [...a.files, ...b.files].map((f) => f.path);
    expect(new Set(paths).size).toBe(4);
    expect(readdirSync(dest)).toHaveLength(4); // sin .part ni reservas vacías
    for (const p of paths) expect(readFileSync(p).length).toBeGreaterThan(0);
  });

  it('si falla un formato no quedan reservas vacías', async () => {
    const { store, id } = await reviewed();
    const dest = join(tmpDir(), 'salida');
    store.db.prepare("UPDATE resultado SET resumen_json = 'no-json'").run();
    await expect(exportAll({ analysisId: id, formats: ['csv', 'png'], destFolder: dest }, store)).rejects.toBeDefined();
    expect(existsSync(dest) ? readdirSync(dest) : []).toEqual([]);
  });

  it('bloquea exportar si el resultado está obsoleto y no crea archivos', async () => {
    const { store, id, detail } = await reviewed();
    store.saveSpec(id, { ...SPEC, bandThreshold: 0.2 });
    expect(detail().analysis.stale).toBe(true);
    const dest = join(tmpDir(), 'salida');
    await expect(exportAll({ analysisId: id, formats: ['pdf', 'csv', 'png'], destFolder: dest }, store)).rejects.toBeInstanceOf(ExportBlockedError);
    expect(existsSync(dest)).toBe(false);
    for (const fn of [exportPdf, exportCsv, exportPng]) {
      await expect(fn(detail(), join(tmpDir(), 'x'))).rejects.toBeInstanceOf(ExportBlockedError);
    }
    expect(detail().exports).toHaveLength(0);
    // al reprocesar vuelve a ser exportable
    store.saveResult(id, makeResult('22222222-2222-4222-8222-222222222222'));
    await expect(exportAll({ analysisId: id, formats: ['csv'], destFolder: dest }, store)).resolves.toBeDefined();
  });

  it('rechaza formatos desconocidos (no se usan como extensión de archivo)', async () => {
    const { store, id } = await reviewed();
    const dest = join(tmpDir(), 'salida');
    await expect(
      exportAll({ analysisId: id, formats: ['../../x' as never], destFolder: dest }, store),
    ).rejects.toBeInstanceOf(ExportError);
    expect(existsSync(dest)).toBe(false);
  });

  it('exige resultados y al menos un formato', async () => {
    const store = openStore();
    const { analysis } = await newAnalysis(store);
    await expect(exportAll({ analysisId: analysis.id, formats: ['csv'], destFolder: tmpDir() }, store)).rejects.toBeInstanceOf(ExportError);
    const { store: s2, id } = await reviewed();
    await expect(exportAll({ analysisId: id, formats: [], destFolder: tmpDir() }, s2)).rejects.toBeInstanceOf(ExportError);
  });

  it('si falla un formato, no deja archivos a medias y registra el error', async () => {
    const { store, id } = await reviewed();
    const blocker = join(tmpDir(), 'es-un-archivo');
    writeFileSync(blocker, 'x');
    await expect(exportAll({ analysisId: id, formats: ['csv'], destFolder: blocker }, store)).rejects.toBeInstanceOf(Error);
    const d = store.getAnalysis(id);
    expect(d.exports).toHaveLength(1);
    expect(d.exports[0].ok).toBe(false);
    expect(d.exports[0].errorMessage).toBeTruthy();
    expect(d.analysis.status).not.toBe('exported');
  });

  it('funciona sin conexión (RNF-DIS-01)', async () => {
    const { store, id } = await reviewed();
    const offline = vi.fn(() => {
      throw new TypeError('fetch failed');
    });
    vi.stubGlobal('fetch', offline);
    const report = await exportAll({ analysisId: id, formats: ['pdf', 'csv', 'png'], destFolder: join(tmpDir(), 'salida') }, store);
    expect(report.files).toHaveLength(3);
    expect(offline).not.toHaveBeenCalled();
  });

  it('también exporta tras restaurar un respaldo en otra instalación', async () => {
    const { store } = await reviewed();
    const backup = await store.backupHistory(tmpDir('resp-'));
    const fresh: LocalStore = openStore();
    await fresh.restoreHistory(backup.path);
    const [row] = fresh.listAnalyses();
    const report = await exportAll({ analysisId: row.id, formats: ['pdf', 'csv', 'png'], destFolder: join(tmpDir(), 'salida') }, fresh);
    expect(report.files).toHaveLength(3);
  });
});

describe('lectura de detalle usada por el exportador', () => {
  it('es coherente con el análisis vigente', async () => {
    const { detail } = await reviewed();
    const d: AnalysisDetail = detail();
    expect(d.analysis.stale).toBe(false);
    expect(d.decisions.filter((x) => !x.undone)).toHaveLength(3);
  });
});

describe('Datos del laboratorio en las plantillas (D-88)', () => {
  /** PDF sin comprimir a partir de un detalle modificado en memoria. */
  async function pdfOf(d: AnalysisDetail, opts: Parameters<typeof buildPdf>[2] = {}) {
    const out = join(tmpDir(), 'informe.pdf');
    writeFileSync(out, await buildPdf(d, await renderAnnotated(d), opts));
    return pdfText(out);
  }

  it('separa lo automático de lo decidido por el analista', async () => {
    const { detail } = await reviewed({ withDecisions: false });
    const { text } = await pdfOf(detail());
    expect(text).toContain('Automático');
    const table = text.split('ORIGEN')[1].split('Los estados')[0];
    expect(table).not.toContain('Analista'); // nadie revisó: ninguna fila dice «Analista»
    for (const s of ['Tipo de análisis', 'Origen de la muestra', 'Banda buscada']) expect(text).not.toContain(s); // sin datos D-88 no hay filas
  });

  it('el marcador va en una sola fila con sus pesos de referencia', async () => {
    const { detail } = await reviewed();
    const { text } = await pdfOf(detail());
    expect(text).toContain('3 bandas de referencia: 10000, 5000, 3000 bp');
    expect(text).not.toMatch(/10000 bp 0\.95/); // ya no hay una fila por banda del marcador
  });

  it('busca la banda dentro de la tolerancia, en carriles de muestra y sin descartadas', async () => {
    const { detail } = await reviewed();
    const d = detail();
    const at = (value: number, tolerancePct?: number, perLane?: { index: number; value: number }[]) =>
      matchTarget(d, reportExtras({ ...d, spec: { ...d.spec, target: { value, unit: 'bp', tolerancePct, perLane } } }));
    expect(at(4000).map((m) => [m.laneIndex, m.band?.id])).toEqual([[2, 'b-2-2'], [3, undefined]]);
    expect(at(4500)[0].band).toBeUndefined(); // 4000 está a 11 % de 4500
    expect(at(4500, 15)[0].band?.id).toBe('b-2-2');
    expect(at(4000, 10, [{ index: 2, value: 7000 }])[0].band?.id).toBe('b-2-1');
    expect(at(10000).every((m) => m.laneIndex !== 1)).toBe(true); // nunca en el marcador
    expect(matchTarget(d, reportExtras(d))).toEqual([]); // sin banda buscada no hay nada que buscar
  });

  it('el PDF dice dónde se encontró la banda buscada y la identificación la muestra', async () => {
    const { detail } = await reviewed();
    const d = detail();
    d.spec = { ...d.spec, target: { value: 4000, unit: 'bp' }, analysisType: 'dna', sampleType: 'pcr', marker: { ...d.spec.marker!, manufacturer: 'NEB', catalog: 'N3231' } };
    const { text } = await pdfOf(d);
    for (const s of ['Tipo de análisis', 'Análisis de ADN', 'Origen de la muestra', 'PCR', 'Banda buscada', '4000 bp ±10 %', 'encontrada en carril 2', 'no encontrada en carril 3', '(NEB N3231)'])
      expect(text).toContain(s);
  });

  it('usa las etiquetas de la concordancia con Importar: proteína y marcador de la lista NEB', async () => {
    const { detail } = await reviewed();
    const d = detail();
    d.spec = {
      ...d.spec,
      analysisType: 'protein',
      sampleType: 'proteina',
      target: { value: 66, unit: 'kDa' },
      marker: { name: '100 bp DNA Ladder', unit: 'bp', weights: [1000, 500] },
    };
    const { text } = await pdfOf(d);
    for (const s of ['Análisis de proteínas', 'Extracción de proteínas', 'Proteína buscada', '66 kDa', '100 bp DNA Ladder (NEB N3231)']) expect(text).toContain(s);
    expect(text).not.toContain('Banda buscada');
  });

  it('el PNG marca la banda buscada', async () => {
    const { detail } = await reviewed();
    const plain = await sharp(await renderAnnotated(detail())).raw().toBuffer();
    const d = detail();
    d.spec = { ...d.spec, target: { value: 4000, unit: 'bp' } };
    const marked = await sharp(await renderAnnotated(d)).raw().toBuffer();
    expect(marked.equals(plain)).toBe(false);
  });

  it('avisa si el blanco tiene bandas, y el blanco no cuenta para la banda buscada', async () => {
    const { detail } = await reviewed();
    const d = detail();
    d.spec = { ...d.spec, blankLanes: [2], target: { value: 4000, unit: 'bp' } };
    const { text } = await pdfOf(d);
    expect(text).toContain('Posible contaminación');
    expect(text).toContain('Blanco');
    expect(text).toContain('encontrada en ningún carril');
    // Sin blanco marcado no hay alerta
    expect((await pdfOf(detail())).text).not.toContain('Posible contaminación');
  });

  it('informa el ADN de la banda buscada o el total del carril, según la opción', async () => {
    const { detail } = await reviewed();
    const d = detail();
    d.spec = { ...d.spec, target: { value: 4000, unit: 'bp' } };
    d.result!.lanes[1].bands[1].dna = { ng: 52, low: 35, high: 70 };
    d.result!.lanes[1].bands[0].dna = { ng: 30, low: 20, high: 40 };
    const byTarget = (await pdfOf(d)).text;
    expect(byTarget).toContain('ADN (NG)');
    expect(byTarget).toContain('52 (35–70)');
    expect(byTarget).not.toContain('82 (55–110)');
    const total = (await pdfOf(d, { dnaMode: 'total' })).text;
    expect(total).toContain('ADN TOTAL (NG)');
    expect(total).toContain('82 (55–110)');
    // Sin estimaciones no aparece la columna
    expect((await pdfOf(detail())).text).not.toContain('ADN (NG)');
  });

  it('exporta la foto base real a color o en escala de grises, como PNG aparte', async () => {
    const { store, id } = await reviewed();
    const dest = tmpDir();
    const gray = await exportAll({ analysisId: id, formats: ['png'], destFolder: dest, basePhoto: 'grayscale' }, store);
    const g = gray.files.find((f) => f.fileName.includes('_foto_grises'))!;
    expect(g).toBeDefined();
    expect((await sharp(g.path).metadata()).channels).toBe(1);
    const color = await exportAll({ analysisId: id, formats: [], destFolder: dest, basePhoto: 'color' }, store);
    expect(color.files).toHaveLength(1);
    expect(color.files[0].fileName).toMatch(/_foto\.png$/);
    const src = store.getAnalysis(id).image;
    const meta = await sharp(color.files[0].path).metadata();
    expect([meta.width, meta.height]).toEqual([src.width, src.height]); // es la foto importada, no una generada
  });

  it('rechaza opciones no válidas', async () => {
    const { store, id } = await reviewed();
    await expect(exportAll({ analysisId: id, formats: ['png'], destFolder: tmpDir(), basePhoto: 'sepia' as never }, store)).rejects.toBeInstanceOf(ExportError);
    await expect(exportAll({ analysisId: id, formats: ['pdf'], destFolder: tmpDir(), dnaMode: 'x' as never }, store)).rejects.toBeInstanceOf(ExportError);
    await expect(exportAll({ analysisId: id, formats: [], destFolder: tmpDir(), basePhoto: 'none' }, store)).rejects.toBeInstanceOf(ExportError);
  });
});
