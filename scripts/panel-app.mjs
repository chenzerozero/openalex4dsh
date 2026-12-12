// panel-app.mjs — panel_launch_zotero, panel_refresh and authorize_writes,
// natively. Mirrors the vendored server.mjs behaviour: launch finds the
// installed Zotero and spawns it detached; refresh re-probes the connection
// (via server.mjs's own setup-check resource when reachable, direct probing
// otherwise); authorize walks the Zotero write-authorization dialog and
// persists the key the same way server.mjs does (.zotero-data/local-api-keys.json).

import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const NOT_INSTALLED = "Zotero is not installed on this computer.";

function failure(code, message) {
  return {
    content: [{ type: "text", text: `[${code}] ${message}` }],
    structuredContent: { error: { code, message } },
    isError: true,
  };
}

/* ------------------------------------------------------------------ */
/* panel_launch_zotero — find + spawn, mirroring server.mjs install.ts */
/* ------------------------------------------------------------------ */

function candidates(platform, env, home) {
  if (platform === "darwin") return ["/Applications/Zotero.app", join(home, "Applications", "Zotero.app")].map((path) => ({ path }));
  if (platform === "win32") {
    const local = env.LOCALAPPDATA ?? join(home, "AppData", "Local");
    return [
      join(env.ProgramFiles ?? "C:\\Program Files", "Zotero", "zotero.exe"),
      join(env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Zotero", "zotero.exe"),
      join(local, "Zotero", "zotero.exe"),
    ].map((path) => ({ path }));
  }
  const flatpak = "app/org.zotero.Zotero/current/active/files/lib/zotero/zotero";
  return [
    { path: "/opt/zotero/zotero" },
    { path: "/usr/lib/zotero/zotero" },
    { path: "/usr/local/lib/zotero/zotero" },
    { path: join(home, "Zotero_linux-x86_64", "zotero") },
    { path: join(home, "Zotero_linux-arm64", "zotero") },
    { path: join(home, ".local", "share", "zotero", "zotero") },
    { path: join(home, ".local", "share", "flatpak", flatpak), flatpak: true },
    { path: join("/var/lib/flatpak", flatpak), flatpak: true },
  ];
}

async function findZotero() {
  const env = process.env;
  const platform = process.platform;
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  for (const candidate of candidates(platform, env, home)) {
    try { await access(candidate.path); } catch { continue; }
    return { state: "found", path: candidate.path, launch: candidate };
  }
  return { state: "missing" };
}

async function executeLaunchZotero() {
  const found = await findZotero();
  if (found.state !== "found") return failure("zotero_not_installed", NOT_INSTALLED);
  const { path, flatpak } = found.launch;
  const [command, args] = process.platform === "darwin"
    ? ["/usr/bin/open", ["-a", path]]
    : flatpak ? ["flatpak", ["run", "org.zotero.Zotero"]] : [path, []];
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: false });
      child.once("error", (error) => reject(new Error(`Could not start Zotero (${basename(path)}): ${error.message}`)));
      child.once("spawn", () => { child.unref(); resolve(); });
    });
  } catch (error) {
    return failure("zotero_error", error.message);
  }
  return {
    content: [{ type: "text", text: `Started Zotero (${found.path}).` }],
    structuredContent: { path: found.path },
  };
}

/* ------------------------------------------------------------------ */
/* panel_refresh — re-probe; prefer server.mjs's own recheck          */
/* ------------------------------------------------------------------ */

async function executeRefresh(ctx) {
  // server.mjs's setup resource runs session.recheck() (poll + install check)
  // and answers with its full state; use it so the status the panel later
  // reads from state.json is refreshed too. Fall back to a direct probe.
  if (ctx.request) {
    try {
      const result = await ctx.request("resources/read", { uri: `ui://zotero/setup/check/${Date.now().toString(36)}` });
      const block = result?.contents?.find((entry) => typeof entry?.text === "string");
      if (block) {
        const state = JSON.parse(block.text);
        if (state && typeof state === "object" && state.status) {
          return {
            content: [{ type: "text", text: String(state.status.state ?? "unknown") }],
            structuredContent: { status: state.status },
          };
        }
      }
    } catch { /* fall through to the direct probe */ }
  }
  const status = await ctx.client.probe();
  return {
    content: [{ type: "text", text: String(status.state ?? "unknown") }],
    structuredContent: { status },
  };
}

/* ------------------------------------------------------------------ */
/* authorize_writes — the Zotero permission dialog, natively           */
/* ------------------------------------------------------------------ */

// server.mjs shares one in-flight dialog between concurrent callers; mirror
// that with a single-flight promise.
let authorizing = null;

async function runAuthorize(ctx) {
  const probe = await ctx.client.probe();
  if (probe.state === "not_running") {
    return failure("zotero_not_running", "Zotero is not running. Ask the user to start the Zotero desktop app (version 7 or later), then try again.");
  }
  if (probe.state === "api_disabled") {
    return failure("local_api_disabled", probe.error ?? 'Zotero is running, but its local API is turned off. Ask the user to enable "Allow other applications on this computer to communicate with Zotero" in Zotero Settings \u2192 Advanced.');
  }
  if (probe.state === "error") {
    return failure("zotero_error", probe.error ?? "Zotero did not respond as expected.");
  }
  let writes;
  try {
    writes = await ctx.client.detectWrites();
  } catch (error) {
    return failure(error.code ?? "zotero_error", error.message ?? String(error));
  }
  if (writes === "unsupported") {
    return failure("writes_unsupported", "This Zotero version cannot write through its local API; Zotero 8 or later is required.");
  }
  const serverId = probe.serverId ?? "";
  const saved = await ctx.client.savedKeyFor(serverId);
  if (saved !== "") {
    return {
      content: [{ type: "text", text: "Write access is already granted (Always Allow)." }],
      structuredContent: { auth: "remembered" },
    };
  }
  let outcome;
  try {
    outcome = await ctx.client.authorize(serverId);
  } catch (error) {
    if (/in time/.test(error.message ?? "")) {
      return failure("write_denied", "Nobody answered Zotero's permission dialog in time. Ask the user to approve the request in Zotero, then try again.");
    }
    return failure(error.code ?? "zotero_error", error.message ?? String(error));
  }
  if (outcome.denied) return failure("write_denied", "The user denied write access in Zotero. Do not retry unless the user asks.");
  if (outcome.rateLimited) return failure("authorize_rate_limited", `Zotero is rate-limiting permission requests; try again in ${outcome.retryAfter} s.`);
  if (outcome.unsupported) return failure("writes_unsupported", "This Zotero version cannot write through its local API; Zotero 8 or later is required.");
  if (outcome.remember) await ctx.client.writeKey(serverId, outcome.key);
  return {
    content: [{ type: "text", text: outcome.remember ? "The user allowed writes (Always Allow)." : "The user allowed a single write; Zotero will ask again for later writes." }],
    structuredContent: { auth: outcome.remember ? "remembered" : "none" },
  };
}

async function executeAuthorizeWrites(ctx) {
  authorizing ??= runAuthorize(ctx).finally(() => { authorizing = null; });
  return authorizing;
}

/* ------------------------------------------------------------------ */

export const LAUNCH_ZOTERO_TOOL = {
  name: "panel_launch_zotero",
  description: "Open the Zotero desktop app installed on this computer.",
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  meta: { ui: { resourceUri: "ui://zotero/panel.html", surface: "zotero", visibility: ["app"] } },
};

export const REFRESH_TOOL = {
  name: "panel_refresh",
  description: "Check the Zotero connection again.",
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
  annotations: { readOnlyHint: true, openWorldHint: false },
  meta: { ui: { resourceUri: "ui://zotero/panel.html", surface: "zotero", visibility: ["app"] } },
};

export const AUTHORIZE_TOOL = {
  name: "authorize_writes",
  description: "Ask the user for write access in Zotero ahead of time (Zotero shows Allow / Always Allow / Deny). Writing tools also ask on their own when needed.",
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  meta: {
    ui: { resourceUri: "ui://zotero/panel.html", surface: "zotero", visibility: ["model", "app"] },
    timeoutMs: 190_000,
  },
};

export const PANEL_APP_TOOLS = [LAUNCH_ZOTERO_TOOL, REFRESH_TOOL, AUTHORIZE_TOOL];
export const PANEL_APP_TOOL_NAMES = new Set(PANEL_APP_TOOLS.map((tool) => tool.name));

/** Run one app tool. `context` = { client, request? } — the zotero-client
 *  instance and (optionally) the endpoint's server-request function. */
export async function executePanelAppTool(name, args, context) {
  const ctx = { client: context?.client ?? null, request: context?.request ?? null };
  if (name === "panel_launch_zotero") return executeLaunchZotero();
  if (name === "panel_refresh") return executeRefresh(ctx);
  if (name === "authorize_writes") return executeAuthorizeWrites(ctx);
  return failure("invalid_input", `unknown panel-app tool: ${String(name)}`);
}
