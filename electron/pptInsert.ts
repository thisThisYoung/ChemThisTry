/**
 * Insert a PNG into the ACTIVE SLIDE of an ALREADY-RUNNING PowerPoint / WPS.
 *
 * This is deliberately NOT "export a .pptx file" — the user wants the current
 * figure dropped into the presentation they already have open. So we never
 * create a deck; we drive the running app:
 *
 *  - macOS:     AppleScript (PowerPoint's dictionary: `document window` →
 *               `view` → `slide`, then `make new picture`). WPS for Mac has no
 *               usable AppleScript surface, so it falls back to the clipboard.
 *  - Windows:   COM automation via PowerShell — `PowerPoint.Application`, then
 *               `KWPP.Application` (WPS).
 *
 * The app is NEVER launched: if no supported process is running we do not start
 * one, we fall back to putting the image on the clipboard so the user can paste.
 *
 * Units are POINTS (72/in) on both platforms. The picture is scaled to fit a
 * conservative 9in x 5.5in box so it never overflows a 4:3 or 16:9 slide;
 * placement is left to the app default.
 */
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { clipboard, nativeImage } from 'electron'

const execFileP = promisify(execFile)

export interface PptInsertResult {
  ok: boolean
  /** 'inserted' = dropped into the live slide, 'clipboard' = copied, user pastes. */
  mode: 'inserted' | 'clipboard' | 'error'
  message: string
}

/** Conservative on-slide box, in points (9in x 5.5in). Fits 4:3 and 16:9. */
const MAX_W = 648
const MAX_H = 396

const MAC_POWEROINT = 'Microsoft PowerPoint'
const MAC_WPS = 'wpsoffice'

/** Read PNG pixel dimensions straight from the IHDR chunk (no dependencies). */
function pngSize(buf: Buffer): { w: number; h: number } | null {
  if (buf.length < 24) return null
  if (buf.readUInt32BE(0) !== 0x89504e47) return null // ‰PNG
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
}

/** Fit `w x h` inside the MAX box, preserving aspect. */
function fitBox(w: number, h: number): { w: number; h: number } {
  if (!w || !h) return { w: MAX_W, h: MAX_H }
  const scale = Math.min(MAX_W / w, MAX_H / h, 1)
  return { w: Math.round(w * scale), h: Math.round(h * scale) }
}

async function isRunning(name: string): Promise<boolean> {
  try {
    if (process.platform === 'darwin') {
      const { stdout } = await execFileP('pgrep', ['-x', name], { timeout: 3000 })
      return stdout.trim().length > 0
    }
    if (process.platform === 'win32') {
      const { stdout } = await execFileP(
        'tasklist',
        ['/FI', `IMAGENAME eq ${name}.exe`, '/NH'],
        { timeout: 5000 },
      )
      return stdout.toLowerCase().includes(name.toLowerCase())
    }
    return false
  } catch {
    // pgrep exits 1 when nothing matched; tasklist may be unavailable.
    return false
  }
}

/** Put the PNG on the system clipboard so the user can paste it anywhere. */
function copyToClipboard(buf: Buffer): void {
  try {
    clipboard.writeImage(nativeImage.createFromBuffer(buf))
  } catch {
    /* clipboard unavailable — caller reports the failure */
  }
}

const PPT_APPLESCRIPT = (file: string, w: number, h: number): string => `
on run argv
  set imgPath to item 1 of argv
  set targetW to item 2 of argv as number
  set targetH to item 3 of argv as number
  tell application "${MAC_POWEROINT}"
    if (count of presentations) = 0 then error "NO_PRESENTATION" number 5000
    set v to view of active window
    set s to slide of v
    set p to make new picture at s with properties {file name:imgPath}
    try
      set lock aspect ratio of p to true
      set width of p to targetW
      set height of p to targetH
    end try
    return "OK"
  end tell
end run
`

const WIN_COM_SCRIPT = (file: string, w: number, h: number): string => `
$ErrorActionPreference = 'Stop'
$app = $null
foreach ($prog in @('PowerPoint.Application', 'KWPP.Application')) {
  try { $app = [Runtime.InteropServices.Marshal]::GetActiveObject($prog); break } catch {}
}
if ($null -eq $app) { Write-Output 'NO_APP'; exit 1 }
try { $slide = $app.ActiveWindow.View.Slide } catch { Write-Output 'NO_SLIDE'; exit 1 }
if ($null -eq $slide) { Write-Output 'NO_SLIDE'; exit 1 }
$null = $slide.Shapes.AddPicture('${file}', $false, $true, 60, 60, ${w}, ${h})
Write-Output 'OK'
`

export async function insertPngIntoSlide(pngBase64: string): Promise<PptInsertResult> {
  let buf: Buffer
  try {
    buf = Buffer.from(pngBase64, 'base64')
  } catch {
    return { ok: false, mode: 'error', message: 'Invalid image data' }
  }
  if (!buf.length) return { ok: false, mode: 'error', message: 'Empty image data' }

  const size = pngSize(buf)
  const box = fitBox(size?.w ?? 0, size?.h ?? 0)

  const tmpFile = path.join(os.tmpdir(), `ctt-figure-${Date.now()}.png`)
  try {
    await fsp.writeFile(tmpFile, buf)
  } catch (e) {
    return { ok: false, mode: 'error', message: `Cannot write temp file: ${String(e)}` }
  }

  try {
    if (process.platform === 'darwin') {
      const pptRunning = await isRunning(MAC_POWEROINT)
      const wpsRunning = await isRunning(MAC_WPS)
      if (!pptRunning && !wpsRunning) {
        copyToClipboard(buf)
        return {
          ok: true,
          mode: 'clipboard',
          message: 'PowerPoint/WPS 未运行，图片已复制到剪贴板，请粘贴到目标幻灯片',
        }
      }
      if (!pptRunning) {
        // WPS for Mac exposes no reliable AppleScript picture API.
        copyToClipboard(buf)
        return {
          ok: true,
          mode: 'clipboard',
          message: '检测到 WPS（macOS 无可用插入接口），图片已复制到剪贴板，请粘贴到目标幻灯片',
        }
      }
      // osascript expects a file path, not a raw script string.
      const scriptFile = `${tmpFile}.scpt`
      await fsp.writeFile(scriptFile, PPT_APPLESCRIPT(tmpFile, box.w, box.h), 'utf8')
      const { stdout } = await execFileP(
        'osascript',
        ['-s', 's', scriptFile, tmpFile, String(box.w), String(box.h)],
        { timeout: 20000 },
      )
      if (String(stdout).includes('OK')) {
        return { ok: true, mode: 'inserted', message: '已插入当前幻灯片' }
      }
      copyToClipboard(buf)
      return { ok: true, mode: 'clipboard', message: `插入未确认（${stdout.trim()}），图片已复制到剪贴板` }
    }

    if (process.platform === 'win32') {
      const args = [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        WIN_COM_SCRIPT(tmpFile, box.w, box.h),
      ]
      const { stdout } = await execFileP('powershell', args, { timeout: 30000 })
      const out = String(stdout).trim()
      if (out.includes('OK')) {
        return { ok: true, mode: 'inserted', message: '已插入当前幻灯片' }
      }
      copyToClipboard(buf)
      const why =
        out.includes('NO_APP') ? '未检测到运行中的 PowerPoint/WPS'
        : out.includes('NO_SLIDE') ? '未找到当前幻灯片（请先在普通视图选中一页）'
        : out
      return { ok: true, mode: 'clipboard', message: `${why}，图片已复制到剪贴板` }
    }

    copyToClipboard(buf)
    return {
      ok: true,
      mode: 'clipboard',
      message: '当前平台不支持自动插入，图片已复制到剪贴板，请粘贴到目标幻灯片',
    }
  } catch (e) {
    copyToClipboard(buf)
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: true, mode: 'clipboard', message: `自动插入失败（${msg}），图片已复制到剪贴板` }
  } finally {
    // The picture is embedded by the app, so the temp files are no longer needed.
    try {
      await fsp.unlink(tmpFile)
    } catch {
      /* ignore */
    }
    try {
      await fsp.unlink(`${tmpFile}.scpt`)
    } catch {
      /* ignore */
    }
  }
}
