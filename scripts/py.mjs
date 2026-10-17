// Ejecuta Python del entorno virtual de services/api (Windows o POSIX).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const api = join(import.meta.dirname, '..', 'services', 'api');
const win = join(api, '.venv', 'Scripts', 'python.exe');
const posix = join(api, '.venv', 'bin', 'python');
const python = existsSync(win) ? win : existsSync(posix) ? posix : 'python';
const r = spawnSync(python, process.argv.slice(2), { cwd: api, stdio: 'inherit' });
process.exit(r.status ?? 1);
