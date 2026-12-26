/**
 * The update flow end to end, with the real electron-updater: `npm run build`, then
 * `node scripts/update-test.mjs [folder for pictures]`. Runs a throwaway copy of the built app
 * against a feed on 127.0.0.1; nothing is installed and no real data folder is touched.
 */
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const repo = process.cwd()
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lume-update-'))
const shots = process.argv[2] ? path.resolve(process.argv[2]) : ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const setup = randomBytes(1024 * 1024)
const sha = (b) => createHash('sha512').update(b).digest('base64')
let mode = 'fail'
let downloads = 0
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  if (url.pathname === '/mode') {
    mode = url.search.slice(1)
    return res.end()
  }
  if (mode === 'down') return res.writeHead(503).end()
  if (url.pathname === '/latest.yml') {
    return res.end(
      `version: 9.9.9\nfiles:\n  - url: Lume-9.9.9-x64.exe\n    sha512: ${sha(setup)}\n    size: ${setup.length}\n` +
        `path: Lume-9.9.9-x64.exe\nsha512: ${sha(setup)}\nreleaseNotes: Lume opens faster.\nreleaseDate: '2026-12-26T00:00:00.000Z'\n`,
    )
  }
  if (url.pathname === '/Lume-9.9.9-x64.exe') {
    downloads++
    if (mode === 'fail') return res.writeHead(500).end()
    return res.writeHead(200, { 'content-length': setup.length }).end(mode === 'badsum' ? Buffer.alloc(setup.length) : setup)
  }
  res.writeHead(404).end()
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const FEED = `http://127.0.0.1:${server.address().port}/`

const dir = (...p) => {
  const d = path.join(root, ...p)
  fs.mkdirSync(d, { recursive: true })
  return d
}
fs.writeFileSync(path.join(dir('res'), 'app-update.yml'), `provider: generic\nurl: ${FEED}\nupdaterCacheDirName: lume-update-test-updater\n`)
const data = dir('appdata', 'ProtagonistLabs', 'Lume')
const config = (hotkey) =>
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ hotkey, launchOnStartup: false, hideOnStartup: true, hideOnBlur: false, backdrop: 'none' }))
const { version } = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'))
fs.writeFileSync(path.join(data, 'last-seen-version'), version)
fs.writeFileSync(path.join(dir('app'), 'package.json'), JSON.stringify({ name: 'lume-update-test', version, main: 'main.cjs' }))
fs.copyFileSync(path.join(repo, 'scripts', 'update-test-app.cjs'), path.join(root, 'app', 'main.cjs'))

const logFile = path.join(root, 'log.txt')
async function phase(name) {
  config(name === 'hotkey' ? 'Control+Alt+Shift+F11' : 'Control+Alt+Shift+F10')
  fs.writeFileSync(logFile, '')
  const before = downloads
  const child = spawn(path.join(repo, 'node_modules', 'electron', 'dist', 'electron.exe'), [path.join(root, 'app')], {
    stdio: 'ignore',
    env: {
      ...process.env,
      APPDATA: path.join(root, 'appdata'),
      LOCALAPPDATA: path.join(root, 'local'),
      LUME_TEST: root,
      LUME_REPO: repo,
      PHASE: name,
      SHOTS: shots,
      FEED,
    },
  })
  const timer = setTimeout(() => child.kill(), 120_000)
  await new Promise((r) => child.on('exit', r))
  clearTimeout(timer)
  const lines = fs.readFileSync(logFile, 'utf8').trim().split('\n')
  console.log('--- ' + name, 'downloads: ' + (downloads - before))
  console.log(lines.join('\n'))
  const states = Object.fromEntries(
    lines.filter((l) => l.startsWith('STATE ')).map((l) => [l.split(' ')[1], JSON.parse(l.slice(l.indexOf('{')))]),
  )
  check(name + ': nothing on screen', !lines.some((l) => l.startsWith('ON-SCREEN') && l !== 'ON-SCREEN 0') && !lines.some((l) => l.startsWith('ERROR')))
  return { lines, states, downloads: downloads - before }
}

let failures = 0
const check = (label, ok) => {
  console.log((ok ? 'ok    ' : 'FAIL  ') + label)
  if (!ok) failures++
}
const ready = 'Lume 9.9.9 is ready'
const entry = 'Install version 9.9.9'

const said = (r, key) => r.lines.find((l) => l.startsWith(key + ' '))?.slice(key.length + 1) ?? ''
const none = (s) => s?.notices.length === 0
const ran = (r) => r.lines.some((l) => l.startsWith('RUN'))

let r = await phase('hotkey')
check('hotkey taken: our own notice', r.states.hotkey?.notices.includes('Lume: hotkey unavailable'))
check('a dragged notice is kept inside the screen', said(r, 'CLAMPED') === 'true')
fs.rmSync(path.join(root, 'local'), { recursive: true, force: true })

mode = 'fail'
r = await phase('first')
let s = r.states
check('failed download: silent', none(s['after-failed-download']))
check('wrong checksum, checked by hand: the bar says so, nothing offered', none(s['after-wrong-checksum']) && said(r, 'BAR-bad').includes('could not be downloaded') && !s['after-wrong-checksum'].tray.includes(entry))
check('retried, downloaded: the bar shows, no floating notice', none(s.downloaded) && said(r, 'BAR-ready').includes('Version 9.9.9 is ready') && said(r, 'BAR-ready').includes('Install and restart'))
check('...and the line under the results', said(r, 'LINE-ready').includes('Version 9.9.9 is ready'))
check('second check: no second download', r.downloads === 3 && s['second-check']?.tray === entry)
check('Later: one small entry in both', said(r, 'BAR-later') === entry && said(r, 'LINE-later') === entry)
check('offline afterwards: still offered', said(r, 'BAR-offline') === entry && s['later-then-offline']?.tray === entry)
check('nothing run by itself', !ran(r))

mode = 'good'
r = await phase('tamper')
s = r.states
check('restart, hidden: the file is reused, nothing floats, the tray offers it', r.downloads === 1 && none(s.restart) && s.restart.tray === entry)
check('file changed after the download: not run', !ran(r) && said(r, 'AFTER-TAMPER-changed-file-left') === 'false')
check('...downloaded again, nothing floats, the bar says why', none(s['after-tamper']) && s['after-tamper'].tray === entry && said(r, 'BAR-tamper').includes('had changed'))

r = await phase('uac-no')
s = r.states
check('next start: the file is reused, nothing floats', r.downloads === 0 && none(s['second-start']) && s['second-start'].tray === entry)
check('No to UAC: nothing floats, still offered', ran(r) && none(s['after-no']) && s['after-no'].tray === entry)
check('...and the bar says it', said(r, 'BAR-no').includes('Update not installed') && said(r, 'BAR-no').includes('Install and restart'))
check('the bar is in view in the smallest window', said(r, 'BAR-inside') === 'true')

r = await phase('uac-yes')
check('Install and restart: the verified setup is run and Lume quits', r.lines.includes('RUN Lume-9.9.9-x64.exe') && r.lines.includes('QUIT') && !r.lines.includes('STILL-RUNNING'))

r = await phase('manual')
check('the tray keeps the entry', !r.lines.includes('MISSING tray entry'))
// Nothing downloaded yet and a feed that hands out no file: the tray offers a check, and it fails.
fs.rmSync(path.join(root, 'local'), { recursive: true, force: true })
mode = 'fail'
r = await phase('tray-check')
check('check from the tray: Settings opens on it, nothing floats, a failed download is said in the bar', none(r.states['tray-check']) && said(r, 'PAGE').startsWith('Startup') && said(r, 'BAR-check').includes('could not be downloaded'))

server.close()
try {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
} catch (err) {
  console.log('left behind: ' + root + ' (' + err.code + ')')
}
console.log('\nfailures: ' + failures)
process.exit(failures ? 1 : 0)
