import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Flame,
  Clock,
  Activity,
  X,
  Minimize2,
  Maximize2,
  PanelLeft,
  PanelRight,
  ChevronRight,
  Shield,
  Layers,
  Sparkles,
} from 'lucide-react';
import {
  CapturedRequest,
  DockSide,
  HttpMethod,
  LatencyRule,
  LatencyRulePrefill,
  LatencyRulePrefillRequest,
  RuleMethodFilter,
} from '../utils/types';
import { ChaosPaletteTab } from './ChaosPaletteTab';
import { LatencyThrottleTab } from './LatencyThrottleTab';
import { ApiTraceTab } from './ApiTraceTab';

const RULE_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

function buildUrlPatternFromRequest(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    if (parsed.pathname && parsed.pathname !== '/') {
      return `*${parsed.pathname}*`;
    }
    return `*${parsed.origin}${parsed.pathname}*`;
  } catch {
    const clean = rawUrl.split('?')[0].trim();
    return clean ? `*${clean}*` : rawUrl;
  }
}

function formatCapturedBodyForMock(rawBody?: string | null): string {
  if (!rawBody) return '';
  const trimmed = rawBody.trim();
  if (!trimmed || trimmed.startsWith('[Unreadable') || trimmed.startsWith('[Binary')) {
    return '';
  }
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return trimmed;
  }
}

function buildRulePrefillFromRequest(req: CapturedRequest): LatencyRulePrefill {
  const upperMethod = (req.method || 'GET').toUpperCase();
  const method: RuleMethodFilter = RULE_METHODS.includes(upperMethod as HttpMethod)
    ? (upperMethod as HttpMethod)
    : 'ALL';

  const urlPattern = buildUrlPatternFromRequest(req.url);
  let shortPath = req.url;
  try {
    shortPath = new URL(req.url, window.location.origin).pathname;
  } catch {
    shortPath = req.url.split('?')[0];
  }

  const mockStatus = req.status && req.status >= 200 && req.status <= 599 ? req.status : 200;
  const isNullBody = mockStatus === 204 || mockStatus === 205 || mockStatus === 304;

  return {
    name: `Mock ${method === 'ALL' ? '' : method + ' '}${shortPath}`.trim(),
    method,
    urlPattern,
    delayMs: req.throttleDelayMs && req.throttleDelayMs > 0 ? req.throttleDelayMs : 0,
    mockStatus,
    mockBody: isNullBody ? '' : formatCapturedBodyForMock(req.responseBody),
  };
}

interface SlideOutPanelProps {
  requests: CapturedRequest[];
  isRecording: boolean;
  onToggleRecording: () => void;
  onClearRequests: () => void;
  rules: LatencyRule[];
  onUpdateRules: (rules: LatencyRule[]) => void;
  onReplayRequest?: (req: CapturedRequest) => void;
  isOpen: boolean;
  onToggleOpen: () => void;
  dockSide: DockSide;
  onToggleDockSide: () => void;
}

function isExtensionValid(): boolean {
  try {
    return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
  } catch {
    return false;
  }
}

export const SlideOutPanel: React.FC<SlideOutPanelProps> = ({
  requests,
  isRecording,
  onToggleRecording,
  onClearRequests,
  rules,
  onUpdateRules,
  onReplayRequest,
  isOpen,
  onToggleOpen,
  dockSide,
  onToggleDockSide,
}) => {
  const [activeTab, setActiveTab] = useState<'chaos' | 'latency' | 'apitrace'>('chaos');
  const [hasMountedPanel, setHasMountedPanel] = useState(isOpen);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isFullWidth, setIsFullWidth] = useState(false);
  const [rulePrefill, setRulePrefill] = useState<LatencyRulePrefillRequest | null>(null);
  const prefillSeqRef = useRef(0);

  useEffect(() => {
    if (isOpen) setHasMountedPanel(true);
  }, [isOpen]);

  // APITrace filter state — lifted here so it survives tab switches
  const [traceSearch, setTraceSearch] = useState('');
  const [traceMethod, setTraceMethod] = useState<string>('ALL');
  const [traceStatus, setTraceStatus] = useState<'ALL' | '2xx' | '4xx' | '5xx' | 'ERR'>('ALL');
  const [traceType, setTraceType] = useState<'ALL' | 'fetch' | 'xhr'>('ALL');
  const [traceOnlySlow, setTraceOnlySlow] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  const handleMockRoute = useCallback((req: CapturedRequest) => {
    const prefill = buildRulePrefillFromRequest(req);
    prefillSeqRef.current += 1;
    setRulePrefill({ id: prefillSeqRef.current, prefill });
    setActiveTab('latency');
  }, []);

  const handleConsumePrefill = useCallback(() => {
    setRulePrefill(null);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = setTimeout(() => {
      setToastMessage(null);
    }, 3200);
    return () => clearTimeout(timer);
  }, [toastMessage]);

  const activeRulesCount = rules.filter((r) => r.enabled).length;

  return (
    <>
      {/* Toast Notification Banner (Solid, No Gradient) */}
      {toastMessage && (
        <div className="dm-panel-toast pointer-events-auto fixed bottom-6 left-1/2 -translate-x-1/2 z-[10000000] px-4 py-2 bg-app-surface text-app-text text-xs font-sans rounded-md shadow-lg border border-app-border flex items-center gap-2 animate-in fade-in slide-in-from-bottom-2 duration-150">
          <Sparkles className="dm-panel-toast-icon w-3.5 h-3.5 text-app-warning shrink-0" />
          <span className="dm-panel-toast-text">{toastMessage}</span>
        </div>
      )}

      {/* Floating Trigger Dock Button (Solid, No Gradient) */}
      {!isOpen && (
        <button
          onClick={onToggleOpen}
          className={`dm-panel-dock-btn pointer-events-auto fixed bottom-6 z-[9999999] flex items-center gap-2.5 px-3.5 py-2.5 bg-app-bg hover:bg-app-surface text-app-text rounded-lg shadow-xl border border-app-border transition-all hover:border-app-border-focus font-sans ${
            dockSide === 'left' ? 'left-6' : 'right-6'
          }`}
          title="Open Dev Mock & Chaos Testing Palette | APITrace (Alt+Shift+X)"
        >
          <div className="dm-panel-dock-label flex items-center gap-2">
            <span className="dm-panel-dock-icon w-5 h-5 rounded flex items-center justify-center bg-app-primary text-white text-[11px] font-bold">
              ⚡
            </span>
            <span className="dm-panel-dock-title text-xs font-bold tracking-tight text-app-text">
              DevMock &amp; Trace
            </span>
          </div>

          <div className="dm-panel-dock-stats flex items-center gap-1.5 text-[11px] font-mono pl-2 border-l border-app-border">
            {activeRulesCount > 0 && (
              <span className="dm-panel-dock-throttle-badge px-1.5 py-0.2 rounded bg-app-warning-muted text-app-warning text-[10px] font-bold">
                {activeRulesCount} throttled
              </span>
            )}
            <span className="dm-panel-dock-request-count px-1.5 py-0.5 rounded bg-app-elevated text-app-text text-[10px] font-bold">
              {requests.length}
            </span>
          </div>
        </button>
      )}

      {/* Slide-Out Drawer Panel (Flat, Solid Architecture — stays mounted after first open to preserve drafts) */}
      {hasMountedPanel && (
        <div
          aria-hidden={!isOpen}
          className={`dm-panel-root pointer-events-auto fixed top-0 h-full z-[9999999] bg-app-bg text-app-text shadow-2xl border-app-border flex-col font-sans transition-[width] duration-150 ${
            isOpen ? 'flex' : 'hidden'
          } ${
            dockSide === 'left' ? 'left-0 border-r' : 'right-0 border-l'
          } ${
            isFullWidth ? 'w-full sm:w-[94vw]' : 'w-full sm:w-[680px]'
          }`}
          style={{ maxWidth: '100vw' }}
        >
          {/* Main Top Header (Solid, No Gradient) */}
          <div className="dm-panel-header p-3.5 bg-app-surface border-b border-app-border flex items-center justify-between gap-3">
            <div className="dm-panel-header-identity flex items-center gap-2.5">
              <span className="dm-panel-logo w-6 h-6 rounded flex items-center justify-center bg-app-primary text-white text-xs font-bold">
                ⚡
              </span>
              <div className="dm-panel-title-group">
                <div className="dm-panel-title-row flex items-center gap-2">
                  <h2 className="dm-panel-title text-xs font-bold tracking-tight text-app-text uppercase">
                    Dev Mock &amp; Chaos Palette
                  </h2>
                  <span className="dm-panel-subtitle text-[10px] px-1.5 py-0.2 rounded bg-app-elevated text-app-muted border border-app-border font-mono font-medium">
                    APITrace
                  </span>
                </div>
                <p className="dm-panel-description text-[11px] text-app-muted">
                  UI stress tester, empty fallback simulator &amp; API monitor
                </p>
              </div>
            </div>

            <div className="dm-panel-header-actions flex items-center gap-1.5">
              {!isExtensionValid() && (
                <span
                  className="dm-panel-stale-warning px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-app-warning-muted text-app-warning border border-app-warning/40"
                  title="Extension was reloaded in developer mode. Refresh this tab (F5) to re-sync."
                >
                  ⚠️ Refresh Tab (F5)
                </span>
              )}
              <button
                onClick={() => {
                  const nextSide = dockSide === 'left' ? 'right' : 'left';
                  onToggleDockSide();
                  showToast(`Drawer docked to ${nextSide} side`);
                }}
                className="dm-panel-dock-toggle-btn p-1.5 rounded text-app-muted hover:text-app-text hover:bg-app-elevated transition-colors"
                title={dockSide === 'left' ? 'Dock drawer to right side' : 'Dock drawer to left side'}
                aria-label={dockSide === 'left' ? 'Dock drawer to right side' : 'Dock drawer to left side'}
              >
                {dockSide === 'left' ? (
                  <PanelRight className="dm-panel-dock-toggle-icon w-4 h-4" />
                ) : (
                  <PanelLeft className="dm-panel-dock-toggle-icon w-4 h-4" />
                )}
              </button>
              <button
                onClick={() => setIsFullWidth(!isFullWidth)}
                className="dm-panel-expand-btn p-1.5 rounded text-app-muted hover:text-app-text hover:bg-app-elevated transition-colors"
                title={isFullWidth ? 'Collapse width' : 'Expand full width'}
              >
                {isFullWidth ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>
              <button
                onClick={onToggleOpen}
                className="dm-panel-close-btn p-1.5 rounded text-app-muted hover:text-app-text hover:bg-app-elevated transition-colors"
                title="Close drawer (Alt+Shift+X)"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Navigation Tab Bar (Solid, High-Contrast) */}
          <div className="dm-panel-nav flex items-center justify-between px-3 bg-app-surface border-b border-app-border text-xs">
            <div className="dm-panel-nav-tabs flex items-center gap-1">
              <button
                onClick={() => setActiveTab('chaos')}
                className={`dm-panel-tab-chaos flex items-center gap-1.5 py-2.5 px-3 font-semibold transition-all ${
                  activeTab === 'chaos'
                    ? 'border-b-2 border-app-danger text-app-text bg-app-elevated/40'
                    : 'border-b-2 border-transparent text-app-muted hover:text-app-text'
                }`}
              >
                <Flame className="w-3.5 h-3.5 text-app-danger" />
                <span>Chaos Testing</span>
              </button>

              <button
                onClick={() => setActiveTab('latency')}
                className={`dm-panel-tab-latency flex items-center gap-1.5 py-2.5 px-3 font-semibold transition-all ${
                  activeTab === 'latency'
                    ? 'border-b-2 border-app-warning text-app-text bg-app-elevated/40'
                    : 'border-b-2 border-transparent text-app-muted hover:text-app-text'
                }`}
              >
                <Clock className="w-3.5 h-3.5 text-app-warning" />
                <span>Route Latency</span>
                {activeRulesCount > 0 && (
                  <span className="dm-panel-tab-active-count px-1.5 py-0.2 rounded font-mono text-[10px] font-bold bg-app-warning-muted text-app-warning">
                    {activeRulesCount}
                  </span>
                )}
              </button>

              <button
                onClick={() => setActiveTab('apitrace')}
                className={`dm-panel-tab-apitrace flex items-center gap-1.5 py-2.5 px-3 font-semibold transition-all ${
                  activeTab === 'apitrace'
                    ? 'border-b-2 border-app-primary text-app-text bg-app-elevated/40'
                    : 'border-b-2 border-transparent text-app-muted hover:text-app-text'
                }`}
              >
                <Activity className="w-3.5 h-3.5 text-app-primary" />
                <span>APITrace</span>
                <span className="dm-panel-tab-request-count px-1.5 py-0.2 rounded font-mono text-[10px] font-bold bg-app-elevated text-app-text">
                  {requests.length}
                </span>
              </button>
            </div>
          </div>

          {/* Active Tab Body (keep tabs mounted so drafts, scroll, and selected requests survive tab switches) */}
          <div className="dm-panel-body flex-1 overflow-hidden relative bg-app-bg">
            <div
              aria-hidden={activeTab !== 'chaos'}
              className={
                activeTab === 'chaos' ? 'dm-panel-tab-pane absolute inset-0' : 'dm-panel-tab-pane hidden'
              }
            >
              <ChaosPaletteTab onNotify={showToast} isVisible={isOpen && activeTab === 'chaos'} />
            </div>

            <div
              aria-hidden={activeTab !== 'latency'}
              className={
                activeTab === 'latency' ? 'dm-panel-tab-pane absolute inset-0' : 'dm-panel-tab-pane hidden'
              }
            >
              <LatencyThrottleTab
                rules={rules}
                onUpdateRules={onUpdateRules}
                onNotify={showToast}
                rulePrefill={rulePrefill}
                onConsumePrefill={handleConsumePrefill}
              />
            </div>

            <div
              aria-hidden={activeTab !== 'apitrace'}
              className={
                activeTab === 'apitrace' ? 'dm-panel-tab-pane absolute inset-0' : 'dm-panel-tab-pane hidden'
              }
            >
              <ApiTraceTab
                requests={requests}
                isRecording={isRecording}
                onToggleRecording={onToggleRecording}
                onClearRequests={onClearRequests}
                onReplayRequest={onReplayRequest}
                onMockRoute={handleMockRoute}
                onNotify={showToast}
                searchQuery={traceSearch}
                setSearchQuery={setTraceSearch}
                selectedMethod={traceMethod}
                setSelectedMethod={setTraceMethod}
                statusFilter={traceStatus}
                setStatusFilter={setTraceStatus}
                typeFilter={traceType}
                setTypeFilter={setTraceType}
                onlySlow={traceOnlySlow}
                setOnlySlow={setTraceOnlySlow}
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
};
