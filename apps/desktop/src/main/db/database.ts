// Apertura de SQLite con migraciones. La primera migración es docs/gelscope_schema.sql tal cual.
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import initialSql from './migrations/001_initial.sql?raw';
import { StorageError } from '../../shared/errors';

export type Db = Database.Database;

export const MIGRATIONS: { version: number; sql: string }[] = [{ version: 1, sql: initialSql }];
export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

/** Aplica las migraciones pendientes, cada una en su propia transacción (RNF-FIA-01). */
export function migrate(db: Db): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current > SCHEMA_VERSION) {
    throw new StorageError('La base de datos pertenece a una versión más nueva de Gelscope.');
  }
  for (const m of MIGRATIONS.filter((x) => x.version > current)) {
    db.transaction(() => {
      db.exec(m.sql);
      db.pragma(`user_version = ${m.version}`);
    })();
  }
}

/** Abre (y crea si falta) la base. foreign_keys = ON en cada conexión. */
export function openDatabase(file: string): Db {
  try {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    const db = new Database(file);
    db.pragma('foreign_keys = ON');
    if (file !== ':memory:') db.pragma('journal_mode = WAL');
    migrate(db);
    return db;
  } catch (e) {
    if (e instanceof StorageError) throw e;
    throw new StorageError(`No se pudo abrir la base de datos: ${(e as Error).message}`);
  }
}
