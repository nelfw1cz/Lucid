'use strict';
/* preload.js — мост window.notes. Песочница (sandbox) запрещает require локальных файлов,
 * поэтому здесь нет импортов кроме electron. Через мост проходят только перечисленные ниже вызовы. */
const { contextBridge, ipcRenderer, webFrame } = require('electron');

function invoke(channel, payload) {
  return ipcRenderer.invoke(channel, payload);
}

function subscribe(channel, cb) {
  if (typeof cb !== 'function') return function () {};
  const handler = function (_event, payload) { cb(payload); };
  ipcRenderer.on(channel, handler);
  return function () { ipcRenderer.removeListener(channel, handler); };
}

function clampZoom(percent) {
  const n = Math.round(Number(percent));
  if (!isFinite(n)) return 100;
  return Math.min(160, Math.max(70, n));
}

const api = {
  init: function () { return invoke('app:init'); },
  setSettings: function (patch) { return invoke('settings:set', { patch: patch }); },

  chooseFolder: function () { return invoke('fs:chooseFolder'); },
  openRecent: function (p) { return invoke('fs:openRecent', { path: p }); },
  scan: function (known) { return invoke('fs:scan', { known: known || {} }); },
  read: function (p) { return invoke('fs:read', { path: p }); },
  write: function (p, content, expectedMtime, force) {
    return invoke('fs:write', { path: p, content: content, expectedMtime: expectedMtime, force: !!force });
  },
  create: function (opts) { return invoke('fs:create', opts || {}); },
  rename: function (p, newName) { return invoke('fs:rename', { path: p, newName: newName }); },
  trash: function (p) { return invoke('fs:trash', { path: p }); },
  reveal: function (p) { return invoke('fs:reveal', { path: p }); },

  runPython: function (id, p, code) { return invoke('py:run', { id: id, path: p, code: code }); },
  stopPython: function (id) { return invoke('py:stop', { id: id }); },
  pythonInfo: function () { return invoke('py:info'); },
  onPythonData: function (cb) { return subscribe('py:data', cb); },
  onPythonExit: function (cb) { return subscribe('py:exit', cb); },

  listThemes: function () { return invoke('theme:list'); },
  openExternal: function (url) { return invoke('app:openExternal', { url: url }); },
  checkUpdates: function () { return invoke('update:check'); },
  relaunch: function () { return invoke('app:relaunch'); },

  setZoom: function (percent) { webFrame.setZoomFactor(clampZoom(percent) / 100); },

  onCloseRequest: function (cb) { return subscribe('app:request-close', cb); },
  closeApproved: function () { return invoke('app:closeApproved'); }
};

try { webFrame.setVisualZoomLevelLimits(1, 1); } catch (e) { /* не критично */ }

contextBridge.exposeInMainWorld('notes', Object.freeze(api));
