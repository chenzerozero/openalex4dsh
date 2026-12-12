// panel-state.mjs — native owner of the state.json the panel reads. The
// bridge asks server.mjs for its state (the single source for status,
// libraries, authorizing and setup), folds the server's view into
// view-state so both counters stay in sync, then serves view/viewSeq from the
// bridge's own view-state. This replaces the old withGovernedState intercept:
// ownership instead of post-hoc patching.
//
// Highlights are bridge-owned now (bridge/annotations.mjs), so the served
// state's `highlights` comes from the bridge store, not from server.mjs —
// the server's own session array is always empty since the highlight tools
// moved out of it.

import { observe, servedView } from "./view-state.mjs";
import { sessionHighlights } from "./annotations.mjs";

export const STATE_URI = "ui://zotero/state.json";

/**
 * @param {{ request: (method: string, params: object) => Promise<object> }} deps
 *   request issues one JSON-RPC call at server.mjs and resolves with its result.
 */
export function createStateProvider({ request }) {
  return {
    uri: STATE_URI,
    async read() {
      const result = await request("resources/read", { uri: STATE_URI });
      return overrideView(result);
    },
  };
}

/** Serve the bridge's view over server.mjs's state. Non-state or unparseable
 *  payloads pass through untouched; never throws. */
function overrideView(result) {
  if (result == null || !Array.isArray(result.contents)) return result;
  let applied = false;
  const contents = result.contents.map((block) => {
    if (applied || block == null || typeof block.text !== "string") return block;
    let state;
    try { state = JSON.parse(block.text); } catch { return block; }
    if (state == null || typeof state !== "object" || Array.isArray(state)) return block;
    observe(state.view ?? null, state.viewSeq);
    const { view, viewSeq } = servedView();
    applied = true;
    return { ...block, text: JSON.stringify({ ...state, view, viewSeq, highlights: sessionHighlights() }) };
  });
  return { ...result, contents };
}
