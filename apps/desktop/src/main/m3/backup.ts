// M3 · respaldo y restauración del historial (RF-26, RNF-FIA-02).
// Un respaldo es una carpeta con manifest.json, gelscope.db e imagenes/.
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openDatabase, SCHEMA_VERSION } from '../db/database';
import { IncompatibleBackupError, StorageError } from '../../shared/errors';
import type { BackupReport, RestoreReport } from '../../shared/types';
import { sha256File, toAbsolute } from './images';
import type { LocalStore } from './store';

const FORMAT = 'gelscope-backup';

interface ManifestFile {
  path: string;
  bytes: number;
  sha256: string;
}

interface Manifest {
  format: typeof FORMAT;
  version: 1;
  schemaVersion: number;
  createdAt: string;
  analyses: number;
  db: ManifestFile;
  files: ManifestFile[];
}

async function listFiles(root: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(join(root, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFiles(root, r)));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

async function describe(root: string, rel: string): Promise<ManifestFile> {
  const abs = join(root, ...rel.split('/'));
  return { path: rel, bytes: (await stat(abs)).size, sha256: await sha256File(abs) };
}

/** Cuántas copias «antes de restaurar» se conservan (las más recientes); las demás se borran. */
export const KEEP_PRE_RESTORE_BACKUPS = 3;

/** Borra las copias más antiguas de `dir`, dejando las `keep` más recientes (y siempre `protect`). */
export async function pruneBackups(dir: string, keep: number, protect?: string): Promise<number> {
  let names: string[];
  try {
    names = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() && e.name.startsWith('gelscope-respaldo-')).map((e) => e.name);
  } catch {
    return 0;
  }
  names.sort().reverse(); // el nombre lleva la fecha ISO: lo más reciente primero
  let removed = 0;
  for (const name of names.slice(keep)) {
    const abs = join(dir, name);
    if (protect && abs === protect) continue;
    await rm(abs, { recursive: true, force: true }).then(() => removed++).catch(() => undefined);
  }
  return removed;
}

/** backupHistory (RF-26): copia consistente de la base y de las imágenes en `dest`. */
export async function backupHistory(store: LocalStore, dest: string): Promise<BackupReport> {
  const createdAt = new Date().toISOString();
  const folder = join(dest, `gelscope-respaldo-${createdAt.replace(/[:.]/g, '-')}`);
  try {
    await mkdir(folder, { recursive: true });
    const dbCopy = join(folder, 'gelscope.db');
    store.db.prepare('VACUUM INTO ?').run(dbCopy); // instantánea consistente aunque haya escrituras
    await cp(store.imagesDir, join(folder, 'imagenes'), { recursive: true });
    const files: ManifestFile[] = [];
    for (const rel of await listFiles(folder, 'imagenes')) files.push(await describe(folder, rel));
    const manifest: Manifest = {
      format: FORMAT,
      version: 1,
      schemaVersion: SCHEMA_VERSION,
      createdAt,
      analyses: (store.db.prepare('SELECT COUNT(*) AS n FROM analisis').get() as { n: number }).n,
      db: await describe(folder, 'gelscope.db'),
      files,
    };
    await writeFile(join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    return {
      path: folder,
      createdAt,
      analyses: manifest.analyses,
      files: files.length,
      bytes: files.reduce((s, f) => s + f.bytes, manifest.db.bytes),
    };
  } catch (e) {
    await rm(folder, { recursive: true, force: true }).catch(() => undefined);
    throw new StorageError(`No se pudo crear el respaldo: ${(e as Error).message}`);
  }
}

async function readManifest(src: string): Promise<Manifest> {
  let m: Manifest;
  try {
    m = JSON.parse(await readFile(join(src, 'manifest.json'), 'utf8')) as Manifest;
  } catch {
    throw new IncompatibleBackupError('La carpeta seleccionada no contiene un respaldo de Gelscope.');
  }
  if (m.format !== FORMAT || m.version !== 1 || !m.db || !Array.isArray(m.files)) {
    throw new IncompatibleBackupError('La carpeta seleccionada no contiene un respaldo de Gelscope.');
  }
  if (m.schemaVersion > SCHEMA_VERSION) {
    throw new IncompatibleBackupError('El respaldo fue creado con una versión más nueva de Gelscope.');
  }
  return m;
}

/**
 * restoreHistory (RF-26, RNF-FIA-02): reemplaza el historial actual por el del respaldo.
 * Verifica huellas SHA-256, informa archivos faltantes o dañados y no deja referencias rotas
 * sin informar. Si algo falla, el historial actual queda intacto.
 */
export async function restoreHistory(store: LocalStore, src: string): Promise<RestoreReport> {
  const manifest = await readManifest(src);
  const missingFiles: string[] = [];
  const corruptFiles: string[] = [];

  if (manifest.db.path !== 'gelscope.db') {
    throw new IncompatibleBackupError('El manifiesto del respaldo no es válido.');
  }
  if (manifest.files.some((f) => !f.path.startsWith('imagenes/') || f.path.split('/').includes('..'))) {
    throw new IncompatibleBackupError('El manifiesto del respaldo contiene rutas no válidas.');
  }
  try {
    const dbInfo = await describe(src, 'gelscope.db');  // el archivo que realmente se restaura
    if (dbInfo.sha256 !== manifest.db.sha256) {
      throw new IncompatibleBackupError('La base de datos del respaldo está dañada.');
    }
  } catch (e) {
    if (e instanceof IncompatibleBackupError) throw e;
    throw new IncompatibleBackupError('Falta la base de datos del respaldo.');
  }
  for (const f of manifest.files) {
    try {
      if ((await sha256File(join(src, ...f.path.split('/')))) !== f.sha256) corruptFiles.push(f.path);
    } catch {
      missingFiles.push(f.path);
    }
  }

  let previousBackup: string | undefined;
  const staging = join(store.dataDir, '.restore');
  const oldDir = join(staging, 'anterior');
  await rm(staging, { recursive: true, force: true });
  await mkdir(oldDir, { recursive: true });
  try {
    await cp(join(src, 'gelscope.db'), join(staging, 'gelscope.db'));
    // Solo se tolera que el respaldo no tenga carpeta de imágenes (ya figuran en `missingFiles`);
    // cualquier otro fallo (permisos, disco lleno, lectura) aborta y deja el historial intacto.
    await cp(join(src, 'imagenes'), join(staging, 'imagenes'), { recursive: true }).catch(async (e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
      await mkdir(join(staging, 'imagenes'), { recursive: true });
    });
    // Valida y migra la copia antes de tocar nada.
    const probe = openDatabase(join(staging, 'gelscope.db'));
    const probeRows = probe.prepare('SELECT ruta_local FROM imagen').all() as { ruta_local: string }[];
    const ok = probe.pragma('integrity_check', { simple: true }) === 'ok';
    const fkViolations = probe.pragma('foreign_key_check') as unknown[];
    probe.pragma('wal_checkpoint(TRUNCATE)');
    probe.close();
    if (!ok || fkViolations.length) throw new IncompatibleBackupError('La base de datos del respaldo está dañada.');
    // Las rutas de imagen de la base restaurada deben quedar dentro de imagenes/ (M10)
    for (const r of probeRows) {
      try {
        toAbsolute(store.dataDir, r.ruta_local);
      } catch {
        throw new IncompatibleBackupError('El respaldo contiene rutas de imagen no válidas.');
      }
    }

    // A1: antes de reemplazar nada se guarda una copia del historial actual (queda en respaldos/)
    const previousDir = join(store.backupsDir, 'antes-de-restaurar');
    const previous = await backupHistory(store, previousDir);
    previousBackup = previous.path;
    await pruneBackups(previousDir, KEEP_PRE_RESTORE_BACKUPS, previous.path);

    // Intercambio: lo actual pasa a `anterior`, lo preparado pasa a ser lo vigente.
    store.close();
    const live = { db: store.dbPath, images: store.imagesDir };
    const moved: [string, string][] = [];
    try {
      for (const ext of ['', '-wal', '-shm']) {
        await rename(live.db + ext, join(oldDir, `gelscope.db${ext}`)).then(() => moved.push([join(oldDir, `gelscope.db${ext}`), live.db + ext])).catch(() => undefined);
      }
      await rename(live.images, join(oldDir, 'imagenes')).then(() => moved.push([join(oldDir, 'imagenes'), live.images]));
      await rename(join(staging, 'gelscope.db'), live.db);
      await rename(join(staging, 'imagenes'), live.images);
    } catch (e) {
      for (const [from, to] of moved.reverse()) await rm(to, { recursive: true, force: true }).then(() => rename(from, to)).catch(() => undefined);
      store.db = openDatabase(live.db);
      throw e;
    }
    store.db = openDatabase(live.db);
  } catch (e) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    if (e instanceof IncompatibleBackupError) throw e;
    throw new StorageError(`No se pudo restaurar el respaldo: ${(e as Error).message}`);
  }
  await rm(staging, { recursive: true, force: true }).catch(() => undefined);

  let brokenReferences = 0;
  for (const r of store.db.prepare('SELECT ruta_local FROM imagen').all() as { ruta_local: string }[]) {
    try {
      await stat(toAbsolute(store.dataDir, r.ruta_local));
    } catch {
      brokenReferences++;
    }
  }
  const restoredAnalyses = (store.db.prepare('SELECT COUNT(*) AS n FROM analisis').get() as { n: number }).n;
  return {
    restoredAnalyses,
    restoredFiles: manifest.files.length - missingFiles.length - corruptFiles.length,
    missingFiles,
    corruptFiles,
    brokenReferences,
    ...(previousBackup ? { previousBackup } : {}),
  };
}
