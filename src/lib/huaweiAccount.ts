// Bridge helpers for HarmonyOS real-name verification via HUAWEI ID.
//
// On the HarmonyOS build, Index.ets injects a native bridge as
// `window.cttNative` (via javaScriptProxy). We extended it with two methods:
//   - getHuaweiAccount(): returns the currently signed-in HUAWEI ID account
//     info, or null if the user is not logged in (no prompt shown).
//   - huaweiLogin(): shows the HUAWEI ID authorization panel and returns the
//     account info on success, or null if the user cancelled / it failed.
//
// These are only present inside the HarmonyOS app. On desktop / browser builds
// `cttNative` exists without these methods, so the helpers safely no-op.

export interface HuaweiAccountInfo {
  nickname: string
  openId?: string
  unionId?: string
  avatarUri?: string
}

type CttNative = {
  saveFile?: (p: { defaultName: string; base64: string }) => Promise<string | null>
  getHuaweiAccount?: () => Promise<HuaweiAccountInfo | null>
  huaweiLogin?: () => Promise<HuaweiAccountInfo | null>
}

function getNative(): CttNative | undefined {
  return (window as unknown as { cttNative?: CttNative }).cttNative
}

// Whether we are running inside the HarmonyOS app (detected via the native
// save bridge that Index.ets always injects).
export function isHarmonyPlatform(): boolean {
  const n = getNative()
  return !!(n && typeof n.saveFile === 'function')
}

// Returns the signed-in HUAWEI ID account, or null when not logged in / not on
// HarmonyOS / bridge unavailable. Never throws.
export async function getHuaweiAccount(): Promise<HuaweiAccountInfo | null> {
  const n = getNative()
  if (!n?.getHuaweiAccount) return null
  try {
    return await n.getHuaweiAccount()
  } catch {
    return null
  }
}

// Triggers the HUAWEI ID authorization panel. Returns the account on success,
// null if cancelled or failed. Never throws.
export async function huaweiLogin(): Promise<HuaweiAccountInfo | null> {
  const n = getNative()
  if (!n?.huaweiLogin) return null
  try {
    return await n.huaweiLogin()
  } catch {
    return null
  }
}
