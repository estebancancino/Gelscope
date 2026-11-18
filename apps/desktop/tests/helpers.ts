// Utilidades de prueba: imágenes sintéticas (TIFF de 16 bits, PNG, JPEG) y resultados de ejemplo.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { LocalStore } from '../src/main/m3/store';
import type { AnalysisResult, ImageInfo, Spec } from '../src/shared/types';

const dirs: string[] = [];
const stores: LocalStore[] = [];

export function tmpDir(prefix = 'gelscope-test-'): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

export function cleanupTmp(): void {
  for (const s of stores.splice(0)) {
    try {
      s.close();
    } catch {
      /* ya estaba cerrada */
    }
  }
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      /* carpeta temporal: Windows puede retener un archivo un instante */
    }
  }
}

/** Gel sintético 8 bits: fondo oscuro, carriles claros y bandas más claras. Devuelve gris [0..255]. */
export function gelPixels(width: number, height: number, lanes = 4): Uint8Array {
  const px = new Uint8Array(width * height).fill(20);
  const pitch = width / lanes;
  for (let l = 0; l < lanes; l++) {
    const x0 = Math.floor(l * pitch + pitch * 0.2);
    const x1 = Math.floor((l + 1) * pitch - pitch * 0.2);
    for (let y = 0; y < height; y++) {
      for (let x = x0; x < x1; x++) px[y * width + x] = 60;
    }
    for (const frac of [0.25, 0.5, 0.75]) {
      const yc = Math.floor(height * frac);
      for (let y = yc - 3; y <= yc + 3; y++) for (let x = x0; x < x1; x++) px[y * width + x] = 230;
    }
  }
  return px;
}

/** Escribe un TIFF de 16 bits en escala de grises sin compresión (formato base, little endian). */
export function writeTiff16(path: string, width: number, height: number, gray16: Uint16Array): void {
  const entries = 9;
  const dataOffset = 8 + 2 + entries * 12 + 4;
  const buf = Buffer.alloc(dataOffset + width * height * 2);
  buf.write('II', 0, 'latin1');
  buf.writeUInt16LE(42, 2);
  buf.writeUInt32LE(8, 4);
  buf.writeUInt16LE(entries, 8);
  const tags: [number, number, number][] = [
    [256, 4, width],
    [257, 4, height],
    [258, 3, 16],
    [259, 3, 1],
    [262, 3, 1],
    [273, 4, dataOffset],
    [277, 3, 1],
    [278, 4, height],
    [279, 4, width * height * 2],
  ];
  tags.forEach(([tag, type, value], i) => {
    const o = 10 + i * 12;
    buf.writeUInt16LE(tag, o);
    buf.writeUInt16LE(type, o + 2);
    buf.writeUInt32LE(1, o + 4);
    if (type === 3) buf.writeUInt16LE(value, o + 8);
    else buf.writeUInt32LE(value, o + 8);
  });
  buf.writeUInt32LE(0, 10 + entries * 12);
  for (let i = 0; i < gray16.length; i++) buf.writeUInt16LE(gray16[i], dataOffset + i * 2);
  writeFileSync(path, buf);
}

export function gradient16(width: number, height: number): Uint16Array {
  const out = new Uint16Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) out[y * width + x] = Math.round((x / (width - 1)) * 65535);
  return out;
}

export async function writePng(path: string, width = 400, height = 300): Promise<void> {
  await sharp(Buffer.from(gelPixels(width, height)), { raw: { width, height, channels: 1 } }).png().toFile(path);
}

export async function writeJpeg(path: string, width = 400, height = 300): Promise<void> {
  await sharp(Buffer.from(gelPixels(width, height)), { raw: { width, height, channels: 1 } }).jpeg({ quality: 95 }).toFile(path);
}

export function openStore(dataDir = tmpDir()): LocalStore {
  const store = LocalStore.open({ dataDir });
  stores.push(store);
  return store;
}

/** Importa un PNG sintético y crea un análisis. */
export async function newAnalysis(
  store: LocalStore,
  sampleCode = 'M-001',
  analyst = 'Ana Pérez',
  size: [number, number] = [400, 300],
) {
  const src = join(tmpDir('src-'), `${sampleCode.replace(/[^\w-]+/g, '_')}.png`);
  await writePng(src, ...size);
  const image: ImageInfo = await store.importImage(src);
  return { analysis: store.createAnalysis(image, { sampleCode, analyst, sourcePath: src }), image };
}

export const SPEC: Spec = {
  bandThreshold: 0.5,
  questionableThreshold: 0.7,
  marker: { name: 'Marcador de ejemplo (NO REAL)', unit: 'bp', weights: [10000, 5000, 3000] },
  lanes: [{ index: 1, type: 'marker' }],
};

/** Resultado de ejemplo: 3 carriles (marcador, muestra con banda dudosa, carril ausente). */
export function makeResult(jobId = '3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90', size = { width: 400, height: 300 }): AnalysisResult {
  const band = (id: string, x: number, y: number, mw: number | null, conf = 0.95, q = false) => ({
    id,
    box: { x, y, width: 80, height: 8 },
    yCenter: y + 4,
    confidence: conf,
    molecularWeight: mw === null ? null : { value: mw, unit: 'bp' as const },
    questionable: q,
    reasons: q ? ['below_questionable_threshold'] : [],
  });
  return {
    jobId,
    task: 'full',
    model: { name: 'gelscope-classic', version: '0.1.0' },
    image: size,
    appliedSpec: { bandThreshold: 0.5, questionableThreshold: 0.7 },
    lanes: [
      {
        index: 1, type: 'marker', signal: 'present', confidence: 0.97, questionable: false, reasons: [],
        box: { x: 10, y: 10, width: 100, height: 280 },
        bands: [band('b-1-1', 20, 70, 10000), band('b-1-2', 20, 140, 5000), band('b-1-3', 20, 210, 3000)],
      },
      {
        index: 2, type: 'sample', signal: 'present', confidence: 0.9, questionable: true, reasons: ['low_confidence_band'],
        box: { x: 120, y: 10, width: 100, height: 280 },
        bands: [band('b-2-1', 130, 100, 7000, 0.9), band('b-2-2', 130, 160, 4200.5, 0.55, true)],
      },
      {
        index: 3, type: 'sample', signal: 'absent', confidence: 0.4, questionable: true, reasons: ['ambiguous_signal'],
        box: { x: 230, y: 10, width: 100, height: 280 },
        bands: [],
      },
    ],
    summary: { laneCount: 3, bandCount: 5, questionableCount: 2, markerLaneIndex: 1 },
    warnings: [],
  };
}
