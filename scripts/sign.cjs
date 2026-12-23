// electron-builder calls this for every .exe it makes, the installer and the uninstaller included. Signs with the studio's
// certificate; a checkout without the tools folder beside it (GitHub's runner) builds unsigned.
const { execFileSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const { resolve } = require('node:path')

const script = resolve(__dirname, '../../tools/sign.ps1')
exports.default = ({ path }) => {
  if (existsSync(script)) execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, path], { stdio: 'inherit' })
}
