/**
 * Host half of the @local/sidebar-restart bundle.
 *
 * This runs inside the Desktop Host process (the private Node-mode child
 * spawned by Electron main). It registers an exact-path HTTP route on the
 * Host webServer. When the Client tab's "Restart" button is pressed, the
 * Client issues a same-origin POST to that route; this handler writes a
 * marker file into the project (plugin profile) directory. The marker is
 * the agreed restart contract: Electron main (host side) watches
 * <projectDir>/.dsh-restart-request.json and, on presence, relaunches the
 * app.
 *
 * Why a marker file: a plugin cannot call app.relaunch() — only Electron
 * main can. The marker bridges the sandboxed Host child to Electron main.
 *
 * Path facts:
 *   process.argv[0] = Electron executable (Node mode)
 *   process.argv[1] = this host entry script
 *   process.argv[2] = runtimeDir
 *   process.argv[3] = projectDir (the plugin profile directory; the same
 *                     value Electron main holds as DesktopHostProcess
 *                     projectDir)
 */
import { writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";

/** Marker file name shared with the Electron main watcher (host work). */
export const RESTART_MARKER = ".dsh-restart-request.json";
/** WebServer route the Client button POSTs to. */
export const RESTART_ROUTE = "/dsh-restart-request";

/** Derive the plugin profile directory from this host process's argv. */
function projectDir() {
  return process.argv[3] ?? "";
}

/** Write the restart marker, awaiting the file write to settle. */
async function writeRestartMarker() {
  const path = join(projectDir(), RESTART_MARKER);
  await mkdir(dirname(path), { recursive: true });
  const body = {
    requestedAt: new Date().toISOString(),
    reason: "plugin-sidebar-restart",
  };
  await writeFile(path, JSON.stringify(body, null, 2), "utf8");
  return path;
}

/**
 * Host plugin body. The webServer service may not be up at plugin-apply
 * time, so subscribe with the runtime `ctx.inject(services, fn)` form (the
 * same pattern dsh-client-modules uses to register its bundle route).
 */
export function apply(ctx) {
  ctx.inject(["webServer"], (webCtx) => {
    const web = webCtx.webServer;
    const dispose = web.register({
      kind: "exact",
      path: RESTART_ROUTE,
      // Matches the pattern the client-modules bundle route uses for
      // same-origin browser fetch; the page is already authenticated.
      auth: "anonymous",
      // Handlers answer any method; webServer `resource`s answer GET/HEAD only.
      handler: (req, res) => {
        const respond = (status, payload) => {
          res.statusCode = status;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify(payload));
        };
        if (req.method !== "POST") {
          respond(405, { error: "method-not-allowed" });
          return;
        }
        writeRestartMarker()
          .then((path) => respond(200, { accepted: true, marker: path }))
          .catch((error) => {
            console.error("[sidebar-restart] marker write failed", error);
            respond(500, { accepted: false, error: String(error) });
          });
      },
    });
    webCtx.effect(() => () => dispose(), "sidebar-restart: restart route");
  });
}
