// SiteSentry desktop — the same dashboard in a window.
//
// It starts the engine in-process (watcher/serve.mjs) and loads that page, so there is one UI and
// one engine: the Electron app is a shell, never a second implementation.
import { app, BrowserWindow, shell } from 'electron';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, '..', 'watcher', 'serve.mjs');
const WANT_PORT = Number(process.env.SITESENTRY_PORT) || 8789;

let child = null;
let win = null;

function startServer() {
  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SITESENTRY_PORT: PORT },
    stdio: 'ignore',
  });
  // give the http server a moment; the window retries once if it wins the race
  return new Promise((r) => setTimeout(r, 800));
}

async function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, backgroundColor: '#0b0f19',
    title: 'SiteSentry',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  // external links open in the real browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  await win.loadURL(`http://127.0.0.1:${PORT}/`);
  win.on('closed', () => { win = null; });
}

app.whenReady().then(async () => {
  await startServer();
  await createWindow();
  app.on('activate', () => { if (!win) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { try { child?.kill(); } catch {} });
