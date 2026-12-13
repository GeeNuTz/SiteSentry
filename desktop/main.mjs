// SiteSentry desktop — the same dashboard in a window.
//
// It starts the engine (watcher/serve.mjs) as a child process and loads that page, so there is one
// UI and one engine: the Electron app is a shell, never a second implementation.
//
// 1.6 fixes:
//  - data lives in the user's profile (app.getPath('userData')), passed as SITESENTRY_DATA. In 1.5
//    sites.json was written next to the code, inside the installed app, which is read-only.
//  - the packaged app finds watcher/ in its resources (electron-builder extraResources). 1.5 listed
//    "../watcher/**/*" in "files", which electron-builder does not package.
//  - the window waits until the server answers instead of a fixed 800 ms guess.
//  - a free port is used if 8789 is taken (a second copy or the CLI already running).
import { app, BrowserWindow, shell, dialog } from 'electron';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = [
  join(process.resourcesPath || '', 'watcher', 'serve.mjs'),   // packaged
  join(HERE, '..', 'watcher', 'serve.mjs'),                       // npm start from the repo
].find((p) => existsSync(p));

let child = null;
let win = null;
let port = Number(process.env.SITESENTRY_PORT) || 8789;

function freePort(wanted) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => { const p2 = createServer(); p2.listen(0, '127.0.0.1', () => { const { port: p } = p2.address(); p2.close(() => resolve(p)); }); });
    probe.listen(wanted, '127.0.0.1', () => probe.close(() => resolve(wanted)));
  });
}

async function startServer() {
  port = await freePort(port);
  child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      SITESENTRY_PORT: String(port),
      SITESENTRY_HOST: '127.0.0.1',
      SITESENTRY_DATA: process.env.SITESENTRY_DATA || join(app.getPath('userData'), 'data'),
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i += 1) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/status`); if (r.status < 500) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, backgroundColor: '#0b0f19', title: 'SiteSentry',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  // external links open in the real browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  await win.loadURL(`http://127.0.0.1:${port}/`);
  win.on('closed', () => { win = null; });
}

app.whenReady().then(async () => {
  if (!SERVER) { dialog.showErrorBox('SiteSentry', 'watcher/serve.mjs is missing from this build.'); app.quit(); return; }
  if (!(await startServer())) { dialog.showErrorBox('SiteSentry', 'The engine did not start. Run "node watcher/serve.mjs" in a terminal to see why.'); app.quit(); return; }
  await createWindow();
  app.on('activate', () => { if (!win) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { try { child?.kill(); } catch { /* already gone */ } });
