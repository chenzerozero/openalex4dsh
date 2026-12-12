window.__ModuleLoader__.load({
  id: 'openalex4dsh',
  factory(require) {
    const React = require('react');
    const jsx = require('react/jsx-runtime');
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives');

    const NS = 'settings.paperImport';
    const REF = 'OPENALEX_API_KEY';
    const REMOTE_TIMEOUT_MS = 8000;
    // Top-level items list. The previous path (`items/0/top`) put the user id
    // where an item key belongs and answered 404, so the probe only survived
    // because no-cors turns any response into an opaque success.
    const ZOTERO_API_PROBE_URL = 'http://127.0.0.1:23119/api/users/0/items/top?limit=1';
    const MCP_PROBE_TIMEOUT_MS = 4000;
    // Self-update control (host routes registered in index.js).
    const UPDATE_CHECK_URL = '/api/openalex4dsh/update/check';
    const UPDATE_RUN_URL = '/api/openalex4dsh/update/run';
    const UPDATE_CHECK_TIMEOUT_MS = 30000;
    // pnpm add can be slow on a cold store; git pull stays far below this.
    const UPDATE_RUN_TIMEOUT_MS = 330000;

    const zh = {
      title: 'OpenAlex API key',
      description: 'OpenAlex4DSH：论文检索（OpenAlex + OpenReview）/ 单篇深查 / PDF 下载（可入库 Zotero）/ 实体查询；引用仅从 Zotero 文献库生成。Zotero 写入全部经由插件捆绑的 MCP 服务器（openalex4zotero_stdio）。',
      keyLabel: 'OpenAlex API key',
      keyHint: '保存在本部署的凭证存储里，不写入配置文件；框内灰字为当前密钥掩码。输入新 key 按回车即可覆盖保存，下一次检索立即生效。',
      keySet: '已配置',
      keyUnset: '未配置',
      keyPlaceholderEmpty: '粘贴你的 OpenAlex API Key',
      save: '保存',
      mcpTitle: 'Zotero 连接',
      mcpProbe: '检测',
      mcpStatusNone: '未检测',
      mcpStatusProbing: '检测中…',
      mcpStatusOk: 'Zotero 可达',
      mcpStatusFail: 'Zotero 不可达',
      mcpHint: '本插件自带 Zotero MCP（openalex4zotero_stdio），随插件自动挂载，无需配置地址。入库走 paper_download(save_to_zotero) 或 mcp__openalex4zotero_stdio__* 工具。检测目标是 Zotero 本地 API（127.0.0.1:23119）：需要 Zotero 在运行且开启本地 API；写入需 Zotero 8+，首次写入可能弹授权。',
      tabTitle: 'Zotero',
      guideDesc: '文献库浏览、PDF 阅读与高亮标注',
      shortcutLabel: '打开 Zotero 面板',
      shortcutNoSession: '当前没有可打开面板的会话',
      saveHighlights: '保存到 Zotero',
      highlightsUnsavedSuffix: '条高亮未保存',
      saveHighlightsDone: '高亮保存完成',
      saveHighlightsFailed: '保存高亮失败',
      updateTitle: '插件更新',
      updateCheck: '检查更新',
      updateChecking: '检查中…',
      updateRun: '更新',
      updateUpdating: '更新中…',
      updateUpToDate: '已是最新版本',
      updateAvailable: '发现新版本',
      updateAheadOfRegistry: '本地版本领先 npm 最新版',
      updateBadgeAhead: '（领先）',
      updatePendingRestart: '更新已应用，请重载或重启 DSH 使新版本生效。',
      updateFailed: '检查/更新失败',
    };
    const en = {
      title: 'OpenAlex API key',
      description: 'OpenAlex4DSH: paper search (OpenAlex + OpenReview) / single-work deep dive / PDF download (with Zotero filing) / entity lookup; citations come from your Zotero library only. All Zotero writes go through the MCP server bundled with this plugin (openalex4zotero_stdio).',
      keyLabel: 'OpenAlex API key',
      keyHint: 'Stored in this deployment’s credential store, never in configuration files. The grey text is the masked current key; type a new key and press Enter to overwrite it — it takes effect on the next search.',
      keySet: 'Configured',
      keyUnset: 'Not configured',
      keyPlaceholderEmpty: 'Paste your OpenAlex API key',
      save: 'Save',
      mcpTitle: 'Zotero connectivity',
      mcpProbe: 'Probe',
      mcpStatusNone: 'Not probed',
      mcpStatusProbing: 'Probing…',
      mcpStatusOk: 'Zotero reachable',
      mcpStatusFail: 'Zotero unreachable',
      mcpHint: 'This plugin bundles the Zotero MCP server (openalex4zotero_stdio); it is mounted automatically — no address to configure. Filing goes through paper_download(save_to_zotero) or the mcp__openalex4zotero_stdio__* tools. The probe targets the Zotero local API (127.0.0.1:23119): Zotero must be running with the local API enabled; writes need Zotero 8+ and the first write may prompt for authorization.',
      tabTitle: 'Zotero',
      guideDesc: 'Library browsing, PDF reading, and highlight annotations',
      shortcutLabel: 'Open the Zotero panel',
      shortcutNoSession: 'No session is on screen',
      saveHighlights: 'Save to Zotero',
      highlightsUnsavedSuffix: 'unsaved highlight(s)',
      saveHighlightsDone: 'Highlights saved',
      saveHighlightsFailed: 'Saving highlights failed',
      updateTitle: 'Plugin update',
      updateCheck: 'Check update',
      updateChecking: 'Checking…',
      updateRun: 'Update',
      updateUpdating: 'Updating…',
      updateUpToDate: 'Up to date',
      updateAvailable: 'Update available',
      updateAheadOfRegistry: 'Local version is ahead of the npm latest',
      updateBadgeAhead: ' (ahead)',
      updatePendingRestart: 'Update applied; reload or restart DSH to activate it.',
      updateFailed: 'Check/update failed',
    };

    /** Reject if `promise` has not settled within `ms`. */
    function withTimeout(promise, ms, label) {
      let timer;
      const timeout = new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${String(ms)}ms`)), ms);
      });
      return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
    }

    /** Pull one ref's view from a describe payload of any plausible shape. */
    function pickView(boxed, ref) {
      if (boxed === null || typeof boxed !== 'object') return undefined;
      if (typeof boxed.get === 'function') {
        const mapped = boxed.get(ref);
        if (mapped !== undefined) return mapped;
      }
      if (boxed[ref] !== undefined) return boxed[ref];
      if (Array.isArray(boxed)) {
        for (const entry of boxed) {
          if (Array.isArray(entry) && entry[0] === ref) return entry[1];
          if (entry !== null && typeof entry === 'object' && entry.ref === ref) return entry;
        }
      }
      return undefined;
    }

    /**
     * Host-credential operations exposed to the card as plain promise-returning
     * functions. No snapshot store, no hook plumbing: the component owns its
     * state so nothing can silently fail to re-render.
     */
    function createApi(ctx) {
      async function readStatus() {
        try {
          const response = await withTimeout(
            ctx.remote.credentials.describe([REF]),
            REMOTE_TIMEOUT_MS,
            'credentials.describe'
          );
          const failed = response?.ok === false;
          const boxed = failed ? null : (response?.value ?? response);
          const view = pickView(boxed, REF);
          let raw = 'unserializable';
          try {
            raw = JSON.stringify({
              ok: response?.ok,
              boxKeys: boxed !== null && typeof boxed === 'object'
                ? Object.keys(boxed).slice(0, 6)
                : typeof boxed,
              view: view ?? null,
            }).slice(0, 280);
          } catch {
            raw = 'unserializable';
          }
          if (failed) {
            return { error: response.error?.message ?? 'credentials.describe failed', raw };
          }
          return {
            configured: view?.configured ?? false,
            writable: view?.writable ?? true,
            masked: view?.masked ?? '',
            raw,
          };
        } catch (error) {
          return {
            error: error instanceof Error ? error.message : String(error),
            raw: '',
          };
        }
      }
      async function save(value) {
        try {
          await withTimeout(ctx.remote.credentials.set(REF, value), REMOTE_TIMEOUT_MS, 'credentials.set');
          return { saved: true };
        } catch (error) {
          return { saved: false, error: error instanceof Error ? error.message : String(error) };
        }
      }
      return { readStatus, save };
    }

    const styles = {
      wrap: { display: 'flex', flexDirection: 'column', gap: 6 },
      head: { display: 'flex', alignItems: 'center', gap: 8 },
      label: { fontSize: 13, fontWeight: 500, color: 'var(--dsw-alias-label-primary)' },
      badge: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' },
      input: {
        width: '100%',
        boxSizing: 'border-box',
        height: 34,
        border: '0.5px solid var(--dsw-alias-border-l4)',
        outline: 'none',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-layer-3)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        fontSize: 13,
        padding: '0 12px',
      },
      hint: { margin: 0, fontSize: 12, lineHeight: '16px', color: 'var(--dsw-alias-label-tertiary)' },
      desc: { margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' },
      error: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' },
      card: {
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: '12px 14px',
        border: '0.5px solid var(--dsw-alias-border-l4)',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-layer-3)',
      },
      pill: {
        fontSize: 11,
        lineHeight: '18px',
        padding: '0 8px',
        borderRadius: 999,
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-secondary)',
      },
    };

    /** Card shown on the plugin's own settings page (plugins.bundle.config slot). */
    function PaperImportCard(props) {
      const { t, readStatus, save } = props;
      const [status, setStatus] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [draft, setDraft] = React.useState('');
      const [saveError, setSaveError] = React.useState('');
      const [mcpStatus, setMcpStatus] = React.useState('idle');
      const [updateInfo, setUpdateInfo] = React.useState(null);
      const [updateChecking, setUpdateChecking] = React.useState(false);
      const [updateResult, setUpdateResult] = React.useState(null);
      const [updateRunning, setUpdateRunning] = React.useState(false);

      const load = React.useCallback(async () => {
        const result = await readStatus();
        setStatus(result);
        return result;
      }, [readStatus]);

      React.useEffect(() => {
        void load();
        // Retry briefly: the first read can race remote readiness.
        const first = setTimeout(() => { void load(); }, 1200);
        const second = setTimeout(() => { void load(); }, 3000);
        return () => { clearTimeout(first); clearTimeout(second); };
      }, [load]);

      const probeMcp = React.useCallback(async () => {
        setMcpStatus('probing');
        try {
          // no-cors: any resolution (even an opaque response) means the port answers.
          await fetch(ZOTERO_API_PROBE_URL, {
            method: 'GET',
            mode: 'no-cors',
            signal: AbortSignal.timeout(MCP_PROBE_TIMEOUT_MS),
          });
          setMcpStatus('ok');
        } catch {
          setMcpStatus('fail');
        }
      }, []);

      // Probe once on mount: the bundled MCP talks to this endpoint, so its
      // reachability is what actually gates Zotero writes.
      React.useEffect(() => {
        void probeMcp();
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);

      const saveNow = React.useCallback(async () => {
        const value = draft.trim();
        if (!value || busy) return;
        setBusy(true);
        setSaveError('');
        const result = await save(value);
        setBusy(false);
        if (result.saved) {
          setDraft('');
          await load();
        } else {
          setSaveError(result.error ?? 'save failed');
        }
      }, [draft, busy, save, load]);

      const checkUpdate = React.useCallback(async () => {
        setUpdateChecking(true);
        try {
          const response = await fetch(UPDATE_CHECK_URL, {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS),
          });
          const parsed = await response.json().catch(() => null);
          setUpdateInfo(parsed ?? { ok: false, error: `http-${String(response.status)}` });
        } catch (error) {
          setUpdateInfo({ ok: false, error: error instanceof Error ? error.message : String(error) });
        } finally {
          setUpdateChecking(false);
        }
      }, []);

      const runUpdate = React.useCallback(async () => {
        setUpdateRunning(true);
        try {
          const response = await fetch(UPDATE_RUN_URL, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-dsh-openalex4dsh': '1',
            },
            body: '{}',
            signal: AbortSignal.timeout(UPDATE_RUN_TIMEOUT_MS),
          });
          const parsed = await response.json().catch(() => null);
          setUpdateResult(parsed ?? { ok: false, message: `http-${String(response.status)}` });
        } catch (error) {
          setUpdateResult({ ok: false, message: error instanceof Error ? error.message : String(error) });
        } finally {
          setUpdateRunning(false);
        }
      }, []);

      if (props.view === 'summary') return t('description');

      const configured = status?.configured === true;
      const masked = status?.masked ?? '';
      const writable = status?.writable !== false;
      const fieldDisabled = busy || !writable;
      const placeholder = configured && masked
        ? masked
        : configured
          ? '••••••••'
          : t('keyPlaceholderEmpty');
      const errorText = status?.error || saveError;
      const mcpStatusText = mcpStatus === 'probing'
        ? t('mcpStatusProbing')
        : mcpStatus === 'ok'
          ? t('mcpStatusOk')
          : mcpStatus === 'fail'
            ? t('mcpStatusFail')
            : t('mcpStatusNone');

      const updateReady = updateInfo?.ok === true;
      // Badge guard: never render `current → latest` when local is ahead of
      // (or equal to) the registry — that reads as an update being available.
      const updateCurrentLabel = updateInfo ? String(updateInfo.current ?? '?') : '';
      const updateLatestShown = updateReady
        && updateInfo.latest
        && updateInfo.aheadOfRegistry !== true
        && String(updateInfo.latest) !== updateCurrentLabel;
      const updateBadge = updateInfo
        ? updateReady
          ? `${updateCurrentLabel}${updateLatestShown ? ` → ${String(updateInfo.latest)}` : ''}${updateInfo.aheadOfRegistry === true ? t('updateBadgeAhead') : ''}`
          : t('updateFailed')
        : '';
      let updateStatusText = '';
      if (updateResult) {
        updateStatusText = updateResult.pendingRestart === true
          ? t('updatePendingRestart')
          : updateResult.ok === true
            ? (updateResult.message || t('updateUpToDate'))
            : `${t('updateFailed')}: ${String(updateResult.message || updateResult.error || '')}`;
      } else if (updateInfo && !updateReady) {
        updateStatusText = `${t('updateFailed')}: ${String(updateInfo.error ?? '')}`;
      } else if (updateReady) {
        if (updateInfo.hasUpdate === true) {
          updateStatusText = `${t('updateAvailable')}: ${String(updateInfo.current ?? '?')} → ${String(updateInfo.latest)}`;
        } else if (updateInfo.aheadOfRegistry === true) {
          updateStatusText = t('updateAheadOfRegistry');
        } else {
          updateStatusText = t('updateUpToDate');
        }
        // Secondary git hint: shown only when npm is unreachable or behind
        // the local version; it never decides hasUpdate.
        if (updateInfo.gitLatest && (updateInfo.aheadOfRegistry === true || updateInfo.npmLatest == null)) {
          updateStatusText += ` · git: ${String(updateInfo.gitLatest)}`;
        }
        if (updateInfo.task?.pendingRestart === true) updateStatusText = t('updatePendingRestart');
      }

      return jsx.jsxs('div', {
        style: { display: 'flex', flexDirection: 'column', gap: 10 },
        children: [
          jsx.jsxs('div', { style: styles.wrap, children: [
            jsx.jsxs('div', { style: styles.head, children: [
              jsx.jsx('label', {
                htmlFor: 'paper-import-openalex-key',
                style: styles.label,
                children: t('keyLabel'),
              }),
              jsx.jsx('span', {
                style: styles.badge,
                children: configured ? t('keySet') : t('keyUnset'),
              }),
            ]}),
            jsx.jsxs('div', { style: { display: 'flex', gap: 8, alignItems: 'center' }, children: [
              jsx.jsx('input', {
                id: 'paper-import-openalex-key',
                type: 'password',
                autoComplete: 'new-password',
                spellCheck: false,
                placeholder,
                value: draft,
                disabled: fieldDisabled,
                onChange: (event) => setDraft(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void saveNow();
                  }
                },
                style: { ...styles.input, flex: 1 },
              }),
              jsx.jsx(primitives.Button, {
                variant: 'primary',
                size: 'sm',
                disabled: fieldDisabled || draft.trim() === '',
                onClick: () => { void saveNow(); },
                children: t('save'),
              }),
            ]}),
            jsx.jsx('p', { style: styles.hint, children: t('keyHint') }),
          ]}),
          jsx.jsxs('div', { style: styles.card, children: [
            jsx.jsxs('div', {
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
              children: [
                jsx.jsxs('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }, children: [
                  jsx.jsx('span', { style: styles.label, children: t('updateTitle') }),
                  updateBadge
                    ? jsx.jsx('span', { style: styles.pill, children: updateBadge })
                    : null,
                  updateStatusText
                    ? jsx.jsx('span', {
                        style: {
                          ...styles.hint,
                          ...(updateInfo?.task?.pendingRestart === true || updateResult?.pendingRestart === true
                            ? { color: 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-label-tertiary))' }
                            : {}),
                        },
                        children: updateStatusText,
                      })
                    : null,
                ]}),
                jsx.jsxs('div', { style: styles.head, children: [
                  jsx.jsx(primitives.Button, {
                    size: 'sm',
                    disabled: updateChecking || updateRunning,
                    onClick: () => { void checkUpdate(); },
                    children: updateChecking ? t('updateChecking') : t('updateCheck'),
                  }),
                  updateReady && updateInfo.hasUpdate === true && updateResult?.ok !== true
                    ? jsx.jsx(primitives.Button, {
                        variant: 'primary',
                        size: 'sm',
                        disabled: updateRunning || updateChecking,
                        onClick: () => { void runUpdate(); },
                        children: updateRunning ? t('updateUpdating') : t('updateRun'),
                      })
                    : null,
                ]}),
              ],
            }),
          ]}),
          errorText
            ? jsx.jsx('span', { role: 'alert', style: styles.error, children: errorText })
            : null,
        ],
      });
    }

    /* ------------------------------------------------------------------ */
    /* Zotero right-sidebar tab                                            */
    /*                                                                     */
    /* Registered through the official sidebar-right two-stage path       */
    /* (ctx.sidebarRightTabs.register + the keyed sidebar.right.pane.tab  */
    /* seat), exactly like ui-sidebar-files. The body hosts the vendored  */
    /* ZCode panel (ui://zotero/panel.html, served by index.js) in a      */
    /* sandboxed iframe and implements the SEP-1865 (MCP Apps) host side  */
    /* of its postMessage protocol: ui/initialize handshake, tools/call   */
    /* and resources/read proxied to /api/openalex4dsh/zotero/rpc, and    */
    /* agent-tool / resource events pushed in from the SSE relay.         */
    /* ------------------------------------------------------------------ */

    const ZOTERO_TAB_ID = 'openalex4dsh/zotero';
    const ZOTERO_TAB_KIND = 'zotero';
    const ZOTERO_PANEL_URL = '/api/openalex4dsh/zotero/panel.html';
    const ZOTERO_RPC_URL = '/api/openalex4dsh/zotero/rpc';
    const ZOTERO_EVENTS_URL = '/api/openalex4dsh/zotero/events';
    const ZOTERO_OPEN_URL = '/api/openalex4dsh/zotero/open';
    // Server session state resource: `highlights` carries every session
    // highlight; entries without `savedAs` are still unsaved. The toolbar
    // count and the save button poll this to stay in step with the panel.
    const ZOTERO_STATE_URI = 'ui://zotero/state.json';
    const ZOTERO_UNSAVED_POLL_MS = 15_000;
    // The protocol revision the vendored panel's ext-apps SDK declares; the
    // ui/initialize reply echoes it back unchanged.
    const ZOTERO_PROTOCOL_VERSION = '2026-01-26';
    const ZOTERO_SHORTCUT_ID = 'zotero.panel';

    /** Live SEP-1865 host bridges, one per mounted Zotero iframe. */
    const liveZoteroBridges = new Set();
    /** Unsaved-count refresh callbacks, one per mounted Zotero body. */
    const zoteroUnsavedRefreshers = new Set();
    /** Latest agent openPanel tool event, replayed to a bridge that connects late. */
    let latestZoteroAgentTool = null;
    /** The right-sidebar navigation face, captured once its services arrive. */
    let zoteroSidebarRight = null;
    /** Current DSH color scheme, mirrored from the theme service. */
    let zoteroThemeScheme = 'light';

    /** DSH token → vendored-panel token map. The panel's --z-* palette
     * references ZCode host token names (--color-*) that do not exist inside
     * the sandboxed iframe, so without this push it permanently falls back to
     * its built-in palette and never follows the active DSH theme. SEP-1865
     * lets the host deliver concrete values via hostContext.styles.variables,
     * which the panel applies onto its own documentElement. Resolved values
     * are read once per push from the host page's computed style. */
    function zoteroCollectThemeVariables() {
      const source = getComputedStyle(document.documentElement);
      const pick = (name) => {
        const value = source.getPropertyValue(name).trim();
        return value === '' ? undefined : value;
      };
      return {
        '--color-background-primary': pick('--dsw-alias-bg-base'),
        '--color-background-secondary': pick('--dsw-alias-bg-layer-1'),
        '--color-background-tertiary': pick('--dsw-alias-bg-layer-2'),
        '--color-background-ghost': pick('--dsw-alias-bg-layer-2'),
        '--color-background-inverse': pick('--dsw-alias-brand-primary'),
        '--color-text-primary': pick('--dsw-alias-label-primary'),
        '--color-text-secondary': pick('--dsw-alias-label-secondary'),
        '--color-text-tertiary': pick('--dsw-alias-label-secondary'),
        '--color-text-inverse': pick('--dsw-alias-bg-base'),
        '--color-text-success': pick('--dsw-alias-state-success-primary'),
        '--color-text-warning': pick('--dsw-alias-state-warn-primary'),
        '--color-text-danger': pick('--dsw-alias-state-error-primary'),
        '--color-border-primary': pick('--dsw-alias-border-l1'),
        '--color-border-secondary': pick('--dsw-alias-border-l2'),
      };
    }

    /** Host context for the panel: scheme plus the concrete DSH colors. */
    function zoteroBuildHostContext() {
      return {
        theme: zoteroThemeScheme,
        styles: { variables: zoteroCollectThemeVariables() },
      };
    }
    /** Root client context, captured so the panel can reach a Session composer. */
    let zoteroClientCtx = null;
    /** Locale binder for the Zotero tab chrome, captured while apply() lives. */
    let zoteroTabLocale = null;

    /** Raw MCP RPC against the panel data plane (index.js → dsh-bridge). */
    async function zoteroPanelRpc(method, params) {
      const res = await fetch(ZOTERO_RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dsh-zotero': '1' },
        body: JSON.stringify({ method, params: params ?? {} }),
      });
      const parsed = await res.json().catch(() => null);
      if (!res.ok || parsed?.ok !== true) {
        throw new Error(parsed?.error ?? `zotero-panel-rpc-${res.status}`);
      }
      return parsed.result;
    }

    /** Concatenate the text blocks a SEP-1865 content array carries. */
    function zoteroContentText(content) {
      if (!Array.isArray(content)) return '';
      const parts = [];
      for (const block of content) {
        if (block === null || typeof block !== 'object') continue;
        if (typeof block.text === 'string') parts.push(block.text);
      }
      return parts.join('\n').trim();
    }

    /**
     * One Session's composer facade, reached the same way the shipped
     * `@deepseek-ai/dsh-message-quotes` plugin reaches it
     * (`sessions.scope(id).get('conversation').input.for(scope)`).
     */
    function zoteroComposer(sessionId) {
      const ctx = zoteroClientCtx;
      if (ctx === null || typeof sessionId !== 'string' || sessionId === '') return null;
      try {
        const scope = ctx.sessions.scope(sessionId);
        if (scope === undefined) return null;
        const conversation = scope.get('conversation');
        if (conversation === undefined) return null;
        return { conversation, input: conversation.input.for(scope) };
      } catch {
        return null;
      }
    }

    /** Fill the composer with a quote, exactly like the "quote text" action. */
    function insertZoteroQuote(sessionId, text) {
      const composer = zoteroComposer(sessionId);
      if (composer === null) {
        console.warn('[openalex4dsh] zotero: no composer for session', sessionId);
        return false;
      }
      try {
        if (!composer.input.insertQuote(text)) {
          console.warn('[openalex4dsh] zotero: composer refused the quote');
          return false;
        }
        composer.input.focus();
        return true;
      } catch (error) {
        console.warn('[openalex4dsh] zotero: quote insert threw', error);
        return false;
      }
    }

    /** Deliver text to the Session as a user message. */
    function sendZoteroUserText(sessionId, text) {
      const composer = zoteroComposer(sessionId);
      if (composer === null) return false;
      try {
        void Promise.resolve(composer.conversation.send(text)).catch(() => {});
        return true;
      } catch {
        return false;
      }
    }

    /**
     * Resolve which Session the panel may write into. The tab seat's own
     * `sessionId` is authoritative; the sidebar's mounted-session snapshot is
     * the fallback when the seat did not carry one.
     */
    function zoteroPanelSessionId(preferred) {
      if (typeof preferred === 'string' && preferred !== '') return preferred;
      const sidebarRight = zoteroSidebarRight;
      if (sidebarRight === null) return null;
      try {
        const mounted = sidebarRight.mounted;
        const id = mounted?.getSnapshot?.();
        return typeof id === 'string' && id !== '' ? id : null;
      } catch {
        return null;
      }
    }

    /**
     * One SEP-1865 host bridge for one panel iframe. The guest (the vendored
     * ZCode panel, unmodified) speaks plain JSON-RPC 2.0 over postMessage
     * with window.parent; this side answers ui/initialize, proxies tool and
     * resource requests to the data plane, and receives agent events pushed
     * from the module-level SSE stream.
     */
    function createZoteroPanelBridge(iframe, getSessionId) {
      let connected = false;
      let disposed = false;

      const post = (message) => {
        if (disposed || iframe.contentWindow === null) return;
        try { iframe.contentWindow.postMessage(message, '*'); } catch { /* iframe gone */ }
      };
      const reply = (id, result) => post({ jsonrpc: '2.0', id, result });
      const replyError = (id, code, message) => post({ jsonrpc: '2.0', id, error: { code, message } });

      function pushAgentTool(event) {
        if (!connected) return;
        post({
          jsonrpc: '2.0',
          method: 'ui/notifications/tool-input',
          params: { arguments: event.arguments ?? {} },
        });
        let result = event.result;
        if (result === null || result === undefined) {
          result = { content: [{ type: 'text', text: `tool ${String(event.name)} returned no result` }], isError: true };
        } else if (event.isError === true && Array.isArray(result.content) === false
          && typeof result.code === 'number' && typeof result.message === 'string') {
          // The tap carried a JSON-RPC error object; shape it as a tool result.
          result = { content: [{ type: 'text', text: result.message }], isError: true };
        }
        post({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: result });
      }

      function pushResourceUpdated(uri) {
        if (!connected || typeof uri !== 'string') return;
        post({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri } });
      }

      function pushHostContext(partial) {
        if (!connected) return;
        post({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: partial });
      }

      const handleRequest = async (message) => {
        const { id, method, params } = message;
        try {
          switch (method) {
            case 'ui/initialize':
              reply(id, {
                protocolVersion: ZOTERO_PROTOCOL_VERSION,
                hostInfo: { name: 'DeepSeek Harness', version: '0.2.6' },
                hostCapabilities: {
                  openLinks: {},
                  downloadFile: {},
                  // Both ride DSH's own composer: update-model-context fills a
                  // quote, message sends a user turn.
                  updateModelContext: {},
                  message: {},
                  serverTools: { listChanged: false },
                  serverResources: { listChanged: false },
                  logging: {},
                },
                hostContext: {
                  ...zoteroBuildHostContext(),
                  // The tab body is a full-height pane, so the panel is always
                  // presented fullscreen. Announcing 'inline' makes the vendored
                  // panel collapse itself into a 64px "connected" chip with an
                  // "open" button (it reports size-changed {height:64} and never
                  // grows), which leaves the whole pane blank underneath.
                  displayMode: 'fullscreen',
                  availableDisplayModes: ['inline', 'fullscreen'],
                  locale: navigator.language,
                  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                },
              });
              return;
            case 'tools/call':
              reply(id, await zoteroPanelRpc('tools/call', params));
              return;
            case 'tools/list':
              reply(id, await zoteroPanelRpc('tools/list', params));
              return;
            case 'resources/read':
              reply(id, await zoteroPanelRpc('resources/read', params));
              return;
            case 'resources/list':
              reply(id, await zoteroPanelRpc('resources/list', params));
              return;
            case 'resources/templates/list':
              reply(id, await zoteroPanelRpc('resources/templates/list', params));
              return;
            case 'ping':
              reply(id, await zoteroPanelRpc('ping', params));
              return;
            case 'ui/open-link': {
              const url = typeof params?.url === 'string' ? params.url : '';
              if (/^zotero:\/\//i.test(url)) {
                // A sandboxed frame cannot launch a custom scheme, so the Host
                // performs the OS hand-off (ShellExecute equivalent).
                void fetch(ZOTERO_OPEN_URL, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json', 'x-dsh-zotero': '1' },
                  body: JSON.stringify({ url }),
                }).catch(() => {});
                reply(id, {});
                return;
              }
              if (/^https?:\/\//i.test(url)) {
                window.open(url, '_blank', 'noopener,noreferrer');
              }
              reply(id, {});
              return;
            }
            case 'ui/request-display-mode': {
              // The pane is already full height, so fullscreen is the only mode
              // this host can honour; report back the mode actually applied and
              // mirror it in host-context-changed so the panel re-renders.
              const mode = params?.mode;
              const sidebarRight = zoteroSidebarRight;
              if (mode === 'fullscreen' && sidebarRight !== null) {
                try {
                  const target = sidebarRight.commandTarget(document.activeElement);
                  if (target !== undefined && target.host === 'dock') sidebarRight.toggleFullscreen(target);
                } catch { /* presentation not available */ }
              }
              reply(id, { mode: 'fullscreen' });
              pushHostContext({ displayMode: 'fullscreen' });
              return;
            }
            case 'ui/update-model-context': {
              // Silent context for the next turn: the panel hands over text the
              // model should see. DSH's equivalent surface is the "quote text"
              // action, so fill the composer through the same conversation API
              // rather than inventing a second context channel.
              const text = zoteroContentText(params?.content);
              if (text !== '') insertZoteroQuote(zoteroPanelSessionId(getSessionId()), text);
              reply(id, {});
              return;
            }
            case 'ui/message': {
              // The view asks the host to post a user message; deliver it the
              // way the composer does. `isError` is the only failure signal.
              const text = zoteroContentText(params?.content);
              const sent = text !== '' && sendZoteroUserText(zoteroPanelSessionId(getSessionId()), text);
              reply(id, sent ? {} : { isError: true });
              return;
            }
            case 'ui/download-file': {
              const url = typeof params?.url === 'string' ? params.url : '';
              if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
              reply(id, url === '' ? { isError: true } : {});
              return;
            }
            case 'ui/set-widget-state':
            case 'ui/resource-teardown':
              reply(id, {});
              return;
            default:
              replyError(id, -32601, `zotero-host: ${String(method)} is not supported`);
          }
        } catch (error) {
          replyError(id, -32603, error instanceof Error ? error.message : String(error));
        }
      };

      const onMessage = (event) => {
        if (event.source !== iframe.contentWindow) return;
        const data = event.data;
        if (data === null || typeof data !== 'object' || data.jsonrpc !== '2.0') return;
        if (typeof data.method !== 'string') return;
        if (data.id !== undefined && data.id !== null) {
          void handleRequest(data);
          return;
        }
        if (data.method === 'ui/notifications/initialized') {
          connected = true;
          // Replay the newest agent tool event so a panel opened after the
          // fact still shows the latest agent activity once.
          if (latestZoteroAgentTool !== null) pushAgentTool(latestZoteroAgentTool);
        }
        // ui/notifications/size-changed (the panel fills its pane), logging
        // messages and teardown pings need no host action.
      };
      window.addEventListener('message', onMessage);

      return {
        pushAgentTool,
        pushResourceUpdated,
        pushHostContext,
        dispose() {
          disposed = true;
          connected = false;
          window.removeEventListener('message', onMessage);
        },
      };
    }

    /**
     * The Zotero tab body: a slim toolbar over one sandboxed panel iframe.
     * src is assigned only after the message listener is live, so the guest's
     * first ui/initialize is never missed. keepMounted retains the iframe
     * across collapse and session switches; the SSE stream keeps it fresh
     * while it stays mounted. The toolbar counts unsaved session highlights
     * (ui://zotero/state.json); persisting them goes through highlight {action:"save"}.
     */
    function ZoteroBody(props) {
      const iframeRef = React.useRef(null);
      // The seat is session-scoped, so the framework's session identity is the
      // Session this panel may write into. Kept in a ref so a remount under the
      // same iframe still resolves the live Session.
      const sessionIdRef = React.useRef(null);
      sessionIdRef.current = typeof props?.sessionId === 'string' ? props.sessionId : null;
      const t = zoteroTabLocale === null ? (key) => key : zoteroTabLocale;
      // Unsaved-highlight count; null until the first read lands (the button
      // stays enabled so a stale/unknown count can never hide the action).
      const [unsavedCount, setUnsavedCount] = React.useState(null);

      const refreshUnsaved = React.useCallback(async () => {
        try {
          const result = await zoteroPanelRpc('resources/read', { uri: ZOTERO_STATE_URI });
          const contents = Array.isArray(result?.contents) ? result.contents : [];
          const text = typeof contents[0]?.text === 'string' ? contents[0].text : '';
          const state = JSON.parse(text);
          const highlights = Array.isArray(state?.highlights) ? state.highlights : [];
          setUnsavedCount(highlights.filter((highlight) => !highlight?.savedAs).length);
        } catch {
          // Keep the last known count; the poll and the SSE hooks retry.
        }
      }, []);

      React.useEffect(() => {
        const iframe = iframeRef.current;
        if (iframe === null) return undefined;
        const bridge = createZoteroPanelBridge(iframe, () => sessionIdRef.current);
        liveZoteroBridges.add(bridge);
        iframe.src = ZOTERO_PANEL_URL;
        return () => {
          liveZoteroBridges.delete(bridge);
          bridge.dispose();
        };
      }, []);

      // Poll while mounted; the SSE relay additionally pokes mounted bodies
      // when highlight-relevant agent tool calls land (see apply()).
      React.useEffect(() => {
        const refresh = () => { void refreshUnsaved(); };
        zoteroUnsavedRefreshers.add(refresh);
        refresh();
        const timer = setInterval(refresh, ZOTERO_UNSAVED_POLL_MS);
        return () => {
          zoteroUnsavedRefreshers.delete(refresh);
          clearInterval(timer);
        };
      }, [refreshUnsaved]);

      return jsx.jsxs('div', {
        style: { display: 'flex', flexDirection: 'column', height: '100%' },
        children: [
          jsx.jsxs('div', {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
              padding: '6px 10px',
              borderBottom: '1px solid var(--dsw-alias-border-primary)',
            },
            children: [
              unsavedCount !== null && unsavedCount > 0
                ? jsx.jsx('span', {
                    style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' },
                    children: `${String(unsavedCount)} ${t('highlightsUnsavedSuffix')}`,
                  })
                : null,
            ],
          }),
          jsx.jsx('iframe', {
            ref: iframeRef,
            title: 'Zotero',
            sandbox: 'allow-scripts allow-downloads',
            style: {
              display: 'block',
              width: '100%',
              flex: 1,
              minHeight: 0,
              border: '0',
              background: 'var(--dsw-alias-bg-base)',
            },
          }),
        ],
      });
    }

    /** Open/focus the Zotero tab from a live focus target (shortcut or SSE). */
    function zoteroOpenFromTarget(element) {
      const sidebarRight = zoteroSidebarRight;
      if (sidebarRight === null) return false;
      let target;
      try { target = sidebarRight.commandTarget(element); } catch { return false; }
      if (target === undefined) return false;
      sidebarRight.openTabFromTarget(ZOTERO_TAB_KIND, target);
      return true;
    }

    const inject = ['slots', 'locale', 'remote', 'remote.credentials', 'sessions'];

    function apply(ctx) {
      ctx.effect(() => {
        zoteroClientCtx = ctx;
        return () => { zoteroClientCtx = null; };
      }, 'openalex4dsh: zotero composer access');
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'paper-import: dictionaries');
      const api = createApi(ctx);
      ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
        name: 'plugins.bundle.config',
        key: 'openalex4dsh',
        locale: NS,
        inject: () => ({
          readStatus: api.readStatus,
          save: api.save,
        }),
      }, PaperImportCard));

      // --- Zotero right-sidebar tab ------------------------------------
      const t = ctx.locale.bind(NS);
      ctx.effect(() => {
        zoteroTabLocale = t;
        return () => { zoteroTabLocale = null; };
      }, 'openalex4dsh: zotero tab locale');

      // Theme mirror: read once for the initialize handshake, then keep live
      // iframes in step via ui/notifications/host-context-changed.
      const themeService = ctx.get('theme');
      if (themeService !== undefined) {
        try {
          zoteroThemeScheme = themeService.getTheme().active.colorScheme === 'dark' ? 'dark' : 'light';
        } catch { /* theme not ready; light is the safe default */ }
        ctx.effect(() => ctx.on('theme/change', (snapshot) => {
          zoteroThemeScheme = snapshot?.active?.colorScheme === 'dark' ? 'dark' : 'light';
          for (const bridge of [...liveZoteroBridges]) bridge.pushHostContext(zoteroBuildHostContext());
        }), 'openalex4dsh: zotero theme sync');
      }

      // Agent-side openPanel events: relay into live iframes and auto-open the
      // tab. EventSource reconnects on its own, and the route answers 200 even
      // while the bridge is restarting, so the stream stays up across restarts.
      ctx.effect(() => {
        const source = new EventSource(ZOTERO_EVENTS_URL);
        source.onmessage = (event) => {
          let parsed;
          try { parsed = JSON.parse(event.data); } catch { return; }
          if (parsed?.type === 'agent-tool') {
            latestZoteroAgentTool = parsed;
            for (const bridge of [...liveZoteroBridges]) bridge.pushAgentTool(parsed);
            zoteroOpenFromTarget(document.activeElement);
            // Highlight counts move with these calls; refresh any open body.
            if (parsed?.name === 'highlight') {
              for (const refresh of [...zoteroUnsavedRefreshers]) refresh();
            }
          } else if (parsed?.type === 'resource-updated') {
            for (const bridge of [...liveZoteroBridges]) bridge.pushResourceUpdated(parsed.uri);
            if (parsed?.uri === ZOTERO_STATE_URI) {
              for (const refresh of [...zoteroUnsavedRefreshers]) refresh();
            }
          }
        };
        return () => source.close();
      }, 'openalex4dsh: zotero event stream');

      // Fault-isolated: without the sidebar-right services the settings card
      // keeps working and only the tab is skipped. Registration mirrors
      // ui-sidebar-files: the type first, then the keyed body seat under the
      // same definition id; keepMounted retains the iframe.
      ctx.inject(['sidebarRightTabs', 'sidebarRight'], (sub) => {
        sub.effect(() => {
          zoteroSidebarRight = sub.sidebarRight;
          return () => { zoteroSidebarRight = null; };
        }, 'openalex4dsh: zotero navigation face');
        sub.effect(() => sub.sidebarRightTabs.register({
          id: ZOTERO_TAB_ID,
          kind: ZOTERO_TAB_KIND,
          keepMounted: true,
          title: () => t('tabTitle'),
          guide: [{
            id: 'zotero-panel',
            order: 60,
            title: () => t('tabTitle'),
            description: () => t('guideDesc'),
          }],
        }), 'openalex4dsh: zotero tab type');
        sub.effect(() => sub.slots.inject('sidebar.right.pane.tab', () => sub.slots.register(
          { name: 'sidebar.right.pane.tab', key: ZOTERO_TAB_ID },
          ZoteroBody,
        )), 'openalex4dsh: zotero tab body');
      });

      // Ctrl/Cmd+Alt+Z (Ctrl+P belongs to the files page; Ctrl+Shift+Z is redo).
      ctx.inject(['shortcuts'], (sub) => {
        sub.effect(() => sub.shortcuts.register({
          id: ZOTERO_SHORTCUT_ID,
          label: () => t('shortcutLabel'),
          aliases: ['zotero', 'zotero panel'],
          defaults: {
            'desktop:macos': { code: 'KeyZ', modifiers: ['primary', 'alt'] },
            'desktop:windows': { code: 'KeyZ', modifiers: ['primary', 'alt'] },
            'desktop:linux': { code: 'KeyZ', modifiers: ['primary', 'alt'] },
            'web:macos': { code: 'KeyZ', modifiers: ['primary', 'alt'] },
            'web:windows': { code: 'KeyZ', modifiers: ['primary', 'alt'] },
          },
          regions: ['page', 'editable', 'terminal'],
          modals: [],
          resolve: ({ target: element }) => {
            const sidebarRight = zoteroSidebarRight;
            let target;
            try {
              target = sidebarRight === null ? undefined : sidebarRight.commandTarget(element);
            } catch { target = undefined; }
            if (target === undefined) return { status: 'blocked', reason: t('shortcutNoSession') };
            return {
              status: 'handled',
              run: () => { sidebarRight.openTabFromTarget(ZOTERO_TAB_KIND, target); },
            };
          },
        }), 'openalex4dsh: zotero shortcut');
      });
    }

    return { inject, apply };
  },
});