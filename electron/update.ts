import { autoUpdater } from 'electron-updater'
import { BrowserWindow, ipcMain, shell, app } from 'electron'
import type { UpdateStatusPayload } from '../src/types'

// Auto-update wiring for ChemThisTry.
//
// Feed source: GitHub Releases (configured via `publish` in electron-builder.js).
// The app reads the running version from `app.getVersion()` and compares it
// against the latest release on GitHub.
//
// Installation policy (driven by `canAutoInstallBuild`):
//   • Windows (NSIS)      → in-place auto-install works.
//   • Linux (AppImage)    → in-place auto-install works.
//   • Linux (DEB/RPM)     → cannot self-replace; open the release page.
//   • macOS (unsigned)    → our builds are UNSIGNED + un-notarized, so a
//     self-installed replacement would be quarantined by Gatekeeper and fail
//     to launch. We therefore never auto-install on macOS; instead we open the
//     GitHub release page so the user downloads manually.

const REPO_OWNER = 'thisThisYoung'
const REPO_NAME = 'ChemThisTry'
const RELEASE_BASE = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`

let mainWindow: BrowserWindow | null = null
let started = false
/** True until the first update check finishes; suppresses the inevitable
 *  offline / no-publish-config error on launch so the user isn't alarmed. */
let firstCheck = true

function emit(payload: UpdateStatusPayload): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update:status', payload)
  }
}

function releaseUrlFor(version: string): string {
  return `${RELEASE_BASE}/tag/v${version}`
}

/**
 * Whether this specific build can install an update in place (without opening
 * a browser). Signing/notarization and packaging format decide this.
 */
function canAutoInstallBuild(): boolean {
  if (process.platform === 'win32') return true
  if (process.platform === 'linux') return !!process.env.APPIMAGE
  // macOS: unsigned / un-notarized → never auto-install.
  return false
}

/**
 * Register electron-updater event listeners. Safe to call once; subsequent
 * calls are ignored. Does NOT trigger a check — the renderer requests the
 * first check after its listener is ready (avoids a lost-event race).
 */
export function setupAutoUpdater(window: BrowserWindow): void {
  if (started) return
  started = true
  mainWindow = window

  // We let the user decide when to download (the renderer drives a manual
  // check + a "Download" action); if an update was already downloaded before
  // quit, install it on the next launch.
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.allowPrerelease = false

  autoUpdater.on('checking-for-update', () => {
    emit({ type: 'checking' })
  })

  autoUpdater.on('update-available', (info: { version?: string; releaseNotes?: string | unknown }) => {
    firstCheck = false
    const version = String(info?.version ?? '?')
    emit({
      type: 'available',
      version,
      notes: typeof info?.releaseNotes === 'string' ? info.releaseNotes : undefined,
      canAutoInstall: canAutoInstallBuild(),
      releaseUrl: releaseUrlFor(version),
    })
  })

  autoUpdater.on('update-not-available', (info: { version?: string }) => {
    firstCheck = false
    const version = String(info?.version ?? app.getVersion())
    emit({ type: 'up-to-date', version })
  })

  autoUpdater.on('download-progress', (p: { percent?: number; bytesPerSecond?: number; transferred?: number; total?: number }) => {
    emit({
      type: 'progress',
      percent: Math.round((p?.percent ?? 0) * 100) / 100,
      bytesPerSecond: p?.bytesPerSecond,
      transferred: p?.transferred,
      total: p?.total,
    })
  })

  autoUpdater.on('update-downloaded', (info: { version?: string }) => {
    firstCheck = false
    const version = String(info?.version ?? '?')
    emit({
      type: 'downloaded',
      version,
      canAutoInstall: canAutoInstallBuild(),
      releaseUrl: releaseUrlFor(version),
    })
  })

  autoUpdater.on('error', (err: Error) => {
    if (firstCheck) {
      // Expected on launch (offline, or a dev build with no publish config).
      // Don't disturb the user; just log it.
      firstCheck = false
      console.warn('[updater] initial update check failed:', err?.message ?? err)
      return
    }
    emit({ type: 'error', message: err?.message ?? String(err) })
  })
}

/**
 * Register the IPC handlers the renderer calls to drive updates:
 *   • app:check-updates   → start a check
 *   • app:download-update → download the pending update
 *   • app:quit-install    → quit + install in place (win/linux AppImage)
 *   • app:open-release    → open a release URL in the default browser
 */
export function registerUpdateIpc(): void {
  ipcMain.on('app:check-updates', () => {
    autoUpdater.checkForUpdates().catch(() => {
      /* surfaced via the 'error' event */
    })
  })

  ipcMain.on('app:download-update', () => {
    autoUpdater.downloadUpdate().catch(() => {
      /* surfaced via the 'error' event */
    })
  })

  ipcMain.on('app:quit-install', () => {
    try {
      // isSilent=false (show progress), isForceRunAfter=true (relaunch).
      autoUpdater.quitAndInstall(false, true)
    } catch {
      /* If installation isn't possible (e.g. unsigned mac), ignore; the UI
         falls back to opening the release page. */
    }
  })

  ipcMain.on('app:open-release', (_event: unknown, url: unknown) => {
    if (typeof url === 'string' && /^https:\/\//.test(url)) {
      shell.openExternal(url)
    }
  })
}
