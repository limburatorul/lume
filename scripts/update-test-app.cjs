/**
 * The app under test for update-test.mjs: the built Lume, on a throwaway profile, with its feed on
 * 127.0.0.1. The installer is never started: the elevation call is recorded and answered here.
 */
const { app, BrowserWindow, Tray, globalShortcut, nativeImage, nativeTheme } = require('electron')
const cp = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { syncBuiltinESMExports } = require('node:module')
const { pathToFileURL } = require('node:url')

const { LUME_TEST: root, LUME_REPO: repo, PHASE, SHOTS, FEED } = process.env
const log = (...a) => fs.appendFileSync(path.join(root, 'log.txt'), a.join(' ') + '\n')

app.setPath('appData', path.join(root, 'appdata'))
app.setPath('userData', path.join(root, 'appdata', 'ProtagonistLabs', 'Lume'))
Object.defineProperty(app, 'isPackaged', { get: () => true })
Object.defineProperty(process, 'resourcesPath', { value: path.join(root, 'res') })
app.setLoginItemSettings = () => {}
if (!app.getPath('userData').startsWith(root)) app.exit(2)

// Nothing on the screen of whoever is at this PC: windows are never shown, only remembered as shown.
const proto = BrowserWindow.prototype
const onScreen = proto.isVisible
const shown = new WeakSet()
proto.show = proto.showInactive = function () { shown.add(this) }
proto.hide = function () { shown.delete(this) }
proto.isVisible = function () { return shown.has(this) }
proto.focus = proto.moveTop = proto.restore = () => {}
// And no picture in the tray either.
const fromPath = nativeImage.createFromPath
nativeImage.createFromPath = (p) => (p.endsWith('tray.png') ? nativeImage.createEmpty() : fromPath.call(nativeImage, p))

let menu = null
const setMenu = Tray.prototype.setContextMenu
Tray.prototype.setContextMenu = function (m) { menu = m; setMenu.call(this, m) }

const execFile = cp.execFile
cp.execFile = function (file, args, options, done) {
  if (!Array.isArray(args) || !args.join(' ').includes('RunAs')) return execFile.apply(this, arguments)
  log('RUN', path.basename(options.env.LUME_SETUP))
  setImmediate(done, PHASE === 'uac-no' ? new Error('refused') : null)
}
// The "is it a good moment" question, answered without PowerShell and without its sound.
const spawn = cp.spawn
cp.spawn = function (file, args) {
  if (!Array.isArray(args) || !args.includes('-EncodedCommand')) return spawn.apply(this, arguments)
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() })
  setTimeout(() => child.stdout.emit('data', 'ok'), 50)
  return child
}
syncBuiltinESMExports()
app.on('will-quit', () => log('QUIT'))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const windows = (part) => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes(part))
const noticeTitles = () => Promise.all(windows('/notice/').map((w) => w.webContents.executeJavaScript('document.getElementById("title").textContent')))
const click = (win, label) =>
  win.webContents.executeJavaScript(`[...document.querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(label)}).click()`)
const item = (start) => menu.items.find((i) => i.label.startsWith(start))
const labels = () => menu.items.map((i) => i.label).filter((l) => /update|Install/i.test(l)).join('|')
const feed = (mode) => fetch(FEED + 'mode?' + mode)
const state = async (name) => log('STATE', name, JSON.stringify({ notices: await noticeTitles(), tray: labels() }))
async function shot(win, name) {
  if (!SHOTS) return
  await sleep(500)
  const picture = await win.webContents.capturePage(undefined, { stayHidden: true })
  fs.writeFileSync(path.join(SHOTS, name + '.png'), picture.toPNG())
}
async function shoot(win, name) {
  await win.webContents.insertCSS('*, *::before, *::after { transition: none !important }')
  for (const theme of ['dark', 'light']) {
    nativeTheme.themeSource = theme
    await shot(win, name + '-' + theme)
  }
  nativeTheme.themeSource = 'system'
}
const run_ = (win, js) => win.webContents.executeJavaScript(js)
const bar = () => run_(windows('/settings/')[0], `(() => { const b = document.getElementById('update-bar'); return b.hidden ? '' : b.innerText.replace(/\\n+/g, ' / ') })()`)
const line = () => run_(windows('/renderer/')[0], `(() => { const b = document.getElementById('update'); return b.hidden ? '' : [...b.children].map(c => c.textContent).filter(Boolean).join(' / ') })()`)
async function openSettings() {
  item('Settings').click()
  await sleep(2000)
  return windows('/settings/')[0]
}
async function settingsCheck() {
  const win = windows('/settings/')[0]
  await run_(win, 'window.lumeSettings.checkForUpdates()')
  await sleep(5000)
  return win
}

async function run() {
  await app.whenReady()
  if (PHASE === 'hotkey') globalShortcut.register('Control+Alt+Shift+F11', () => {})
  await import(pathToFileURL(path.join(repo, 'dist', 'main', 'index.js')).href)
  if (PHASE === 'hotkey') {
    await sleep(5000)
    await state('hotkey')
    const win = windows('/notice/')[0]
    await shoot(win, 'notice-hotkey')
    win.emit('will-move')
    win.setPosition(-5000, -5000)
    win.emit('moved')
    const b = win.getBounds()
    log('CLAMPED', String(b.x >= 0 && b.y >= 0))
    return
  }
  // The first automatic check comes 25 s after start.
  await sleep(31000)

  if (PHASE === 'first') {
    await state('after-failed-download')
    const win = await openSettings()
    win.setSize(880, 720)
    await feed('badsum')
    await settingsCheck()
    await state('after-wrong-checksum')
    log('BAR-bad', await bar())
    await feed('good')
    await settingsCheck()
    await state('downloaded')
    log('BAR-ready', await bar())
    await shoot(win, 'settings-update-bar')
    item('Show Lume').click()
    await sleep(2500)
    const launcher = windows('/renderer/')[0]
    log('LINE-ready', await line())
    await shoot(launcher, 'launcher-update-line')
    await settingsCheck()
    await state('second-check')
    await click(win, 'Later')
    await sleep(1000)
    log('BAR-later', await bar())
    log('LINE-later', await line())
    await shoot(win, 'settings-update-folded')
    await shoot(launcher, 'launcher-update-folded')
    await feed('down')
    await settingsCheck()
    await state('later-then-offline')
    log('BAR-offline', await bar())
  }
  if (PHASE === 'tamper') {
    await state('restart')
    const pending = path.join(root, 'local', 'lume-update-test-updater', 'pending')
    const exe = path.join(pending, fs.readdirSync(pending).find((f) => f.endsWith('.exe')))
    fs.appendFileSync(exe, 'x')
    item('Install version').click()
    await sleep(200)
    log('AFTER-TAMPER-changed-file-left', String(fs.existsSync(exe) && fs.readFileSync(exe).at(-1) === 120))
    await sleep(5000)
    await state('after-tamper')
    await openSettings()
    log('BAR-tamper', await bar())
  }
  if (PHASE === 'uac-no') {
    await state('second-start')
    item('Install version').click()
    await sleep(1500)
    await state('after-no')
    const win = await openSettings()
    win.setSize(720, 520)
    await sleep(500)
    log('BAR-no', await bar())
    log('BAR-inside', String(await run_(win, `document.getElementById('update-bar').getBoundingClientRect().bottom <= innerHeight`)))
    await shoot(win, 'settings-update-not-installed-smallest')
  }
  if (PHASE === 'uac-yes') {
    const win = await openSettings()
    await click(win, 'Install and restart')
    await sleep(3000)
    log('STILL-RUNNING')
  }
  if (PHASE === 'manual') {
    item('Install version') || log('MISSING tray entry')
    item('What').click()
    await sleep(2500)
    await shot(windows('/whatsnew/')[0], 'whats-new')
  }
  if (PHASE === 'tray-check') {
    item('Check for updates').click()
    await sleep(6000)
    await state('tray-check')
    const win = windows('/settings/')[0]
    log('BAR-check', await bar())
    log('PAGE', await run_(win, `document.querySelector('.section-title').textContent`))
    await shoot(win, 'settings-download-failed')
  }
}

run().then(
  () => {
    log('ON-SCREEN', String(BrowserWindow.getAllWindows().filter((w) => onScreen.call(w)).length))
    app.quit()
  },
  (e) => { log('ERROR', e.stack); app.exit(1) },
)
