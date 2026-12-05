// The Inkwell window: one toolbar over two views (Docs and Code).
const { app, BaseWindow, dialog, ipcMain, Menu, shell, WebContentsView } = require('electron');
const { spawn } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const ROOT = path.resolve(__dirname, '..');
const BAR = 40;

app.setName('Inkwell');
app.setPath('userData', path.join(app.getPath('appData'), 'Inkwell'));

let window;
let toolbar;
let services;
let origins = [];
let tab = 'docs';
let status = 'Starting…';
const views = {};

const nodePath = () => {
  const file = path.join(ROOT, '.inkwell-data/node-path');
  const saved = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  return existsSync(saved) ? saved : 'node';
};

const publish = () => toolbar?.webContents.send('state', { tab, status });

function layout() {
  const { width, height } = window.getContentBounds();
  toolbar.setBounds({ x: 0, y: 0, width, height: BAR });
  for (const view of Object.values(views)) {
    view.setBounds({ x: 0, y: BAR, width, height: height - BAR });
  }
}

function select(next) {
  if (!views[next]) return;
  tab = next;
  for (const [name, view] of Object.entries(views)) view.setVisible(name === next);
  views[next].webContents.focus();
  publish();
}

const isLocal = url => origins.includes(new URL(url).origin);
const openOutside = url => {
  if (/^(https?|mailto):/.test(url)) void shell.openExternal(url);
};

function makeView(url) {
  const view = new WebContentsView({
    // Docs keeps applying agent edits while another tab is in front.
    webPreferences: { backgroundThrottling: false, sandbox: true, contextIsolation: true },
  });
  const contents = view.webContents;
  contents.setWindowOpenHandler(({ url: target }) => {
    if (isLocal(target)) void contents.loadURL(target);
    else openOutside(target);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, target) => {
    if (isLocal(target)) return;
    event.preventDefault();
    openOutside(target);
  });
  window.contentView.addChildView(view);
  void contents.loadURL(url);
  return view;
}

function showViews({ docs, code, key }) {
  origins = [docs, code];
  views.docs = makeView(`${docs}/?key=${key}`);
  views.code = makeView(code);
  // An unpaired window lands on /pair; sign it in with a fresh one-time link.
  let asked = 0;
  const pairIfNeeded = (_, url) => {
    const target = new URL(url);
    if (target.pathname !== '/pair' || target.hash || Date.now() - asked < 10_000) return;
    asked = Date.now();
    services.stdin.write('pair\n');
  };
  views.code.webContents.on('did-navigate', pairIfNeeded);
  views.code.webContents.on('did-navigate-in-page', pairIfNeeded);
  layout();
  select(tab);
}

// The link only differs from the open /pair page by its hash, which would not
// reload the page, so leave it first.
async function pairCode(url) {
  const contents = views.code.webContents;
  await contents.loadURL('about:blank');
  await contents.loadURL(url);
}

function startServices() {
  services = spawn(nodePath(), [path.join(ROOT, 'hub/cli.mjs'), '--app'], {
    cwd: ROOT,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const fail = message => {
    status = message;
    publish();
    dialog.showErrorBox('Inkwell could not start', message);
  };
  services.on('error', error => fail(error.message));
  services.stdin.on('error', () => {}); // writing to a service that has gone
  services.on('exit', () => {
    // Without this the window would say "Starting…" for ever.
    if (!app.quitting && status === 'Starting…') fail('The local services stopped while starting.');
  });
  readline.createInterface({ input: services.stdout }).on('line', line => {
    if (!line.startsWith('{')) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.error) fail(message.error);
    else if (message.pairUrl) void pairCode(message.pairUrl);
    else if (message.ready) {
      status = '';
      showViews(message);
    }
  });
}

function menu() {
  const tabItem = (label, name, key) => ({ label, accelerator: `CmdOrCtrl+Alt+${key}`, click: () => select(name) });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          tabItem('Docs', 'docs', 1),
          tabItem('Code', 'code', 2),
          { type: 'separator' },
          { label: 'Reload Tab', accelerator: 'CmdOrCtrl+R', click: () => views[tab]?.webContents.reload() },
          { label: 'Developer Tools', accelerator: 'Alt+CmdOrCtrl+I', click: () => views[tab]?.webContents.toggleDevTools() },
          { role: 'togglefullscreen' },
        ],
      },
      { role: 'windowMenu' },
    ])
  );
}

function createWindow() {
  window = new BaseWindow({ width: 1320, height: 860, minWidth: 800, minHeight: 560, title: 'Inkwell' });
  toolbar = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'preload.cjs') } });
  window.contentView.addChildView(toolbar);
  void toolbar.webContents.loadFile(path.join(__dirname, 'toolbar.html'));
  window.on('resize', layout);
  layout();
  // Closing hides the window so background work and the views survive.
  window.on('close', event => {
    if (app.quitting) return;
    event.preventDefault();
    window.hide();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  ipcMain.on('select-tab', (event, name) => {
    if (event.sender === toolbar.webContents) select(name);
  });
  ipcMain.on('toolbar-ready', publish);
  app.on('second-instance', () => window?.show());
  app.on('activate', () => window?.show());
  app.on('before-quit', () => {
    app.quitting = true;
    services?.stdin.end();
  });
  void app.whenReady().then(() => {
    menu();
    createWindow();
    startServices();
  });
}
