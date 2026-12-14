'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const files = require('./runtime-lock.json');
function checksum(file) {
  const digest = crypto.createHash('sha256'), buffer = Buffer.alloc(2 ** 20);
  const fd = fs.openSync(file, 'r');
  try {
    for (let n; (n = fs.readSync(fd, buffer)) > 0;) digest.update(buffer.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return digest.digest('hex');
}
function copyRuntime(source, destination) {
  const entries = Object.entries(files);
  for (const [file, hash] of entries) {
    if (!/^vendor\/(sing-box|satloot-chromium)\//.test(file) || file.split('/').includes('..') || /[\\:]/.test(file)) throw Error('Invalid runtime path');
    const input = path.join(source, file);
    if (!fs.lstatSync(input).isFile() || checksum(input) !== hash) throw Error('Runtime checksum mismatch: ' + file);
    const output = path.join(destination, file);
    if (fs.existsSync(output) && (!fs.lstatSync(output).isFile() || checksum(output) !== hash)) throw Error('Refusing to replace ' + file);
  }
  for (const [file] of entries) {
    const output = path.join(destination, file);
    if (fs.existsSync(output)) continue;
    fs.mkdirSync(path.dirname(output), {recursive: true});
    fs.copyFileSync(path.join(source, file), output, fs.constants.COPYFILE_EXCL);
  }
  console.log('Verified runtime files:', entries.length);
}
if (require.main === module) {
  if (!process.argv[2]) throw Error('npm run runtime -- <extracted SATLOOT Browser folder>');
  copyRuntime(path.resolve(process.argv[2], 'resources/app'), root);
}
module.exports = {copyRuntime, checksum};
