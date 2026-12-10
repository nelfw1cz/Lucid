'use strict';
// Подмена модуля electron для тестов главного процесса.
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { EventEmitter } = require('events');

function createFakeElectron(opts) {
  opts = opts || {};
  const userData = opts.userData || fs.mkdtempSync(path.join(os.tmpdir(), 'gn-userdata-'));
  const trashDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-trash-'));
  const ipc = new Map();
  const calls = { trash: [], openExternal: [], reveal: [], messageBox: [], openDialog: 0, relaunch: 0, quit: 0, windows: [], menu: [] };
  const appEvents = new EventEmitter();
  const state = { openDialogResult: { canceled: true, filePaths: [] }, messageBoxResponse: 1, trashFails: false };

  class FakeWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.loaded = null;
      this.shown = false;
      this.closed = false;
      this.sent = [];
      const self = this;
      this.webContents = {
        send: function (ch, payload) { self.sent.push({ ch: ch, payload: payload }); },
        isDestroyed: function () { return false; },
        isCrashed: function () { return false; }
      };
      calls.windows.push(this);
    }
    loadFile(f) { this.loaded = f; }
    show() { this.shown = true; }
    isMinimized() { return false; }
    focus() {}
    close() {
      let prevented = false;
      this.emit('close', { preventDefault: function () { prevented = true; } });
      if (!prevented) { this.closed = true; this.emit('closed'); }
      return !prevented;
    }
  }
  FakeWindow.getAllWindows = function () { return calls.windows.filter(function (w) { return !w.closed; }); };

  const fake = {
    app: {
      getPath: function () { return userData; },
      getVersion: function () { return '0.0.0'; },
      isPackaged: false,
      on: function (ev, fn) { appEvents.on(ev, fn); },
      whenReady: function () { return Promise.resolve(); },
      requestSingleInstanceLock: function () { return true; },
      quit: function () { calls.quit++; },
      relaunch: function () { calls.relaunch++; }
    },
    BrowserWindow: FakeWindow,
    ipcMain: { handle: function (ch, fn) { ipc.set(ch, fn); } },
    dialog: {
      showOpenDialog: async function () { calls.openDialog++; return state.openDialogResult; },
      showMessageBox: async function (win, o) { calls.messageBox.push(o); return { response: state.messageBoxResponse }; }
    },
    shell: {
      trashItem: async function (p) {
        calls.trash.push(p);
        if (state.trashFails) throw new Error('корзина недоступна');
        fs.renameSync(p, path.join(trashDir, path.basename(p) + '.' + Date.now()));
      },
      openExternal: async function (u) { calls.openExternal.push(u); },
      showItemInFolder: function (p) { calls.reveal.push(p); }
    },
    Menu: {
      setApplicationMenu: function (m) { calls.menu.push(m); },
      buildFromTemplate: function (t) { return { template: t }; }
    },
    session: {
      defaultSession: {
        permissionRequestHandler: null,
        permissionCheckHandler: null,
        setPermissionRequestHandler: function (fn) { this.permissionRequestHandler = fn; },
        setPermissionCheckHandler: function (fn) { this.permissionCheckHandler = fn; }
      }
    },
    net: null
  };

  return {
    electron: fake, userData: userData, trashDir: trashDir, ipc: ipc, calls: calls, appEvents: appEvents, state: state,
    /** Вызов обработчика так, как его вызвал бы ipcRenderer.invoke. */
    invoke: function (channel, payload, frameUrl, sender) {
      const fn = ipc.get(channel);
      if (!fn) throw new Error('нет обработчика ' + channel);
      return fn({ senderFrame: { url: frameUrl }, sender: sender }, payload);
    }
  };
}

/** Загружает main.js так, будто require('electron') вернул подмену. */
function loadMainWith(fake) {
  const mainPath = path.join(__dirname, '..', '..', 'main.js');
  delete require.cache[require.resolve(mainPath)];
  const origLoad = Module._load;
  Module._load = function (request) {
    if (request === 'electron') return fake.electron;
    return origLoad.apply(this, arguments);
  };
  try { return require(mainPath); } finally { Module._load = origLoad; }
}

module.exports = { createFakeElectron, loadMainWith };
