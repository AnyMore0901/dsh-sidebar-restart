/**
 * Host half of the @local/sidebar-restart bundle.
 *
 * This runs inside the DSH Desktop Host process (the private Node-mode child
 * of Electron main) and owns the restart orchestration. Clicking the sidebar
 * entry POSTs to the exact-path webServer route below. The handler starts a
 * short-lived, detached copy of this same process as a plain Node script
 * (restart-helper.js), which terminates the old app processes and launches a
 * fresh instance.
 *
 * Earlier versions wrote a marker file for a `dsh.desktop.main` extension to
 * consume. DSH 0.4.0-rc.2 does not load such extensions, so the marker stayed
 * on disk forever and the UI appeared stuck. The marker is now only a legacy
 * artefact that gets cleaned up; it is not part of the restart path.
 */
import { spawn as nodeSpawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** WebServer route the Client button POSTs to. */
export const RESTART_ROUTE = "/dsh-restart-request";
/** Marker written by versions <= 1.0.1; removed when found, never waited on. */
export const LEGACY_RESTART_MARKER = ".dsh-restart-request.json";
/** Environment variable carrying the JSON payload to restart-helper.js. */
export const HELPER_ENV = "DSH_SIDEBAR_RESTART_PAYLOAD";

const HELPER_PATH = fileURLToPath(new URL("./restart-helper.js", import.meta.url));
const LEGACY_REASON = "plugin-sidebar-restart";

/** True when this process is the packaged Desktop Host (where process.execPath is the app). */
export function isDesktopHost(env = process.env, argv = process.argv) {
  const entry = typeof argv[1] === "string" ? argv[1].replace(/\\/g, "/") : "";
  return entry.includes("/dsh-desktop-host/") || Boolean(env.DSH_PRIMARY_RUNTIME);
}

/**
 * Remove a marker left behind by the old main-extension design. Only files
 * carrying our own reason are touched, so unrelated files are left alone.
 */
export function cleanupLegacyMarker(profileDir) {
  if (typeof profileDir !== "string" || !profileDir) return false;
  const markerPath = join(profileDir, LEGACY_RESTART_MARKER);
  try {
    if (!existsSync(markerPath)) return false;
    const marker = JSON.parse(readFileSync(markerPath, "utf8"));
    if (marker?.reason !== LEGACY_REASON) return false;
    rmSync(markerPath, { force: true });
    return true;
  } catch (error) {
    console.warn("[sidebar-restart] could not clean legacy restart marker", error);
    return false;
  }
}

/** Build the request sent to the helper. `args`/`cwd` describe how to reopen the app. */
export function buildRestartPayload(options = {}) {
  const execPath = options.execPath ?? process.execPath;
  return {
    exe: execPath,
    args: options.args ? [...options.args] : [],
    cwd: options.cwd ?? dirname(execPath),
    mainPid: options.mainPid ?? process.ppid,
    hostPid: options.hostPid ?? process.pid,
  };
}

function withEnv(env, key, value) {
  const next = {};
  const upperKey = key.toUpperCase();
  for (const [name, existing] of Object.entries(env ?? {})) {
    if (name.toUpperCase() === upperKey || existing === undefined) continue;
    next[name] = existing;
  }
  next[key] = value;
  return next;
}

/** Start the detached Node-mode helper. Resolves only after the child actually spawned. */
export function launchRestartHelper(options = {}) {
  const execPath = options.execPath ?? process.execPath;
  const helperPath = options.helperPath ?? HELPER_PATH;
  const spawnImpl = options.spawnImpl ?? nodeSpawn;
  const payload =
    options.payload ??
    buildRestartPayload({
      execPath,
      args: options.args,
      cwd: options.cwd,
      mainPid: options.mainPid,
      hostPid: options.hostPid,
    });
  let env = options.env ?? process.env;
  env = withEnv(env, "ELECTRON_RUN_AS_NODE", "1");
  env = withEnv(env, HELPER_ENV, JSON.stringify(payload));

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnImpl(execPath, [helperPath], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        shell: false,
        env,
      });
    } catch (error) {
      reject(error);
      return;
    }
    let settled = false;
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.once("spawn", () => {
      if (settled) return;
      settled = true;
      try {
        child.unref();
        resolve(payload);
      } catch (error) {
        reject(error);
      }
    });
  });
}

/**
 * Create the request handler. `options` exists for tests:
 *   isDesktop(): boolean
 *   spawnHelper(): Promise<unknown>
 */
export function createRestartHandler(options = {}) {
  const spawnHelper = options.spawnHelper ?? (() => launchRestartHelper(options));
  const desktopCheck = options.isDesktop ?? (() => isDesktopHost(options.env, options.argv));

  let accepted = false;
  let pending = null;

  const requestRestart = () => {
    if (accepted) {
      return Promise.resolve({
        status: 202,
        body: { accepted: true, alreadyRequested: true },
      });
    }
    if (pending) return pending;

    pending = (async () => {
      if (!desktopCheck()) {
        return {
          status: 501,
          body: { accepted: false, error: "desktop-only" },
        };
      }
      try {
        await spawnHelper();
        accepted = true;
        return {
          status: 202,
          body: { accepted: true, restarting: true },
        };
      } catch (error) {
        console.error("[sidebar-restart] failed to start restart helper", error);
        return {
          status: 500,
          body: { accepted: false, error: String(error?.message ?? error) },
        };
      }
    })().finally(() => {
      pending = null;
    });
    return pending;
  };

  return async (req, res) => {
    const respond = (status, payload) => {
      res.statusCode = status;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify(payload));
    };
    if (req.method !== "POST") {
      respond(405, { error: "method-not-allowed" });
      return;
    }
    const result = await requestRestart();
    respond(result.status, result.body);
  };
}

/**
 * Host plugin body. The webServer service may not be up at plugin-apply
 * time, so subscribe with the runtime `ctx.inject(services, fn)` form.
 * The optional `options` argument is used by tests.
 */
export function apply(ctx, options = {}) {
  const profileDir = options.profileDir ?? process.argv[3] ?? "";
  cleanupLegacyMarker(profileDir);

  ctx.inject(["webServer"], (webCtx) => {
    const web = webCtx.webServer;
    const dispose = web.register({
      kind: "exact",
      path: RESTART_ROUTE,
      // Same-origin browser fetch from the already-authenticated DSH page.
      auth: "anonymous",
      handler: createRestartHandler(options),
    });
    webCtx.effect(() => () => dispose(), "sidebar-restart: restart route");
  });
}
