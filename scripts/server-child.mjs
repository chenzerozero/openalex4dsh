// server-child.mjs — lifecycle of the vendored server.mjs child process.
//
// The bridge owns exactly one server.mjs instance: it holds every piece of
// Zotero state the panel and the agent share (session highlights, ui://
// resources, the authorize-writes flow). This module spawns it with the
// environment the vendored server expects and reports its exit to the caller.

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// vendor/zotero-mcp/ — where server.mjs and the runtime files live. This file
// sits in vendor/zotero-mcp/bridge/, so the parent directory is the mount root.
const vendorDir = join(dirname(dirname(fileURLToPath(import.meta.url))), "vendor", "zotero-mcp");

// server.mjs confines every pdfPath to ZCODE_WORKSPACE_ROOT (else its cwd,
// which is not the DSH session workspace). Pin it to a staging dir next to
// server.mjs so openalex4dsh's save_to_zotero can hand it the downloaded PDF
// by a workspace-relative name; see index.js ZOTERO_IMPORT_ROOT.
const importRoot = join(vendorDir, ".zotero-import");
// server.mjs keeps the Zotero write-authorization key in memory unless it has
// a plugin data directory, and only then writes local-api-keys.json. Pin one
// next to server.mjs so the key survives a restart AND so the bridge's own
// trash_item tool can reach the library directly (see bridge/local-tools.mjs).
const pluginData = join(vendorDir, ".zotero-data");

/** Spawn server.mjs and hand back the child plus the pinned paths. */
export function spawnServerMjs() {
  const child = spawn(process.execPath, [join(vendorDir, "server.mjs")], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, ZCODE_WORKSPACE_ROOT: importRoot, ZCODE_PLUGIN_DATA: pluginData },
  });
  return { child, importRoot, pluginData };
}