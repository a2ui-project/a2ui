/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  addons,
  types,
  useChannel,
  useParameter,
  useStorybookApi,
  useStorybookState,
} from 'storybook/manager-api';
import {type StorybookTheme, useTheme} from 'storybook/theming/emotion';

import {ADDON_ID, CHANNEL_EVENTS, DOCS_ACTIONS_TOOL_ID, PANEL_ID} from './constants.js';
import {isA2uiDisabledForParameters, isA2uiEnabledForParameters} from './core/story-parameters.js';
import type {A2uiActionLogEntry, A2uiInspectorState} from './core/surface-controller.js';
import {AddonPanel, Badge, Button, PopoverProvider} from './storybook-internals-manager.js';
import type {A2uiPreviewParameters} from './viewports.js';

interface InspectorPanelProps {
  active: boolean;
}

interface InspectorPalette {
  borderColor: string;
  surfaceBg: string;
  mutedBg: string;
  textColor: string;
  mutedText: string;
  accentColor: string;
  dangerColor: string;
  monoFont: string;
  baseFont: string;
}

interface ActionLogListProps {
  entries: readonly A2uiActionLogEntry[];
  emptyMessage: string;
  palette: InspectorPalette;
  dataAttr: 'data-a2ui-actions-log' | 'data-a2ui-docs-actions-log';
  maxHeight: string;
  minHeight?: string;
  bordered?: boolean;
}

const DOCS_ACTION_TOAST_DURATION_MS = 4500;
const MAX_DOCS_ACTION_ENTRIES = 50;

const INITIAL_STATE: A2uiInspectorState = {
  wireJson: '[]',
  dataModelJson: '{}',
  error: '',
  catalogIds: [],
  catalogs: [],
  appliedCount: 0,
  totalCount: 0,
  actions: [],
};

function getInspectorPalette(theme: StorybookTheme): InspectorPalette {
  return {
    borderColor: theme.appBorderColor,
    surfaceBg: theme.background.content,
    mutedBg: theme.background.app,
    textColor: theme.color.defaultText,
    mutedText: theme.color.mediumdark,
    accentColor: theme.color.secondary,
    dangerColor: theme.color.negative,
    monoFont: theme.typography.fonts.mono,
    baseFont: theme.typography.fonts.base,
  };
}

function RewindIcon(): React.ReactElement {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
      <rect x="1" y="2" width="1.5" height="8" rx="0.5" />
      <path d="M7.2 2.3a.5.5 0 0 0-.8-.4L2.9 5.6a.5.5 0 0 0 0 .8l3.5 3.7a.5.5 0 0 0 .8-.4V2.3Z" />
      <path d="M11 2.3a.5.5 0 0 0-.8-.4L6.7 5.6a.5.5 0 0 0 0 .8l3.5 3.7a.5.5 0 0 0 .8-.4V2.3Z" />
    </svg>
  );
}

function StepForwardIcon(): React.ReactElement {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
      <path d="M2 2.3a.5.5 0 0 1 .8-.4l4.7 3.7a.5.5 0 0 1 0 .8L2.8 10.1a.5.5 0 0 1-.8-.4V2.3Z" />
      <rect x="8.8" y="2" width="1.7" height="8" rx="0.5" />
    </svg>
  );
}

function PlayAllIcon(): React.ReactElement {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
      <path d="M1 2.3a.5.5 0 0 1 .8-.4l3.5 3.7a.5.5 0 0 1 0 .8L1.8 10.1a.5.5 0 0 1-.8-.4V2.3Z" />
      <path d="M5.5 2.3a.5.5 0 0 1 .8-.4l4.5 3.7a.5.5 0 0 1 0 .8l-4.5 3.7a.5.5 0 0 1-.8-.4V2.3Z" />
    </svg>
  );
}

interface BoltIconProps {
  color?: string;
}

function BoltIcon({color}: BoltIconProps): React.ReactElement {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill={color ?? 'currentColor'}
      aria-hidden="true"
    >
      <path d="M9.3 1.2a.6.6 0 0 0-1.08-.3L3.1 8.15a.6.6 0 0 0 .49.95H7.3l-.6 5.7a.6.6 0 0 0 1.08.42l5.12-7.37a.6.6 0 0 0-.49-.95H8.7l.6-5.7Z" />
    </svg>
  );
}

function formatPayloadPreview(payload: unknown): string {
  if (payload === undefined || payload === null) {
    return 'Click to view in A2UI Actions';
  }
  try {
    const serialized = JSON.stringify(payload);
    if (!serialized || serialized === '{}') {
      return 'Click to view in A2UI Actions';
    }
    return serialized.length > 100 ? `${serialized.slice(0, 97)}…` : serialized;
  } catch {
    return 'Click to view in A2UI Actions';
  }
}

function formatPayloadJson(payload: unknown): string {
  try {
    return JSON.stringify(payload ?? {}, null, 2);
  } catch {
    return String(payload);
  }
}

function ActionLogList({
  entries,
  emptyMessage,
  palette,
  dataAttr,
  maxHeight,
  minHeight,
  bordered = false,
}: ActionLogListProps): React.ReactElement {
  return (
    <div
      {...{[dataAttr]: ''}}
      style={{
        flex: '1 1 auto',
        ...(minHeight ? {minHeight} : {}),
        maxHeight,
        overflowY: 'auto',
        padding: '8px',
        ...(bordered ? {borderRadius: '6px', border: `1px solid ${palette.borderColor}`} : {}),
        background: palette.mutedBg,
        fontFamily: palette.monoFont,
        fontSize: '11px',
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
      }}
    >
      {entries.length === 0 ? (
        <div style={{color: palette.mutedText, fontFamily: palette.baseFont}}>{emptyMessage}</div>
      ) : (
        entries.map(entry => (
          <div
            key={entry.id}
            style={{
              padding: '6px 8px',
              borderRadius: '4px',
              border: `1px solid ${entry.kind === 'error' ? palette.dangerColor : palette.borderColor}`,
              background: palette.surfaceBg,
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: '6px',
                marginBottom: '4px',
              }}
            >
              <span
                style={{
                  fontWeight: 700,
                  color: entry.kind === 'error' ? palette.dangerColor : palette.accentColor,
                }}
              >
                [{entry.kind.toUpperCase()}] {entry.name}
                {entry.sourceComponentId ? ` (${entry.sourceComponentId})` : ''}
              </span>
              <span style={{color: palette.mutedText}}>{entry.timestamp}</span>
            </div>
            <pre style={{margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word'}}>
              {formatPayloadJson(entry.payload)}
            </pre>
          </div>
        ))
      )}
    </div>
  );
}

function A2uiInspectorPanel({active}: InspectorPanelProps): React.ReactElement {
  const {storyId, refId} = useStorybookState();
  const theme = useTheme() as StorybookTheme;
  const [state, setState] = useState<A2uiInspectorState>(INITIAL_STATE);
  const [wireDraft, setWireDraft] = useState<string>('[]');
  const [wireDirty, setWireDirty] = useState<boolean>(false);
  const [dataModelDraft, setDataModelDraft] = useState<string>('{}');
  const [dataModelError, setDataModelError] = useState<string>('');
  const [showCatalogInfo, setShowCatalogInfo] = useState<boolean>(false);

  const wireFocusedRef = useRef<boolean>(false);
  const wireDirtyRef = useRef<boolean>(false);
  const dataModelFocusedRef = useRef<boolean>(false);
  const dataModelErrorRef = useRef<boolean>(false);

  wireDirtyRef.current = wireDirty;
  dataModelErrorRef.current = Boolean(dataModelError);

  const emit = useChannel({
    [CHANNEL_EVENTS.STATE]: (nextState: A2uiInspectorState) => {
      setState(nextState);
      if (!wireFocusedRef.current && !wireDirtyRef.current) {
        setWireDraft(nextState.wireJson);
      }
      if (!dataModelFocusedRef.current && !dataModelErrorRef.current) {
        setDataModelDraft(nextState.dataModelJson);
        setDataModelError('');
      }
    },
  });

  useEffect(() => {
    wireFocusedRef.current = false;
    wireDirtyRef.current = false;
    dataModelFocusedRef.current = false;
    dataModelErrorRef.current = false;
    setState(INITIAL_STATE);
    setWireDraft('[]');
    setWireDirty(false);
    setDataModelDraft('{}');
    setDataModelError('');
  }, [storyId, refId]);

  useEffect(() => {
    if (active) {
      emit(CHANNEL_EVENTS.REQUEST_STATE);
    }
  }, [storyId, refId, active, emit]);

  const handleApplyWireJson = (): void => {
    wireDirtyRef.current = false;
    setWireDirty(false);
    emit(CHANNEL_EVENTS.APPLY_JSON, wireDraft);
  };

  const handleResetWireJson = (): void => {
    wireFocusedRef.current = false;
    wireDirtyRef.current = false;
    setWireDirty(false);
    emit(CHANNEL_EVENTS.RESET);
  };

  const handleStepReset = (): void => {
    emit(CHANNEL_EVENTS.STEP_RESET);
  };

  const handleStepNext = (): void => {
    emit(CHANNEL_EVENTS.STEP_NEXT);
  };

  const handleApplyAll = (): void => {
    emit(CHANNEL_EVENTS.APPLY_ALL);
  };

  const handleDataModelChange = (value: string): void => {
    setDataModelDraft(value);
    try {
      JSON.parse(value);
      dataModelErrorRef.current = false;
      setDataModelError('');
      emit(CHANNEL_EVENTS.SET_DATA_MODEL, value);
    } catch (err) {
      dataModelErrorRef.current = true;
      setDataModelError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDataModelBlur = (): void => {
    dataModelFocusedRef.current = false;
    try {
      const parsed: unknown = JSON.parse(dataModelDraft);
      setDataModelDraft(JSON.stringify(parsed, null, 2));
      dataModelErrorRef.current = false;
      setDataModelError('');
    } catch {
      // Keep invalid draft visible until user fixes it.
      dataModelErrorRef.current = true;
    }
  };

  const handleClearActions = (): void => {
    emit(CHANNEL_EVENTS.CLEAR_ACTIONS);
  };

  const palette = getInspectorPalette(theme);
  const {
    borderColor,
    surfaceBg,
    mutedBg,
    textColor,
    mutedText,
    accentColor,
    dangerColor,
    monoFont,
    baseFont,
  } = palette;

  const buttonStyle: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '3px 8px',
    fontSize: '11px',
    fontWeight: 600,
    fontFamily: baseFont,
    borderRadius: '4px',
    border: `1px solid ${borderColor}`,
    background: surfaceBg,
    color: textColor,
    cursor: 'pointer',
  };

  const disabledButtonStyle: React.CSSProperties = {
    ...buttonStyle,
    opacity: 0.45,
    cursor: 'not-allowed',
  };

  const primaryButtonStyle: React.CSSProperties = {
    ...buttonStyle,
    background: accentColor,
    borderColor: accentColor,
    color: '#ffffff',
  };

  const textareaStyle: React.CSSProperties = {
    width: '100%',
    flex: '1 1 auto',
    minHeight: '180px',
    padding: '8px',
    fontFamily: monoFont,
    fontSize: '11.5px',
    lineHeight: 1.45,
    color: textColor,
    background: mutedBg,
    border: `1px solid ${borderColor}`,
    borderRadius: '6px',
    resize: 'vertical',
    boxSizing: 'border-box',
  };

  const columnStyle: React.CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    minWidth: 0,
    minHeight: '220px',
  };

  const columnHeaderStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '6px',
    minHeight: '24px',
  };

  const canRewind = state.appliedCount > 0;
  const canStep = state.appliedCount < state.totalCount;

  return (
    <AddonPanel active={active}>
      <div
        data-a2ui-inspector
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
          padding: '10px 12px',
          height: '100%',
          boxSizing: 'border-box',
          fontFamily: baseFont,
          fontSize: '12px',
          color: textColor,
          background: surfaceBg,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '8px',
            paddingBottom: '8px',
            borderBottom: `1px solid ${borderColor}`,
          }}
        >
          <div style={{display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap'}}>
            <strong style={{fontSize: '12px'}}>Catalogs:</strong>
            <span style={{fontFamily: monoFont, fontSize: '11px', color: mutedText}}>
              {state.catalogIds.join(', ') || '(none)'}
            </span>
            {state.catalogs.length > 0 ? (
              <button
                type="button"
                style={buttonStyle}
                aria-expanded={showCatalogInfo}
                onClick={() => setShowCatalogInfo(prev => !prev)}
              >
                {showCatalogInfo ? 'Hide Catalog Info' : 'Catalog Info'}
              </button>
            ) : null}
          </div>

          <div
            style={{display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap'}}
            role="group"
            aria-label="A2UI message stream controls"
          >
            <strong style={{fontSize: '12px'}}>A2UI Messages:</strong>
            <span
              data-a2ui-message-count
              style={{
                fontFamily: monoFont,
                fontSize: '11px',
                fontVariantNumeric: 'tabular-nums',
                color: textColor,
                padding: '2px 6px',
                borderRadius: '4px',
                border: `1px solid ${borderColor}`,
                background: mutedBg,
              }}
            >
              {state.appliedCount} / {state.totalCount}
            </span>
            <button
              type="button"
              style={canRewind ? buttonStyle : disabledButtonStyle}
              aria-label="Reset A2UI messages"
              title="Rewind stream to 0 messages"
              disabled={!canRewind}
              onClick={handleStepReset}
            >
              <RewindIcon />
              <span>Reset</span>
            </button>
            <button
              type="button"
              style={canStep ? buttonStyle : disabledButtonStyle}
              aria-label="Apply next A2UI message"
              title="Apply next message in stream"
              disabled={!canStep}
              onClick={handleStepNext}
            >
              <StepForwardIcon />
              <span>Next</span>
            </button>
            <button
              type="button"
              style={canStep ? buttonStyle : disabledButtonStyle}
              aria-label="Apply all remaining A2UI messages"
              title="Apply all remaining messages"
              disabled={!canStep}
              onClick={handleApplyAll}
            >
              <PlayAllIcon />
              <span>Play All</span>
            </button>
          </div>
        </div>

        {showCatalogInfo && state.catalogs.length > 0 ? (
          <div
            data-a2ui-catalog-info
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              padding: '8px 10px',
              borderRadius: '6px',
              border: `1px solid ${borderColor}`,
              background: mutedBg,
              fontSize: '11.5px',
            }}
          >
            {state.catalogs.map(cat => (
              <div key={cat.id} style={{display: 'flex', flexDirection: 'column', gap: '2px'}}>
                <div>
                  <strong>{cat.title ?? cat.id}</strong>{' '}
                  <span style={{color: mutedText}}>
                    (v{cat.protocolVersion}, {cat.componentCount} components, {cat.functions.length}{' '}
                    functions)
                  </span>
                </div>
                <div style={{fontFamily: monoFont, fontSize: '11px', color: mutedText}}>
                  {cat.id}
                </div>
                {cat.functions.length > 0 ? (
                  <div style={{fontFamily: monoFont, fontSize: '11px'}}>
                    Functions: {cat.functions.join(', ')}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}

        {state.error ? (
          <div
            role="alert"
            data-a2ui-inspector-error
            style={{
              padding: '6px 10px',
              borderRadius: '6px',
              border: `1px solid ${dangerColor}`,
              color: dangerColor,
              fontFamily: monoFont,
              fontSize: '11.5px',
            }}
          >
            {state.error}
          </div>
        ) : null}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
            gap: '12px',
            flex: '1 1 auto',
            minHeight: 0,
          }}
        >
          <section style={columnStyle} aria-label="Wire Payload JSON">
            <div style={columnHeaderStyle}>
              <strong>Wire Payload JSON</strong>
              <div style={{display: 'flex', gap: '6px'}}>
                <button
                  type="button"
                  style={wireDirty ? primaryButtonStyle : buttonStyle}
                  onClick={handleApplyWireJson}
                >
                  Apply JSON
                </button>
                <button
                  type="button"
                  style={buttonStyle}
                  title="Restore the story's original Wire Payload JSON"
                  onClick={handleResetWireJson}
                >
                  Reset JSON
                </button>
              </div>
            </div>
            <textarea
              aria-label="A2UI Wire Payload JSON"
              data-a2ui-wire-json
              spellCheck={false}
              style={textareaStyle}
              value={wireDraft}
              onFocus={() => {
                wireFocusedRef.current = true;
              }}
              onBlur={() => {
                wireFocusedRef.current = false;
              }}
              onChange={event => {
                setWireDraft(event.target.value);
                setWireDirty(true);
              }}
            />
          </section>

          <section style={columnStyle} aria-label="Data Model">
            <div style={columnHeaderStyle}>
              <strong>Data Model</strong>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 600,
                  color: dataModelError ? dangerColor : accentColor,
                }}
              >
                {dataModelError ? 'Invalid JSON' : 'Live'}
              </span>
            </div>
            {dataModelError ? (
              <div
                role="alert"
                style={{
                  fontFamily: monoFont,
                  fontSize: '11px',
                  color: dangerColor,
                }}
              >
                {dataModelError}
              </div>
            ) : null}
            <textarea
              aria-label="A2UI Data Model JSON"
              data-a2ui-data-model
              spellCheck={false}
              style={textareaStyle}
              value={dataModelDraft}
              onFocus={() => {
                dataModelFocusedRef.current = true;
              }}
              onBlur={handleDataModelBlur}
              onChange={event => handleDataModelChange(event.target.value)}
            />
          </section>

          <section style={columnStyle} aria-label="Actions and Errors">
            <div style={columnHeaderStyle}>
              <strong>Actions &amp; Errors ({state.actions.length})</strong>
              <button
                type="button"
                style={state.actions.length > 0 ? buttonStyle : disabledButtonStyle}
                disabled={state.actions.length === 0}
                onClick={handleClearActions}
              >
                Clear
              </button>
            </div>
            <ActionLogList
              entries={state.actions}
              emptyMessage="No actions dispatched yet."
              palette={palette}
              dataAttr="data-a2ui-actions-log"
              minHeight="180px"
              maxHeight="320px"
              bordered
            />
          </section>
        </div>
      </div>
    </AddonPanel>
  );
}

function A2uiDocsActionsTool(): React.ReactElement | null {
  const api = useStorybookApi();
  const {storyId, refId, viewMode} = useStorybookState();
  const a2uiParam = useParameter<A2uiPreviewParameters | undefined>('a2ui');
  const theme = useTheme() as StorybookTheme;
  const palette = getInspectorPalette(theme);
  const [actions, setActions] = useState<A2uiActionLogEntry[]>([]);
  const [open, setOpen] = useState<boolean>(false);
  const [hasRuntimeSurface, setHasRuntimeSurface] = useState<boolean>(false);

  const explicitlyDisabled = isA2uiDisabledForParameters(a2uiParam);
  const openRef = useRef<boolean>(false);
  const viewModeRef = useRef<string | undefined>(viewMode);
  const disabledRef = useRef<boolean>(explicitlyDisabled);
  const notificationSeqRef = useRef<number>(0);
  const activeNotificationIdRef = useRef<string | undefined>(undefined);

  openRef.current = open;
  viewModeRef.current = viewMode;
  disabledRef.current = explicitlyDisabled;

  const clearToast = useCallback((): void => {
    if (activeNotificationIdRef.current) {
      api.clearNotification(activeNotificationIdRef.current);
      activeNotificationIdRef.current = undefined;
    }
  }, [api]);

  useEffect(() => {
    setActions([]);
    setOpen(false);
    setHasRuntimeSurface(false);
    clearToast();
  }, [storyId, refId, clearToast]);

  useEffect(() => {
    if (explicitlyDisabled) {
      setOpen(false);
      clearToast();
    }
  }, [explicitlyDisabled, clearToast]);

  useEffect(() => clearToast, [clearToast]);

  useChannel(
    {
      [CHANNEL_EVENTS.STATE]: () => {
        if (viewModeRef.current === 'docs' && !disabledRef.current) {
          setHasRuntimeSurface(true);
        }
      },
      [CHANNEL_EVENTS.ACTION]: (entry: A2uiActionLogEntry) => {
        if (viewModeRef.current !== 'docs' || disabledRef.current) {
          return;
        }
        setHasRuntimeSurface(true);
        setActions(prev => [entry, ...prev].slice(0, MAX_DOCS_ACTION_ENTRIES));
        if (!openRef.current) {
          clearToast();
          notificationSeqRef.current += 1;
          const id = `${DOCS_ACTIONS_TOOL_ID}-toast-${notificationSeqRef.current}`;
          activeNotificationIdRef.current = id;
          const label = entry.kind === 'error' ? 'A2UI Error' : 'A2UI Action';
          const sourceSuffix = entry.sourceComponentId ? ` (${entry.sourceComponentId})` : '';
          api.addNotification({
            id,
            duration: DOCS_ACTION_TOAST_DURATION_MS,
            icon: (
              <BoltIcon
                color={entry.kind === 'error' ? palette.dangerColor : palette.accentColor}
              />
            ),
            content: {
              headline: `${label}: ${entry.name}${sourceSuffix}`,
              subHeadline: formatPayloadPreview(entry.payload),
            },
            onClick: ({onDismiss}) => {
              onDismiss();
              activeNotificationIdRef.current = undefined;
              setOpen(true);
            },
          });
        }
      },
    },
    [api, clearToast, palette.accentColor, palette.dangerColor],
  );

  const visible =
    !explicitlyDisabled && (isA2uiEnabledForParameters(a2uiParam) || hasRuntimeSurface);
  if (!visible) {
    return null;
  }

  const hasError = actions.some(entry => entry.kind === 'error');

  const handleClear = (): void => {
    setActions([]);
    clearToast();
  };

  return (
    <PopoverProvider
      ariaLabel="A2UI Actions"
      placement="bottom-end"
      padding={0}
      visible={open}
      onVisibleChange={next => {
        if (next) {
          clearToast();
        }
        setOpen(next);
      }}
      popover={
        <div
          data-a2ui-docs-actions-popover
          style={{
            width: '380px',
            maxWidth: '90vw',
            color: palette.textColor,
            fontSize: '12px',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '8px 12px',
              borderBottom: `1px solid ${palette.borderColor}`,
              background: palette.mutedBg,
            }}
          >
            <strong>A2UI Actions ({actions.length})</strong>
            <button
              type="button"
              disabled={actions.length === 0}
              onClick={handleClear}
              style={{
                padding: '3px 8px',
                borderRadius: '4px',
                border: `1px solid ${palette.borderColor}`,
                background: palette.surfaceBg,
                color: actions.length > 0 ? palette.textColor : palette.mutedText,
                fontSize: '11px',
                fontWeight: 600,
                cursor: actions.length > 0 ? 'pointer' : 'not-allowed',
                opacity: actions.length > 0 ? 1 : 0.55,
              }}
            >
              Clear
            </button>
          </div>
          <ActionLogList
            entries={actions}
            emptyMessage="Interact with any preview on this page to see dispatched A2UI actions."
            palette={palette}
            dataAttr="data-a2ui-docs-actions-log"
            maxHeight="340px"
          />
        </div>
      }
    >
      <Button
        ariaLabel={false}
        variant="ghost"
        padding="small"
        tooltip="Inspect A2UI actions triggered on this Docs page"
      >
        <BoltIcon />
        <span>A2UI Actions</span>
        {actions.length > 0 ? (
          <Badge compact status={hasError ? 'negative' : 'active'}>
            {actions.length}
          </Badge>
        ) : null}
      </Button>
    </PopoverProvider>
  );
}

addons.register(ADDON_ID, () => {
  addons.add(PANEL_ID, {
    type: types.PANEL,
    title: 'A2UI Inspector',
    paramKey: 'a2ui',
    disabled: parameters => !isA2uiEnabledForParameters(parameters?.['a2ui']),
    match: ({viewMode}) => viewMode === 'story',
    render: ({active}) => <A2uiInspectorPanel active={Boolean(active)} />,
  });

  addons.add(DOCS_ACTIONS_TOOL_ID, {
    type: types.TOOL,
    title: 'A2UI Actions',
    match: ({viewMode}) => viewMode === 'docs',
    render: () => <A2uiDocsActionsTool />,
  });
});
