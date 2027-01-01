import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  apply,
  cleanupLegacyMarker,
  createRestartHandler,
  HELPER_ENV,
  isDesktopHost,
  launchRestartHelper,
  LEGACY_RESTART_MARKER,
  RESTART_ROUTE,
} from "../packages/sidebar-restart/index.js";
import {
  buildRelaunchEnv,
  normalizeExecutablePath,
  parsePayload,
  parsePosixProcessList,
  parseWindowsProcessList,
  relaunchCommand,
  restartApplication,
} from "../packages/sidebar-restart/restart-helper.js";

const nativeExe =
  process.platform === "win32"
    ? "C:\\Fake App\\DeepSeek Harness.exe"
    : "/opt/fake app/DeepSeek Harness";

function fakeResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: "",
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(chunk) {
      this.body += chunk ?? "";
    },
  };
}

async function invoke(handler, method = "POST") {
  const res = fakeResponse();
  await handler({ method }, res);
  return {
    status: res.statusCode,
    headers: res.headers,
    body: JSON.parse(res.body),
  };
}

test("host: POST starts exactly one helper and duplicates are accepted without respawn", async () => {
  let calls = 0;
  const handler = createRestartHandler({
    isDesktop: () => true,
    spawnHelper: async () => {
      calls += 1;
    },
  });

  const first = await invoke(handler);
  assert.equal(first.status, 202);
  assert.deepEqual(first.body, { accepted: true, restarting: true });
  assert.match(first.headers["content-type"], /application\/json/);

  const second = await invoke(handler);
  assert.equal(second.status, 202);
  assert.equal(second.body.accepted, true);
  assert.equal(second.body.alreadyRequested, true);
  assert.equal(calls, 1);
});

test("host: concurrent requests share one pending spawn", async () => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const handler = createRestartHandler({
    isDesktop: () => true,
    spawnHelper: async () => {
      calls += 1;
      await gate;
    },
  });

  const pending = Promise.all([invoke(handler), invoke(handler)]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  release();
  const results = await pending;
  assert.deepEqual(
    results.map((result) => result.status),
    [202, 202],
  );
  assert.equal(calls, 1);
});

test("host: a failed spawn returns 500 and the button can retry", async () => {
  let calls = 0;
  const handler = createRestartHandler({
    isDesktop: () => true,
    spawnHelper: async () => {
      calls += 1;
      if (calls === 1) throw new Error("spawn boom");
    },
  });

  const failed = await invoke(handler);
  assert.equal(failed.status, 500);
  assert.equal(failed.body.accepted, false);
  assert.match(failed.body.error, /spawn boom/);

  const retried = await invoke(handler);
  assert.equal(retried.status, 202);
  assert.equal(retried.body.accepted, true);
  assert.equal(calls, 2);
});

test("host: GET is rejected and non-desktop hosts cannot schedule a relaunch", async () => {
  let calls = 0;
  const handler = createRestartHandler({
    isDesktop: () => false,
    spawnHelper: async () => {
      calls += 1;
    },
  });
  assert.equal((await invoke(handler, "GET")).status, 405);
  const unsupported = await invoke(handler);
  assert.equal(unsupported.status, 501);
  assert.deepEqual(unsupported.body, { accepted: false, error: "desktop-only" });
  assert.equal(calls, 0);

  assert.equal(isDesktopHost({}, ["node", "/repo/bin/dsh.js"]), false);
  assert.equal(isDesktopHost({ DSH_PRIMARY_RUNTIME: "1" }, ["node", "x"]), true);
  assert.equal(
    isDesktopHost(
      {},
      ["app.exe", "C:\\app\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\index.js"],
    ),
    true,
  );
});

test("host: helper is spawned in Node mode with a detached, validated payload", async () => {
  let captured;
  let unreffed = 0;
  const child = {
    once(event, callback) {
      if (event === "spawn") queueMicrotask(() => callback());
    },
    unref() {
      unreffed += 1;
    },
  };
  const payload = await launchRestartHelper({
    execPath: nativeExe,
    helperPath: "C:\\plugin\\restart-helper.js",
    mainPid: 111,
    hostPid: 222,
    env: {
      Path: "keep-me",
      electron_run_as_node: "0",
      dsh_sidebar_restart_payload: "stale",
    },
    spawnImpl(command, args, options) {
      captured = { command, args, options };
      return child;
    },
  });

  assert.equal(captured.command, nativeExe);
  assert.deepEqual(captured.args, ["C:\\plugin\\restart-helper.js"]);
  assert.equal(captured.options.detached, true);
  assert.equal(captured.options.stdio, "ignore");
  assert.equal(captured.options.windowsHide, true);
  assert.equal(captured.options.shell, false);
  assert.equal(unreffed, 1);

  const env = captured.options.env;
  assert.equal(env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(env.Path, "keep-me");
  assert.equal(
    Object.keys(env).filter((key) => key.toUpperCase() === "ELECTRON_RUN_AS_NODE").length,
    1,
  );
  assert.equal(
    Object.keys(env).filter((key) => key.toUpperCase() === HELPER_ENV).length,
    1,
  );
  assert.deepEqual(JSON.parse(env[HELPER_ENV]), payload);
  assert.equal(payload.mainPid, 111);
  assert.equal(payload.hostPid, 222);
  assert.deepEqual(payload.args, []);
});

test("host: an async spawn error rejects launchRestartHelper", async () => {
  const child = {
    once(event, callback) {
      if (event === "error") queueMicrotask(() => callback(new Error("ENOENT helper")));
    },
    unref() {},
  };
  await assert.rejects(
    launchRestartHelper({
      execPath: nativeExe,
      spawnImpl: () => child,
      env: {},
    }),
    /ENOENT helper/,
  );
});

test("host: apply registers the exact route and removes only our legacy marker", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dsh-restart-marker-"));
  try {
    const markerPath = path.join(dir, LEGACY_RESTART_MARKER);
    writeFileSync(
      markerPath,
      JSON.stringify({ requestedAt: "2027-01-01T15:42:21.340Z", reason: "plugin-sidebar-restart" }),
    );

    let registration;
    let disposeRoute;
    let effectDisposer;
    const ctx = {
      inject(services, callback) {
        assert.deepEqual(services, ["webServer"]);
        callback({
          webServer: {
            register(value) {
              registration = value;
              disposeRoute = () => {
                registration = null;
              };
              return disposeRoute;
            },
          },
          effect(factory) {
            effectDisposer = factory();
          },
        });
      },
    };
    apply(ctx, {
      profileDir: dir,
      isDesktop: () => false,
      spawnHelper: async () => {},
    });

    assert.equal(existsSync(markerPath), false);
    assert.equal(registration.kind, "exact");
    assert.equal(registration.path, RESTART_ROUTE);
    assert.equal(registration.auth, "anonymous");
    assert.equal((await invoke(registration.handler, "GET")).status, 405);
    assert.equal(typeof effectDisposer, "function");
    effectDisposer();
    assert.equal(registration, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("host: cleanupLegacyMarker ignores unknown reasons and missing directories", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dsh-restart-marker-"));
  try {
    const markerPath = path.join(dir, LEGACY_RESTART_MARKER);
    writeFileSync(markerPath, JSON.stringify({ reason: "someone-else" }));
    assert.equal(cleanupLegacyMarker(dir), false);
    assert.equal(existsSync(markerPath), true);
    assert.equal(cleanupLegacyMarker(""), false);
    assert.equal(cleanupLegacyMarker(path.join(dir, "missing")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("helper: payload validation, defaults and clamping", () => {
  const input = {
    exe: nativeExe,
    args: ["--flag"],
    mainPid: 41,
    hostPid: 42,
  };
  const parsed = parsePayload(JSON.stringify(input));
  assert.equal(parsed.exe, nativeExe);
  assert.deepEqual(parsed.args, ["--flag"]);
  assert.notEqual(parsed.args, input.args);
  assert.equal(parsed.cwd, path.dirname(nativeExe));
  assert.equal(parsed.delayMs, 800);
  assert.equal(parsed.mainPid, 41);
  assert.equal(parsed.hostPid, 42);

  assert.equal(parsePayload(JSON.stringify({ exe: nativeExe, delayMs: -5 })).delayMs, 0);
  assert.equal(parsePayload(JSON.stringify({ exe: nativeExe, delayMs: 99999 })).delayMs, 5000);
  assert.equal(parsePayload(JSON.stringify({ exe: nativeExe, delayMs: "25" })).delayMs, 25);

  for (const bad of [
    undefined,
    "",
    "{",
    "[]",
    JSON.stringify({}),
    JSON.stringify({ exe: "relative/app" }),
    JSON.stringify({ exe: nativeExe, args: [1] }),
    JSON.stringify({ exe: nativeExe, delayMs: "soon" }),
  ]) {
    assert.throws(() => parsePayload(bad), /Restart|restart|payload|Invalid|missing/);
  }
});

test("helper: relaunch environment is stripped of Node mode and preserves other variables", () => {
  const source = {
    Path: "keep",
    electron_run_as_node: "1",
    [HELPER_ENV]: "payload",
    dsh_profile: "custom-profile",
    KEEP_ME: "yes",
  };
  const env = buildRelaunchEnv(source);
  assert.equal(env.KEEP_ME, "yes");
  assert.equal(env.Path, "keep");
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(env[HELPER_ENV], undefined);
  assert.equal(env.DSH_PROFILE, "custom-profile");
  assert.equal(Object.keys(env).filter((key) => key.toUpperCase() === "DSH_PROFILE").length, 1);
  assert.equal(source.electron_run_as_node, "1");

  assert.equal(buildRelaunchEnv({}).DSH_PROFILE, "desktop");
  assert.equal(buildRelaunchEnv({ DSH_PROFILE: "" }).DSH_PROFILE, "desktop");
});

test("helper: Windows process inventory matches the exact executable path only", () => {
  const exe = "C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe";
  assert.equal(
    normalizeExecutablePath("\\\\?\\C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe", "win32"),
    normalizeExecutablePath(exe, "win32"),
  );
  const rows = [
    {
      ProcessId: 41,
      ExecutablePath: "c:\\program files\\deepseek harness\\deepseek harness.exe",
    },
    { ProcessId: 42, ExecutablePath: "C:\\Other\\DeepSeek Harness.exe" },
    { ProcessId: 43, ExecutablePath: null },
    {
      ProcessId: 44,
      ExecutablePath: "\\\\?\\C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe",
    },
  ];
  assert.deepEqual(parseWindowsProcessList(`\uFEFF${JSON.stringify(rows)}`, exe), [41, 44]);
  assert.deepEqual(
    parseWindowsProcessList(JSON.stringify({ ProcessId: 7, ExecutablePath: exe }), exe),
    [7],
  );
  assert.deepEqual(parseWindowsProcessList("", exe), []);
});

test("helper: POSIX process inventory matches argv[0], not a prefixed binary name", () => {
  const exe = "/opt/dsh/DeepSeek Harness";
  const ps = [
    "  101 /opt/dsh/DeepSeek Harness --type=renderer",
    "  102 /opt/dsh/DeepSeek Harness",
    "  103 /opt/dsh/DeepSeek Harness-helper",
    "  104 /usr/bin/node /opt/dsh/DeepSeek Harness",
    "  105 /opt/dsh/DeepSeek Harness /tmp/restart-helper.js",
    "",
  ].join("\n");
  assert.deepEqual(parsePosixProcessList(ps, exe), [101, 102, 105]);
});

test("helper: macOS reopens the app bundle and other platforms pass the payload args", () => {
  const macExe = "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness";
  assert.deepEqual(relaunchCommand({ exe: macExe, args: ["--x"] }, "darwin"), {
    command: "open",
    args: ["-n", "/Applications/DeepSeek Harness.app"],
  });
  assert.deepEqual(relaunchCommand({ exe: nativeExe, args: [] }, "win32"), {
    command: nativeExe,
    args: [],
  });
});

test("helper: Windows flow kills every same-app process except itself, then relaunches", async () => {
  const clock = { t: 0 };
  const alive = new Set([10, 20, 30, 99]);
  const killed = [];
  const launched = [];
  const logs = [];
  let listCalls = 0;
  const deps = {
    platform: "win32",
    pid: 99,
    env: {
      Path: "keep",
      electron_run_as_node: "1",
      [HELPER_ENV]: "payload",
    },
    now: () => clock.t,
    sleep: async (ms) => {
      clock.t += ms;
    },
    log: (message) => logs.push(message),
    listAppPids: async () => {
      listCalls += 1;
      return [...alive];
    },
    isAlive: (pid) => alive.has(pid),
    kill: (pid, signal, platform) => {
      killed.push([pid, signal, platform]);
      alive.delete(pid);
    },
    launch: async (command, args, options) => {
      launched.push({ command, args, options });
    },
  };

  const result = await restartApplication(
    { exe: nativeExe, args: [], delayMs: 25, hostPid: 42, mainPid: 41 },
    deps,
  );

  assert.deepEqual(result, { relaunched: true, stopped: [10, 20, 30] });
  assert.deepEqual(killed, [
    [10, "SIGTERM", "win32"],
    [20, "SIGTERM", "win32"],
    [30, "SIGTERM", "win32"],
  ]);
  assert.equal(listCalls, 2);
  assert.equal(launched.length, 1);
  assert.equal(launched[0].command, nativeExe);
  assert.deepEqual(launched[0].args, []);
  assert.equal(launched[0].options.cwd, path.dirname(nativeExe));
  assert.equal(launched[0].options.detached, true);
  assert.equal(launched[0].options.stdio, "ignore");
  assert.equal(launched[0].options.windowsHide, true);
  assert.equal(launched[0].options.shell, false);
  assert.equal(launched[0].options.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(launched[0].options.env[HELPER_ENV], undefined);
  assert.equal(launched[0].options.env.Path, "keep");
  assert.equal(launched[0].options.env.DSH_PROFILE, "desktop");
  assert.equal(clock.t, 25);
  assert.equal(logs.some((line) => line.startsWith("relaunched:")), true);
});

test("helper: POSIX escalation sends SIGKILL when SIGTERM is ignored", async () => {
  const clock = { t: 0 };
  const alive = new Set([10, 20, 5]);
  const signals = [];
  let calls = 0;
  let launches = 0;
  const deps = {
    platform: "linux",
    pid: 5,
    env: {},
    now: () => clock.t,
    sleep: async (ms) => {
      clock.t += ms;
    },
    log: () => {},
    listAppPids: async () => {
      calls += 1;
      return calls === 1 ? [10, 20, 5, 5] : [...alive];
    },
    isAlive: (pid) => alive.has(pid),
    kill: (pid, signal) => {
      signals.push([pid, signal]);
      if (signal === "SIGTERM" && pid === 20) return;
      alive.delete(pid);
    },
    launch: async () => {
      launches += 1;
    },
  };
  const result = await restartApplication({ exe: nativeExe, delayMs: 0 }, deps);
  assert.equal(result.relaunched, true);
  assert.equal(launches, 1);
  assert.deepEqual(signals.slice(0, 2), [
    [10, "SIGTERM"],
    [20, "SIGTERM"],
  ]);
  assert.deepEqual(signals.at(-1), [20, "SIGKILL"]);
  assert.ok(clock.t >= 2500);
});

test("helper: does not create a second window when a fresh instance already exists", async () => {
  const clock = { t: 0 };
  const alive = new Set([10, 99]);
  let calls = 0;
  let launches = 0;
  const deps = {
    platform: "win32",
    pid: 99,
    env: {},
    now: () => clock.t,
    sleep: async (ms) => {
      clock.t += ms;
    },
    log: () => {},
    listAppPids: async () => {
      calls += 1;
      return calls === 1 ? [10, 99] : [99, 777];
    },
    isAlive: (pid) => alive.has(pid),
    kill: (pid) => alive.delete(pid),
    launch: async () => {
      launches += 1;
    },
  };
  const result = await restartApplication({ exe: nativeExe, delayMs: 0 }, deps);
  assert.deepEqual(result, { relaunched: false, reason: "already-running", pids: [777] });
  assert.equal(launches, 0);
});

test("helper: aborts without relaunch when old processes never exit", async () => {
  const clock = { t: 0 };
  let launches = 0;
  const deps = {
    platform: "win32",
    pid: 99,
    env: {},
    now: () => clock.t,
    sleep: async (ms) => {
      clock.t += ms;
    },
    log: () => {},
    listAppPids: async () => [10, 99],
    isAlive: () => true,
    kill: () => {},
    launch: async () => {
      launches += 1;
    },
  };
  await assert.rejects(
    restartApplication({ exe: nativeExe, delayMs: 0 }, deps),
    /Timed out waiting for process exit: 10/,
  );
  assert.equal(launches, 0);
  assert.ok(clock.t >= 8000);
});
