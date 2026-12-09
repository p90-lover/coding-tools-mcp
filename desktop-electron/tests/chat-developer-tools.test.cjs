"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { callDeveloperTool } = require("../electron/chat-developer-tools.cjs");

const call = (name, args) => callDeveloperTool(name, args, (error) => ({ isError: true, error }));
const query = (text, pointer) => call("query_json", pointer === undefined ? { text } : { text, pointer });
const parse = (format, text) => call("parse_diagnostics", { format, text });

function value(result) {
  assert.equal(result.isError, false, result.error);
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  return result.structuredContent;
}

test("JSON pointers select escaped own keys, root values and canonical array indices", () => {
  const text = '{"a/b":{"~name":[null,{"":true}]},"~1":"escaped only once","__proto__":{"own":1}}';
  assert.equal(value(query(text, "/a~1b/~0name/0")).json, "null");
  assert.equal(value(query(text, "/a~1b/~0name/1/")).json, "true");
  assert.equal(value(query(text, "/~01")).json, '"escaped only once"');
  assert.equal(value(query(text, "/__proto__/own")).json, "1");
  assert.equal(value(query("false")).json, "false");
  assert.equal(value(query(JSON.stringify('quote: " ' + "[".repeat(100)))).type, "string");
  for (const pointer of ["/toString", "/a~1b/~0name/01", "/a~1b/~0name/length", "/a~1b/~0name/-", "/a~1b/~0name/2"]) {
    assert.match(query(text, pointer).error, /does not resolve/);
  }
  for (const pointer of ["#", "a", "/a~2b", "/dangling~", null, 0]) {
    assert.match(query(text, pointer).error, /valid JSON Pointer/);
  }
});

test("JSON query returns original numeric tokens, not rounded JavaScript numbers", () => {
  const text = '{"large":9223372036854775807,"values":[1e400,-0,3.00000000000000001]}';
  assert.equal(value(query(text)).json, text);
  assert.deepEqual(value(query(text, "/large")), { type: "number", size_bytes: 19, truncated: false, json: "9223372036854775807" });
  assert.match(query(text, "/large/rawJSON").error, /does not resolve/);
});

test("JSON query bounds nesting, UTF-8 input, and selected value size", () => {
  assert.match(query("[".repeat(65) + "0" + "]".repeat(65)).error, /nesting/);
  assert.match(query(JSON.stringify("😀".repeat(33_000))).error, /128 KiB/);
  const invalid = query('not JSON, do not repeat this fixture');
  assert.equal(invalid.error, "Input is not valid JSON.");
  const large = JSON.stringify({ large: "x".repeat(8192), inner: [1, 2] });
  const root = value(query(large));
  assert.equal(root.truncated, true);
  assert.equal(root.key_count, 2);
  assert.deepEqual(root.sample_keys, ["large", "inner"]);
  assert.equal(root.json, undefined);
  assert.equal(value(query(large, "/inner/1")).json, "2");
  assert.equal(value(query(JSON.stringify(["x".repeat(8192)]))).length, 1);
  assert.match(call("query_json", { text: "{}", file: "src/config.json" }).error, /Only text and pointer/);
});

test("TypeScript extraction recognizes plain, pretty, and fileless diagnostics", () => {
  const lines = ['src/main.ts(12,4): error TS2322: Type mismatch.',
    '\x1b[96mC:\\Dev Space\\app.ts\x1b[0m:\x1b[93m2\x1b[0m:\x1b[93m11\x1b[0m - warning TS6133: Unused.',
    '  not a primary diagnostic', 'error TS5023: Unknown compiler option.', 'Found 3 errors.'];
  assert.deepEqual(value(parse("typescript", lines.join("\r\n"))).diagnostics, [
    { severity: "error", message: "Type mismatch.", file: "src/main.ts", line: 12, column: 4, code: "TS2322" },
    { severity: "warning", message: "Unused.", file: "C:\\Dev Space\\app.ts", line: 2, column: 11, code: "TS6133" },
    { severity: "error", message: "Unknown compiler option.", code: "TS5023" },
  ]);
});

test("ESLint extraction omits source and accepts fileless locations", () => {
  const row = { filePath: "/project/a.js", source: "private source fixture", messages: [
    { severity: 1, ruleId: "no-unused-vars", message: "Unused binding.", line: 1, column: 4 },
    { severity: 2, ruleId: null, message: "Parsing error" },
  ] };
  const result = value(parse("eslint", JSON.stringify([row])));
  assert.deepEqual(result.diagnostics, [
    { severity: "warning", message: "Unused binding.", file: row.filePath, line: 1, column: 4, code: "no-unused-vars" },
    { severity: "error", message: "Parsing error", file: row.filePath },
  ]);
  assert.match(parse("eslint", "{}").error, /JSON array/);
  assert.match(parse("eslint", "[null]").error, /messages array/);
});

test("Cargo extraction uses the primary span and ignores non-diagnostic records", () => {
  const event = (message) => JSON.stringify({ reason: "compiler-message", message });
  const text = ["   Checking fixture", '{"reason":"compiler-artifact"}',
    event({ message: "mismatched types", level: "error", code: { code: "E0308" },
      spans: [{ file_name: "secondary.rs", line_start: 1 }, { is_primary: true, file_name: "src/lib.rs", line_start: 8, column_start: 2 }], rendered: "raw source" }),
    '{"reason":', event({ message: "aborting", level: "failure-note" }), '{"reason":"build-finished","success":false}'].join("\n");
  assert.deepEqual(value(parse("cargo", text)).diagnostics, [
    { severity: "error", message: "mismatched types", file: "src/lib.rs", line: 8, column: 2, code: "E0308" },
    { severity: "failure-note", message: "aborting" },
  ]);
  assert.match(value(parse("cargo", '{"reason":"build-finished","success":false}')).note, /does not establish/);
  assert.match(parse("unknown", "").error, /diagnostic format/);
});

test("diagnostics report counted omissions and bounded, Unicode-safe messages", () => {
  const input = "a.ts(1,2): error TS1: Test error\n".repeat(55);
  const result = value(parse("typescript", input));
  assert.equal(result.diagnostics.length, 50);
  assert.equal(result.total_count, 55);
  assert.equal(result.omitted_count, 5);
  const large = value(parse("typescript", (`a.ts(1,2): error TS1: ${"a".repeat(999)}😀\n`).repeat(20)));
  assert.ok(large.omitted_count > 0, "byte budget can stop output before the record limit");
  assert.ok(Buffer.byteLength(JSON.stringify(large)) < 13 * 1024);
  assert.equal(large.diagnostics[0].message, "a".repeat(999));
  assert.equal(large.diagnostics[0].details_truncated, true);
});
