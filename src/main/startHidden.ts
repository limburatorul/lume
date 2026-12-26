import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/*
 * An update leaves the app the way it was. The installer's restart carries no argument of ours, so a marker
 * says it: written right before quitting for the installer when no window is open (minimized counts as open).
 * It holds the version being installed, so a setup that failed hides nothing later. Gone at every start.
 */
const marker = (dir: string): string => join(dir, 'start-hidden')

interface OpenWindow {
  isDestroyed(): boolean
  isVisible(): boolean
  isMinimized(): boolean
}

export function noteHidden(dir: string, version: string, ...windows: (OpenWindow | null | undefined)[]): void {
  if (windows.some((w) => w && !w.isDestroyed() && (w.isVisible() || w.isMinimized()))) return
  try {
    writeFileSync(marker(dir), version)
  } catch (error) {
    console.error('[update] could not note that no window was open:', error)
  }
}

/** True for `--hidden`, and for the first start of the version noted by noteHidden. */
export function startsHidden(dir: string, version: string, argv: string[]): boolean {
  let noted = ''
  try {
    noted = readFileSync(marker(dir), 'utf8')
    rmSync(marker(dir))
  } catch {
    // no marker
  }
  return argv.includes('--hidden') || noted === version
}
