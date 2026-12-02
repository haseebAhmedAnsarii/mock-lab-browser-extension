export const STORAGE_KEYS = {
  LATENCY_RULES: 'chaos_latency_rules',
  PANEL_OPEN: 'chaos_panel_open',
  PANEL_DOCK: 'chaos_panel_dock',
} as const;

/**
 * Checks whether the Chrome extension context is still valid.
 * Reloading the extension in chrome://extensions invalidates existing content scripts
 * until the host tab is refreshed.
 */
export function isExtensionValid(): boolean {
  try {
    return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
  } catch {
    return false;
  }
}

export function safeSendMessage(message: any): Promise<any> {
  if (!isExtensionValid()) {
    return Promise.resolve();
  }
  try {
    return chrome.runtime.sendMessage(message).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

export function safeStorageSet(items: Record<string, any>): void {
  if (!isExtensionValid()) return;
  try {
    chrome.storage.local.set(items);
  } catch {
    // Context invalidated, ignore safely
  }
}
