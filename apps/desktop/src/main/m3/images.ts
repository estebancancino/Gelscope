// M3 · validación e importación de imágenes (RF-01, RF-02, RF-03).
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, open, rename, rm, stat, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import sharp from 'sharp';
import {
  CorruptImageError,
  EmptyFileError,
  NotFoundError,
  StorageError,
  UnsupportedFormatError,
} from '../../shared/errors';
import type { ImageFormat, ImageInfo } from '../../shared/types';

export const REDUCED_MAX_SIDE = 2048;
export const PREVIEW_MAX_SIDE = 2048;
export const THUMB_MAX_SIDE = 256;

/** Detecta el formato por su firma, no por la extensión. */
export function detectFormat(head: Uint8Array): ImageFormat | null {
  const b = Buffer.from(head);
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'png';
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 4) {
    const tag = b.subarray(0, 4).toString('latin1');
    const le = b[2] === 0x2a && b[3] === 0x00;
    const be = b[2] === 0x00 && b[3] === 0x2a;
    if ((tag.startsWith('II') && le) || (tag.startsWith('MM') && be)) return 'tiff';
  }
  return null;
}

export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

async function readHead(path: string): Promise<Buffer> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(16);
    const { bytesRead } = await fh.read(buf, 0, 16, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/**
 * validateImage (RF-01, RF-02): verifica existencia, tamaño, formato real, dimensiones
 * y que la imagen se pueda decodificar completa. Calcula el SHA-256.
 * Lanza NotFoundError, EmptyFileError, UnsupportedFormatError o CorruptImageError.
 */
export async function validateImage(path: string, now: () => Date = () => new Date()): Promise<ImageInfo> {
  let size: number;
  try {
    const st = await stat(path);
    if (!st.isFile()) throw new NotFoundError('La ruta seleccionada no es un archivo.');
    size = st.size;
  } catch (e) {
    if (e instanceof NotFoundError) throw e;
    throw new NotFoundError('No se encontró el archivo seleccionado.');
  }
  if (size === 0) throw new EmptyFileError();
  const format = detectFormat(await readHead(path));
  if (!format) throw new UnsupportedFormatError();
  let width: number;
  let height: number;
  try {
    const img = sharp(path, { failOn: 'warning', limitInputPixels: 400_000_000 });
    const meta = await img.metadata();
    if (!meta.width || !meta.height) throw new Error('sin dimensiones');
    ({ width, height } = meta);
    await sharp(path, { failOn: 'warning', limitInputPixels: 400_000_000 }).stats(); // decodifica todo
  } catch {
    throw new CorruptImageError();
  }
  return {
    localPath: path,
    format,
    width,
    height,
    sha256: await sha256File(path),
    importedAt: now().toISOString(),
  };
}

const EXT: Record<ImageFormat, string> = { tiff: '.tif', png: '.png', jpeg: '.jpg' };

/** PNG de 8 bits reducido a `maxSide`; los de 16 bits se escalan linealmente (D-09). */
export async function renderPng8Buffer(src: string, maxSide: number): Promise<Buffer> {
  const base = () =>
    sharp(src, { failOn: 'none', limitInputPixels: 400_000_000 }).resize({
      width: maxSide,
      height: maxSide,
      fit: 'inside',
      withoutEnlargement: true,
    });
  const meta = await sharp(src, { failOn: 'none' }).metadata();
  if (meta.depth === 'ushort' || meta.depth === 'short') {
    const { data, info } = await base()
      .toColourspace('grey16')
      .raw({ depth: 'ushort' })
      .toBuffer({ resolveWithObject: true });
    const u16 = new Uint16Array(data.buffer, data.byteOffset, data.byteLength / 2);
    // Escala por la profundidad real (8/10/12/14/16 bits), igual que la API: un TIFF de 12 bits en uint16 no queda negro.
    let top = 0;
    for (let i = 0; i < u16.length; i++) if (u16[i] > top) top = u16[i];
    const full = [255, 1023, 4095, 16383, 65535].find((m) => top <= m) ?? 65535;
    const out = Buffer.alloc(u16.length);
    for (let i = 0; i < u16.length; i++) out[i] = Math.min(255, Math.round((u16[i] * 255) / full));
    return sharp(out, { raw: { width: info.width, height: info.height, channels: 1 } }).png().toBuffer();
  }
  return base().png().toBuffer();
}

export async function renderPng8(src: string, maxSide: number, dest: string): Promise<void> {
  await writeFile(dest, await renderPng8Buffer(src, maxSide));
}

/**
 * importImage (RF-03): valida y copia la imagen a `imagenes/<id>/` dentro de la carpeta de datos,
 * y genera la vista previa y la miniatura. `localPath` apunta a la copia.
 */
export async function importImage(
  path: string,
  imagesDir: string,
  now: () => Date = () => new Date(),
): Promise<ImageInfo> {
  const info = await validateImage(path, now);
  const dir = join(imagesDir, randomUUID());
  const dest = join(dir, `original${EXT[info.format]}`);
  try {
    await mkdir(dir, { recursive: true });
    const tmp = `${dest}.part`;
    await copyFile(path, tmp);
    await rename(tmp, dest);
    const previewPath = join(dir, 'preview.png');
    await renderPng8(dest, PREVIEW_MAX_SIDE, previewPath);
    await renderPng8(dest, THUMB_MAX_SIDE, join(dir, 'thumb.png'));
    return { ...info, localPath: dest, previewPath };
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw new StorageError(`No se pudo copiar la imagen a la carpeta de Gelscope: ${(e as Error).message}`);
  }
}

export interface ReducedCopy {
  info: ImageInfo;
  /** Factor original / reducida (≥ 1). Las coordenadas devueltas por la API se multiplican por él. */
  scale: number;
}

/**
 * Copia reducida (lado mayor 2048 px) que se envía con task = lanes (4 · reglas del prompt).
 * Conserva la profundidad de 16 bits si la hay. Si la imagen ya es pequeña, devuelve la original.
 */
export async function createReducedCopy(image: ImageInfo): Promise<ReducedCopy> {
  const longest = Math.max(image.width, image.height);
  if (longest <= REDUCED_MAX_SIDE) return { info: image, scale: 1 };
  const dest = join(image.localPath, '..', 'reduced.png');
  try {
    await sharp(image.localPath, { failOn: 'none', limitInputPixels: 400_000_000 })
      .resize({ width: REDUCED_MAX_SIDE, height: REDUCED_MAX_SIDE, fit: 'inside' })
      .png()
      .toFile(dest);
    const m = await sharp(dest).metadata();
    return {
      info: {
        ...image,
        localPath: dest,
        format: 'png',
        width: m.width ?? REDUCED_MAX_SIDE,
        height: m.height ?? REDUCED_MAX_SIDE,
        sha256: await sha256File(dest),
      },
      scale: image.width / (m.width ?? image.width),
    };
  } catch (e) {
    throw new StorageError(`No se pudo crear la copia reducida: ${(e as Error).message}`);
  }
}

/** Ruta relativa con barras normales (se guarda en SQLite para que el respaldo sea portable). */
export function toRelative(dataDir: string, p: string): string {
  const rel = relative(dataDir, p);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new StorageError('La imagen no está dentro de la carpeta administrada por Gelscope.');
  }
  return rel.split(sep).join('/');
}

/**
 * Ruta relativa guardada en SQLite → ruta absoluta dentro de `dataDir/imagenes`.
 * Rechaza rutas absolutas, con `..` o que salgan de esa carpeta (una base restaurada podría
 * traer valores manipulados que hicieran borrar carpetas ajenas).
 */
export function toAbsolute(dataDir: string, rel: string): string {
  const abs = resolve(dataDir, ...rel.split('/'));
  const root = resolve(dataDir, 'imagenes') + sep;
  // Forma exacta: imagenes/<carpeta>/<archivo>. Con menos niveles, borrar «la carpeta de la imagen»
  // vaciaría toda `imagenes/` (B-4).
  const shape = /^imagenes\/[^/\\]+\/[^/\\]+$/;
  if (isAbsolute(rel) || !shape.test(rel) || rel.split(/[/\\]/).includes('..') || !abs.startsWith(root)) {
    throw new StorageError('La ruta de la imagen guardada no es válida.');
  }
  return abs;
}

export const imageExt = (p: string): string => extname(p).toLowerCase();
