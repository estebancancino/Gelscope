// Apertura de SQLite con migraciones. La primera migración es docs/gelscope_schema.sql tal cual.
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import initialSql from './migrations/001_initial.sql?raw';
import labDataSql from './migrations/002_datos_laboratorio.sql?raw';
import { StorageError } from '../../shared/errors';

export type Db = Database.Database;

export const MIGRATIONS: { version: number; sql: string }[] = [
  { version: 1, sql: initialSql },
  { version: 2, sql: labDataSql }, // D-89: datos del laboratorio (D-88) en la especificación
];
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
  ensureLabColumns(db);
}

/** Columnas de la migración 002 (D-89). */
export const LAB_COLUMNS: readonly [string, string][] = [
  ['tipo_analisis', "TEXT CHECK (tipo_analisis IN ('dna','protein'))"],
  ['tipo_muestra', "TEXT CHECK (tipo_muestra IN ('pcr','adn','proteina'))"],
  ['banda_buscada_json', 'TEXT'],
  ['carriles_blanco_json', 'TEXT'],
];

/**
 * Red de seguridad de la migración 002: si la base ya marcaba `user_version` 2 sin tener estas columnas
 * (p. ej. la creó otra rama con su propia migración 2), las agrega. Es idempotente.
 */
function ensureLabColumns(db: Db): void {
  const have = new Set((db.prepare('PRAGMA table_info(especificacion)').all() as { name: string }[]).map((c) => c.name));
  const missing = LAB_COLUMNS.filter(([name]) => !have.has(name));
  if (!missing.length) return;
  db.transaction(() => {
    for (const [name, type] of missing) db.exec(`ALTER TABLE especificacion ADD COLUMN ${name} ${type}`);
  })();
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
