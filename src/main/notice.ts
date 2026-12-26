import { BrowserWindow, nativeTheme, screen } from 'electron'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Lume's own notices, in place of Windows' toasts: a small window above the taskbar that never takes
 * the focus, holds back while a full-screen game or a presentation runs, and uses the settings window's
 * colours. It stays until it is closed, as a toast stays in the Action Center. Updates are never said here.
 *
 * The page (src/notice) has no bridge: it gets its text in the query and answers by changing its hash.
 */
export interface Notice {
  /** A new notice with the same key replaces the old one. */
  key: string
  title: string
  body: string
  /** The first is the default one. `run` is left out for a button that only closes. */
  buttons: { label: string; run?: () => void }[]
  /** A click on the card itself. */
  open?: () => void
}

const PAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'notice', 'index.html')
const WIDTH = 392
const GAP = 12

type Shown = { spec: Notice; win: BrowserWindow | null; height: number; moved?: boolean }
const notices = new Map<string, Shown>()

/**
 * What Windows says about interrupting, and its notification sound when it is a good moment. Its "busy"
 * (2) and "app running" (7) are also said with nothing full screen, so those count only while the front
 * window covers its screen, is not maximized and is not the shell's. Anything that goes wrong answers yes.
 */
function goodMoment(): Promise<boolean> {
  const script =
    `Add-Type -Namespace L -Name N -MemberDefinition '[DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int s); ` +
    `[DllImport("winmm.dll", CharSet=CharSet.Unicode)] public static extern bool PlaySound(string n, System.IntPtr h, uint f); ` +
    `[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); ` +
    `[DllImport("user32.dll")] public static extern System.IntPtr GetShellWindow(); ` +
    `[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint p); ` +
    `[DllImport("user32.dll")] public static extern bool IsZoomed(System.IntPtr h); ` +
    `[DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr h, int[] r);'; ` +
    `$s = 0; $busy = [L.N]::SHQueryUserNotificationState([ref]$s) -eq 0 -and $s -ne 5; ` +
    `if ($busy -and $s -in 2,7) { Add-Type -AssemblyName System.Windows.Forms; $h = [L.N]::GetForegroundWindow(); ` +
    `$r = New-Object int[] 4; [void][L.N]::GetWindowRect($h, $r); $b = [System.Windows.Forms.Screen]::FromHandle($h).Bounds; ` +
    `$p = [uint32]0; [void][L.N]::GetWindowThreadProcessId($h, [ref]$p); ` +
    `$q = [uint32]0; [void][L.N]::GetWindowThreadProcessId([L.N]::GetShellWindow(), [ref]$q); ` +
    `$busy = $p -ne $q -and -not [L.N]::IsZoomed($h) -and $r[0] -le $b.Left -and $r[1] -le $b.Top -and $r[2] -ge $b.Right -and $r[3] -ge $b.Bottom }; ` +
    // SND_ALIAS | SND_SYSTEM | SND_NODEFAULT, played to the end before the process leaves.
    `if ($busy) { 'busy' } else { 'ok'; [Console]::Out.Flush(); [void][L.N]::PlaySound('Notification.Default', [IntPtr]::Zero, 0x210002) }`
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer)
      resolve(ok)
    }
    const timer = setTimeout(() => done(true), 10_000)
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    )
    child.stdout?.on('data', (text) => done(!String(text).includes('busy')))
    child.on('error', () => done(true))
    child.on('exit', () => done(true))
  })
}

export function notice(spec: Notice) {
  const old = notices.get(spec.key)
  // The same words again (every settings save re-reports a taken hotkey): leave the one that is there.
  if (old && old.spec.title === spec.title && old.spec.body === spec.body) {
    old.spec = spec
    return
  }
  closeNotice(spec.key)
  const entry: Shown = { spec, win: null, height: 0 }
  notices.set(spec.key, entry)
  void show(entry)
}

export function closeNotice(key: string) {
  const entry = notices.get(key)
  if (!entry) return
  notices.delete(key)
  entry.win?.destroy()
  stack()
}

async function show(entry: Shown) {
  const current = () => notices.get(entry.spec.key) === entry
  while (!(await goodMoment())) {
    // Once a minute: each look costs a process, and a game may run for hours.
    await new Promise((r) => setTimeout(r, 60_000))
    if (!current()) return
  }
  if (!current()) return

  const win = new BrowserWindow({
    width: WIDTH,
    height: 200,
    show: false,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    // Out of Alt+Tab and docks, like the launcher.
    type: 'toolbar',
    alwaysOnTop: true,
    title: entry.spec.title,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c22' : '#ffffff',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  })
  entry.win = win
  win.setMenu(null)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // Dragged by its title: it stays where it was put, inside the screen.
  win.on('will-move', () => (entry.moved = true))
  win.on('moved', () => {
    const b = win.getBounds()
    const area = screen.getDisplayMatching(b).workArea
    const x = Math.min(Math.max(b.x, area.x), area.x + area.width - b.width)
    const y = Math.min(Math.max(b.y, area.y), area.y + area.height - b.height)
    if (x !== b.x || y !== b.y) win.setPosition(x, y)
  })
  win.on('closed', () => {
    if (!current()) return
    notices.delete(entry.spec.key)
    stack()
  })
  win.webContents.on('did-navigate-in-page', (_e, url) => {
    const index = Number(new URL(url).hash.slice(1))
    // -1 is the card itself, -2 the cross, Escape or the time running out.
    const run = index === -1 ? entry.spec.open : entry.spec.buttons[index]?.run
    if (index === -1 && !run) return
    closeNotice(entry.spec.key)
    run?.()
  })
  const { title, body, buttons } = entry.spec
  await win.loadFile(PAGE, { query: { n: JSON.stringify({ title, body, buttons: buttons.map((b) => b.label) }) } })
  if (win.isDestroyed()) return
  entry.height = Math.ceil(await win.webContents.executeJavaScript('document.getElementById("card").offsetHeight'))
  if (win.isDestroyed()) return
  stack()
  win.showInactive()
  win.moveTop()
}

/** Bottom right of the primary screen, where Windows puts its own, newest on top. */
function stack() {
  const area = screen.getPrimaryDisplay().workArea
  let bottom = area.y + area.height - GAP
  for (const { win, height, moved } of notices.values()) {
    if (!win || win.isDestroyed() || !height || moved) continue
    bottom -= height
    win.setBounds({ x: area.x + area.width - WIDTH - GAP, y: Math.max(area.y, bottom), width: WIDTH, height })
    bottom -= GAP
  }
}
