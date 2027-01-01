/**
 * Detached restart helper for the DSH desktop app.
 *
 * The Host process cannot call Electron's app.relaunch(), and some DSH builds
 * (including 0.4.0-rc.2) never load dsh.desktop.main extensions. This script
 * is therefore started as a throwaway Node-mode child of the Host:
 *
 *   1. Wait briefly so the HTTP response can reach the browser.
 *   2. Terminate every other process running this app executable.
 *   3. Wait until they are gone, then launch the executable again detached.
 *
 * Only Node built-ins are used. The script has no dependency on Electron's
 * main-process APIs or on a marker-file watcher inside DSH.
 */
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const HELPER_ENV = "DSH_SIDEBAR_RESTART_PAYLOAD";
export const LOG_FILE = path.join(os.tmpdir(), "dsh-sidebar-restart.log");

const DEFAULT_DELAY_MS = 800;
const MAX_DELAY_MS = 5000;
const EXIT_TIMEOUT_MS = 8000;
const TERM_GRACE_MS = 2500;
const POLL_MS = 100;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Append a diagnostic line to the helper log. Logging must never block a restart. */
export function appendRestartLog(message) {
  try {
    appendFileSync(
      LOG_FILE,
      `[${new Date().toISOString()}] [pid ${process.pid}] ${message}\n`,
      "utf8",
    );
  } catch {
    // Best effort only.
  }
}

/** Validate and normalise the JSON payload passed by the Host over the environment. */
export function parsePayload(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error(`${HELPER_ENV} is missing`);
  }
  let input;
  try {
    input = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid restart payload JSON: ${error.message}`);
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Restart payload must be an object");
  }

  const exe = typeof input.exe === "string" ? input.exe.trim() : "";
  if (!exe || exe.includes("\0") || !path.isAbsolute(exe)) {
    throw new Error("Restart payload requires an absolute executable path");
  }

  const rawArgs = input.args === undefined ? [] : input.args;
  if (
    !Array.isArray(rawArgs) ||
    rawArgs.some((arg) => typeof arg !== "string" || arg.includes("\0"))
  ) {
    throw new Error("Restart payload args must be an array of strings");
  }

  const cwd =
    typeof input.cwd === "string" && input.cwd.trim() && !input.cwd.includes("\0")
      ? input.cwd
      : path.dirname(exe);

  let delayMs = input.delayMs === undefined ? DEFAULT_DELAY_MS : Number(input.delayMs);
  if (!Number.isFinite(delayMs)) throw new Error("Restart delayMs must be a finite number");
  delayMs = Math.max(0, Math.min(MAX_DELAY_MS, delayMs));

  return {
    exe,
    args: [...rawArgs],
    cwd,
    delayMs,
    mainPid: Number.isInteger(input.mainPid) && input.mainPid > 0 ? input.mainPid : null,
    hostPid: Number.isInteger(input.hostPid) && input.hostPid > 0 ? input.hostPid : null,
  };
}

/**
 * Build the environment for the fresh GUI process. Electron treats
 * ELECTRON_RUN_AS_NODE=1 as "run as plain Node", so it must be removed.
 */
export function buildRelaunchEnv(sourceEnv) {
  const env = {};
  for (const [key, value] of Object.entries(sourceEnv ?? {})) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (upper === "ELECTRON_RUN_AS_NODE" || upper === HELPER_ENV) continue;
    if (upper === "DSH_PROFILE") continue;
    env[key] = value;
  }
  const profileKey = Object.keys(sourceEnv ?? {}).find(
    (key) => key.toUpperCase() === "DSH_PROFILE" && sourceEnv[key],
  );
  env.DSH_PROFILE = profileKey ? sourceEnv[profileKey] : "desktop";
  return env;
}

/** Normalise an executable path for exact same-app comparison. */
export function normalizeExecutablePath(value, platform = process.platform) {
  if (typeof value !== "string" || !value) return "";
  if (platform === "win32") {
    let normalized = value;
    if (normalized.startsWith("\\\\?\\")) normalized = normalized.slice(4);
    if (normalized.startsWith("\\??\\")) normalized = normalized.slice(4);
    return path.win32.normalize(normalized).toLowerCase();
  }
  return path.posix.normalize(value);
}

/** Parse the JSON emitted by listAppPidsSync's PowerShell query. */
export function parseWindowsProcessList(stdout, exe) {
  const text = String(stdout ?? "").replace(/^\uFEFF/, "").trim();
  if (!text) return [];
  const parsed = JSON.parse(text);
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const wanted = normalizeExecutablePath(exe, "win32");
  const pids = [];
  for (const row of rows) {
    const pid = Number(row?.ProcessId);
    if (
      Number.isInteger(pid) &&
      pid > 0 &&
      normalizeExecutablePath(row?.ExecutablePath, "win32") === wanted
    ) {
      pids.push(pid);
    }
  }
  return [...new Set(pids)];
}

/** Parse `ps -Ao pid=,command=` output. */
export function parsePosixProcessList(stdout, exe) {
  const wanted = path.posix.normalize(exe);
  const pids = [];
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const command = match[2].trim();
    if (command === wanted || command.startsWith(`${wanted} `)) {
      pids.push(Number(match[1]));
    }
  }
  return [...new Set(pids)];
}

/** List PIDs whose executable is exactly the app executable (including app children). */
export function listAppPidsSync(exe, platform = process.platform) {
  if (platform === "win32") {
    const script =
      "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding -ArgumentList $false; " +
      "$ErrorActionPreference = 'Stop'; " +
      "$rows = @(Get-CimInstance Win32_Process -Property ProcessId,ExecutablePath | Select-Object ProcessId,ExecutablePath); " +
      "ConvertTo-Json -InputObject $rows -Compress";
    const stdout = execFileSync(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: 8000,
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    return parseWindowsProcessList(stdout, exe);
  }
  const stdout = execFileSync("ps", ["-Ao", "pid=,command="], {
    encoding: "utf8",
    timeout: 8000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return parsePosixProcessList(stdout, exe);
}

/** What to launch for the platform. macOS apps are reopened through LaunchServices. */
export function relaunchCommand(payload, platform) {
  if (platform === "darwin") {
    const app = /^(.*\.app)\/Contents\/MacOS\//i.exec(payload.exe);
    if (app) return { command: "open", args: ["-n", app[1]] };
  }
  return { command: payload.exe, args: [...payload.args] };
}

/** Spawn detached and resolve once the OS reports that the new process started. */
export function launchDetached(command, args, options) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, options);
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
        resolve();
      } catch (error) {
        reject(error);
      }
    });
  });
}

function createDefaultDeps() {
  return {
    platform: process.platform,
    pid: process.pid,
    env: process.env,
    sleep,
    now: () => Date.now(),
    listAppPids: async (exe, platform) => listAppPidsSync(exe, platform),
    isAlive: (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return error?.code === "EPERM";
      }
    },
    kill: (pid, signal, platform) => {
      if (platform === "win32") process.kill(pid);
      else process.kill(pid, signal);
    },
    launch: launchDetached,
    log: appendRestartLog,
  };
}

/** Wait for the old app processes to disappear; on POSIX escalate stuck ones to SIGKILL. */
export async function waitForProcessesToExit(pids, deps, options = {}) {
  const timeoutMs = options.timeoutMs ?? EXIT_TIMEOUT_MS;
  const graceMs = options.graceMs ?? TERM_GRACE_MS;
  const startedAt = deps.now();
  let escalated = false;

  while (true) {
    const alive = pids.filter((pid) => deps.isAlive(pid));
    if (alive.length === 0) return;
    const elapsed = deps.now() - startedAt;

    if (deps.platform !== "win32" && !escalated && elapsed >= graceMs) {
      for (const pid of alive) {
        try {
          deps.kill(pid, "SIGKILL", deps.platform);
        } catch (error) {
          if (error?.code !== "ESRCH") {
            deps.log(`SIGKILL ${pid} failed: ${error?.message ?? error}`);
          }
        }
      }
      escalated = true;
    }

    if (elapsed >= timeoutMs) {
      throw new Error(`Timed out waiting for process exit: ${alive.join(", ")}`);
    }
    await deps.sleep(POLL_MS);
  }
}

/**
 * Stop the current app processes and launch a fresh instance.
 * Dependency overrides are used by the unit tests; production uses the defaults.
 */
export async function restartApplication(input, overrides = {}) {
  const payload = parsePayload(JSON.stringify(input));
  const deps = { ...createDefaultDeps(), ...overrides };
  const selfPid = deps.pid;
  const platform = deps.platform;

  await deps.sleep(payload.delayMs);
  deps.log(
    `restart requested: exe=${payload.exe} mainPid=${payload.mainPid ?? "?"} hostPid=${payload.hostPid ?? "?"}`,
  );

  const listed = await deps.listAppPids(payload.exe, platform);
  const targets = [
    ...new Set(
      listed
        .map(Number)
        .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== selfPid),
    ),
  ];
  deps.log(
    targets.length > 0
      ? `stopping app PIDs: ${targets.join(", ")}`
      : "no running app processes found before relaunch",
  );

  for (const pid of targets) {
    try {
      deps.kill(pid, "SIGTERM", platform);
    } catch (error) {
      if (error?.code !== "ESRCH") {
        deps.log(`Kill ${pid} failed: ${error?.message ?? error}`);
      }
    }
  }
  if (targets.length > 0) await waitForProcessesToExit(targets, deps);

  // If the user (or another restart helper) already opened a fresh instance
  // while we were waiting, do not create a second window.
  const remaining = (await deps.listAppPids(payload.exe, platform)).filter(
    (pid) => Number.isInteger(pid) && pid > 0 && pid !== selfPid,
  );
  if (remaining.length > 0) {
    deps.log(
      `another app instance is already running (PIDs: ${remaining.join(", ")}); skipping relaunch`,
    );
    return { relaunched: false, reason: "already-running", pids: remaining };
  }

  const spec = relaunchCommand(payload, platform);
  const env = buildRelaunchEnv(deps.env);
  await deps.launch(spec.command, spec.args, {
    cwd: payload.cwd,
    env,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    shell: false,
  });
  deps.log(`relaunched: ${spec.command}`);
  return { relaunched: true, stopped: targets };
}

async function runCli() {
  try {
    const payload = parsePayload(process.env[HELPER_ENV]);
    await restartApplication(payload);
  } catch (error) {
    appendRestartLog(`restart helper failed: ${error?.stack ?? error}`);
    process.exitCode = 1;
  }
}

// Only auto-run when invoked as the helper script (not when imported by tests).
const invokedAsHelper =
  typeof process.argv[1] === "string" &&
  path.basename(process.argv[1]).toLowerCase() === "restart-helper.js";

if (invokedAsHelper) {
  await runCli();
}
