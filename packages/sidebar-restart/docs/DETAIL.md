# @local/sidebar-restart

A plugin bundle that adds a **Restart** tab to the DSH right sidebar. Pressing
the button in that tab relaunches the DeepSeek Harness desktop application.

## What it does

1. **Client** (`client.js`) registers an extension sidebar-right tab type
   (`kind: "restart"`) with a button body. On click it POSTs to the Host
   webServer route `/dsh-restart-request`.
2. **Host** (`index.js`) runs inside the Desktop Host process (the private
   Node-mode child of Electron main). It registers an exact-path HTTP handler
   on `ctx.webServer` that writes a marker file:
   `<projectDir>/.dsh-restart-request.json`.
3. **Electron main (host work, not this bundle)** watches that marker and, on
   presence, calls `app.relaunch(); quitWithoutConfirmation()`.

## Why a marker file

A plugin cannot call `app.relaunch()` — only Electron main can. The Desktop
Host child is a plain Node process (spawned with `stdio: ["ignore","pipe",
"pipe","ipc"]`, env `DSH_DESKTOP_MAIN_EXTENSIONS=1`), so it cannot `import
{ app } from "electron"`. The marker file is the bridge: the Host writes it,
Electron main watches and relaunches.

## Contract (agreed with the Electron main watcher)

| Item | Value |
|------|-------|
| Marker path | `<projectDir>/.dsh-restart-request.json` |
| Marker body | `{ "requestedAt": "<ISO>", "reason": "plugin-sidebar-restart" }` |
| Host route | `POST /dsh-restart-request` (exact, `auth: "anonymous"`) |
| Reader | Electron main polls/`fs.watch` the marker, then relaunches |

`projectDir` is the desktop plugin profile directory. The Desktop Host child
derives it as `process.argv[3]` (`argv[0]` = Electron executable in Node mode,
`argv[1]` = host entry, `argv[2]` = runtimeDir, `argv[3]` = projectDir).
Electron main already holds the same value as `DesktopHostProcess#projectDir`.

## Files

- `package.json` — bundle manifest; `dsh.bundle.patch` points at
  `cordis.patch.yml`; `dsh.client` injects the sidebar-right client.
- `index.js` — host half; webServer route writing the marker.
- `client.js` — client half; sidebar-right tab type + body + title.
- `cordis.patch.yml` — bundle insert entry.
- `icon.svg` — sidebar tab icon.
- `locale/en.json`, `locale/zh.json` — the plugin's own locale dictionary.

## Host-side dependency (not shipped here)

The actual relaunch requires a small Electron-main watcher. The marker is
written by this bundle; the watcher that reads it and calls
`app.relaunch(); quitWithoutConfirmation()` (and deletes the marker to avoid
a relaunch loop) is delivered as separate host work.
