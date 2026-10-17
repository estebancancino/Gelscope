// Logger de archivos con rotación. Nunca registra imágenes ni su contenido (RNF-MAN-02).
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

export interface Logger {
  debug(message: string, meta?: LogMeta): void;
  info(message: string, meta?: LogMeta): void;
  warn(message: string, meta?: LogMeta): void;
  error(message: string, meta?: LogMeta): void;
  child(module: string): Logger;
}

export interface LogMeta {
  jobId?: string;
  [key: string]: unknown;
}

export interface LoggerOptions {
  logsDir: string;
  module?: string;
  fileName?: string;
  maxBytes?: number;
  maxFiles?: number;
  now?: () => Date;
}

const MAX_VALUE = 300;

/** Reemplaza contenido binario o muy largo por un marcador (RNF-MAN-02). */
export function sanitizeValue(v: unknown): unknown {
  if (v instanceof Uint8Array || v instanceof ArrayBuffer) {
    return `<binario ${v.byteLength} bytes>`;
  }
  if (typeof v === 'string') {
    if (/^data:/i.test(v)) return '<datos omitidos>';
    return v.length > MAX_VALUE ? `${v.slice(0, MAX_VALUE)}…` : v;
  }
  if (v instanceof Error) return `${v.name}: ${v.message}`;
  if (v && typeof v === 'object') {
    try {
      return sanitizeValue(JSON.stringify(v, (_k, x) => (x instanceof Uint8Array ? sanitizeValue(x) : x)));
    } catch {
      return '<objeto>';
    }
  }
  return v;
}

export function createLogger(opts: LoggerOptions): Logger {
  const maxBytes = opts.maxBytes ?? 2_000_000;
  const maxFiles = opts.maxFiles ?? 5;
  const file = join(opts.logsDir, opts.fileName ?? 'gelscope-desktop.log');
  const now = opts.now ?? (() => new Date());
  mkdirSync(opts.logsDir, { recursive: true });

  function rotate(): void {
    try {
      if (!existsSync(file) || statSync(file).size < maxBytes) return;
      rmSync(`${file}.${maxFiles}`, { force: true });
      for (let i = maxFiles - 1; i >= 1; i--) {
        if (existsSync(`${file}.${i}`)) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
      }
      renameSync(file, `${file}.1`);
    } catch {
      /* la rotación nunca debe romper la aplicación */
    }
  }

  function make(module: string): Logger {
    const write = (level: LogLevel, message: string, meta: LogMeta = {}): void => {
      const { jobId, ...rest } = meta;
      const extras = Object.entries(rest)
        .map(([k, v]) => `${k}=${JSON.stringify(sanitizeValue(v))}`)
        .join(' ');
      const line =
        `${now().toISOString()} ${level} [${module}] job=${jobId ?? '-'} ` +
        `${String(sanitizeValue(message))}${extras ? ' ' + extras : ''}\n`;
      try {
        rotate();
        appendFileSync(file, line, 'utf8');
      } catch {
        /* sin disco o sin permisos: se descarta */
      }
    };
    return {
      debug: (m, x) => write('DEBUG', m, x),
      info: (m, x) => write('INFO', m, x),
      warn: (m, x) => write('WARN', m, x),
      error: (m, x) => write('ERROR', m, x),
      child: (name) => make(name),
    };
  }
  return make(opts.module ?? 'main');
}

/** Logger que no escribe nada (pruebas y valores por defecto). */
export const nullLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child() {
    return nullLogger;
  },
};
