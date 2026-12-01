import { defineContentScript } from 'wxt/utils/define-content-script';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import ReactDOM from 'react-dom/client';
import { SlideOutPanel } from '../../components/SlideOutPanel';
import { CapturedRequest, DockSide, LatencyRule } from '../../utils/types';
import { domChaos } from '../../utils/dom-chaos';
import './style.css';

// Default latency rules
const DEFAULT_RULES: LatencyRule[] = [
  {
    id: 'default_users_throttle',
    name: 'Slow Users Endpoint (*users*)',
    urlPattern: '*users*',
    delayMs: 1500,
    enabled: false,
  },
  {
    id: 'default_api_throttle',
    name: 'Slow Mock API (/api/*)',
    urlPattern: '*/api/*',
    delayMs: 1500,
    enabled: false,
  },
];

/**
 * Ensures configured route rules are unique by HTTP method + URL pattern (case-insensitive).
 */
function deduplicateRules(rawRules: LatencyRule[]): LatencyRule[] {
  const seen = new Set<string>();
  return rawRules.filter((r) => {
    const methodKey = (r.method || 'ALL').toUpperCase();
    const patternKey = r.urlPattern?.trim().toLowerCase();
    if (!patternKey) return false;
    const compositeKey = `${methodKey}::${patternKey}`;
    if (seen.has(compositeKey)) return false;
    seen.add(compositeKey);
    return true;
  });
}

/**
 * Checks whether the extension context is still alive.
 * In Chrome, reloading the extension in chrome://extensions invalidates existing tabs
 * until the page is refreshed.
 */
function isExtensionValid(): boolean {
  try {
    return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
  } catch {
    return false;
  }
}

function safeSendMessage(message: any): Promise<any> {
  if (!isExtensionValid()) {
    return Promise.resolve();
  }
  try {
    return chrome.runtime.sendMessage(message).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

function safeStorageSet(items: Record<string, any>): void {
  if (!isExtensionValid()) return;
  try {
    chrome.storage.local.set(items);
  } catch {
    // Context invalidated, ignore safely
  }
}

export default defineContentScript({
  matches: ['<all_urls>'],
  cssInjectionMode: 'ui',

  async main(ctx) {
    // Mount Shadow DOM UI
    const ui = await createShadowRootUi(ctx, {
      name: 'dev-chaos-apitrace-root',
      position: 'overlay',
      anchor: 'body',
      append: 'last',
      zIndex: 2147483647,
      isolateEvents: [
        'keydown',
        'keyup',
        'keypress',
        'focusin',
        'focusout',
        'beforeinput',
        'input',
        'compositionstart',
        'compositionupdate',
        'compositionend',
        'paste',
        'cut',
        'copy',
        'mousedown',
        'pointerdown',
        'mouseup',
        'pointerup',
        'click',
      ],
      onMount: (uiContainer, _shadowRoot, shadowHost) => {
        shadowHost.style.pointerEvents = 'auto';
        shadowHost.style.isolation = 'isolate';
        uiContainer.style.pointerEvents = 'auto';
        const root = ReactDOM.createRoot(uiContainer);
        root.render(<ContentApp />);
        return root;
      },
      onRemove: (root) => {
        root?.unmount();
      },
    });

    ui.mount();
  },
});

const ContentApp: React.FC = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [dockSide, setDockSide] = useState<DockSide>('right');
  const [requests, setRequests] = useState<CapturedRequest[]>([]);
  const [rules, setRules] = useState<LatencyRule[]>(DEFAULT_RULES);
  const [isRecording, setIsRecording] = useState(true);

  const rulesRef = useRef(rules);
  rulesRef.current = rules;
  const isRecordingRef = useRef(isRecording);
  isRecordingRef.current = isRecording;
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const dockSideRef = useRef(dockSide);
  dockSideRef.current = dockSide;
  const requestsCountRef = useRef(requests.length);
  requestsCountRef.current = requests.length;
  const seenRequestIdsRef = useRef<Set<string>>(new Set());
  const lastSyncedRulesJsonRef = useRef<string>(JSON.stringify(DEFAULT_RULES));

  const broadcastConfig = (currentRules: LatencyRule[], recording: boolean) => {
    try {
      // Single validated communication channel to page MAIN world via window.postMessage
      window.postMessage(
        {
          source: 'DEV_MOCK_CONTENT',
          type: 'UPDATE_CONFIG',
          rules: currentRules,
          monitoringEnabled: recording,
        },
        '*'
      );
    } catch {
      // Ignore
    }
  };

  // Load persisted latency rules, open state, and dock side from Chrome storage
  useEffect(() => {
    if (!isExtensionValid()) return;
    try {
      chrome.storage.local.get(['chaos_latency_rules', 'chaos_panel_open', 'chaos_panel_dock'], (res) => {
        if (!isExtensionValid()) return;
        if (res?.chaos_latency_rules && Array.isArray(res.chaos_latency_rules)) {
          const uniqueRules = deduplicateRules(res.chaos_latency_rules);
          rulesRef.current = uniqueRules;
          lastSyncedRulesJsonRef.current = JSON.stringify(uniqueRules);
          setRules(uniqueRules);
          // Persist cleaned-up rules if duplicates existed previously
          if (uniqueRules.length !== res.chaos_latency_rules.length) {
            safeStorageSet({ chaos_latency_rules: uniqueRules });
          }
          broadcastConfig(uniqueRules, isRecordingRef.current);
        } else {
          // Broadcast defaults if no storage exists
          rulesRef.current = DEFAULT_RULES;
          lastSyncedRulesJsonRef.current = JSON.stringify(DEFAULT_RULES);
          broadcastConfig(DEFAULT_RULES, isRecordingRef.current);
        }
        if (typeof res?.chaos_panel_open === 'boolean') {
          isOpenRef.current = res.chaos_panel_open;
          setIsOpen(res.chaos_panel_open);
        }
        if (res?.chaos_panel_dock === 'left' || res?.chaos_panel_dock === 'right') {
          dockSideRef.current = res.chaos_panel_dock;
          setDockSide(res.chaos_panel_dock);
        }
      });
    } catch {
      // Ignore context invalidation
    }

    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local') return;

      if (changes.chaos_panel_dock) {
        const nextDock = changes.chaos_panel_dock.newValue;
        if (nextDock === 'left' || nextDock === 'right') {
          dockSideRef.current = nextDock;
          setDockSide(nextDock);
        }
      }

      if (changes.chaos_latency_rules) {
        const rawNext = changes.chaos_latency_rules.newValue;
        const syncedRules = Array.isArray(rawNext)
          ? deduplicateRules(rawNext)
          : DEFAULT_RULES;
        const syncedJson = JSON.stringify(syncedRules);
        if (syncedJson !== lastSyncedRulesJsonRef.current) {
          lastSyncedRulesJsonRef.current = syncedJson;
          rulesRef.current = syncedRules;
          setRules(syncedRules);
          broadcastConfig(syncedRules, isRecordingRef.current);
        }
      }
    };

    try {
      chrome.storage.onChanged.addListener(handleStorageChange);
      return () => {
        try {
          if (isExtensionValid()) {
            chrome.storage.onChanged.removeListener(handleStorageChange);
          }
        } catch {
          // Ignore
        }
      };
    } catch {
      // Ignore
    }
  }, []);

  const handleUpdateRules = (updatedRules: LatencyRule[]) => {
    const uniqueRules = deduplicateRules(updatedRules);
    rulesRef.current = uniqueRules;
    lastSyncedRulesJsonRef.current = JSON.stringify(uniqueRules);
    setRules(uniqueRules);
    safeStorageSet({ chaos_latency_rules: uniqueRules });
    broadcastConfig(uniqueRules, isRecordingRef.current);
  };

  const handleToggleRecording = () => {
    const next = !isRecording;
    setIsRecording(next);
    broadcastConfig(rules, next);
  };

  const handleClearRequests = () => {
    seenRequestIdsRef.current.clear();
    setRequests([]);
    safeSendMessage({ type: 'CLEAR_REQUESTS' });
  };

  const handleToggleOpen = () => {
    const next = !isOpen;
    setIsOpen(next);
    safeStorageSet({ chaos_panel_open: next });
  };

  const handleToggleDockSide = () => {
    const next: DockSide = dockSide === 'right' ? 'left' : 'right';
    setDockSide(next);
    safeStorageSet({ chaos_panel_dock: next });
  };

  const handleCapturedRequest = useCallback((requestData: CapturedRequest, isStart: boolean = false) => {
    if (!isRecordingRef.current) return;
    if (!requestData || !requestData.id) return;

    const isFirstSeen = !seenRequestIdsRef.current.has(requestData.id);
    if (isFirstSeen) {
      seenRequestIdsRef.current.add(requestData.id);
      if (seenRequestIdsRef.current.size > 1000) {
        const oldest = seenRequestIdsRef.current.values().next().value;
        if (oldest !== undefined) seenRequestIdsRef.current.delete(oldest);
      }
      // Update background badge once per request without serializing large bodies over IPC
      safeSendMessage({ type: 'REQUEST_CAPTURED' });
    }

    setRequests((prev) => {
      const existingIdx = prev.findIndex((r) => r.id === requestData.id);
      if (existingIdx !== -1) {
        // Ignore late start events if completion already landed
        if (isStart) return prev;
        const next = [...prev];
        next[existingIdx] = { ...requestData, isPending: false };
        return next;
      }

      const entry: CapturedRequest = isStart
        ? { ...requestData, isPending: true }
        : { ...requestData, isPending: false };
      // Limit to 500 requests
      return [entry, ...prev.slice(0, 499)];
    });
  }, []);

  // Listen to intercepted API traffic and ready signals from injected script
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.source !== window) return;
      if (event.data?.source === 'DEV_MOCK_INJECTED') {
        if (event.data.type === 'READY') {
          // Injected script announced it is ready; reply immediately with latest rules!
          broadcastConfig(rulesRef.current, isRecordingRef.current);
        } else if (event.data.type === 'API_TRACE_START' && event.data.payload) {
          handleCapturedRequest(event.data.payload, true);
        } else if (event.data.type === 'API_TRACE' && event.data.payload) {
          handleCapturedRequest(event.data.payload, false);
        }
      }
    };

    window.addEventListener('message', handleMessage);

    return () => {
      window.removeEventListener('message', handleMessage);
    };
  }, [handleCapturedRequest]);

  // Listen for messages from popup
  useEffect(() => {
    if (!isExtensionValid()) return;

    const messageListener = (msg: any, _sender: any, sendResponse: (res?: any) => void) => {
      if (!isExtensionValid()) return false;

      if (msg.type === 'TOGGLE_PANEL') {
        const next = !isOpenRef.current;
        isOpenRef.current = next;
        setIsOpen(next);
        safeStorageSet({ chaos_panel_open: next });
        sendResponse({ success: true, isOpen: next });
        return true;
      }

      if (msg.type === 'OPEN_PANEL') {
        isOpenRef.current = true;
        setIsOpen(true);
        safeStorageSet({ chaos_panel_open: true });
        sendResponse({ success: true });
        return true;
      }

      if (msg.type === 'SIMULATE_EMPTY') {
        const count = domChaos.simulateEmptyLists();
        sendResponse({ count });
        return true;
      }

      if (msg.type === 'SIMULATE_BROKEN_IMAGES') {
        const count = domChaos.simulateBrokenImages();
        sendResponse({ count });
        return true;
      }

      if (msg.type === 'REVERT_ALL') {
        const result = domChaos.revertAll();
        sendResponse(result);
        return true;
      }

      if (msg.type === 'GET_PAGE_STATS') {
        sendResponse({
          requestCount: requestsCountRef.current,
          activeRulesCount: rulesRef.current.filter((r) => r.enabled).length,
          domStats: domChaos.getModifiedCounts(),
          isOpen: isOpenRef.current,
          dockSide: dockSideRef.current,
        });
        return true;
      }
    };

    try {
      chrome.runtime.onMessage.addListener(messageListener);
      return () => {
        try {
          if (isExtensionValid()) {
            chrome.runtime.onMessage.removeListener(messageListener);
          }
        } catch {
          // Ignore
        }
      };
    } catch {
      // Ignore
    }
  }, []);

  // Replay request via MAIN world bridge so it executes in the page context and triggers the fetch hook
  const handleReplayRequest = useCallback((req: CapturedRequest) => {
    try {
      const payload = {
        url: req.url,
        method: req.method,
        headers: req.requestHeaders,
        body: ['POST', 'PUT', 'PATCH'].includes(req.method.toUpperCase()) ? req.requestBody : undefined,
      };

      // Single communication channel via window.postMessage
      window.postMessage(
        {
          source: 'DEV_MOCK_CONTENT',
          type: 'REPLAY_REQUEST',
          request: payload,
        },
        '*'
      );
    } catch (e) {
      console.error('[Dev Mock] Failed to initiate replay:', e);
    }
  }, []);

  return (
    <div id="dev-chaos-apitrace-root" className="dm-content-overlay-container">
      <SlideOutPanel
        requests={requests}
        isRecording={isRecording}
        onToggleRecording={handleToggleRecording}
        onClearRequests={handleClearRequests}
        rules={rules}
        onUpdateRules={handleUpdateRules}
        onReplayRequest={handleReplayRequest}
        isOpen={isOpen}
        onToggleOpen={handleToggleOpen}
        dockSide={dockSide}
        onToggleDockSide={handleToggleDockSide}
      />
    </div>
  );
};
