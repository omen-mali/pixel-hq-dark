const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../mods/company-agents/main.js"), "utf8");
const start = source.indexOf("const homeDir = ");
const end = source.indexOf("\nconst CODEX_VITALS_PY", start);
assert.ok(start >= 0 && end > start, "Program helpers must be present");
const helpers = source.slice(start, end);
const progOf = new Function(`${helpers}\nreturn progOf;`)();
let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (error) {
    failed++;
    console.error(`FAIL: ${name}: ${error.message}`);
  }
}

console.log("=== Running Program Family Tests ===");
const cases = [
  ["editor path", { argv: ["vim", "/x/antigravity-cli/settings.json"] }, ""],
  ["log path", { argv: ["tail", "-f", "/x/antigravity-cli/log"] }, ""],
  ["directory operand", { argv: ["ls", "/Users/x/data/antigravity-cli"] }, ""],
  ["title substring", { program: { key: "shell" }, title: "magyar-notes" }, "shell"],
  ["raw title fallback", { title: "magyar-notes" }, "magyar-notes"],
  ["path title fallback", { title: "~/data/antigravity-cli" }, "~/data/antigravity-cli"],
  ["foreground editor", { foreground: { name: "vim", argv: ["vim", "/x/antigravity-cli/settings.json"] } }, "vim"],
  ["argv before label", { argv: ["env", "-i", "agy"], labels: { "codex.model": "x" } }, "antigravity"],
  ["label identity", { labels: { "agy.model": "x" } }, "antigravity"],
  ["earlier field wins", { agent: "agy", title: "codex" }, "antigravity"],
  ["Claude before Antigravity", { argv: ["agy", "claude"] }, "claude"],
  ["Hermes before Claude", { argv: ["hermes", "claude", "agy", "codex"] }, "hermes"],
  ["Antigravity before OpenCode", { argv: ["opencode", "agy", "codex"] }, "antigravity"],
  ["OpenCode before Codex", { title: "codex opencode" }, "opencode"],
  ["removed false match allows Codex", { title: "magyar-notes", argv: ["codex"] }, "codex"],
  ["session key falls through to name", { program: { key: "agy.session1" }, name: "agy", status: "working" }, "antigravity"],
  ["session key falls through to program name", { program: { key: "agy.session1", name: "agy" }, status: "working" }, "antigravity"],
  ["spaced display name", { name: "Antigravity CLI" }, "antigravity"],
  ["underscored display name", { name: "antigravity_cli" }, "antigravity"],
  ["unrelated spaced name", { name: "antigravity notes" }, "antigravity notes"],
  ["executable path", { argv: ["/opt/agy-cli"] }, "antigravity"],
  ["script path after runtime", { argv: ["node", "/opt/antigravity-cli.js"] }, "antigravity"],
  ["first piece is a command", { argv: ["  /opt/agy-cli --resume"] }, "antigravity"],
  ["later piece of first element is ambiguous", { argv: ["env -S /opt/agy-cli --resume"] }, ""],
  ["later element is ambiguous", { argv: ["node", "/opt/agy-cli"] }, ""],
  ["data directory option", { argv: ["node", "--include-directories", "/Users/x/data/antigravity-cli"] }, ""],
  ["argv is not metadata normalization", { argv: ["antigravity_cli"] }, ""],
];
for (const [command, expected] of [
  ["/opt/My Tools/agy-cli", "antigravity"],
  ["/opt/My Tools/antigravity-cli.js", "antigravity"],
  ["/Applications/My Apps/agy", "antigravity"],
  ["/opt/My Tools/notes-cli", ""],
]) {
  cases.push([`whole command path ${command}`, { argv: [command] }, expected]);
  cases.push([`foreground whole command path ${command}`, { foreground: { argv: [command] } }, expected]);
}
for (const field of ["program.key", "program.name", "agent", "report.app", "status.app", "app", "foreground.name", "name", "title"]) {
  const record = (value) => {
    const [key, nested] = field.split(".");
    return nested ? { [key]: { [nested]: value } } : { [key]: value };
  };
  cases.push([`${field} exact identity`, record(" AGY-CLI "), "antigravity"]);
  for (const identity of ["Antigravity CLI", "antigravity_cli", "  AGY _ CLI  "]) {
    cases.push([`${field} normalized ${identity}`, record(identity), "antigravity"]);
  }
  test(`${field} rejects substrings`, () => assert.notStrictEqual(progOf(record("magyar-notes")), "antigravity"));
  test(`${field} rejects unrelated spaced names`, () => assert.notStrictEqual(progOf(record("antigravity notes")), "antigravity"));
}
for (const argv of [
  ["agy"], ["antigravity"], ["agy-cli"], ["antigravity-cli"],
  ["env", "-i", "agy"], ["sudo", "-u", "root", "agy"], ["nohup", "agy"],
  ["env", "-S", "agy --resume"], ["sh", "-c", "cd /tmp && agy --resume"],
  ["node", "--no-warnings", "/opt/agy.js"], ["node", "--conditions", "development", "/opt/agy.js"],
  ["bun", "/opt/agy.js"], ["/Users/x/data/antigravity-cli/bin/agy"],
  ["sudo", "-u", "agy", "vim"], ["vim", "agy.js"], ["--require=/tmp/agy.js"], ["python3", "-m", "agy"],
]) {
  cases.push([`argv identity ${JSON.stringify(argv)}`, { argv }, "antigravity"]);
  cases.push([`foreground identity ${JSON.stringify(argv)}`, { foreground: { argv } }, "antigravity"]);
}
for (const extension of ["js", "mjs", "cjs", "py", "exe", "cmd"]) {
  cases.push([`script extension ${extension}`, { argv: [`/opt/agy.${extension}`] }, "antigravity"]);
  cases.push([`CLI script extension ${extension}`, { argv: ["runtime", `/opt/antigravity-cli.${extension}`] }, "antigravity"]);
  cases.push([`foreground CLI script ${extension}`, { foreground: { argv: ["runtime", `/opt/antigravity-cli.${extension}`] } }, "antigravity"]);
}
cases.push(["Windows executable", { argv: ["C:\\tools\\agy.exe"] }, "antigravity"]);
cases.push(["Windows CLI command", { argv: ["C:\\tools\\agy-cli"] }, "antigravity"]);
cases.push(["Windows CLI script", { argv: ["node", "C:\\tools\\antigravity-cli.js"] }, "antigravity"]);
cases.push(["foreground CLI command", { foreground: { argv: ["/opt/agy-cli"] } }, "antigravity"]);
for (const token of ["/opt/agy.sh", "agy-notes.js"]) {
  cases.push([`non-identity ${token}`, { argv: [token] }, ""]);
}
for (const [name, value, expected] of cases) {
  test(name, () => assert.strictEqual(progOf(value), expected));
}

// Exercise the real consumer expressions too: progOf deliberately keeps raw fallback names.
const target = source.match(/for \(const a of (agents\(\)\.filter\(\(x\) => .+)\) \{/);
assert.ok(target, "Antigravity transcript target filter must be present");
const targets = new Function("agents", `${helpers}\nreturn ${target[1]};`);
test("raw fallback names do not request Antigravity transcripts", () => {
  const values = [{ title: "magyar-notes" }, { name: "~/data/antigravity-cli" }, { agent: "agy" }];
  assert.deepStrictEqual(targets(() => values), [values[2]]);
});
test("spaced display name requests Antigravity transcripts", () => {
  const value = { name: "Antigravity CLI" };
  assert.deepStrictEqual(targets(() => [value]), [value]);
});
const contextMatch = source.match(/const isAgy = (.+);/);
assert.ok(contextMatch, "Antigravity context predicate must be present");
test("raw fallback names do not use Antigravity context labels", () => {
  const isAgy = new Function("prog", `return ${contextMatch[1]};`);
  assert.strictEqual(isAgy("magyar-notes"), false);
  assert.strictEqual(isAgy("antigravity"), true);
});
const contextStart = source.indexOf("const contextOf = new Map(all.flatMap((k) => {");
const contextEnd = source.indexOf("\n    }));", contextStart);
assert.ok(contextStart >= 0 && contextEnd > contextStart, "Context and quota collection must be present");
const contexts = new Function("all", `${helpers}\n${source.slice(contextStart, contextEnd + "\n    }));".length)}\nreturn contextOf;`);
test("spaced display name reads Antigravity context and quota", () => {
  const value = { address: "test", name: "Antigravity CLI", labels: { "agy.context": "42", "agy.quota": "71", "agent.context": "5", "agent.quota": "6" } };
  const context = contexts([value]).get("test");
  assert.strictEqual(context.pct, 42);
  assert.strictEqual(context.quota, 71);
});
const quotaMatch = source.match(/return \[\{ q, who: (.+), reset: reset > 0/);
assert.ok(quotaMatch, "Quota display predicate must be present");
test("raw fallback names keep their quota display name", () => {
  const who = new Function("fam", `return ${quotaMatch[1]};`);
  assert.strictEqual(who("magyar-notes"), "MAGYAR-NOTES");
  assert.strictEqual(who("antigravity"), "AGY");
});
test("spaced display name retains AGY quota label", () => {
  const who = new Function("fam", `return ${quotaMatch[1]};`);
  assert.strictEqual(who(progOf({ name: "Antigravity CLI" })), "AGY");
});
const busyPatterns = [...source.matchAll(/this\.isBusy\((\/[^/]+\/|[A-Z_]+)\)/g)]
  .map((match) => match[1]).filter((pattern) => /agy|antigravity|AGY/.test(pattern));
const busyBody = source.match(/\n  isBusy\(pattern\) \{([\s\S]*?)\n  \}/);
assert.ok(busyBody, "Busy method must be present");
const isBusy = new Function("agents", "pattern", busyBody[1]);
test("both setup busy checks preserve the existing working-session behavior", () => {
  assert.strictEqual(busyPatterns.length, 2);
  for (const expression of busyPatterns) {
    const pattern = new Function(`${helpers}\nreturn ${expression};`)();
    for (const value of [
      { program: { key: "agy.session1" }, name: "agy", status: "working" },
      { program: { key: "agy.session1", name: "agy" }, status: "working" },
      { name: "Antigravity CLI", status: "working" },
      { name: " AGY-CLI ", status: "typing" },
    ]) {
      assert.strictEqual(isBusy(() => [value], pattern), true, JSON.stringify(value));
    }
    assert.strictEqual(isBusy(() => [{ name: "agy", status: "idle" }], pattern), false);
  }
});

console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
