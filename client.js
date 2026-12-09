window.__ModuleLoader__.load({
  id: '@local/paper-import',
  factory(require) {
    const React = require('react');
    const jsx = require('react/jsx-runtime');
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives');

    const NS = 'settings.paperImport';
    const REF = 'OPENALEX_API_KEY';
    const REMOTE_TIMEOUT_MS = 8000;
    const MCP_STORAGE_KEY = 'openalex4dsh.mcp_url';
    const MCP_DEFAULT_URL = 'http://127.0.0.1:23120/mcp';
    const MCP_PROBE_TIMEOUT_MS = 4000;

    const zh = {
      title: 'OpenAlex API key',
      description: 'OpenAlex4DSH：论文检索 / 单篇深查 / PDF 下载 / BibTeX 导出 / 实体查询。Zotero 入库由 agent 调用 zotero MCP 工具完成，插件本身不写 Zotero。',
      keyLabel: 'OpenAlex API key',
      keyHint: '保存在本部署的凭证存储里，不写入配置文件；框内灰字为当前密钥掩码。输入新 key 按回车即可覆盖保存，下一次检索立即生效。',
      keySet: '已配置',
      keyUnset: '未配置',
      keyPlaceholderEmpty: '粘贴你的 OpenAlex API Key',
      save: '保存',
      mcpTitle: 'Zotero MCP',
      mcpUrlLabel: 'Zotero MCP 地址',
      mcpUrlPlaceholder: 'http://127.0.0.1:23120/mcp',
      mcpProbe: '检测',
      mcpStatusNone: '未配置',
      mcpStatusProbing: '检测中…',
      mcpStatusOk: '可达',
      mcpStatusFail: '不可达',
      mcpHint: '状态仅供参考：Zotero 入库由 agent 调用 zotero MCP 工具完成，插件从不直接写 Zotero。',
    };
    const en = {
      title: 'OpenAlex API key',
      description: 'OpenAlex4DSH: paper search / single-work deep dive / PDF download / BibTeX export / entity lookup. Zotero import is done by the agent calling the zotero MCP tools; the plugin itself never writes to Zotero.',
      keyLabel: 'OpenAlex API key',
      keyHint: 'Stored in this deployment’s credential store, never in configuration files. The grey text is the masked current key; type a new key and press Enter to overwrite it — it takes effect on the next search.',
      keySet: 'Configured',
      keyUnset: 'Not configured',
      keyPlaceholderEmpty: 'Paste your OpenAlex API key',
      save: 'Save',
      mcpTitle: 'Zotero MCP',
      mcpUrlLabel: 'Zotero MCP URL',
      mcpUrlPlaceholder: 'http://127.0.0.1:23120/mcp',
      mcpProbe: 'Probe',
      mcpStatusNone: 'Not configured',
      mcpStatusProbing: 'Probing…',
      mcpStatusOk: 'Reachable',
      mcpStatusFail: 'Unreachable',
      mcpHint: 'Status is informational only: Zotero import is performed by the agent calling the zotero MCP tools; the plugin never writes to Zotero.',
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
    };

    /** Card shown on the plugin's own settings page (plugins.bundle.config slot). */
    function PaperImportCard(props) {
      const { t, readStatus, save } = props;
      const [status, setStatus] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [draft, setDraft] = React.useState('');
      const [saveError, setSaveError] = React.useState('');
      const [mcpUrl, setMcpUrl] = React.useState(() => {
        try {
          const stored = window.localStorage.getItem(MCP_STORAGE_KEY);
          return stored !== null && stored !== '' ? stored : MCP_DEFAULT_URL;
        } catch {
          return MCP_DEFAULT_URL;
        }
      });
      const [mcpStatus, setMcpStatus] = React.useState('idle');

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

      const persistMcpUrl = React.useCallback((value) => {
        try {
          window.localStorage.setItem(MCP_STORAGE_KEY, String(value ?? ''));
        } catch {
          // Storage unavailable: the field still works for this session.
        }
      }, []);

      const probeMcp = React.useCallback(async (url) => {
        const target = String(url ?? '').trim();
        if (target === '') {
          setMcpStatus('empty');
          return;
        }
        setMcpStatus('probing');
        try {
          // no-cors: any resolution (even an opaque response) means the port answers.
          await fetch(target, {
            method: 'GET',
            mode: 'no-cors',
            signal: AbortSignal.timeout(MCP_PROBE_TIMEOUT_MS),
          });
          setMcpStatus('ok');
        } catch {
          setMcpStatus('fail');
        }
      }, []);

      // Probe once on mount when a URL is already stored.
      React.useEffect(() => {
        void probeMcp(mcpUrl);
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
      const mcpStatusText = mcpUrl.trim() === ''
        ? t('mcpStatusNone')
        : mcpStatus === 'probing'
          ? t('mcpStatusProbing')
          : mcpStatus === 'ok'
            ? t('mcpStatusOk')
            : mcpStatus === 'fail'
              ? t('mcpStatusFail')
              : t('mcpStatusNone');

      return jsx.jsxs('div', {
        style: { display: 'flex', flexDirection: 'column', gap: 10 },
        children: [
          jsx.jsx('p', { style: styles.desc, children: t('description') }),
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
          jsx.jsxs('div', { style: styles.wrap, children: [
            jsx.jsxs('div', { style: styles.head, children: [
              jsx.jsx('label', {
                htmlFor: 'openalex4dsh-mcp-url',
                style: styles.label,
                children: t('mcpTitle'),
              }),
              jsx.jsx('span', {
                style: styles.badge,
                children: mcpStatusText,
              }),
            ]}),
            jsx.jsxs('div', { style: { display: 'flex', gap: 8, alignItems: 'center' }, children: [
              jsx.jsx('input', {
                id: 'openalex4dsh-mcp-url',
                type: 'text',
                spellCheck: false,
                placeholder: t('mcpUrlPlaceholder'),
                value: mcpUrl,
                onChange: (event) => {
                  const value = event.target.value;
                  setMcpUrl(value);
                  persistMcpUrl(value);
                },
                onBlur: () => persistMcpUrl(mcpUrl),
                style: { ...styles.input, flex: 1 },
              }),
              jsx.jsx(primitives.Button, {
                size: 'sm',
                disabled: mcpStatus === 'probing',
                onClick: () => { void probeMcp(mcpUrl); },
                children: t('mcpProbe'),
              }),
            ]}),
            jsx.jsx('p', { style: styles.hint, children: t('mcpHint') }),
          ]}),
          errorText
            ? jsx.jsx('span', { role: 'alert', style: styles.error, children: errorText })
            : null,
        ],
      });
    }

    const inject = ['slots', 'locale', 'remote', 'remote.credentials'];

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'paper-import: dictionaries');
      const api = createApi(ctx);
      ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
        name: 'plugins.bundle.config',
        key: '@local/paper-import',
        locale: NS,
        inject: () => ({
          readStatus: api.readStatus,
          save: api.save,
        }),
      }, PaperImportCard));
    }

    return { inject, apply };
  },
});