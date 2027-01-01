/**
 * Real-process smoke test for restart-helper.js on Windows.
 *
 * It copies the Node executable under a unique name, starts one dummy
 * "app" process, then runs the real helper and verifies that the old process
 * is terminated and a fresh one is launched detached. It never touches DSH.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { HELPER_ENV, LOG_FILE } from "../packages/sidebar-restart/restart-helper.js";

if (process.platform !== "win32") {
  console.log("process integration test is Windows-only; skipped");
  process.exit(0);
}

const helperPath = fileURLToPath(
  new URL("../packages/sidebar-restart/restart-helper.js", import.meta.url),
);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
};
const readPids = (markerPath) => {
  if (!existsSync(markerPath)) return {};
  const pids = {};
  for (const line of readFileSync(markerPath, "utf8").split(/\r?\n/)) {
    const match = /^(old|new):(\d+)$/.exec(line);
    if (match) pids[match[1]] = Number(match[2]);
  }
  return pids;
};
async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const temp = mkdtempSync(path.join(os.tmpdir(), "dsh-sidebar-restart-integration-"));
const copiedExe = path.join(temp, `dsh-restart-test-node-${process.pid}.exe`);
const dummyScript = path.join(temp, "dummy-app.mjs");
const markerPath = path.join(temp, "pids.txt");
let oldPid = null;
let newPid = null;
let oldProcess = null;

try {
  copyFileSync(process.execPath, copiedExe);
  writeFileSync(
    dummyScript,
    [
      'import { appendFileSync } from "node:fs";',
      "const [marker, label] = process.argv.slice(2);",
      'appendFileSync(marker, `${label}:${process.pid}\\n`);',
      "setInterval(() => {}, 1000);",
      "",
    ].join("\n"),
  );

  oldProcess = spawn(copiedExe, [dummyScript, markerPath, "old"], {
    stdio: "ignore",
    windowsHide: true,
  });
  oldPid = oldProcess.pid;
  await waitFor(() => readPids(markerPath).old === oldPid, 8000, "old dummy app to start");
  assert.equal(alive(oldPid), true);

  const helper = spawn(process.execPath, [helperPath], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: {
      ...process.env,
      [HELPER_ENV]: JSON.stringify({
        exe: copiedExe,
        args: [dummyScript, markerPath, "new"],
        cwd: temp,
        delayMs: 50,
        mainPid: oldPid,
        hostPid: process.pid,
      }),
    },
  });
  let stderr = "";
  helper.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const exitCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        helper.kill();
      } catch {}
      reject(new Error(`Helper did not exit. stderr=${stderr}`));
    }, 20000);
    helper.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    helper.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  assert.equal(exitCode, 0, `helper stderr=${stderr}`);

  await waitFor(() => !alive(oldPid), 5000, "old dummy app to exit");
  newPid = await waitFor(
    () => {
      const pid = readPids(markerPath).new;
      return pid && alive(pid) ? pid : null;
    },
    10000,
    "new dummy app to start",
  );
  assert.notEqual(newPid, oldPid);

  const log = existsSync(LOG_FILE) ? readFileSync(LOG_FILE, "utf8") : "";
  assert.match(log, /relaunched: .*dsh-restart-test-node-/);
  console.log(`process integration passed: old PID ${oldPid} -> new PID ${newPid}`);
} finally {
  for (const pid of [newPid, oldPid]) {
    if (!pid) continue;
    try {
      if (alive(pid)) process.kill(pid);
    } catch {}
  }
  if (oldProcess && oldProcess.exitCode === null) {
    await Promise.race([new Promise((resolve) => oldProcess.once("exit", resolve)), delay(2000)]);
  }
  if (newPid) await waitFor(() => !alive(newPid), 5000, "new dummy app cleanup").catch(() => {});
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {}
}
