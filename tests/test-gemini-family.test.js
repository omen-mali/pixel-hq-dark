const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../mods/company-agents/main.js"), "utf8");
const start = source.indexOf("const homeDir = ");
const end = source.indexOf("\nconst CODEX_VITALS_PY", start);
assert.ok(start >= 0 && end > start, "Program helpers must be present");
const progOf = new Function(`${source.slice(start, end)}\nreturn progOf;`)();
const cases = [
  ["simple command", { argv: ["gemini"] }, "gemini"],
  ["CLI command", { argv: ["gemini-cli"] }, "gemini"],
  ["absolute command", { argv: ["/usr/local/bin/gemini"] }, "gemini"],
  ["package command", { argv: ["npx", "@google/gemini-cli"] }, "gemini"],
  ["space-separated command", { argv: ["env", "-S", "gemini --resume"] }, "gemini"],
  ["configuration directory", { foreground: { name: "node", argv: ["node", "/usr/lib/node_modules/@google/gemini-cli/dist/index.js", "--include-directories", "/Users/x/.gemini/antigravity-cli"] } }, "gemini"],
  ["configuration file", { argv: ["gemini", "--config", "/Users/x/.gemini/antigravity-cli/settings.json"] }, "gemini"],
  ["substring title", { agent: "gemini", title: "gemini - agy notes" }, "gemini"],
  ["package documentation", { argv: ["node", "/x/@google/gemini-cli/README.md"] }, ""],
  ["unrelated script", { argv: ["node", "/x/gemini-notes.js"] }, ""],
  ["path ending in CLI", { argv: ["ls", "/x/gemini-cli"] }, ""],
  ["unscoped package", { argv: ["node", "/x/gemini-cli/dist/index.js"] }, ""],
  ["unsupported package extension", { argv: ["node", "/x/@google/gemini-cli/dist/index.py"] }, ""],
  ["operand token (accepted limit)", { argv: ["env", "-u", "gemini", "vim"] }, "gemini"],
  ["command query (accepted limit)", { argv: ["command", "-v", "gemini"] }, "gemini"],
  ["inline token (accepted limit)", { argv: ["node", "-e", "gemini"] }, "gemini"],
  ["absolute CLI command", { argv: ["/opt/gemini-cli"] }, "gemini"],
  ["absolute CLI script", { argv: ["node", "/opt/gemini-cli.js"] }, "gemini"],
  ["first piece of command string", { argv: ["  /opt/gemini-cli --resume"] }, "gemini"],
  ["later piece of first element", { argv: ["env -S /opt/gemini-cli --resume"] }, ""],
  ["spaced display name", { name: "Gemini CLI" }, "gemini"],
  ["underscored display name", { name: "gemini_cli" }, "gemini"],
  ["unrelated display name", { name: "gemini notes" }, "gemini notes"],
  ["data directory alone has no command identity", { argv: ["node", "--include-directories", "/Users/x/.gemini/antigravity-cli"] }, ""],
];
for (const extension of ["js", "mjs", "cjs"]) {
  cases.push([`package ${extension}`, { argv: ["node", `/x/@google/gemini-cli/dist/index.${extension}`] }, "gemini"]);
}
cases.push(["Windows package script", { argv: ["node", "C:\\tools\\@google\\gemini-cli\\dist\\index.js"] }, "gemini"]);
for (const field of ["program.key", "program.name", "agent", "report.app", "status.app", "app", "foreground.name", "name", "title"]) {
  const [key, nested] = field.split(".");
  cases.push([`${field} identity`, nested ? { [key]: { [nested]: " GEMINI-CLI " } } : { [key]: " GEMINI-CLI " }, "gemini"]);
}
for (const family of ["hermes", "claude", "antigravity", "opencode", "codex"]) {
  cases.push([`${family} in a later field still wins`, { program: { key: "gemini" }, title: family }, family]);
  cases.push([`${family} in the same argv still wins`, { argv: ["gemini", family] }, family]);
  cases.push([`foreground Gemini does not override ${family}`, { foreground: { argv: ["gemini"] }, argv: [family] }, family]);
}
cases.push(["Codex model label still wins", { argv: ["gemini"], labels: { "codex.model": "x" } }, "codex"]);

console.log("=== Running Gemini Family Tests ===");
let passed = 0;
let failed = 0;
for (const [name, value, expected] of cases) {
  try {
    assert.strictEqual(progOf(value), expected);
    passed++;
    console.log(`PASS: ${name}`);
  } catch (error) {
    failed++;
    console.error(`FAIL: ${name}: ${error.message}`);
  }
}
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
