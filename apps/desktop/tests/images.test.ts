// M3 · validateImage / importImage (RF-01, RF-02, RF-03) y copia reducida.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import {
  CorruptImageError,
  EmptyFileError,
  NotFoundError,
  UnsupportedFormatError,
} from '../src/shared/errors';
import { createReducedCopy, detectFormat, importImage, renderPng8, validateImage } from '../src/main/m3/images';
import { cleanupTmp, gradient16, tmpDir, writeJpeg, writePng, writeTiff16 } from './helpers';

afterAll(cleanupTmp);

describe('validateImage', () => {
  it('acepta un TIFF de 16 bits y calcula SHA-256 y dimensiones (RF-01)', async () => {
    const p = join(tmpDir(), 'gel16.tif');
    writeTiff16(p, 320, 200, gradient16(320, 200));
    const info = await validateImage(p);
    expect(info).toMatchObject({ format: 'tiff', width: 320, height: 200, localPath: p });
    expect(info.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect((await sharp(p).metadata()).depth).toBe('ushort'); // realmente de 16 bits
    expect(Date.parse(info.importedAt)).not.toBeNaN();
  });

  it('acepta PNG y JPEG', async () => {
    const d = tmpDir();
    await writePng(join(d, 'a.png'));
    await writeJpeg(join(d, 'a.jpg'));
    expect(await validateImage(join(d, 'a.png'))).toMatchObject({ format: 'png', width: 400, height: 300 });
    expect(await validateImage(join(d, 'a.jpg'))).toMatchObject({ format: 'jpeg', width: 400, height: 300 });
  });

  it('detecta el formato por la firma y no por la extensión', async () => {
    const d = tmpDir();
    await writePng(join(d, 'disfrazado.jpg'));
    expect((await validateImage(join(d, 'disfrazado.jpg'))).format).toBe('png');
    expect(detectFormat(Buffer.from('GIF89a'))).toBeNull();
  });

  it('rechaza archivos vacíos (RF-02)', async () => {
    const p = join(tmpDir(), 'vacio.png');
    writeFileSync(p, '');
    await expect(validateImage(p)).rejects.toBeInstanceOf(EmptyFileError);
  });

  it('rechaza formatos no admitidos aunque tengan extensión de imagen (RF-02)', async () => {
    const d = tmpDir();
    writeFileSync(join(d, 'texto.png'), 'esto no es una imagen');
    writeFileSync(join(d, 'animado.png'), Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1'));
    await expect(validateImage(join(d, 'texto.png'))).rejects.toBeInstanceOf(UnsupportedFormatError);
    await expect(validateImage(join(d, 'animado.png'))).rejects.toBeInstanceOf(UnsupportedFormatError);
  });

  it('rechaza imágenes corruptas o truncadas (RF-02)', async () => {
    const d = tmpDir();
    await writePng(join(d, 'ok.png'), 600, 400);
    await writeJpeg(join(d, 'ok.jpg'), 600, 400);
    writeTiff16(join(d, 'ok.tif'), 300, 200, gradient16(300, 200));
    for (const [name, keep] of [['ok.png', 0.5], ['ok.jpg', 0.5], ['ok.tif', 0.5]] as const) {
      const full = readFileSync(join(d, name));
      writeFileSync(join(d, `cortado-${name}`), full.subarray(0, Math.floor(full.length * keep)));
      await expect(validateImage(join(d, `cortado-${name}`))).rejects.toBeInstanceOf(CorruptImageError);
    }
    writeFileSync(join(d, 'basura.png'), Buffer.concat([readFileSync(join(d, 'ok.png')).subarray(0, 8), Buffer.from('basura'.repeat(50))]));
    await expect(validateImage(join(d, 'basura.png'))).rejects.toBeInstanceOf(CorruptImageError);
  });

  it('informa cuando el archivo no existe', async () => {
    await expect(validateImage(join(tmpDir(), 'no-existe.png'))).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('vista previa de TIFF de menos de 16 bits', () => {
  it('un TIFF de 12 bits en uint16 se escala por su profundidad real, no queda negro', async () => {
    const p = join(tmpDir(), 'gel12.tif');
    const g = new Uint16Array(300 * 200);
    for (let y = 0; y < 200; y++) for (let x = 0; x < 300; x++) g[y * 300 + x] = Math.round((x / 299) * 4095);
    writeTiff16(p, 300, 200, g);
    const dest = join(tmpDir(), 'gel12-preview.png');
    await renderPng8(p, 300, dest);
    const stats = await sharp(dest).stats();
    expect(stats.channels[0].max).toBeGreaterThan(250); // con `>> 8` el máximo habría sido 15
  });
});

describe('importImage (RF-03)', () => {
  it('copia la imagen a la carpeta administrada y genera vista previa y miniatura', async () => {
    const src = join(tmpDir(), 'gel16.tif');
    writeTiff16(src, 500, 300, gradient16(500, 300));
    const imagesDir = join(tmpDir(), 'imagenes');
    const info = await importImage(src, imagesDir);
    expect(info.localPath.startsWith(imagesDir)).toBe(true);
    expect(info.localPath).not.toBe(src);
    expect(readFileSync(info.localPath).equals(readFileSync(src))).toBe(true);
    expect(info.previewPath).toBeDefined();
    const meta = await sharp(info.previewPath!).metadata();
    expect(meta).toMatchObject({ format: 'png', width: 500, height: 300, depth: 'uchar' }); // 16 → 8 bits
    const stats = await sharp(info.previewPath!).stats();
    expect(stats.channels[0].max).toBeGreaterThan(250); // el degradado llega al blanco
    expect(existsSync(join(info.localPath, '..', 'thumb.png'))).toBe(true);
    // Mover o eliminar el origen no impide abrir la copia
    rmSync(src);
    expect((await validateImage(info.localPath)).sha256).toBe(info.sha256);
  });

  it('no deja archivos si la imagen es inválida', async () => {
    const bad = join(tmpDir(), 'mala.png');
    writeFileSync(bad, 'nada');
    const imagesDir = join(tmpDir(), 'imagenes');
    await expect(importImage(bad, imagesDir)).rejects.toBeInstanceOf(UnsupportedFormatError);
    expect(existsSync(imagesDir) ? readdirSync(imagesDir) : []).toEqual([]);
  });
});

describe('createReducedCopy', () => {
  it('reduce el lado mayor a 2048 px y devuelve el factor de escala', async () => {
    const d = tmpDir();
    const dest = join(d, 'imagenes');
    const src = join(d, 'grande.png');
    await sharp({ create: { width: 3000, height: 1000, channels: 3, background: { r: 128, g: 128, b: 128 } } }).png().toFile(src);
    const info = await importImage(src, dest);
    const { info: red, scale } = await createReducedCopy(info);
    expect(red.width).toBe(2048);
    expect(red.height).toBe(683);
    expect(scale).toBeCloseTo(3000 / 2048, 3);
    expect(red.sha256).not.toBe(info.sha256);
    expect(red.format).toBe('png');
  });

  it('devuelve la misma imagen si ya es pequeña', async () => {
    const d = tmpDir();
    const src = join(d, 'chica.png');
    await writePng(src);
    const info = await importImage(src, join(d, 'imagenes'));
    const r = await createReducedCopy(info);
    expect(r.scale).toBe(1);
    expect(r.info).toBe(info);
  });
});
