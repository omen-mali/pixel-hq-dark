import assert from "node:assert";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

function formatTime(seconds) {
  if (!seconds || isNaN(seconds) || seconds < 0) return "00:00";
  const s = Math.floor(seconds);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    const remM = m % 60;
    return `${h}:${remM.toString().padStart(2, "0")}:${rem.toString().padStart(2, "0")}`;
  }
  return `${m.toString().padStart(2, "0")}:${rem.toString().padStart(2, "0")}`;
}

function calculateLiveElapsed(music, nowSec) {
  const isPlaying = Boolean(music?.playing);
  const pauseElapsed = Number(music?.elapsed || 0);
  return (isPlaying && music?.startTime)
    ? pauseElapsed + Math.max(0, nowSec - music.startTime)
    : Number(music?.currentElapsed || pauseElapsed);
}

function testFormatTime() {
  assert.strictEqual(formatTime(0), "00:00");
  assert.strictEqual(formatTime(-10), "00:00");
  assert.strictEqual(formatTime(NaN), "00:00");
  assert.strictEqual(formatTime(null), "00:00");
  assert.strictEqual(formatTime(45), "00:45");
  assert.strictEqual(formatTime(60), "01:00");
  assert.strictEqual(formatTime(125), "02:05");
  assert.strictEqual(formatTime(3599), "59:59");
  assert.strictEqual(formatTime(3600), "1:00:00");
  assert.strictEqual(formatTime(3665), "1:01:05");
  console.log("PASS: formatTime formatting validated across all edge cases");
}

function testTimerNoDoubleCountingAcrossTicks() {
  const startTime = 1000;
  const music = {
    playing: true,
    status: "playing",
    startTime,
    elapsed: 0,
    currentElapsed: 0,
    duration: 300
  };

  let prevElapsed = calculateLiveElapsed(music, startTime);
  assert.strictEqual(prevElapsed, 0);

  for (let sec = 1; sec <= 30; sec++) {
    const now = startTime + sec;
    if (sec % 2 === 0) {
      music.currentElapsed = sec;
    }
    const current = calculateLiveElapsed(music, now);
    assert.strictEqual(current, sec);
    assert.strictEqual(current - prevElapsed, 1);
    prevElapsed = current;
  }
  console.log("PASS: Timer advances by exactly 1s per tick with zero jumping or doubling");
}

function testPauseAndResumeTransitions() {
  const start = 2000;
  const music = {
    playing: true,
    status: "playing",
    startTime: start,
    elapsed: 0,
    currentElapsed: 0,
    duration: 200
  };

  assert.strictEqual(calculateLiveElapsed(music, start + 10), 10);

  music.playing = false;
  music.status = "paused";
  music.elapsed = 10;
  music.currentElapsed = 10;
  music.startTime = 2010;

  assert.strictEqual(calculateLiveElapsed(music, 2010), 10);
  assert.strictEqual(calculateLiveElapsed(music, 2015), 10);
  assert.strictEqual(calculateLiveElapsed(music, 2020), 10);

  music.playing = true;
  music.status = "playing";
  music.startTime = 2020;
  music.elapsed = 10;

  assert.strictEqual(calculateLiveElapsed(music, 2020), 10);
  assert.strictEqual(calculateLiveElapsed(music, 2021), 11);
  assert.strictEqual(calculateLiveElapsed(music, 2025), 15);
  console.log("PASS: Pause and resume transitions maintain consistent elapsed counter");
}

async function testBinaryResolutionCaching() {
  for (const mod of ["company-music", "company-status"]) {
    const source = readFileSync(new URL(`../mods/${mod}/main.js`, import.meta.url), "utf8");
    const resolver = source.slice(source.indexOf("let detectedPythonBin"), source.indexOf("function formatTime"));
    for (const homebrew of ["/opt/homebrew/bin", "/usr/local/bin"]) {
      const available = new Set();
      const calls = [];
      const context = {
        appHome: () => "/Users/test/.config/herdr-app",
        window: () => ({ platform: "macos" }),
        exec: async (bin, args) => {
          calls.push([bin, args.at(-1)]);
          if (!available.has(bin)) throw new Error("Executable missing");
          if (args[0] === "--version") return { code: 0 };
          return { code: 0, stdout: '{"status":"ok"}' };
        },
      };
      const runPlayer = runInNewContext(resolver + "\nrunPlayer", context);
      assert.equal(await runPlayer(["next"]), null);
      assert.ok(calls.every(([, action]) => action === "check"));
      const python = `${homebrew}/python3`;
      available.add(python);
      assert.equal((await runPlayer(["next"])).status, "ok");
      assert.deepEqual(calls.filter(([, action]) => action === "next"), [[python, "next"]]);
      calls.length = 0;
      await runPlayer(["prev"]);
      await runPlayer(["stop"]);
      assert.deepEqual(calls, [[python, "prev"], [python, "stop"]]);
      if (mod === "company-music") {
        const brew = `${homebrew}/brew`;
        available.add(brew);
        const findHomebrew = runInNewContext(resolver + "\nfindHomebrew", { ...context });
        assert.equal(await findHomebrew(), brew);
      }
    }
  }
  console.log("PASS: Both macOS Homebrew prefixes, retry after setup, and single execution of player actions");
}

async function testMacAutoInstall() {
  const source = readFileSync(new URL("../mods/company-music/main.js", import.meta.url), "utf8");
  const setupKey = "pixel-hq.music-setup";
  const installed = [];
  const values = new Map();
  const timers = [];
  let brewOutput = "";
  let brewExitCode = 0;
  let dependenciesReady = false;
  let finishInstall;
  const installResult = new Promise((resolve) => { finishInstall = resolve; });
  const context = {
    View: class {},
    appHome: () => "/Users/test/.config/herdr-app",
    window: () => ({ platform: "macos" }),
    shared: (key) => values.get(key),
    setShared: (key, value) => values.set(key, value),
    exec: async (bin, args) => {
      if (bin === "/opt/homebrew/bin/brew") return { code: 0 };
      if (bin === "/bin/sh") {
        assert.deepEqual(Array.from(args.slice(4, 6)), ["/opt/homebrew/bin/brew", "install"]);
        assert.ok(args[1].includes('} > "$log" 2>&1'));
        installed.push(...args.slice(6));
        await installResult;
        return { code: brewExitCode };
      }
      if (bin === "/usr/bin/tail") {
        assert.equal(args.at(-1), values.get(setupKey).logPath);
        return { code: 0, stdout: brewOutput };
      }
      if (bin === "/bin/rm") return { code: 0 };
      if (bin === "/opt/homebrew/bin/python3" && dependenciesReady) {
        assert.equal(values.get(setupKey)?.verifying, true);
        return { code: 0, stdout: '{"status":"ok","has_player":true,"has_ytdlp":true}' };
      }
      throw new Error("Executable missing");
    },
  };
  const Music = runInNewContext(source.replace(/^import .+\n/gm, "").replace("export default class", "class") +
    "\nCompanyMusic", context);
  const music = new Music();
  const cx = {
    notify() {},
    task: null,
    spawn(callback) { this.task = callback(this); },
    timer: { after: (ms) => timers.push(ms) },
  };
  await music.checkDeps(cx);
  assert.equal(music.showGuide, true);
  const install = music.runAutoInstall("macos", cx);
  await new Promise(setImmediate);
  assert.deepEqual(installed, ["python", "ffmpeg", "yt-dlp"]);

  const reopened = new Music();
  brewOutput = "==> Fetching downloads for: yt-dlp\n==> Downloading Deno\r==> Pouring deno\n";
  reopened.pollSetup(cx);
  await cx.task;
  assert.equal(reopened.installProgress.text, "==> Pouring deno");
  assert.equal(reopened.installing, true);

  dependenciesReady = true;
  brewOutput += "\nPIXEL_HQ_INSTALL_EXIT=0\n";
  reopened.pollSetup(cx);
  await cx.task;
  assert.equal(reopened.depStatus.has_python, true);
  assert.equal(reopened.showGuide, false);
  assert.equal(reopened.installing, false);
  finishInstall();
  await install;
  assert.equal(music.installing, false);

  const url = "https://www.youtube.com/watch?v=test";
  music.urlInput = { value: () => url };
  values.set("pixel-hq.music", { url, playing: true });
  await music.installYtDlpOnly(cx);
  assert.deepEqual(installed, ["python", "ffmpeg", "yt-dlp", "yt-dlp"]);
  assert.equal(music.installing, false);
  assert.equal(music.installSuccess, "yt-dlp installed successfully!");
  assert.deepEqual(timers, [4000]);

  dependenciesReady = false;
  brewExitCode = 1;
  await music.installYtDlpOnly(cx);
  assert.equal(music.installing, false);
  assert.match(music.error, /Automatic installation failed/);
  console.log("PASS: macOS setup reports Homebrew progress, recovers after reopening, and clears the banner without replaying active audio");
}

async function testLinuxAndWindowsInstallProgress() {
  const source = readFileSync(new URL("../mods/company-music/main.js", import.meta.url), "utf8");
  const setupKey = "pixel-hq.music-setup";

  for (const platform of ["linux", "windows"]) {
    const values = new Map();
    const calls = [];
    let release;
    const installation = new Promise((resolve) => { release = resolve; });
    const Music = runInNewContext(source.replace(/^import .+\n/gm, "").replace("export default class", "class") +
      "\nCompanyMusic", {
      View: class {},
      appHome: () => platform === "windows" ? "C:/Users/Test's App/herdr" : "/home/test/herdr",
      window: () => ({ platform }),
      shared: (key) => values.get(key),
      setShared: (key, value) => values.set(key, value),
      exec: async (command, args) => {
        calls.push([command, args]);
        if (command === "/usr/bin/tail" || args.at(-1).includes("Get-Content")) {
          return { code: 0, stdout: "Collecting yt-dlp\n\x1b[2KDownloading yt_dlp.whl (3.3 MB)\r" };
        }
        if (command === "/bin/rm" || args.at(-1).includes("Remove-Item")) return { code: 0 };
        await installation;
        return { code: 0 };
      },
    });
    const music = new Music();
    music.depStatus = { has_player: false, has_ytdlp: false };
    music.checkDeps = async () => ({ has_player: true, has_ytdlp: true });
    const cx = { notify() {}, task: null, spawn(callback) { this.task = callback(this); } };
    const install = music.runAutoInstall(platform, cx);
    const [command, args] = calls[0];
    assert.match(values.get(setupKey).msg, /Installing ffmpeg, yt-dlp/);
    if (platform === "windows") {
      assert.equal(command, "powershell");
      assert.match(args.at(-1), /'ffmpeg', 'yt-dlp'/);
      assert.match(args.at(-1), /Test''s App/);
    } else {
      assert.equal(command, "/bin/sh");
      assert.deepEqual(Array.from(args.slice(-2)), ["ffmpeg", "yt-dlp"]);
    }
    music.pollSetup(cx);
    await cx.task;
    assert.equal(music.installProgress.text, "Downloading yt_dlp.whl (3.3 MB)");
    release();
    await install;
    assert.equal(music.installing, false);
  }
  console.log("PASS: Linux and Windows share live installer output and clear completed setup");
}

function testMusicBoxDisableToggle() {
  function checkDisabled(store, settingsObj, sharedObj = {}) {
    const sh = sharedObj["pixel-hq.musicbox.hidden"];
    if (sh !== undefined && sh !== null) return Boolean(sh);
    try {
      if (store?.getItem("pixel-hq.musicbox.hidden") === "true") return true;
    } catch {}
    try {
      const cfg = settingsObj;
      if (cfg?.musicbox === false || cfg?.music?.enabled === false || cfg?.["company-music"]?.enabled === false) return true;
    } catch {}
    return false;
  }

  const mockStorage = {
    _data: {},
    getItem(k) { return this._data[k] ?? null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; }
  };

  assert.strictEqual(checkDisabled(mockStorage, {}), false);

  mockStorage.setItem("pixel-hq.musicbox.hidden", "true");
  assert.strictEqual(checkDisabled(mockStorage, {}), true);

  mockStorage.removeItem("pixel-hq.musicbox.hidden");
  assert.strictEqual(checkDisabled(mockStorage, {}), false);

  assert.strictEqual(checkDisabled(mockStorage, {}, { "pixel-hq.musicbox.hidden": true }), true);
  assert.strictEqual(checkDisabled(mockStorage, {}, { "pixel-hq.musicbox.hidden": false }), false);

  assert.strictEqual(checkDisabled(mockStorage, { musicbox: false }), true);
  assert.strictEqual(checkDisabled(mockStorage, { music: { enabled: false } }), true);
  assert.strictEqual(checkDisabled(mockStorage, { "company-music": { enabled: false } }), true);
  assert.strictEqual(checkDisabled(mockStorage, { musicbox: true }), false);

  console.log("PASS: MusicBox disable toggle via localStorage and settings verified");
}

function testMusicBoxHotkeyAndNotification() {
  function applyHotkey(parsed) {
    let changed = false;
    if (parsed.global && parsed.global["ctrl-shift-m"] !== "mod.open:company-music") {
      parsed.global["ctrl-shift-m"] = "mod.open:company-music";
      changed = true;
    }
    if (parsed.terminal && parsed.terminal["ctrl-shift-m"] !== "mod.open:company-music") {
      parsed.terminal["ctrl-shift-m"] = "mod.open:company-music";
      changed = true;
    }
    return { parsed, changed };
  }

  const initial = { global: { "ctrl-p": "space.switch" }, terminal: { "ctrl-c": "term.copy" } };
  const res1 = applyHotkey(initial);
  assert.strictEqual(res1.changed, true);
  assert.strictEqual(res1.parsed.global["ctrl-shift-m"], "mod.open:company-music");
  assert.strictEqual(res1.parsed.terminal["ctrl-shift-m"], "mod.open:company-music");
  assert.strictEqual(res1.parsed.global["ctrl-p"], "space.switch");

  const res2 = applyHotkey(res1.parsed);
  assert.strictEqual(res2.changed, false);

  function syncSettings(parsed, disabled) {
    let changed = false;
    if (disabled) {
      if (parsed.musicbox !== false) {
        parsed.musicbox = false;
        changed = true;
      }
    } else {
      if ("musicbox" in parsed) {
        delete parsed.musicbox;
        changed = true;
      }
    }
    return { parsed, changed };
  }

  const s1 = syncSettings({ zoom: 1.0 }, true);
  assert.strictEqual(s1.changed, true);
  assert.strictEqual(s1.parsed.musicbox, false);

  const s2 = syncSettings(s1.parsed, false);
  assert.strictEqual(s2.changed, true);
  assert.strictEqual("musicbox" in s2.parsed, false);

  console.log("PASS: MusicBox hotkey registration and settings synchronization verified");
}

async function testMusicBoxSearchFlow() {
  const source = readFileSync(new URL("../mods/company-music/main.js", import.meta.url), "utf8");
  const values = new Map();
  const timers = [];
  const played = [];
  const elementStub = () => {
    const proxy = new Proxy(
      { _children: [] },
      {
        get(target, prop) {
          if (prop === "when") {
            return (cond, fn) => {
              if (cond && typeof fn === "function") fn(proxy);
              return proxy;
            };
          }
          if (prop === "hover") {
            return (fn) => {
              if (typeof fn === "function") fn(proxy);
              return proxy;
            };
          }
          return (...args) => {
            if (prop === "child" || prop === "children") target._children.push(...args);
            return proxy;
          };
        },
      }
    );
    return proxy;
  };
  let resolvers = [];
  const context = {
    View: class {},
    div: elementStub,
    svg: elementStub,
    v_flex: elementStub,
    h_flex: elementStub,
    Input: { new: () => elementStub() },
    InputState: {
      new: (opts) => ({
        _val: opts?.value || "",
        _handlers: {},
        value() { return this._val; },
        set_value(v) { this._val = v; },
        on(ev, fn) { this._handlers[ev] = fn; return true; },
        focus() {},
      }),
    },
    theme: () => ({ foreground: "#cdd6f4", dim: "#6c7086", muted: "#a6adc8", hover: "#313244" }),
    props: () => ({ overlay: "ov-1" }),
    closeOverlay: () => {},
    checking: () => true,
    appHome: () => "/home/test/herdr",
    window: () => ({ platform: "linux" }),
    shared: (key) => values.get(key),
    setShared: (key, value) => values.set(key, value),
    settings: () => ({}),
    exec: async (bin, args) => {
      const action = args[1];
      if (action === "check") return { code: 0, stdout: '{"status":"ok","has_player":true,"has_ytdlp":true}' };
      if (action === "search") {
        return await new Promise((resolve) => {
          resolvers.push({ query: args[2], source: args[3], limit: args[4], resolve });
        });
      }
      return { code: 0, stdout: '{"status":"ok"}' };
    },
  };

  const exported = runInNewContext(
    source.replace(/^import .+\n/gm, "").replace("export default class", "class") +
      "\n({ CompanyMusic, normalizePlayableUrl })",
    context
  );
  const { CompanyMusic, normalizePlayableUrl } = exported;

  assert.strictEqual(normalizePlayableUrl("https://youtube.com/watch?v=123"), "https://youtube.com/watch?v=123");
  assert.strictEqual(normalizePlayableUrl("http://stream.example.com/mp3"), "http://stream.example.com/mp3");
  assert.strictEqual(normalizePlayableUrl("youtube.com/watch?v=123"), "https://youtube.com/watch?v=123");
  assert.strictEqual(normalizePlayableUrl("youtu.be/abc"), "https://youtu.be/abc");
  assert.strictEqual(normalizePlayableUrl("soundcloud.com/artist/song"), "https://soundcloud.com/artist/song");
  assert.strictEqual(normalizePlayableUrl("youtube.com"), null);
  assert.strictEqual(normalizePlayableUrl("sơn tùng m-tp"), null);
  assert.strictEqual(normalizePlayableUrl("   "), null);

  const music = new CompanyMusic();
  const cx = {
    notify() {},
    stop_propagation() {},
    spawn() {},
    focus_handle: () => ({ focus() {} }),
    timer: { after: (ms, fn) => timers.push({ ms, fn }) },
  };
  music.init({}, cx);
  music.play = async (url, title) => { played.push({ url, title }); };

  music.urlInput.set_value("youtu.be/xyz");
  music.submitInput(cx);
  assert.deepStrictEqual(played, [{ url: "https://youtu.be/xyz", title: null }]);

  music.urlInput.set_value("sơn tùng");
  const firstSearch = music.search("sơn tùng", cx);
  assert.strictEqual(music.searching, true);
  music.render();

  const secondSearch = music.search("lofi chill", cx);
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.strictEqual(resolvers.length, 2);

  resolvers[0].resolve({
    code: 0,
    stdout: JSON.stringify({
      status: "ok",
      results: [{ id: "old", title: "Old Result", url: "https://www.youtube.com/watch?v=old", duration: 100, isLive: false, uploader: "Old", source: "youtube" }],
    }),
  });
  await firstSearch;
  assert.strictEqual(music.searching, true);
  assert.strictEqual(music.searchResults, null);

  const liveResults = [
    { id: "live1", title: "Lofi Radio", url: "https://www.youtube.com/watch?v=live1", duration: 0, isLive: true, uploader: "Lofi Girl", source: "youtube" },
    { id: "sc1", title: "Track Two", url: "https://soundcloud.com/a/b", duration: 215, isLive: false, uploader: "Artist", source: "soundcloud" },
  ];
  resolvers[1].resolve({ code: 0, stdout: JSON.stringify({ status: "ok", results: liveResults }) });
  await secondSearch;
  assert.strictEqual(music.searching, false);
  assert.strictEqual(music.searchResults.length, 2);
  assert.strictEqual(values.get("pixel-hq.music-search")?.query, "lofi chill");
  assert.strictEqual(values.get("pixel-hq.music-search")?.results?.length, 2);
  music.selectedSearchIdx = 1;
  values.set("pixel-hq.music", { playing: true, status: "playing", url: liveResults[0].url, title: liveResults[0].title });
  music.render();

  const reopened = new CompanyMusic();
  reopened.init({}, cx);
  assert.strictEqual(reopened.urlInput.value(), "lofi chill");
  assert.strictEqual(reopened.searchResults.length, 2);
  assert.strictEqual(reopened.searchSource, "youtube");

  music.setSearchSource("soundcloud", cx);
  assert.strictEqual(values.get("pixel-hq.music-search.source"), "soundcloud");
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.strictEqual(resolvers.length, 3);
  assert.strictEqual(resolvers[2].source, "soundcloud");
  resolvers[2].resolve({ code: 0, stdout: JSON.stringify({ status: "ok", results: [] }) });
  await new Promise(setImmediate);
  assert.strictEqual(music.searching, false);
  assert.strictEqual(Array.isArray(music.searchResults), true);
  assert.strictEqual(music.searchResults.length, 0);
  music.render();

  music.clearSearch(cx);
  assert.strictEqual(music.searchResults, null);
  assert.strictEqual(music.searchError, null);
  assert.strictEqual(music.selectedSearchIdx, -1);
  assert.strictEqual(music.urlInput.value(), "");
  assert.strictEqual(values.get("pixel-hq.music-search"), null);

  music.urlInput.set_value("lofi beats");
  timers.length = 0;
  music.finishYtDlpInstall(cx);
  assert.strictEqual(music.installSuccess, "yt-dlp installed successfully! Searching...");
  assert.strictEqual(timers[0].ms, 600);
  timers[0].fn(cx);
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.strictEqual(resolvers.length, 4);
  assert.strictEqual(resolvers[3].query, "lofi beats");
  resolvers[3].resolve({ code: 0, stdout: JSON.stringify({ status: "error", error: "yt-dlp is required" }) });
  await new Promise(setImmediate);
  assert.strictEqual(music.searchResults, null);
  assert.strictEqual(music.searchError, "yt-dlp is required");

  played.length = 0;
  timers.length = 0;
  values.set("pixel-hq.music", {
    status: "error",
    url: "https://www.youtube.com/watch?v=retry1",
    error: "yt-dlp is required for YouTube and SoundCloud streams.",
  });
  music.finishYtDlpInstall(cx);
  assert.strictEqual(music.installSuccess, "yt-dlp installed successfully! Starting playback...");
  timers[0].fn(cx);
  assert.deepStrictEqual(played, [{ url: "https://www.youtube.com/watch?v=retry1", title: null }]);

  console.log("PASS: MusicBox Omnibox URL/search routing, reopen persistence, clear reset, race-condition guard, and render states verified");
}

console.log("=== Running Music Timer & Progression Tests ===");
testFormatTime();
testTimerNoDoubleCountingAcrossTicks();
testPauseAndResumeTransitions();
await testBinaryResolutionCaching();
await testMacAutoInstall();
await testLinuxAndWindowsInstallProgress();
testMusicBoxDisableToggle();
testMusicBoxHotkeyAndNotification();
await testMusicBoxSearchFlow();
