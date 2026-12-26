/** Everything that crosses the main <-> renderer boundary lives here. */

export type Action =
  | { kind: 'launch'; target: string; args?: string[]; cwd?: string; admin?: boolean }
  | { kind: 'launchUwp'; appId: string }
  | { kind: 'openPath'; path: string }
  | { kind: 'revealPath'; path: string }
  | { kind: 'openUrl'; url: string }
  | { kind: 'shellExec'; command: string; hidden?: boolean; admin?: boolean }
  | { kind: 'copy'; text: string }
  | {
      kind: 'internal'
      name:
        | 'reindex'
        | 'quit'
        | 'restart'
        | 'openConfig'
        | 'openThemes'
        | 'openSettings'
        | 'toggleDevTools'
        | 'noop'
    }

export interface AltAction {
  label: string
  action: Action
  /** Rendered as a hint in the context menu, e.g. "Ctrl+Enter". */
  hint?: string
}

export interface ResultItem {
  id: string
  title: string
  subtitle?: string
  /** Shown in place of the subtitle while the row is selected: the path or
   *  address behind it, which only matters once this is the chosen row. */
  detail?: string
  /** Key the renderer passes back to `getIcon` for lazy icon loading. */
  iconKey?: string
  /** Inline fallback icon: a single glyph or emoji drawn when no bitmap exists. */
  glyph?: string
  score: number
  provider: string
  action: Action
  altActions?: AltAction[]
  /** Highlighted character offsets in `title`, produced by the fuzzy matcher. */
  matches?: number[]
}

export interface QueryResponse {
  token: number
  query: string
  items: ResultItem[]
}

export interface SearchEngine {
  keyword: string
  name: string
  /** `{q}` is replaced with the URL-encoded query. */
  url: string
  glyph?: string
}

/** A named shell command, fuzzy-searchable like a system command. */
export interface CustomCommand {
  keyword: string
  name: string
  command: string
}

/**
 * Per-setting overrides of theme values. `null` means "leave whatever the
 * theme chose"; a number or string wins over the theme's own declaration.
 */
export interface UiOverrides {
  /** 0..1 alpha of the launcher surface. 1 is fully opaque. */
  surfaceOpacity: number | null
  cornerRadius: number | null
  rowHeight: number | null
  iconSize: number | null
  queryFontSize: number | null
  resultFontSize: number | null
  resultSubFontSize: number | null
  fontFamily: string | null
  /** Replace the theme's --accent with the Windows system accent colour. */
  useWindowsAccent: boolean
  /** A chosen `#rrggbb` accent; null keeps the theme's. Ignored while useWindowsAccent is on. */
  accentColor: string | null
}

export type Backdrop = 'acrylic' | 'mica' | 'tabbed' | 'liquid' | 'none'

/**
 * How the launcher window is actually painted, which is not always what
 * `backdrop` asks for.
 * - `native` — DWM is drawing acrylic, mica or tabbed.
 * - `fallback` — a material was requested, but this Windows will not draw one.
 * - `clear` — no material; the theme's own alpha shows a sharp desktop.
 * - `liquid` — a clear window, whose page draws the glass from a live picture of the screen.
 */
export type MaterialMode = 'native' | 'fallback' | 'clear' | 'liquid'

export interface ScreenPoint {
  x: number
  y: number
}

/** The display the launcher is shown on, in the same units as the window's position. */
export interface ScreenArea extends ScreenPoint {
  width: number
  height: number
}
/** 'fixed' always uses `theme`; 'system' switches with the Windows setting. */
export type ColorScheme = 'fixed' | 'system'
export type ScreenChoice = 'cursor' | 'primary' | 'focus'
export type LastQueryMode = 'empty' | 'preserve' | 'select'

export interface Config {
  // --- Hotkey & behaviour ---
  hotkey: string
  hideOnBlur: boolean
  showAtTopmost: boolean
  lastQueryMode: LastQueryMode
  /** Milliseconds to wait after a keystroke before searching. 0 = every key. */
  searchDelay: number

  // --- Appearance ---
  colorScheme: ColorScheme
  /** The theme, and the one used when Windows is in dark mode. */
  theme: string
  /** Only consulted when colorScheme is 'system' and Windows is in light mode. */
  themeLight: string
  backdrop: Backdrop
  useDropShadow: boolean
  useAnimation: boolean
  animationSpeed: number
  windowWidth: number
  maxResults: number
  verticalAnchor: number
  searchWindowScreen: ScreenChoice
  showPlaceholder: boolean
  placeholder: string
  ui: UiOverrides

  // --- Startup ---
  launchOnStartup: boolean
  hideOnStartup: boolean
  showTrayIcon: boolean
  /** Check GitHub releases in the background and install on the next restart. */
  checkForUpdates: boolean

  // --- Search ---
  extraAppFolders: string[]
  excludePatterns: string[]
  searchEngines: SearchEngine[]
  defaultEngine: string
  shellPrefix: string
  shell: 'powershell' | 'cmd'
  customCommands: CustomCommand[]
  frecencyWeight: number
}

export interface ThemeInfo {
  name: string
  file: string
}

export interface Bootstrap {
  config: Config
  themes: ThemeInfo[]
  css: string
  /** Name of the theme actually in effect once colorScheme is resolved. */
  activeTheme: string
  /** Windows system accent colour as `#rrggbb`, when ui.useWindowsAccent is on. */
  accentColor: string | null
  /** Resolved from `config.backdrop` plus what this OS will actually draw. */
  material: MaterialMode
  version: string
  /** Entries indexed so far; 0 means the first scan has not finished. */
  indexCount: number
}

/** Where the updater currently stands, as shown in the settings window. */
export type UpdateStatus = {
  /** Why the last install attempt did not happen; said in the update bar. */
  problem?: string
} & (
  | { state: 'idle' }
  | { state: 'checking' }
  | {
      state: 'available'
      version: string
      /** Set when this build cannot install by itself and must be downloaded. */
      downloadUrl?: string
      /** Why installing is not possible, shown next to the download link. */
      reason?: string
    }
  | { state: 'downloading'; percent: number }
  /** Downloaded and verified. `later` folds the bar into one line, for this session. */
  | { state: 'ready'; version: string; note: string; later: boolean }
  | { state: 'current'; checkedAt: number }
  | { state: 'error'; message: string }
  | { state: 'unsupported'; reason: string }
)

/** One line of About → Works with: a sister app and what it adds to Lume. */
export interface WorksWithLine {
  name: string
  text: string
  /** Its page, for a sister that is not installed. */
  url?: string
}

export interface WorksWith {
  lines: WorksWithLine[]
  /** Paid apps not installed, each linked with its discount code; empty unless one was bought. */
  offer: Array<{ name: string; url: string }>
}

export interface IndexStats {
  total: number
  byKind: Record<string, number>
  /** Epoch millis of the last successful rebuild, or 0 if never. */
  builtAt: number
  /** Items shared by sister apps that Lume can launch, by app id (shelf, reel, ...). */
  sisters?: Record<string, number>
}
