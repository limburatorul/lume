import { app, clipboard, shell } from 'electron'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { Action } from '../shared/types.js'
import { openInFileLabs } from './ecosystem.js'
import { appIndex } from './indexer/apps.js'
import { settings } from './settings.js'
import { themes } from './themes.js'

export interface ExecuteContext {
  hideWindow: () => void
  toggleDevTools: () => void
  openSettings: () => void
}

/**
 * Escapes a string for embedding in a single-quoted PowerShell literal.
 * PowerShell also ends such a literal at the typographic single quotes, so an
 * argument from a sister's items file carrying one could otherwise break out.
 */
function psQuote(value: string) {
  return "'" + value.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&') + "'"
}

/**
 * The Store copy runs inside its package's container, and so would everything it starts: a game or a browser
 * launched from Lume would write its AppData into Lume's private copy and lose it when Lume is uninstalled.
 * breakaway.exe (build/appx/breakaway.cs, beside Lume.exe in the package) starts them outside, as the website build does.
 */
const breakaway = process.windowsStore ? path.join(path.dirname(process.execPath), 'breakaway.exe') : ''

/**
 * Where a path under the Store copy's AppData really is. Its writes there are virtualized into the package's
 * LocalCache, so a program outside the container (Explorer, an editor) only finds them at that path.
 */
function realPath(p: string): string {
  const roaming = app.getPath('appData')
  if (!breakaway || !p.toLowerCase().startsWith(roaming.toLowerCase() + path.sep)) return p
  const [name, , , , publisher] = path.basename(path.dirname(process.execPath)).split('_') // Name_Version_Arch__PublisherId
  return path.join(process.env.LOCALAPPDATA ?? '', 'Packages', name + '_' + publisher, 'LocalCache', 'Roaming', p.slice(roaming.length + 1))
}

/** Opens a file, folder or link with its default handler; in the Store copy, outside the container. */
export async function open(target: string, url = false): Promise<void> {
  if (breakaway) return run('explorer.exe', [url ? target : realPath(target)], { hidden: false })
  if (url) return shell.openExternal(target)
  const err = await shell.openPath(target)
  if (err) console.error('[exec] openPath failed:', err)
}

/**
 * Spawns a helper and forgets about it (through breakaway.exe in the Store copy).
 *
 * `elevates` is the one case that must not be detached: ShellExecute's "runas"
 * does nothing at all - no prompt, no error, exit code 0 - when the process
 * asking for it was created with DETACHED_PROCESS. The wrapper exits straight
 * away regardless, and the elevated process is created by the system rather
 * than as its child, so nothing stays tied to Lume.
 */
function run(command: string, args: string[], opts: { hidden?: boolean; elevates?: boolean } = {}) {
  const child = spawn(breakaway || command, breakaway ? [command, ...args] : args, {
    detached: !opts.elevates,
    stdio: 'ignore',
    windowsHide: opts.hidden ?? true,
  })
  child.unref()
  child.on('error', (err) => console.error('[exec] spawn failed:', err))
}

/**
 * Start-Process joins -ArgumentList with plain spaces, so an argument with a
 * space in it (a film's path from Reel) has to carry its own command-line quoting.
 */
function cmdArg(value: string) {
  if (value && !/[\s"]/.test(value)) return value
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"'
}

/** Launches through PowerShell's Start-Process, which handles UAC and args. */
function startProcess(target: string, args: string[] | undefined, cwd: string | undefined, admin: boolean) {
  const parts = ['Start-Process', '-FilePath', psQuote(target)]
  if (args?.length) parts.push('-ArgumentList', args.map((a) => psQuote(cmdArg(a))).join(','))
  if (cwd) parts.push('-WorkingDirectory', psQuote(cwd))
  if (admin) parts.push('-Verb', 'RunAs')
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', parts.join(' ')], { hidden: true, elevates: admin })
}

/** The folder a result opens - the path itself or a plain shortcut's target - or '' when it opens anything else. */
function folderBehind(p: string): string {
  let target = p
  if (p.toLowerCase().endsWith('.lnk')) {
    try {
      const link = shell.readShortcutLink(p)
      if (link.args) return ''
      target = link.target
    } catch {
      return '' // a shortcut to a shell object (Control Panel, This PC) has no file target
    }
  }
  try {
    return fs.statSync(target).isDirectory() ? target : ''
  } catch {
    return ''
  }
}

/**
 * Folders open in File Labs when it is installed, through the same Open as
 * always - no second button. Not hidden: windowsHide would reach its window.
 */
function openedInFileLabs(target: string): boolean {
  const labs = target ? openInFileLabs(target) : null
  if (labs) run(labs.exe, labs.args, { hidden: false })
  return labs !== null
}

export async function execute(action: Action, ctx: ExecuteContext): Promise<void> {
  const cfg = settings.get()

  switch (action.kind) {
    case 'launch': {
      startProcess(action.target, action.args, action.cwd, action.admin ?? false)
      ctx.hideWindow()
      return
    }

    case 'openPath': {
      if (openedInFileLabs(folderBehind(action.path))) {
        // a folder, or a shortcut to one: File Labs has it
      } else if (action.path.toLowerCase().endsWith('.lnk')) {
        // Let the shell resolve the shortcut so its own args and working
        // directory are honoured, exactly as a double-click in Explorer would.
        run('cmd.exe', ['/c', 'start', '', action.path], { hidden: true })
      } else {
        await open(action.path)
      }
      ctx.hideWindow()
      return
    }

    case 'launchUwp': {
      run('explorer.exe', ['shell:AppsFolder\\' + action.appId], { hidden: true })
      ctx.hideWindow()
      return
    }

    case 'revealPath': {
      const file = path.normalize(action.path)
      if (!openedInFileLabs(file)) shell.showItemInFolder(file)
      ctx.hideWindow()
      return
    }

    case 'openUrl': {
      await open(action.url, true)
      ctx.hideWindow()
      return
    }

    case 'copy': {
      clipboard.writeText(action.text)
      ctx.hideWindow()
      return
    }

    case 'shellExec': {
      const isPwsh = cfg.shell === 'powershell'
      if (action.admin) {
        const inner = isPwsh
          ? ['-NoExit', '-Command', action.command]
          : ['/k', action.command]
        const exe = isPwsh ? 'powershell.exe' : 'cmd.exe'
        const argList = inner.map(psQuote).join(',')
        run(
          'powershell.exe',
          [
            '-NoProfile',
            '-Command',
            'Start-Process -FilePath ' + psQuote(exe) + ' -ArgumentList ' + argList + ' -Verb RunAs',
          ],
          { hidden: true, elevates: true },
        )
      } else if (action.hidden) {
        if (isPwsh) {
          run('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', action.command], {
            hidden: true,
          })
        } else {
          run('cmd.exe', ['/c', action.command], { hidden: true })
        }
      } else {
        // Visible console that stays open so output is readable.
        if (isPwsh) {
          run('cmd.exe', ['/c', 'start', '', 'powershell.exe', '-NoExit', '-Command', action.command], {
            hidden: true,
          })
        } else {
          run('cmd.exe', ['/c', 'start', '', 'cmd.exe', '/k', action.command], { hidden: true })
        }
      }
      ctx.hideWindow()
      return
    }

    case 'internal': {
      switch (action.name) {
        case 'noop':
          return
        case 'reindex':
          ctx.hideWindow()
          await appIndex.rebuild()
          return
        case 'openConfig':
          ctx.hideWindow()
          await open(settings.filePath)
          return
        case 'openThemes':
          ctx.hideWindow()
          await open(themes.dir)
          return
        case 'openSettings':
          ctx.hideWindow()
          ctx.openSettings()
          return
        case 'toggleDevTools':
          ctx.toggleDevTools()
          return
        case 'restart':
          app.relaunch()
          app.exit(0)
          return
        case 'quit':
          app.quit()
          return
      }
      return
    }
  }
}
