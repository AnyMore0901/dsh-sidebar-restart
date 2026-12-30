// Functional test harness for @local/sidebar-restart-main-ext (no Electron needed).
// Each case runs against a fresh temp DSH_HOME + fresh extension instance.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ext = await import("file:///C:/Users/zhang/.dsh/profile-bundles/sidebar-restart-main-ext/main.js");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withExt(markerBody, settleMs) {
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), "sre-test-"));
  const profile = join(process.env.DSH_HOME, "profiles", "desktop");
  mkdirSync(profile, { recursive: true });
  const MARKER = join(profile, ".dsh-restart-request.json");
  const calls = [];
  const fakeApi = {
    app: {
      relaunch() { calls.push("relaunch"); },
      quit() { calls.push("quit"); },
      exit() { calls.push("exit"); },
    },
  };
  const dispose = await ext.start(fakeApi);
  await sleep(200);
  if (markerBody !== null) writeFileSync(MARKER, JSON.stringify(markerBody));
  await sleep(settleMs); // poll fires at ~1400ms
  const result = { relaunch: calls.includes("relaunch"), quit: calls.includes("quit"), markerExists: existsSync(MARKER) };
  dispose();
  rmSync(process.env.DSH_HOME, { recursive: true, force: true });
  return result;
}

const c1 = await withExt({ requestedAt: new Date().toISOString(), reason: "plugin-sidebar-restart" }, 2200);
const c2 = await withExt({ requestedAt: new Date(Date.now() - 12 * 60 * 1000).toISOString(), reason: "plugin-sidebar-restart" }, 2200);
const c3 = await withExt({ requestedAt: new Date().toISOString(), reason: "something-else" }, 2200);

const ok = c1.relaunch && c1.quit && !c1.markerExists
  && !c2.relaunch && !c2.markerExists
  && !c3.relaunch && c3.markerExists;

console.log(JSON.stringify({
  case1_fresh: { ...c1, pass: c1.relaunch && c1.quit && !c1.markerExists },
  case2_stale: { ...c2, pass: !c2.relaunch && !c2.markerExists },
  case3_unknownReason: { ...c3, pass: !c3.relaunch && c3.markerExists },
}, null, 2));
console.log(ok ? "ALL CASES PASS" : "FAIL");
process.exit(ok ? 0 : 1);
