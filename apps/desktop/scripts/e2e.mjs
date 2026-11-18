// Prueba E2E: compila, recompila better-sqlite3 para Electron, corre Playwright y deja el módulo
// de nuevo para Node (Vitest) aunque algo falle.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const run = (cmd, args) => spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' }).status ?? 1;

let status = run(npm, ['run', 'build']);
if (status === 0) status = run(npm, ['run', 'rebuild:electron']);
if (status === 0) status = run(npx, ['playwright', 'test', ...process.argv.slice(2)]);
run(npm, ['run', 'rebuild:node']);
process.exit(status);
