import { autoUpdater } from 'electron-updater'
import { BrowserWindow, ipcMain, shell, app } from 'electron'
import type { UpdateStatusPayload } from '../src/types'

// Auto-update wiring for ChemThisTry.
//
// Feed source selection:
//   • Default: GitHub Releases (configured via `publish` in electron-builder.js).
//   • Mainland-China fallback: GitHub API / release downloads are frequently
//     blocked or extremely slow there. On the first update check we probe
//     GitHub (short timeout); if unreachable we switch the feed to the official
//     mirror `https://www.chemthistry.com/updates/` (generic provider — the
//     server hosts latest*.yml + installers + blockmaps, uploaded per release
//     via scripts/upload-updates.sh). If a GitHub check still fails despite a
//     successful probe, we retry once against the mirror before surfacing the
//     error.
//
// Installation policy (driven by `canAutoInstallBuild`):
//   • Windows (NSIS)      → in-place auto-install works.
//   • Linux (AppImage)    → in-place auto-install works.
//   • Linux (DEB/RPM)     → cannot self-replace; open the release page.
//   • macOS (unsigned)    → our builds are UNSIGNED + un-notarized, so a
//     self-installed replacement would be quarantined by Gatekeeper and fail
//     to launch. We therefore never auto-install on macOS; instead we open the
//     release page (GitHub, or the official site in mirror mode).

const REPO_OWNER = 'thisThisYoung'
const REPO_NAME = 'ChemThisTry'
const RELEASE_BASE = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`
const OFFICIAL_UPDATES_URL = 'https://www.chemthistry.com/updates/'
const OFFICIAL_SITE_URL = 'https://www.chemthistry.com/#download'
const GITHUB_PROBE_TIMEOUT_MS = 2500

type FeedMode = 'unknown' | 'github' | 'official'
let feedMode: FeedMode = 'unknown'
let officialFallbackTried = false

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
  // In mirror mode point users at the official download section instead of
  // GitHub — mainland users often cannot open GitHub pages at all.
  if (feedMode === 'official') return OFFICIAL_SITE_URL
  return `${RELEASE_BASE}/tag/v${version}`
}

/** HEAD api.github.com with a short timeout — the same endpoint the GitHub
 *  provider uses, so reachability here ≈ updater reachability. Any error
 *  (blocked, reset, timeout) counts as unreachable. */
async function probeGitHub(): Promise<boolean> {
  try {
    const { default: https } = await import('node:https')
    await new Promise<void>((resolve, reject) => {
      const req = https.request(
        `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`,
        { method: 'HEAD', timeout: GITHUB_PROBE_TIMEOUT_MS, headers: { 'User-Agent': 'chemthis-updater' } },
        (res) => {
          res.resume()
          // 200 / 3xx → reachable; 4xx/5xx responses still prove the API is
          // reachable, but 403 rate-limit pages are unreliable for downloads —
          // treat only 2xx/3xx as good.
          if ((res.statusCode ?? 500) < 400) resolve()
          else reject(new Error(`HTTP ${res.statusCode}`))
        },
      )
      req.on('timeout', () => req.destroy(new Error('probe timeout')))
      req.on('error', reject)
      req.end()
    })
    return true
  } catch {
    return false
  }
}

function applyOfficialFeed(): void {
  autoUpdater.setFeedURL({ provider: 'generic', url: OFFICIAL_UPDATES_URL })
  feedMode = 'official'
  console.warn('[updater] GitHub unreachable — switching update feed to official mirror')
}

/** Resolve the feed mode once per session: probe GitHub, fall back to the
 *  official mirror when unreachable. */
async function resolveFeedMode(): Promise<FeedMode> {
  if (feedMode === 'unknown') {
    const reachable = await probeGitHub()
    if (!reachable) applyOfficialFeed()
    else feedMode = 'github'
  }
  return feedMode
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
    void runUpdateCheck()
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

/** One update check with mirror fallback: resolve the feed mode, then check.
 *  If the GitHub check fails anyway (probe passed but the release download
 *  is blocked), retry once against the official mirror before giving up —
 *  errors surface via the autoUpdater 'error' listener either way. */
async function runUpdateCheck(): Promise<void> {
  await resolveFeedMode()
  try {
    await autoUpdater.checkForUpdates()
    return
  } catch (githubErr) {
    if (feedMode !== 'github' || officialFallbackTried) {
      console.warn('[updater] check failed:', (githubErr as { message?: string })?.message ?? githubErr)
      return
    }
  }
  officialFallbackTried = true
  applyOfficialFeed()
  try {
    await autoUpdater.checkForUpdates()
  } catch (mirrorErr) {
    console.warn('[updater] official-mirror check also failed:', (mirrorErr as { message?: string })?.message ?? mirrorErr)
  }
}
