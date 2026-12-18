// E2E del flujo principal en Electron real contra la API local (FastAPI):
// configurar → importar → especificar → procesar → revisar → exportar → historial → reinicio.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

const appDir = resolve(__dirname, '..');
const apiDir = resolve(appDir, '../../services/api');
const python = [join(apiDir, '.venv', 'Scripts', 'python.exe'), join(apiDir, '.venv', 'bin', 'python')].find(existsSync);

let api: ChildProcess;
let apiUrl = '';
let work = '';
let dataDir = '';
let gelPath = '';
let exportDir = '';
let backupDir = '';
let app: ElectronApplication;
let win: Page;

/** Gel 800×600: 4 carriles; marcador log-lineal (10000, 3000, 1000 bp); una banda tenue en el carril 3. */
async function writeGel(path: string): Promise<void> {
  const w = 800;
  const h = 600;
  const px = Buffer.alloc(w * h, 15);
  const bands: Record<number, [number, number][]> = {
    0: [[150, 220], [307, 220], [450, 220]],
    1: [[230, 220]],
    2: [[260, 110], [380, 220]], // la de y=260 es tenue → cuestionable
    3: [[340, 220]],
  };
  for (let l = 0; l < 4; l++) {
    const x0 = 80 + l * 170;
    for (let y = 0; y < h; y++) for (let x = x0; x < x0 + 110; x++) px[y * w + x] = 45;
    for (const [yc, v] of bands[l]) for (let y = yc - 4; y <= yc + 4; y++) for (let x = x0; x < x0 + 110; x++) px[y * w + x] = v;
  }
  await sharp(px, { raw: { width: w, height: h, channels: 1 } }).png().toFile(path);
}

async function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });
}

async function launch(): Promise<void> {
  // GELSCOPE_EXE: prueba la aplicación empaquetada (release/win-unpacked/Gelscope.exe).
  const env = { ...process.env, GELSCOPE_DATA_DIR: dataDir } as Record<string, string>;
  app = process.env.GELSCOPE_EXE
    ? await electron.launch({ executablePath: process.env.GELSCOPE_EXE, env })
    : await electron.launch({ args: ['.'], cwd: appDir, env });
  win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');
}

/** Sustituye el diálogo nativo (Playwright no puede operarlo) por una ruta fija. */
async function stubDialog(path: string): Promise<void> {
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog;
  }, path);
}

test.skip(!python, 'Falta services/api/.venv');

test.beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), 'gelscope-e2e-'));
  dataDir = join(work, 'datos');
  exportDir = join(work, 'exportaciones');
  backupDir = join(work, 'respaldos');
  for (const d of [dataDir, exportDir, backupDir]) mkdirSync(d, { recursive: true });
  gelPath = join(work, 'gel-e2e.png');
  await writeGel(gelPath);
  const port = await freePort();
  apiUrl = `http://127.0.0.1:${port}`;
  api = spawn(python!, ['-m', 'uvicorn', 'gelscope_api.main:create_app', '--factory', '--port', String(port)], {
    cwd: apiDir,
    env: { ...process.env, GELSCOPE_HOME: join(work, 'api'), PURGE_INTERVAL_SECONDS: '3600' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${apiUrl}/v1/health`)).ok) break;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  await launch();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  api?.kill();
});

test('seguridad: el renderer no accede a Node, disco ni red', async () => {
  const probe = await win.evaluate(() => ({
    require: typeof (globalThis as { require?: unknown }).require,
    process: typeof (globalThis as { process?: unknown }).process,
    api: Object.keys(window.gelscope).sort(),
  }));
  expect(probe.require).toBe('undefined');
  expect(probe.process).toBe('undefined');
  expect(probe.api).toContain('importImage');
  for (const forbidden of ['fs', 'fetch', 'query', 'exec', 'readFile']) expect(probe.api).not.toContain(forbidden);
});

test('flujo principal de punta a punta', async () => {
  // 1. Configuración: URL de la API y prueba de conexión (RNF-DIS-02)
  await win.getByRole('button', { name: 'Configuración' }).click();
  await win.locator('input[name=apiUrl]').fill(apiUrl);
  // los umbrales se manejan solo desde Configuración; cada análisis nuevo los copia
  await win.getByLabel(/^Umbral de bandas/).fill('0.2');
  await win.getByLabel(/^Umbral de cuestionables/).fill('0.7');
  await win.getByRole('button', { name: 'Guardar y probar conexión' }).click();
  await expect(win.getByTestId('health-detail')).toContainText('Conectado');
  await expect(win.getByTestId('health-detail')).toContainText('gelscope-classic');
  await expect(win.getByTestId('health')).toContainText('Servidor conectado');

  // 2. Importar (RF-01 a RF-05)
  await win.getByRole('navigation', { name: 'Navegación principal' }).getByRole('button', { name: 'Análisis' }).click();
  await expect(win.getByRole('heading', { name: 'Importar imagen' })).toBeVisible();
  await expect(win.getByRole('list', { name: 'Pasos del análisis' }).getByRole('listitem')).toHaveCount(4);
  await stubDialog(gelPath);
  await win.getByRole('button', { name: 'Seleccionar imagen…' }).click();
  await expect(win.getByRole('img', { name: 'Vista previa del gel' })).toBeVisible();
  await expect(win.getByLabel('Datos de la imagen')).toContainText('800 × 600 px');
  const next = win.getByRole('button', { name: 'Continuar a Especificar' });
  await expect(next).toBeDisabled(); // faltan código y analista (RF-04)
  await win.locator('input[name=sampleCode]').fill('E2E-001');
  await win.locator('input[name=analyst]').fill('Ana Pérez');
  await win.locator('input[name=description]').fill('Gel sintético de prueba');
  await next.click();

  // 3. Especificar: propuesta automática de 4 carriles (RF-08, RF-11)
  await expect(win.getByRole('heading', { name: 'Especificar análisis' })).toBeVisible();
  await expect(win.getByLabel(/^Tipo del carril/)).toHaveCount(4, { timeout: 60_000 });
  await expect(win.getByLabel('Tipo del carril 1')).toHaveValue('marker');

  // separadores arrastrables (RF-10)
  const sep = win.getByTestId('separator-0');
  const x1 = await sep.locator('line').getAttribute('x1');
  const grip = sep.locator('.grip');
  const box = (await grip.boundingBox())!;
  await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await win.mouse.down();
  await win.mouse.move(box.x + box.width / 2 + 25, box.y + box.height / 2, { steps: 5 });
  await win.mouse.up();
  expect(Number(await sep.locator('line').getAttribute('x1'))).toBeGreaterThan(Number(x1));

  // agregar y quitar separador cambia el número de carriles
  await win.getByRole('button', { name: 'Agregar separador' }).click();
  await expect(win.getByLabel(/^Tipo del carril/)).toHaveCount(5);
  await win.getByTestId('separator-1').locator('.grip').click();
  await win.getByRole('button', { name: 'Quitar separador' }).click();
  await expect(win.getByLabel(/^Tipo del carril/)).toHaveCount(4);

  // redetectar reemplaza la propuesta y permite volver (RF-11)
  const redetect = win.getByRole('button', { name: 'Redetectar carriles' });
  await redetect.click();
  await expect(redetect).toBeDisabled(); // detectando…
  await expect(redetect).toBeEnabled({ timeout: 60_000 });
  await expect(win.getByRole('button', { name: 'Volver a la propuesta anterior' })).toBeVisible();
  await expect(win.getByLabel(/^Tipo del carril/)).toHaveCount(4);

  // marcador
  await win.getByLabel('Pesos del marcador').fill('10000, 3000, 1000');

  // 4. Procesando → Resultados (RF-06, RF-07)
  await win.getByRole('button', { name: 'Analizar', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Procesando' })).toBeVisible();
  await expect(win.getByRole('list', { name: 'Etapas del procesamiento' }).getByRole('listitem')).toHaveCount(4);
  await expect(win.getByRole('heading', { name: /Resultados · E2E-001/ })).toBeVisible({ timeout: 90_000 });

  // 5. Resultados: bandas, pesos y revisión (RF-12 a RF-16)
  const table = win.getByRole('table', { name: 'Resultados por carril y banda' });
  await expect(table.locator('tr[data-item^="band:"]')).toHaveCount(7);
  await expect(table).toContainText('1000 bp');
  const pending = table.locator('tr[data-item^="band:"]', { has: win.locator('.badge-pendiente') });
  await expect(pending).toHaveCount(1); // la banda tenue
  await expect(win.getByTestId('review-counter')).toContainText('Revisados: 0 de');
  const itemId = (await pending.first().getAttribute('data-item'))!;
  const pendingRow = table.locator(`tr[data-item="${itemId}"]`); // fila fija aunque cambie su estado
  await pendingRow.getByRole('button', { name: 'Confirmar' }).click();
  await expect(win.getByTestId('review-counter')).toContainText('sin pendientes');
  await expect(pendingRow.locator('.badge-confirmado')).toContainText('Confirmada');
  await win.getByRole('button', { name: 'Deshacer última decisión' }).click();
  await expect(pendingRow.locator('.badge-pendiente')).toContainText('Dudosa');
  // corregir el peso: queda trazabilidad con analista y fecha
  await pendingRow.getByRole('button', { name: 'Corregir' }).click();
  await win.getByLabel('Nuevo peso molecular').fill('1234');
  await win.getByRole('button', { name: 'Guardar corrección' }).click();
  await expect(pendingRow.locator('.badge-corregido')).toContainText('Corregida');
  await expect(pendingRow).toContainText('1234 bp');
  await expect(pendingRow).toContainText('Ana Pérez');

  // reclasificar un carril automático (RF-09): queda corregido, con analista
  const autoLane = table.locator('tr[data-item^="lane:"]', { has: win.locator('.badge-automatico') }).first();
  const laneItem = (await autoLane.getAttribute('data-item'))!;
  const laneRow = table.locator(`tr[data-item="${laneItem}"]`);
  await laneRow.getByRole('button', { name: 'Corregir tipo' }).click();
  await win.getByLabel('Nuevo tipo de carril').selectOption('control');
  await win.getByRole('button', { name: 'Guardar corrección' }).click();
  await expect(laneRow.locator('.badge-corregido')).toContainText('Corregida');
  await expect(laneRow).toContainText('Control');

  // 6. Cambiar la especificación vuelve obsoletos los resultados y bloquea exportar (RF-17)
  await win.getByRole('list', { name: 'Pasos del análisis' }).getByRole('button', { name: 'Especificar' }).click();
  await win.getByLabel('Pesos del marcador').fill('10000, 3000, 900');
  await expect(win.getByText('Los resultados anteriores ya no están vigentes')).toBeVisible({ timeout: 15_000 });
  await win.getByRole('list', { name: 'Pasos del análisis' }).getByRole('button', { name: 'Resultados' }).click();
  await expect(win.getByTestId('stale-banner')).toBeVisible();
  await expect(win.getByRole('button', { name: 'Continuar a Exportar' })).toBeDisabled();
  await win.getByRole('list', { name: 'Pasos del análisis' }).getByRole('button', { name: 'Exportar' }).click();
  await expect(win.getByText('No se puede exportar')).toBeVisible();
  await expect(win.getByRole('main').getByRole('button', { name: 'Exportar', exact: true })).toBeDisabled();

  // reprocesar con la nueva especificación
  await win.getByRole('button', { name: 'Ir a Especificar' }).click();
  await win.getByRole('button', { name: 'Analizar', exact: true }).click();
  await expect(win.getByRole('heading', { name: /Resultados · E2E-001/ })).toBeVisible({ timeout: 90_000 });
  await expect(win.getByTestId('stale-banner')).toHaveCount(0);
  const pending2 = win.getByRole('table', { name: 'Resultados por carril y banda' }).locator('tr[data-item^="band:"]', { has: win.locator('.badge-pendiente') });
  await expect(pending2.first()).toBeVisible();
  await pending2.first().getByRole('button', { name: 'Descartar' }).click();
  await expect(win.locator('.badge-descartado').first()).toContainText('Descartada');

  // 7. Exportar (RF-21 a RF-24)
  await win.getByRole('button', { name: 'Continuar a Exportar' }).click();
  await stubDialog(exportDir);
  await win.getByRole('button', { name: 'Elegir carpeta…' }).click();
  await win.getByRole('main').getByRole('button', { name: 'Exportar', exact: true }).click();
  const report = win.getByTestId('export-report');
  await expect(report).toContainText('Exportación completada');
  await expect(report).toContainText(exportDir);
  const files = readdirSync(exportDir);
  expect(files.filter((f) => f.endsWith('.pdf'))).toHaveLength(1);
  expect(files.filter((f) => f.endsWith('.csv'))).toHaveLength(1);
  expect(files.filter((f) => f.endsWith('.png'))).toHaveLength(1);
  expect(readFileSync(join(exportDir, files.find((f) => f.endsWith('.pdf'))!)).subarray(0, 5).toString()).toBe('%PDF-');
  const csv = readFileSync(join(exportDir, files.find((f) => f.endsWith('.csv'))!), 'utf8');
  expect(csv.charCodeAt(0)).toBe(0xfeff); // BOM
  expect(csv.split('\r\n')[0]).toContain('codigo_muestra');
  expect(csv).toContain('E2E-001');
  expect(csv).toContain('descartada');
  const png = readFileSync(join(exportDir, files.find((f) => f.endsWith('.png'))!));
  expect([...png.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
  await expect(win.getByTestId('status')).toHaveText('Exportado');

  // 8. Historial: búsqueda, filtros y estado vacío (RF-19)
  await win.getByRole('button', { name: 'Historial' }).click();
  await expect(win.getByTestId('history-row')).toHaveCount(1);
  await expect(win.getByTestId('history-row')).toContainText('Exportado');
  await win.locator('input[name=buscar]').fill('zzz-no-existe');
  await expect(win.getByTestId('empty-state')).toBeVisible();
  await win.getByTestId('empty-state').getByRole('button', { name: 'Limpiar filtros' }).click();
  await expect(win.getByTestId('history-row')).toHaveCount(1);
  await win.locator('select[name=estado]').selectOption('exported');
  await expect(win.getByTestId('history-row')).toHaveCount(1);
  await win.locator('select[name=estado]').selectOption('draft');
  await expect(win.getByTestId('empty-state')).toBeVisible();
  await win.getByTestId('empty-state').getByRole('button', { name: 'Limpiar filtros' }).click();

  // 9. Respaldo (RF-26)
  await win.getByRole('button', { name: 'Configuración' }).click();
  await stubDialog(backupDir);
  await win.getByRole('button', { name: 'Crear respaldo…' }).click();
  await expect(win.getByTestId('backup-report')).toContainText('1 análisis');
  expect(readdirSync(backupDir).some((n) => n.startsWith('gelscope-respaldo-'))).toBe(true);
});

test('el historial persiste tras reiniciar y el análisis se reabre sin duplicarse (RF-18, RF-20)', async () => {
  await app.close();
  await launch();
  await win.getByRole('button', { name: 'Historial' }).click();
  await expect(win.getByTestId('history-row')).toHaveCount(1);
  await win.getByRole('button', { name: 'Abrir' }).click();
  await expect(win.getByRole('heading', { name: /Resultados · E2E-001/ })).toBeVisible();
  await expect(win.locator('.badge-descartado').first()).toBeVisible(); // la revisión se conservó
  await win.getByRole('button', { name: 'Historial' }).click();
  await expect(win.getByTestId('history-row')).toHaveCount(1); // sigue siendo uno

  // exportación sin conexión (RNF-DIS-01): el servidor ya no responde y exportar sigue funcionando
  api.kill();
  await win.getByRole('button', { name: 'Abrir' }).click();
  await win.getByRole('button', { name: 'Continuar a Exportar' }).click();
  await stubDialog(exportDir);
  await win.getByRole('button', { name: 'Elegir carpeta…' }).click();
  await win.getByRole('main').getByRole('button', { name: 'Exportar', exact: true }).click();
  await expect(win.getByTestId('export-report')).toContainText('Exportación completada');
  expect(readdirSync(exportDir).filter((f) => f.endsWith('.pdf'))).toHaveLength(2);

  // eliminar con confirmación (no borra lo exportado)
  await win.getByRole('button', { name: 'Historial' }).click();
  await win.getByRole('button', { name: 'Eliminar' }).click();
  await expect(win.getByRole('alertdialog')).toContainText('no se borran');
  await win.getByRole('button', { name: 'Eliminar análisis' }).click();
  await expect(win.getByTestId('empty-state')).toBeVisible();
  expect(readdirSync(exportDir).length).toBe(6);
});
