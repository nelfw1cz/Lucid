'use strict';
// Запускает все test/*.test.js одним вызовом node --test.
// Без glob в package.json, чтобы работало одинаково в cmd, PowerShell и bash.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const dir = path.join(__dirname, '..', 'test');
const files = fs.readdirSync(dir)
  .filter((f) => f.endsWith('.test.js'))
  .sort()
  .map((f) => path.join('test', f));

const res = spawnSync(process.execPath, ['--test', ...files], {
  stdio: 'inherit',
  cwd: path.join(__dirname, '..')
});
process.exit(res.status === null ? 1 : res.status);
