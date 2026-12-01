import React, { useState, useEffect, useRef } from 'react';
import {
  Clock,
  Plus,
  Trash2,
  Power,
  Sliders,
  Pencil,
  Check,
  X,
  Braces,
} from 'lucide-react';
import { LatencyRule, LatencyRulePrefillRequest, RuleMethodFilter } from '../utils/types';

interface LatencyThrottleTabProps {
  rules: LatencyRule[];
  onUpdateRules: (rules: LatencyRule[]) => void;
  onNotify?: (message: string) => void;
  rulePrefill?: LatencyRulePrefillRequest | null;
  onConsumePrefill?: () => void;
}

const HTTP_METHOD_OPTIONS: { value: RuleMethodFilter; label: string }[] = [
  { value: 'ALL', label: 'ALL Methods' },
  { value: 'GET', label: 'GET' },
  { value: 'POST', label: 'POST' },
  { value: 'PUT', label: 'PUT' },
  { value: 'PATCH', label: 'PATCH' },
  { value: 'DELETE', label: 'DELETE' },
  { value: 'HEAD', label: 'HEAD' },
  { value: 'OPTIONS', label: 'OPTIONS' },
];

function normalizeRuleMethod(method?: string): RuleMethodFilter {
  const upper = (method || 'ALL').toUpperCase();
  const matched = HTTP_METHOD_OPTIONS.find((opt) => opt.value === upper);
  return matched ? matched.value : 'ALL';
}

function getMethodBadgeClasses(method: RuleMethodFilter): string {
  switch (method) {
    case 'GET':
      return 'bg-app-success-muted text-app-success border-app-success/40';
    case 'POST':
      return 'bg-app-elevated text-app-primary border-app-border';
    case 'PUT':
      return 'bg-app-warning-muted text-app-warning border-app-warning/40';
    case 'DELETE':
      return 'bg-app-danger-muted text-app-danger border-app-danger/40';
    case 'PATCH':
      return 'bg-app-elevated text-app-text border-app-border';
    default:
      return 'bg-app-bg text-app-muted border-app-border';
  }
}

const MAX_LIVE_JSON_CHECK_BYTES = 200_000;
const CUSTOM_STATUS_OPTION = -1;
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

const MOCK_STATUS_OPTIONS = [
  { value: 0, label: 'Pass through (Real response)' },
  { value: 200, label: '200 OK (Success Mock)' },
  { value: 201, label: '201 Created' },
  { value: 204, label: '204 No Content' },
  { value: 400, label: '400 Bad Request' },
  { value: 401, label: '401 Unauthorized' },
  { value: 403, label: '403 Forbidden' },
  { value: 404, label: '404 Not Found' },
  { value: 422, label: '422 Unprocessable Entity' },
  { value: 429, label: '429 Too Many Requests' },
  { value: 500, label: '500 Internal Server Error' },
  { value: 502, label: '502 Bad Gateway' },
  { value: 503, label: '503 Service Unavailable' },
  { value: 504, label: '504 Gateway Timeout' },
] as const;

const PRESET_STATUS_VALUES = new Set<number>(MOCK_STATUS_OPTIONS.map((opt) => opt.value));

interface MockStatusDraft {
  status: number;
  isCustom: boolean;
  customInput: string;
  error: string;
}

const DEFAULT_MOCK_STATUS_DRAFT: MockStatusDraft = {
  status: 0,
  isCustom: false,
  customInput: '',
  error: '',
};

function isValidHttpMockStatus(code: number): boolean {
  return Number.isInteger(code) && code >= 200 && code <= 599;
}

function createDraftFromStatus(mockStatus?: number): MockStatusDraft {
  if (!mockStatus || mockStatus <= 0) {
    return { ...DEFAULT_MOCK_STATUS_DRAFT };
  }
  if (PRESET_STATUS_VALUES.has(mockStatus)) {
    return { status: mockStatus, isCustom: false, customInput: '', error: '' };
  }
  return {
    status: mockStatus,
    isCustom: true,
    customInput: String(mockStatus),
    error: '',
  };
}

function validateAndResolveMockStatus(
  draft: MockStatusDraft,
  setDraft: React.Dispatch<React.SetStateAction<MockStatusDraft>>
): { ok: true; mockStatus?: number } | { ok: false } {
  if (!draft.isCustom) {
    return { ok: true, mockStatus: draft.status > 0 ? draft.status : undefined };
  }
  const trimmed = draft.customInput.trim();
  const parsed = Number(trimmed);
  if (!trimmed || !isValidHttpMockStatus(parsed)) {
    setDraft((prev) => ({
      ...prev,
      error: 'Enter an HTTP status between 200 and 599.',
    }));
    return { ok: false };
  }
  return { ok: true, mockStatus: parsed };
}

function getMockBadgeClasses(status: number): string {
  if (status >= 200 && status < 300) {
    return 'bg-app-success-muted text-app-success border-app-success/40';
  }
  if (status >= 300 && status < 400) {
    return 'bg-app-elevated text-app-accent border-app-border';
  }
  if (status >= 400 && status < 500) {
    return 'bg-app-warning-muted text-app-warning border-app-warning/40';
  }
  return 'bg-app-danger-muted text-app-danger border-app-danger/40';
}

type JsonAnalysis =
  | { state: 'empty' }
  | { state: 'large' }
  | { state: 'valid'; parsed: unknown }
  | { state: 'invalid'; error: string };

/** Inspects JSON syntax without blocking keystrokes on oversized payloads. */
function analyzeJsonInput(raw: string): JsonAnalysis {
  const trimmed = raw.trim();
  if (!trimmed) return { state: 'empty' };
  if (trimmed.length > MAX_LIVE_JSON_CHECK_BYTES) return { state: 'large' };
  try {
    return { state: 'valid', parsed: JSON.parse(trimmed) };
  } catch (err) {
    return { state: 'invalid', error: err instanceof Error ? err.message : 'Invalid JSON' };
  }
}

function renderJsonValidityBadge(analysis: JsonAnalysis): React.ReactNode {
  switch (analysis.state) {
    case 'empty':
      return null;
    case 'large':
      return <span className="text-[10px] text-app-muted font-mono">large payload</span>;
    case 'valid':
      return <span className="text-[10px] text-app-success font-mono">✓ valid JSON</span>;
    case 'invalid':
      return (
        <span
          className="text-[10px] text-app-danger font-mono"
          title={analysis.error}
        >
          ✗ invalid JSON
        </span>
      );
  }
}

interface MockStatusSelectorProps {
  label: string;
  draft: MockStatusDraft;
  onChange: (next: MockStatusDraft) => void;
  selectClassName?: string;
}

const MockStatusSelector: React.FC<MockStatusSelectorProps> = ({
  label,
  draft,
  onChange,
  selectClassName = '',
}) => {
  const selectValue = draft.isCustom ? CUSTOM_STATUS_OPTION : draft.status;

  const handleSelectChange = (rawVal: string) => {
    const val = Number(rawVal);
    if (val === CUSTOM_STATUS_OPTION) {
      onChange({
        status: draft.status > 0 ? draft.status : 0,
        isCustom: true,
        customInput: draft.status > 0 ? String(draft.status) : '',
        error: '',
      });
      return;
    }
    onChange({ status: val, isCustom: false, customInput: '', error: '' });
  };

  const handleCustomInputChange = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      onChange({ ...draft, status: 0, customInput: raw, error: '' });
      return;
    }
    const parsed = Number(trimmed);
    if (isValidHttpMockStatus(parsed)) {
      onChange({ ...draft, status: parsed, customInput: raw, error: '' });
    } else {
      onChange({ ...draft, status: 0, customInput: raw, error: 'Must be 200–599' });
    }
  };

  return (
    <div>
      <label className="dm-latency-mock-status-label text-[11px] font-semibold text-app-muted block mb-1">
        {label}
      </label>
      <select
        value={selectValue}
        onChange={(e) => handleSelectChange(e.target.value)}
        className={`w-full px-3 py-1.5 text-xs bg-app-bg border border-app-border rounded text-app-text focus:outline-none focus:border-app-border-focus ${selectClassName}`}
      >
        {MOCK_STATUS_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
        <option value={CUSTOM_STATUS_OPTION}>Custom status code (200–599)...</option>
      </select>

      {draft.isCustom && (
        <div className="mt-1.5 space-y-1">
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={200}
              max={599}
              step={1}
              autoFocus
              value={draft.customInput}
              onChange={(e) => handleCustomInputChange(e.target.value)}
              placeholder="e.g. 200, 202, 409, 503"
              className={`dm-latency-custom-status-input w-40 px-2.5 py-1 text-xs bg-app-bg border rounded text-app-text font-mono focus:outline-none ${
                draft.error
                  ? 'border-app-danger focus:border-app-danger'
                  : 'border-app-border focus:border-app-border-focus'
              }`}
            />
            <span className="text-[10px] text-app-muted">Valid range: 200–599</span>
          </div>
          {draft.error && (
            <p className="text-[11px] text-app-danger font-medium">⚠️ {draft.error}</p>
          )}
        </div>
      )}
    </div>
  );
};

interface MockBodyFieldProps {
  status: number;
  value: string;
  onChange: (value: string) => void;
  label?: string;
}

const MockBodyField: React.FC<MockBodyFieldProps> = ({
  status,
  value,
  onChange,
  label = 'Custom Mock Response Body',
}) => {
  const [justFormatted, setJustFormatted] = useState(false);

  if (status <= 0) return null;

  if (NULL_BODY_STATUSES.has(status)) {
    return (
      <div className="dm-latency-mock-body-note px-3 py-2 bg-app-bg border border-app-border rounded text-[11px] text-app-muted">
        HTTP <span className="font-mono font-bold text-app-text">{status}</span> responses have an empty body by HTTP specification.
      </div>
    );
  }

  const analysis = analyzeJsonInput(value);
  const canFormat = analysis.state === 'valid' || analysis.state === 'large';

  const handleFormatJson = () => {
    try {
      const parsed = analysis.state === 'valid' ? analysis.parsed : JSON.parse(value);
      onChange(JSON.stringify(parsed, null, 2));
      setJustFormatted(true);
      setTimeout(() => setJustFormatted(false), 1200);
    } catch {
      // Ignore if invalid JSON (e.g., invalid >200KB payload)
    }
  };

  return (
    <div className="dm-latency-mock-body-field">
      <div className="flex items-center justify-between gap-2 mb-1 flex-wrap">
        <label className="dm-latency-mock-body-label text-[11px] font-semibold text-app-muted">
          {label}{' '}
          <span className="text-app-faint font-normal">(JSON — optional)</span>
        </label>
        <div className="dm-latency-mock-body-tools flex items-center gap-2">
          {renderJsonValidityBadge(analysis)}
          <button
            type="button"
            onClick={handleFormatJson}
            disabled={!canFormat}
            title={
              analysis.state === 'invalid'
                ? `Cannot format: ${analysis.error}`
                : 'Pretty-print JSON (2 spaces)'
            }
            className="dm-latency-format-json-btn inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-app-bg hover:bg-app-elevated text-app-text border border-app-border hover:border-app-border-focus disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            {justFormatted ? (
              <>
                <Check className="w-2.5 h-2.5 text-app-success" />
                <span className="text-app-success">Formatted</span>
              </>
            ) : (
              <>
                <Braces className="w-2.5 h-2.5 text-app-primary" />
                <span>Format JSON</span>
              </>
            )}
          </button>
          {value.length > 0 && (
            <button
              type="button"
              onClick={() => onChange('')}
              title="Clear mock response body"
              className="dm-latency-clear-body-btn px-1.5 py-0.5 rounded text-[10px] font-mono text-app-muted hover:text-app-danger bg-app-bg hover:bg-app-elevated border border-app-border transition-colors"
            >
              Clear
            </button>
          )}
        </div>
      </div>
      <textarea
        rows={4}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={'{\n  "message": "Mocked response",\n  "status": ' + status + '\n}'}
        spellCheck={false}
        className="dm-latency-mock-body-input w-full px-3 py-2 text-xs bg-app-bg border border-app-border rounded text-app-text font-mono focus:outline-none focus:border-app-border-focus resize-y"
      />
      <p className="text-[10px] text-app-muted mt-1">
        Leave empty to use default synthetic body. Paste JSON matching your API&apos;s response structure.
      </p>
    </div>
  );
};

export const LatencyThrottleTab: React.FC<LatencyThrottleTabProps> = ({
  rules,
  onUpdateRules,
  onNotify,
  rulePrefill,
  onConsumePrefill,
}) => {
  const [newRuleName, setNewRuleName] = useState('');
  const [newMethod, setNewMethod] = useState<RuleMethodFilter>('ALL');
  const [newPattern, setNewPattern] = useState('');
  const [patternError, setPatternError] = useState('');
  const [newDelay, setNewDelay] = useState(1500);
  const [newStatusDraft, setNewStatusDraft] = useState<MockStatusDraft>(DEFAULT_MOCK_STATUS_DRAFT);
  const [showAddForm, setShowAddForm] = useState(false);
  const [deletingRuleId, setDeletingRuleId] = useState<string | null>(null);

  const [newMockBody, setNewMockBody] = useState('');

  // Edit state
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editMethod, setEditMethod] = useState<RuleMethodFilter>('ALL');
  const [editPattern, setEditPattern] = useState('');
  const [editDelay, setEditDelay] = useState(0);
  const [editStatusDraft, setEditStatusDraft] = useState<MockStatusDraft>(DEFAULT_MOCK_STATUS_DRAFT);
  const [editMockBody, setEditMockBody] = useState('');
  const [editPatternError, setEditPatternError] = useState('');

  const addFormRef = useRef<HTMLFormElement | null>(null);
  const editRowRef = useRef<HTMLDivElement | null>(null);
  const lastPrefillIdRef = useRef<number | null>(null);
  const rulesRef = useRef(rules);
  rulesRef.current = rules;

  // Reset active edit/delete target if another tab deletes that rule via cross-tab sync
  useEffect(() => {
    if (editingRuleId && !rules.some((r) => r.id === editingRuleId)) {
      setEditingRuleId(null);
      setEditMethod('ALL');
      setEditStatusDraft({ ...DEFAULT_MOCK_STATUS_DRAFT });
      setEditMockBody('');
      setEditPatternError('');
    }
    if (deletingRuleId && !rules.some((r) => r.id === deletingRuleId)) {
      setDeletingRuleId(null);
    }
  }, [rules, editingRuleId, deletingRuleId]);

  useEffect(() => {
    if (!rulePrefill || lastPrefillIdRef.current === rulePrefill.id) return;
    lastPrefillIdRef.current = rulePrefill.id;

    const { prefill } = rulePrefill;
    const targetMethod = normalizeRuleMethod(prefill.method);
    const targetPattern = prefill.urlPattern.trim().toLowerCase();

    const existing = rulesRef.current.find(
      (r) =>
        normalizeRuleMethod(r.method) === targetMethod &&
        r.urlPattern.trim().toLowerCase() === targetPattern
    );

    setDeletingRuleId(null);

    if (existing) {
      setShowAddForm(false);
      setEditingRuleId(existing.id);
      setEditName(existing.name);
      setEditMethod(targetMethod);
      setEditPattern(existing.urlPattern);
      setEditDelay(existing.delayMs);
      setEditStatusDraft(createDraftFromStatus(prefill.mockStatus));
      setEditMockBody(prefill.mockBody || existing.mockBody || '');
      setEditPatternError('');
      onNotify?.(`Opened existing ${targetMethod} rule with captured response`);
      requestAnimationFrame(() => {
        editRowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    } else {
      setEditingRuleId(null);
      setShowAddForm(true);
      setNewRuleName(prefill.name);
      setNewMethod(targetMethod);
      setNewPattern(prefill.urlPattern);
      setPatternError('');
      setNewDelay(prefill.delayMs);
      setNewStatusDraft(createDraftFromStatus(prefill.mockStatus));
      setNewMockBody(prefill.mockBody);
      onNotify?.(`Pre-filled ${targetMethod} mock rule from trace — review & save`);
      requestAnimationFrame(() => {
        addFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }

    onConsumePrefill?.();
  }, [rulePrefill, onConsumePrefill, onNotify]);

  const startEdit = (rule: LatencyRule) => {
    setEditingRuleId(rule.id);
    setEditName(rule.name);
    setEditMethod(normalizeRuleMethod(rule.method));
    setEditPattern(rule.urlPattern);
    setEditDelay(rule.delayMs);
    setEditStatusDraft(createDraftFromStatus(rule.mockStatus));
    setEditMockBody(rule.mockBody ?? '');
    setEditPatternError('');
    setDeletingRuleId(null);
  };

  const cancelEdit = () => {
    setEditingRuleId(null);
    setEditMethod('ALL');
    setEditStatusDraft({ ...DEFAULT_MOCK_STATUS_DRAFT });
    setEditMockBody('');
    setEditPatternError('');
  };

  const handleSaveEdit = (id: string) => {
    const trimmedPattern = editPattern.trim();
    if (!trimmedPattern) {
      setEditPatternError('URL pattern is required.');
      return;
    }

    const targetMethod = normalizeRuleMethod(editMethod);
    const duplicate = rules.find(
      (r) =>
        r.id !== id &&
        normalizeRuleMethod(r.method) === targetMethod &&
        r.urlPattern.trim().toLowerCase() === trimmedPattern.toLowerCase()
    );
    if (duplicate) {
      setEditPatternError(`${targetMethod} pattern already used by "${duplicate.name}".`);
      return;
    }

    const statusResult = validateAndResolveMockStatus(editStatusDraft, setEditStatusDraft);
    if (!statusResult.ok) return;

    const resolvedStatus = statusResult.mockStatus;
    const resolvedBody =
      resolvedStatus && !NULL_BODY_STATUSES.has(resolvedStatus)
        ? editMockBody.trim() || undefined
        : undefined;

    const next = rules.map((r) =>
      r.id === id
        ? {
            ...r,
            name: editName.trim() || `Throttle ${trimmedPattern}`,
            method: targetMethod,
            urlPattern: trimmedPattern,
            delayMs: Number(editDelay) || 0,
            mockStatus: resolvedStatus,
            mockBody: resolvedBody,
          }
        : r
    );
    onUpdateRules(next);
    onNotify?.(`Rule updated: ${editName.trim() || trimmedPattern}`);
    setEditingRuleId(null);
    setEditMethod('ALL');
    setEditStatusDraft({ ...DEFAULT_MOCK_STATUS_DRAFT });
    setEditPatternError('');
  };

  const handleToggleRule = (id: string) => {
    const next = rules.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r));
    onUpdateRules(next);
    const toggled = next.find((r) => r.id === id);
    onNotify?.(`Latency rule "${toggled?.name}" is now ${toggled?.enabled ? 'ACTIVE' : 'DISABLED'}`);
  };

  const handleDeleteRule = (id: string) => {
    const next = rules.filter((r) => r.id !== id);
    onUpdateRules(next);
    onNotify?.('Latency rule removed');
  };

  const handleAddRule = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedPattern = newPattern.trim();
    if (!trimmedPattern) return;

    const targetMethod = normalizeRuleMethod(newMethod);
    // Ensure method + URL pattern pairs are unique
    const existing = rules.find(
      (r) =>
        normalizeRuleMethod(r.method) === targetMethod &&
        r.urlPattern.trim().toLowerCase() === trimmedPattern.toLowerCase()
    );
    if (existing) {
      setPatternError(`A ${targetMethod} rule for "${trimmedPattern}" already exists ("${existing.name}").`);
      onNotify?.(`Duplicate rule: a ${targetMethod} rule for "${trimmedPattern}" is already configured.`);
      return;
    }

    const statusResult = validateAndResolveMockStatus(newStatusDraft, setNewStatusDraft);
    if (!statusResult.ok) return;

    const resolvedStatus = statusResult.mockStatus;
    const resolvedBody =
      resolvedStatus && !NULL_BODY_STATUSES.has(resolvedStatus)
        ? newMockBody.trim() || undefined
        : undefined;

    const newRule: LatencyRule = {
      id: 'rule_' + Math.random().toString(36).substring(2, 9),
      name: newRuleName.trim() || `Throttle ${trimmedPattern}`,
      method: targetMethod,
      urlPattern: trimmedPattern,
      delayMs: Number(newDelay) || 0,
      enabled: true,
      mockStatus: resolvedStatus,
      mockBody: resolvedBody,
    };

    const next = [...rules, newRule];
    onUpdateRules(next);
    onNotify?.(`Created route throttle rule: ${newRule.name} (+${newRule.delayMs}ms)`);

    setNewRuleName('');
    setNewMethod('ALL');
    setNewPattern('');
    setPatternError('');
    setNewDelay(1500);
    setNewStatusDraft({ ...DEFAULT_MOCK_STATUS_DRAFT });
    setNewMockBody('');
    setShowAddForm(false);
  };

  const handleQuickPreset = (preset: { name: string; pattern: string; delay: number; status?: number; method?: RuleMethodFilter }) => {
    const trimmedPresetPattern = preset.pattern.trim().toLowerCase();
    const presetMethod = normalizeRuleMethod(preset.method);
    const existingIndex = rules.findIndex(
      (r) =>
        normalizeRuleMethod(r.method) === presetMethod &&
        r.urlPattern.trim().toLowerCase() === trimmedPresetPattern
    );

    if (existingIndex !== -1) {
      // Update and activate existing rule to prevent duplicate method+pattern entries
      const next = [...rules];
      next[existingIndex] = {
        ...next[existingIndex],
        name: preset.name,
        method: presetMethod,
        delayMs: preset.delay,
        mockStatus: preset.status,
        enabled: true,
      };
      onUpdateRules(next);
      onNotify?.(`Rule for "${preset.pattern}" already exists`);
    } else {
      const newRule: LatencyRule = {
        id: 'rule_' + Math.random().toString(36).substring(2, 9),
        name: preset.name,
        method: presetMethod,
        urlPattern: preset.pattern,
        delayMs: preset.delay,
        enabled: true,
        mockStatus: preset.status,
      };
      const next = [...rules, newRule];
      onUpdateRules(next);
      onNotify?.(`Added route rule: ${preset.name}`);
    }
  };

  const activeCount = rules.filter((r) => r.enabled).length;

  return (
    <div className="dm-latency-root flex flex-col h-full overflow-y-auto space-y-4 p-4 text-app-text">
      {/* Top Banner (Solid Flat Background, No Gradients) */}
      <div className="dm-latency-banner flex items-center justify-between p-3.5 bg-app-surface border border-app-border rounded-lg">
        <div className="dm-latency-banner-info">
          <div className="dm-latency-banner-title-row flex items-center gap-2">
            <Clock className="dm-latency-banner-icon w-4 h-4 text-app-warning" />
            <h3 className="dm-latency-banner-heading text-xs font-bold uppercase tracking-tight text-app-text">
              Route-Level Latency Throttle
            </h3>
          </div>
          <p className="dm-latency-banner-desc text-xs text-app-muted mt-0.5">
            Add synthetic delay or mock errors to specific API endpoints without throttling the entire browser!
          </p>
        </div>

        <div className="dm-latency-banner-actions flex items-center gap-2">
          <span
            className={`dm-latency-active-badge px-2.5 py-1 rounded text-xs font-bold font-mono border ${
              activeCount > 0
                ? 'bg-app-warning-muted text-app-warning border-app-warning/40'
                : 'bg-app-elevated text-app-muted border-app-border'
            }`}
          >
            {activeCount} Active
          </span>
          <button
            onClick={() => setShowAddForm(!showAddForm)}
            className="dm-latency-new-rule-btn flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold bg-app-primary hover:bg-app-primary-hover text-white transition-colors"
          >
            <Plus className="dm-latency-new-rule-icon w-3.5 h-3.5" />
            <span className="dm-latency-new-rule-label">New Rule</span>
          </button>
        </div>
      </div>

      {/* Quick Add Presets (Solid Cards) */}
      <div className="dm-latency-presets-section">
        <span className="dm-latency-presets-heading text-[11px] font-bold text-app-muted uppercase tracking-wider block mb-2">
          Quick Throttle &amp; Error Presets
        </span>
        <div className="dm-latency-presets-grid grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <button
            onClick={() =>
              handleQuickPreset({
                name: 'Slow Users API (+2000ms)',
                pattern: '*users*',
                delay: 2000,
              })
            }
            className="dm-latency-preset-card p-2.5 bg-app-surface hover:bg-app-elevated border border-app-border hover:border-app-border-focus rounded-lg text-left transition-all text-xs"
          >
            <div className="dm-latency-preset-card-header flex items-center justify-between mb-1">
              <span className="dm-latency-preset-title font-bold text-app-text">Users API Delay</span>
              <span className="dm-latency-preset-delay-badge text-[10px] font-mono text-app-warning font-bold">+2000ms</span>
            </div>
            <p className="dm-latency-preset-pattern text-[11px] text-app-muted font-mono">*users*</p>
          </button>

          <button
            onClick={() =>
              handleQuickPreset({
                name: 'Simulate 500 Server Error',
                pattern: '*checkout*',
                delay: 800,
                status: 500,
              })
            }
            className="dm-latency-preset-card p-2.5 bg-app-surface hover:bg-app-elevated border border-app-border hover:border-app-border-focus rounded-lg text-left transition-all text-xs"
          >
            <div className="dm-latency-preset-card-header flex items-center justify-between mb-1">
              <span className="dm-latency-preset-title font-bold text-app-danger">500 Server Chaos</span>
              <span className="dm-latency-preset-delay-badge text-[10px] font-mono text-app-danger font-bold">500 ERR</span>
            </div>
            <p className="dm-latency-preset-pattern text-[11px] text-app-muted font-mono">*checkout*</p>
          </button>

          <button
            onClick={() =>
              handleQuickPreset({
                name: 'Simulate 429 Rate Limit',
                pattern: '*auth*',
                delay: 1200,
                status: 429,
              })
            }
            className="dm-latency-preset-card p-2.5 bg-app-surface hover:bg-app-elevated border border-app-border hover:border-app-border-focus rounded-lg text-left transition-all text-xs"
          >
            <div className="dm-latency-preset-card-header flex items-center justify-between mb-1">
              <span className="dm-latency-preset-title font-bold text-app-warning">429 Rate Limit</span>
              <span className="dm-latency-preset-delay-badge text-[10px] font-mono text-app-warning font-bold">429 LIMIT</span>
            </div>
            <p className="dm-latency-preset-pattern text-[11px] text-app-muted font-mono">*auth*</p>
          </button>
        </div>
      </div>

      {/* Add New Rule Form */}
      {showAddForm && (
        <form
          ref={addFormRef}
          onSubmit={handleAddRule}
          className="dm-latency-add-form p-4 bg-app-surface rounded-lg border border-app-border-focus space-y-3.5"
        >
          <div className="dm-latency-form-header flex items-center justify-between">
            <h4 className="dm-latency-form-title text-xs font-bold text-app-text uppercase">Create Route Rule</h4>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="dm-latency-form-cancel text-app-muted hover:text-app-text text-xs"
            >
              Cancel
            </button>
          </div>

          <div className="dm-latency-form-row-1 grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="dm-latency-name-field sm:col-span-4">
              <label className="dm-latency-name-label text-[11px] font-semibold text-app-muted block mb-1">
                Rule Name
              </label>
              <input
                type="text"
                value={newRuleName}
                onChange={(e) => setNewRuleName(e.target.value)}
                placeholder="e.g. Slow Profile Service"
                className="dm-latency-name-input w-full px-3 py-1.5 text-xs bg-app-bg border border-app-border rounded text-app-text focus:outline-none focus:border-app-border-focus"
              />
            </div>

            <div className="dm-latency-method-field sm:col-span-3">
              <label className="dm-latency-method-label text-[11px] font-semibold text-app-muted block mb-1">
                HTTP Method
              </label>
              <select
                value={newMethod}
                onChange={(e) => {
                  setNewMethod(e.target.value as RuleMethodFilter);
                  if (patternError) setPatternError('');
                }}
                className="dm-latency-method-select w-full px-2.5 py-1.5 text-xs font-mono bg-app-bg border border-app-border rounded text-app-text focus:outline-none focus:border-app-border-focus"
              >
                {HTTP_METHOD_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="dm-latency-pattern-field sm:col-span-5">
              <label className="dm-latency-pattern-label text-[11px] font-semibold text-app-muted block mb-1">
                URL Pattern / Substring / Glob
              </label>
              <input
                type="text"
                required
                value={newPattern}
                onChange={(e) => {
                  setNewPattern(e.target.value);
                  if (patternError) setPatternError('');
                }}
                placeholder="e.g. */users* or /api/v1/data"
                className={`dm-latency-pattern-input w-full px-3 py-1.5 text-xs bg-app-bg border rounded text-app-text font-mono focus:outline-none ${
                  patternError
                    ? 'border-app-danger focus:border-app-danger'
                    : 'border-app-border focus:border-app-border-focus'
                }`}
              />
              {patternError && (
                <p className="dm-latency-pattern-error text-[11px] text-app-danger font-medium mt-1">
                  ⚠️ {patternError}
                </p>
              )}
            </div>
          </div>

          <div className="dm-latency-form-row-2 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="dm-latency-delay-field">
              <div className="dm-latency-delay-header flex items-center justify-between mb-1">
                <label className="dm-latency-delay-label text-[11px] font-semibold text-app-muted">
                  Synthetic Latency: {newDelay} ms
                </label>
                <div className="dm-latency-delay-presets flex gap-1">
                  {[500, 1500, 3000, 5000].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setNewDelay(d)}
                      className="dm-latency-delay-preset-btn px-1.5 py-0.5 text-[10px] rounded bg-app-bg hover:bg-app-elevated text-app-text font-mono border border-app-border"
                    >
                      {d >= 1000 ? `${d / 1000}s` : `${d}ms`}
                    </button>
                  ))}
                </div>
              </div>
              <input
                type="range"
                min="0"
                max="10000"
                step="100"
                value={newDelay}
                onChange={(e) => setNewDelay(Number(e.target.value))}
                className="dm-latency-delay-slider w-full accent-app-primary"
              />
            </div>

            <div className="dm-latency-mock-status-field">
              <MockStatusSelector
                label="Synthetic Mock Status (Optional)"
                draft={newStatusDraft}
                onChange={setNewStatusDraft}
                selectClassName="dm-latency-mock-status-select"
              />
            </div>
          </div>

          {/* Mock Response Body — only shown when mock status is active */}
          <MockBodyField
            status={newStatusDraft.status}
            value={newMockBody}
            onChange={setNewMockBody}
          />

          <button
            type="submit"
            className="dm-latency-save-btn w-full py-2 bg-app-primary hover:bg-app-primary-hover font-semibold text-xs text-white rounded transition-colors"
          >
            Save &amp; Activate Latency Rule
          </button>
        </form>
      )}

      {/* Rules List */}
      <div className="dm-latency-rules-list space-y-2">
        <div className="dm-latency-rules-list-header flex items-center justify-between">
          <span className="dm-latency-rules-list-title text-xs font-bold text-app-text">Configured Route Rules</span>
          <span className="dm-latency-rules-count text-[11px] text-app-muted font-mono">{rules.length} total</span>
        </div>

        {rules.length === 0 ? (
          <div className="dm-latency-empty-state p-8 text-center bg-app-surface rounded-lg border border-app-border text-app-muted text-xs">
            <Sliders className="dm-latency-empty-icon w-8 h-8 mx-auto mb-2 opacity-40 text-app-faint" />
            <p className="dm-latency-empty-primary font-semibold text-app-text">No route latency rules configured.</p>
            <p className="dm-latency-empty-hint text-[11px] mt-1 text-app-muted">
              Click &quot;+ New Rule&quot; or choose a quick preset above.
            </p>
          </div>
        ) : (
          rules.map((rule) => (
            <div
              key={rule.id}
              className={`dm-latency-rule-row rounded-lg border transition-all ${
                rule.enabled
                  ? 'bg-app-surface border-app-border'
                  : 'bg-app-bg border-app-border/60 opacity-60'
              }`}
            >
              {/* ── View mode ── */}
              {editingRuleId !== rule.id ? (
                <div className="flex items-center justify-between gap-3 p-3.5">
                  <div className="dm-latency-rule-info flex items-center gap-3 min-w-0">
                    <button
                      onClick={() => handleToggleRule(rule.id)}
                      className={`dm-latency-toggle-btn p-2 rounded transition-colors border ${
                        rule.enabled
                          ? 'bg-app-success-muted text-app-success border-app-success/40'
                          : 'bg-app-bg text-app-muted border-app-border'
                      }`}
                      title={rule.enabled ? 'Click to disable' : 'Click to enable'}
                    >
                      <Power className="dm-latency-toggle-icon w-4 h-4" />
                    </button>

                    <div className="dm-latency-rule-details min-w-0">
                      <div className="dm-latency-rule-badges flex items-center gap-2 flex-wrap">
                        {(() => {
                          const ruleMethod = normalizeRuleMethod(rule.method);
                          return (
                            <span
                              className={`dm-latency-method-badge px-1.5 py-0.2 rounded text-[10px] font-mono font-bold border ${getMethodBadgeClasses(
                                ruleMethod
                              )}`}
                              title={
                                ruleMethod === 'ALL'
                                  ? 'Matches all HTTP methods'
                                  : `Matches ${ruleMethod} requests only`
                              }
                            >
                              {ruleMethod}
                            </span>
                          );
                        })()}
                        <span className="dm-latency-rule-name text-xs font-bold text-app-text truncate">
                          {rule.name}
                        </span>
                        <span className="dm-latency-delay-badge px-2 py-0.2 rounded text-[10px] font-mono font-bold bg-app-warning-muted text-app-warning border border-app-warning/40">
                          +{rule.delayMs}ms
                        </span>
                        {rule.mockStatus && (
                          <span
                            className={`dm-latency-mock-badge px-2 py-0.2 rounded text-[10px] font-mono font-bold border ${getMockBadgeClasses(
                              rule.mockStatus
                            )}`}
                          >
                            {rule.mockStatus} MOCK
                          </span>
                        )}
                        {rule.mockBody && (
                          <span
                            className="dm-latency-mockbody-badge px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-app-elevated text-app-muted border border-app-border"
                            title={rule.mockBody}
                          >
                            custom body
                          </span>
                        )}
                      </div>
                      <span className="dm-latency-rule-pattern font-mono text-[11px] text-app-muted truncate block mt-0.5">
                        {rule.urlPattern}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {/* Edit button */}
                    <button
                      onClick={() => startEdit(rule)}
                      className="dm-latency-edit-btn p-1.5 rounded text-app-muted hover:text-app-primary hover:bg-app-elevated transition-colors"
                      title="Edit rule"
                    >
                      <Pencil className="dm-latency-edit-icon w-4 h-4" />
                    </button>

                    {/* Delete / confirm */}
                    {deletingRuleId === rule.id ? (
                      <div className="dm-latency-delete-confirm-group flex items-center gap-1.5 px-2 py-1 bg-app-danger-muted border border-app-danger/40 rounded text-xs animate-in fade-in duration-100">
                        <span className="dm-latency-delete-confirm-prompt text-[11px] text-app-danger font-semibold">
                          Delete?
                        </span>
                        <button
                          onClick={() => { handleDeleteRule(rule.id); setDeletingRuleId(null); }}
                          className="dm-latency-delete-confirm-yes px-2 py-0.5 rounded text-[10px] font-bold bg-app-danger text-white hover:bg-app-danger/90 transition-colors"
                        >
                          Yes
                        </button>
                        <button
                          onClick={() => setDeletingRuleId(null)}
                          className="dm-latency-delete-confirm-cancel px-1.5 py-0.5 rounded text-[10px] text-app-muted hover:text-app-text transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => setDeletingRuleId(rule.id)}
                        className="dm-latency-delete-btn p-1.5 rounded text-app-muted hover:text-app-danger hover:bg-app-elevated transition-colors"
                        title="Delete rule"
                      >
                        <Trash2 className="dm-latency-delete-icon w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                /* ── Edit mode ── */
                <div ref={editRowRef} className="dm-latency-edit-form p-3.5 space-y-3">
                  <div className="flex items-center justify-between mb-0.5">
                    <span className="text-[11px] font-bold text-app-primary uppercase tracking-wider">Editing Rule</span>
                    <button onClick={cancelEdit} className="text-app-muted hover:text-app-text transition-colors">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Name + Method + Pattern */}
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                    <div className="sm:col-span-4">
                      <label className="text-[11px] font-semibold text-app-muted block mb-1">Rule Name</label>
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        placeholder="e.g. Slow Profile Service"
                        className="w-full px-3 py-1.5 text-xs bg-app-bg border border-app-border rounded text-app-text focus:outline-none focus:border-app-border-focus"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="text-[11px] font-semibold text-app-muted block mb-1">HTTP Method</label>
                      <select
                        value={editMethod}
                        onChange={(e) => {
                          setEditMethod(e.target.value as RuleMethodFilter);
                          if (editPatternError) setEditPatternError('');
                        }}
                        className="dm-latency-edit-method-select w-full px-2.5 py-1.5 text-xs font-mono bg-app-bg border border-app-border rounded text-app-text focus:outline-none focus:border-app-border-focus"
                      >
                        {HTTP_METHOD_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-5">
                      <label className="text-[11px] font-semibold text-app-muted block mb-1">URL Pattern</label>
                      <input
                        type="text"
                        value={editPattern}
                        onChange={(e) => { setEditPattern(e.target.value); if (editPatternError) setEditPatternError(''); }}
                        placeholder="e.g. */users*"
                        className={`w-full px-3 py-1.5 text-xs bg-app-bg border rounded text-app-text font-mono focus:outline-none ${
                          editPatternError ? 'border-app-danger' : 'border-app-border focus:border-app-border-focus'
                        }`}
                      />
                      {editPatternError && (
                        <p className="text-[11px] text-app-danger mt-1">⚠️ {editPatternError}</p>
                      )}
                    </div>
                  </div>

                  {/* Delay + Mock Status */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[11px] font-semibold text-app-muted">
                          Latency: {editDelay} ms
                        </label>
                        <div className="flex gap-1">
                          {[500, 1500, 3000, 5000].map((d) => (
                            <button
                              key={d}
                              type="button"
                              onClick={() => setEditDelay(d)}
                              className="px-1.5 py-0.5 text-[10px] rounded bg-app-bg hover:bg-app-elevated text-app-text font-mono border border-app-border"
                            >
                              {d >= 1000 ? `${d / 1000}s` : `${d}ms`}
                            </button>
                          ))}
                        </div>
                      </div>
                      <input
                        type="range"
                        min="0"
                        max="10000"
                        step="100"
                        value={editDelay}
                        onChange={(e) => setEditDelay(Number(e.target.value))}
                        className="w-full accent-app-primary"
                      />
                    </div>
                    <div>
                      <MockStatusSelector
                        label="Mock Status"
                        draft={editStatusDraft}
                        onChange={setEditStatusDraft}
                      />
                    </div>
                  </div>

                  {/* Mock Response Body (edit) */}
                  <MockBodyField
                    status={editStatusDraft.status}
                    value={editMockBody}
                    onChange={setEditMockBody}
                    label="Custom Mock Body"
                  />

                  {/* Save / Cancel */}
                  <div className="flex items-center gap-2 pt-0.5">
                    <button
                      onClick={() => handleSaveEdit(rule.id)}
                      className="dm-latency-edit-save-btn flex items-center gap-1.5 px-3 py-1.5 bg-app-primary hover:bg-app-primary-hover text-white text-xs font-semibold rounded transition-colors"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Save Changes
                    </button>
                    <button
                      onClick={cancelEdit}
                      className="px-3 py-1.5 text-xs text-app-muted hover:text-app-text rounded border border-app-border hover:bg-app-elevated transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
