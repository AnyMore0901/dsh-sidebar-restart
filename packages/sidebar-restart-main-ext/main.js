// @local/sidebar-restart-main-ext — Electron main extension for the DSH desktop profile.
// Watches <profile>/.dsh-restart-request.json (written by @local/sidebar-restart's
// POST /dsh-restart-request route) and, on a fresh request, deletes the marker and
// relaunches + quits the app. Runs inside Electron main via dsh.desktop.main.

import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const MARKER_NAME = ".dsh-restart-request.json";
const POLL_MS = 1200;
const STALE_MS = 10 * 60 * 1000; // markers older than this are cleaned up, not acted on
const LOG = "[sidebar-restart-main-ext]";

function candidateDirs() {
	const dirs = [];
	const envHome = process.env.DSH_HOME;
	if (typeof envHome === "string" && envHome.trim().length > 0) {
		dirs.push(join(envHome.trim(), "profiles", "desktop"));
	}
	dirs.push(join(homedir(), ".dsh", "profiles", "desktop"));
	return [...new Set(dirs)];
}

export async function start(api) {
	const dirs = candidateDirs();
	const bootAt = Date.now(); // markers written before this process existed are leftovers
	let disposed = false;
	let quitting = false;

	console.error(`${LOG} watching: ${dirs.join(" | ")}`);

	const readMarker = (dir) => {
		const path = join(dir, MARKER_NAME);
		if (!existsSync(path)) return null;
		try {
			return { path, body: JSON.parse(readFileSync(path, "utf8")) };
		} catch {
			return null; // partial write; the next poll re-reads
		}
	};

	const removeAll = () => {
		for (const dir of dirs) {
			try {
				rmSync(join(dir, MARKER_NAME), { force: true });
			} catch {}
		}
	};

	const poll = () => {
		if (disposed || quitting) return;
		for (const dir of dirs) {
			const found = readMarker(dir);
			if (!found) continue;
			const reason = found.body && found.body.reason;
			if (reason !== "plugin-sidebar-restart") continue; // unknown marker: leave it alone
			const at = Date.parse(found.body && found.body.requestedAt);
			if (Number.isFinite(at) && bootAt - at > STALE_MS) {
				console.error(`${LOG} invalid/stale marker, cleaning up: ${found.path}`);
				removeAll();
				return;
			}
			console.error(`${LOG} restart requested (${found.path}); relaunching app`);
			removeAll();
			quitting = true;
			try {
				api.app.relaunch();
			} catch (err) {
				console.error(`${LOG} relaunch failed:`, err);
			}
			setTimeout(() => {
				try {
					api.app.quit();
				} catch {}
				// Force exit if a quit confirmation or close handler blocks app.quit().
				setTimeout(() => {
					try {
						api.app.exit(0);
					} catch {}
				}, 2500);
			}, 300);
			// If the process somehow survives the quit attempt, resume watching
			// after a cooldown so the next click still works.
			setTimeout(() => {
				quitting = false;
			}, 8000);
			return;
		}
	};

	const timer = setInterval(poll, POLL_MS);
	poll();

	return function dispose() {
		disposed = true;
		clearInterval(timer);
	};
}
