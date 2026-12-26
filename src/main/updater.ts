import { app, shell } from 'electron'
import electronUpdater from 'electron-updater'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import type { UpdateStatus } from '../shared/types.js'
import pkg from '../../package.json' with { type: 'json' }
import { settings } from './settings.js'
import { settingsWindow } from './settingsWindow.js'
import { noteHidden } from './startHidden.js'
import { launcherWindow } from './window.js'

const { autoUpdater } = electronUpdater

/** Wait before the first check so it never competes with the initial index. */
const FIRST_CHECK_DELAY = 25_000
const RECHECK_INTERVAL = 60 * 60 * 1000

/** The Microsoft Store build is updated by the Store; it must not fetch or offer builds of its own. */
const STORE = !!process.windowsStore
const STORE_STATUS: UpdateStatus = { state: 'unsupported', reason: 'The Microsoft Store keeps this copy of Lume up to date.' }

/** "https://github.com/owner/repo.git" -> "owner/repo" */
const REPO = (pkg.repository?.url ?? '').replace(/^.*github\.com\//, '').replace(/\.git$/, '')
const RELEASES_PAGE = REPO ? `https://github.com/${REPO}/releases/latest` : ''

/** Compares "0.1.10" against "0.1.9" numerically rather than lexically. */
function isNewer(candidate: string, current: string): boolean {
  const parse = (v: string) => v.replace(/^v/, '').split(/[.-]/).map((p) => Number(p) || 0)
  const a = parse(candidate)
  const b = parse(current)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0)
    if (d !== 0) return d > 0
  }
  return false
}

const NOT_DOWNLOADED = 'The update could not be downloaded. Try again later.'

/** The first line of the release notes (GitHub hands them over as HTML), for the update notice. */
function firstLine(notes: unknown): string {
  const text = (typeof notes === 'string' ? notes : '')
    .replace(/<h\d[^>]*>[\s\S]*?<\/h\d>/gi, '')
    .replace(/<\/(p|li|div)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
  const line = text.split('\n').map((l) => l.replace(/^[-*#\s]+/, '').replace(/\*\*/g, '').trim()).find(Boolean) ?? ''
  return line.length > 160 ? line.slice(0, 157).trimEnd() + '...' : line
}

/**
 * Checking for a new version and installing it are separate capabilities.
 *
 * An installed build can do both: electron-updater reads the `latest.yml`
 * that electron-builder publishes next to each release, downloads the new
 * installer and verifies its SHA512 before handing over.
 *
 * The portable build has no installer to hand over to, and a development run
 * has no packaged app to replace — but both can still ask GitHub whether a
 * newer release exists and say so. That check is a plain API call, so it does
 * not depend on how the app was packaged.
 */
class Updater extends EventEmitter {
  private status: UpdateStatus = { state: 'idle' }
  private timer: NodeJS.Timeout | null = null
  private wired = false
  /** The downloaded, verified setup. It stays offered until it is installed or a newer one replaces it. */
  private ready: { version: string; file: string; sha512: string; note: string } | null = null
  private laterVersion = ''
  private problem = ''

  get current(): UpdateStatus {
    return this.status
  }

  /** Whether this build can replace itself, as opposed to only reporting. */
  private canInstall(): boolean {
    // electron-builder sets PORTABLE_EXECUTABLE_DIR for portable targets.
    return app.isPackaged && !process.env.PORTABLE_EXECUTABLE_DIR
  }

  private manualReason(): string {
    if (!app.isPackaged) return 'running from source'
    return 'the portable build has no installer to update'
  }

  init() {
    if (STORE) return this.set(STORE_STATUS)
    if (this.canInstall()) {
      autoUpdater.autoDownload = true
      // The installer is per-machine and asks for administrator rights: never at a quit or a logoff
      // nobody is watching, only from Restart and install.
      autoUpdater.autoInstallOnAppQuit = false
      // The app is not code-signed, so there is no publisher signature to
      // check. Integrity still rests on the SHA512 recorded in latest.yml,
      // which electron-updater verifies before staging the installer.
      autoUpdater.logger = null
      this.wire()
    }
    if (settings.get().checkForUpdates) this.schedule()
  }

  private wire() {
    if (this.wired) return
    this.wired = true

    autoUpdater.on('checking-for-update', () => this.set({ state: 'checking' }))
    autoUpdater.on('update-available', (info) => this.set({ state: 'available', version: info.version }))
    autoUpdater.on('update-not-available', () => this.set({ state: 'current', checkedAt: Date.now() }))
    autoUpdater.on('download-progress', (p) =>
      this.set({ state: 'downloading', percent: Math.round(p.percent) }),
    )
    autoUpdater.on('update-downloaded', (info) => {
      const name = path.basename(info.downloadedFile)
      const listed = info.files?.find((f) => path.basename(f.url) === name)
      this.ready = {
        version: info.version,
        file: info.downloadedFile,
        sha512: listed?.sha512 ?? info.sha512,
        note: firstLine(info.releaseNotes),
      }
      if (this.problem === NOT_DOWNLOADED) this.problem = ''
      this.set(this.readyStatus()!)
    })
    autoUpdater.on('error', (err) => this.set({ state: 'error', message: err?.message ?? String(err) }))
  }

  private schedule() {
    if (this.timer) return
    setTimeout(() => void this.check(), FIRST_CHECK_DELAY)
    this.timer = setInterval(() => {
      if (settings.get().checkForUpdates) void this.check()
    }, RECHECK_INTERVAL)
  }

  /** Asks GitHub directly. Used where electron-updater cannot take over. */
  private async checkManually(): Promise<UpdateStatus> {
    if (!REPO) {
      return { state: 'error', message: 'No repository is configured in package.json.' }
    }
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Lume' },
      })
      if (!res.ok) return { state: 'error', message: `GitHub replied ${res.status}` }
      const body = (await res.json()) as { tag_name?: string; html_url?: string }
      const latest = (body.tag_name ?? '').replace(/^v/, '')
      if (!latest) return { state: 'error', message: 'The latest release has no version tag.' }
      if (!isNewer(latest, app.getVersion())) return { state: 'current', checkedAt: Date.now() }
      return {
        state: 'available',
        version: latest,
        // Presence of a URL is what tells the UI to offer a download link
        // rather than an install button.
        downloadUrl: body.html_url ?? RELEASES_PAGE,
        reason: this.manualReason(),
      }
    } catch (err) {
      return { state: 'error', message: err instanceof Error ? err.message : String(err) }
    }
  }

  /** Runs a check now, regardless of the automatic schedule. */
  async check(byHand = false): Promise<UpdateStatus> {
    if (STORE) return this.status
    if (!this.canInstall()) {
      this.set({ state: 'checking' })
      this.set(await this.checkManually())
      return this.status
    }
    this.wire()
    try {
      const result = await autoUpdater.checkForUpdates()
      // A failed background download reaches the 'error' event; this promise repeats it.
      // Only a check someone asked for says that the download failed.
      result?.downloadPromise?.catch(() => {
        if (byHand) this.fail(NOT_DOWNLOADED, this.current)
      })
    } catch (err) {
      this.set({ state: 'error', message: err instanceof Error ? err.message : String(err) })
    }
    return this.status
  }

  /**
   * Runs the downloaded installer and quits. Only valid in the 'ready' state.
   * The installer is per-machine, so it goes through ShellExecute and Windows
   * asks for administrator rights (a plain spawn fails with error 740); it
   * installs silently and starts Lume again. A refused prompt leaves Lume
   * running and says so.
   */
  install(): boolean {
    const ready = this.ready
    if (this.status.state !== 'ready' || !ready) return false
    const version = ready.version
    // Checked again right before it runs: it may have waited for days where other programs can write.
    if (!this.intact(ready)) {
      fs.rmSync(ready.file, { force: true })
      this.ready = null
      this.fail('The downloaded file had changed, so Lume did not run it.', { state: 'idle' })
      void this.check()
      return false
    }
    this.problem = ''
    this.set(this.readyStatus()!)
    execFile(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "try { Start-Process -FilePath $env:LUME_SETUP -ArgumentList '--updated','/S','--force-run' -Verb RunAs; exit 0 } catch { exit 1 }",
      ],
      { env: { ...process.env, LUME_SETUP: ready.file }, windowsHide: true },
      (err) => {
        if (!err) {
          noteHidden(app.getPath('userData'), version, launcherWindow.win, settingsWindow())
          return app.quit()
        }
        this.fail(`Windows did not get permission to install Lume ${version}. Lume keeps running.`, this.readyStatus()!)
      },
    )
    return true
  }

  private intact(ready: { file: string; sha512: string }): boolean {
    try {
      return createHash('sha512').update(fs.readFileSync(ready.file)).digest('base64') === ready.sha512
    } catch {
      return false
    }
  }

  /** "Later": the waiting version stays on offer, folded, until a newer one arrives. */
  later() {
    if (!this.ready) return
    this.laterVersion = this.ready.version
    this.problem = ''
    this.set(this.readyStatus()!)
  }

  private fail(problem: string, status: UpdateStatus) {
    this.problem = problem
    this.set(status)
  }

  private readyStatus(): UpdateStatus | null {
    const r = this.ready
    return r && { state: 'ready', version: r.version, note: r.note, later: this.laterVersion === r.version }
  }

  /** Opens the release page, for builds that must be updated by hand. */
  async openDownloadPage(): Promise<void> {
    const url =
      this.status.state === 'available' && this.status.downloadUrl
        ? this.status.downloadUrl
        : RELEASES_PAGE
    if (url) await shell.openExternal(url)
  }

  /** Called when the setting is toggled, so turning it on starts checking. */
  applySettings() {
    if (STORE) return
    if (settings.get().checkForUpdates) this.schedule()
  }

  private set(status: UpdateStatus) {
    const ready = this.ready
    if (ready && status.state !== 'ready') {
      // A later check (or its failure) must not take the waiting version off the tray and Settings.
      const newer = 'version' in status && status.version !== ready.version
      if (newer || status.state === 'current') this.ready = null
      else status = this.readyStatus()!
    }
    if (status.state === 'current') this.problem = ''
    status = { ...status, problem: this.problem || undefined }
    this.status = status
    this.emit('status', status)
  }
}

export const updater = new Updater()
