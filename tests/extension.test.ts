// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadFile } from '../utils/curl';
import {
  STORAGE_KEYS,
  isExtensionValid,
  safeSendMessage,
  safeStorageSet,
} from '../utils/extension';

describe('extension helpers and browser download', () => {
  const originalChrome = (globalThis as any).chrome;

  beforeEach(() => {
    delete (globalThis as any).chrome;
  });

  afterEach(() => {
    (globalThis as any).chrome = originalChrome;
    vi.restoreAllMocks();
  });

  it('detects invalidated vs active Chrome extension runtime contexts safely', () => {
    expect(isExtensionValid()).toBe(false);

    (globalThis as any).chrome = { runtime: {} };
    expect(isExtensionValid()).toBe(false);

    (globalThis as any).chrome = { runtime: { id: 'ext-id-123' } };
    expect(isExtensionValid()).toBe(true);
  });

  it('guards chrome.runtime.sendMessage and chrome.storage.local.set calls cleanly', async () => {
    // Safe no-ops when extension context is invalidated
    await expect(safeSendMessage({ type: 'PING' })).resolves.toBeUndefined();
    expect(() => safeStorageSet({ [STORAGE_KEYS.PANEL_OPEN]: true })).not.toThrow();

    const sendMessage = vi.fn().mockRejectedValue(new Error('disconnected'));
    const storageSet = vi.fn();
    (globalThis as any).chrome = {
      runtime: { id: 'ext-id-123', sendMessage },
      storage: { local: { set: storageSet } },
    };

    await expect(safeSendMessage({ type: 'REQUEST_CAPTURED' })).resolves.toBeUndefined();
    expect(sendMessage).toHaveBeenCalledWith({ type: 'REQUEST_CAPTURED' });

    safeStorageSet({ [STORAGE_KEYS.PANEL_DOCK]: 'left' });
    expect(storageSet).toHaveBeenCalledWith({ chaos_panel_dock: 'left' });
  });

  it('creates an anchor and revokes object URL when downloading export files', () => {
    const createObjectURL = vi.fn(() => 'blob:mock-123');
    const revokeObjectURL = vi.fn();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    downloadFile('{"ok":true}', 'trace.json');

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-123');
    expect(document.body.querySelectorAll('a')).toHaveLength(0);
  });
});
