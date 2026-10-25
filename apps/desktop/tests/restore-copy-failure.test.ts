// M3 · restoreHistory aborta si falla la copia de imágenes y deja el historial intacto (RNF-FIA-02).
import { afterAll, describe, expect, it, vi } from 'vitest';
import { StorageError } from '../src/shared/errors';
import { cleanupTmp, makeResult, newAnalysis, openStore, tmpDir } from './helpers';

const failing = vi.hoisted(() => ({ code: '' }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    cp: (src: string, dest: string, opts?: Parameters<typeof real.cp>[2]) => {
      if (failing.code && String(src).endsWith('imagenes') && String(dest).includes('.restore')) {
        return Promise.reject(Object.assign(new Error('fallo simulado'), { code: failing.code }));
      }
      return real.cp(src, dest, opts);
    },
  };
});

afterAll(cleanupTmp);

describe('restoreHistory con fallo al copiar imágenes', () => {
  async function setup() {
    const s = openStore();
    const one = await newAnalysis(s, 'A-1', 'Ana Pérez');
    s.saveResult(one.analysis.id, makeResult());
    const backup = await s.backupHistory(tmpDir('respaldo-'));
    const other = openStore();
    await newAnalysis(other, 'ACTUAL-9', 'Luis Soto');
    return { backup, other };
  }

  it('EACCES/ENOSPC: lanza StorageError y conserva el historial actual', async () => {
    const { backup, other } = await setup();
    failing.code = 'ENOSPC';
    await expect(other.restoreHistory(backup.path)).rejects.toBeInstanceOf(StorageError);
    failing.code = '';
    expect(other.listAnalyses().map((a) => a.sampleCode)).toEqual(['ACTUAL-9']);
  });

  it('ENOENT (respaldo sin carpeta de imágenes) se tolera y se informa como faltantes', async () => {
    const { backup, other } = await setup();
    failing.code = 'ENOENT';
    const r = await other.restoreHistory(backup.path);
    failing.code = '';
    expect(r.restoredAnalyses).toBe(1);
  });
});
