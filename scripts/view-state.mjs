// view-state.mjs — the bridge's single source of truth for the panel view.
// Navigation is driven at the source now: panel-nav.mjs calls navigate() when
// a tool shows something, local-tools.mjs calls onTrashed() when an item dies,
// and panel-state.mjs serves servedView() inside state.json. server.mjs still
// moves its own view for tools that stayed there (highlight, add_item), so
// observe() re-syncs whenever the server's viewSeq advances past the last one
// seen; the served seq never goes backwards, keeping the panel's
// "view != null && viewSeq > seenSeq" navigation gate monotonic.
let view = null;
let viewSeq = 0;
let lastServerSeq = -1;

/** What panel-state.mjs serves as state.json's view / viewSeq. */
export function servedView() {
  return { view, viewSeq };
}

/** Set the view from a navigation tool. The seq only advances when the view
 *  actually changes, so repeat navigations to the same place are inert. */
export function navigate(next) {
  const normalized = next ?? null;
  if (JSON.stringify(normalized) === JSON.stringify(view)) return servedView();
  view = normalized;
  viewSeq += 1;
  return servedView();
}

/** Called after a successful delete: if the current view points at the gone
 *  item, switch home to the library (directory) view at the source. */
export function onTrashed(key) {
  if (typeof key !== "string" || key === "" || view == null || typeof view !== "object") return;
  const target = view.key ?? view.itemKey ?? null;
  if (target !== key) return;
  const library = typeof view.library === "string" && view.library !== "" ? view.library : "user";
  navigate({ kind: "library", library, query: {} });
}

/** Fold in server.mjs's own state. Only a higher server viewSeq counts as a
 *  change, and only from seq 1 up — the server's initial (null, 0) state is
 *  not a navigation and must not clobber a fresher bridge view. The served
 *  seq stays strictly above everything seen so far. */
export function observe(serverView, serverSeq) {
  if (!Number.isFinite(serverSeq)) return;
  const newer = serverSeq > lastServerSeq;
  if (newer) lastServerSeq = serverSeq;
  if (!newer || serverSeq < 1) return;
  const next = serverView ?? null;
  if (JSON.stringify(next) === JSON.stringify(view)) return;
  view = next;
  viewSeq = Math.max(viewSeq + 1, serverSeq + 1);
}

/** Test hook: reset all module state. */
export function resetViewState() {
  view = null;
  viewSeq = 0;
  lastServerSeq = -1;
}
