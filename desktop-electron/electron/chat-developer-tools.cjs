"use strict";

const { stripVTControlCharacters } = require("node:util");

const INPUT_BYTES = 128 * 1024;
const POINTER_BYTES = 2048;
const JSON_RESULT_BYTES = 8 * 1024;
const DIAGNOSTIC_RESULT_BYTES = 12 * 1024;
const MAX_DIAGNOSTICS = 50;
const FORMATS = ["typescript", "eslint", "cargo"];
const text = { type: "string", maxLength: INPUT_BYTES, description: "Input text (up to 128 KiB UTF-8)." };
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const DEVELOPER_TOOL_DEFS = Object.freeze([
  {
    name: "query_json", title: "Query JSON", annotations,
    description: "Select a value from supplied JSON with an RFC 6901 JSON Pointer (e.g. /scripts/test or /items/0). Returns JSON text without rounding numbers, or navigation hints if the value exceeds 8 KiB. No file access.",
    inputSchema: { type: "object", required: ["text"], additionalProperties: false, properties: {
      text, pointer: { type: "string", maxLength: POINTER_BYTES, description: "Empty selects the root. Escape ~ as ~0 and / as ~1 in keys.", default: "" },
    } },
  },
  {
    name: "parse_diagnostics", title: "Parse build and lint diagnostics", annotations,
    description: "Extract severity, message, code and file locations from supplied compiler/linter output. Up to 50 records; omitted_count reports missing records. An empty result does not mean the check passed. Does not run a command or open any paths.",
    inputSchema: { type: "object", required: ["text", "format"], additionalProperties: false, properties: {
      text, format: { type: "string", enum: FORMATS, description: "typescript: tsc text; eslint: --format json; cargo: --message-format=json" },
    } },
  },
]);
const DEVELOPER_TOOLS = new Set(DEVELOPER_TOOL_DEFS.map(({ name }) => name));

class DeveloperInputError extends Error {}

function parseJson(text, reviver) {
  try { return JSON.parse(text, reviver); }
  catch { throw new DeveloperInputError("Input is not valid JSON."); }
}

function checkDepth(text) {
  // A JSON reviver walks the input recursively, even when the pointer selects a shallow value.
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString && c === "\\") i++;
    else if (c === '"') inString = !inString;
    else if (!inString && (c === "[" || c === "{") && ++depth > 64) {
      throw new DeveloperInputError("JSON nesting must not exceed 64 levels.");
    } else if (!inString && (c === "]" || c === "}")) depth--;
  }
}

function queryJson(text, pointer = "") {
  if (typeof pointer !== "string" || Buffer.byteLength(pointer) > POINTER_BYTES
    || (pointer !== "" && !pointer.startsWith("/")) || /~(?![01])/.test(pointer)) {
    throw new DeveloperInputError("Use a valid JSON Pointer up to 2048 UTF-8 bytes (empty or starting with /, with ~0 and ~1 escapes).");
  }
  checkDepth(text);
  let value = parseJson(text, (_key, item, context) => typeof item === "number" ? JSON.rawJSON(context.source) : item);
  for (const token of pointer === "" ? [] : pointer.slice(1).split("/")) {
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (value === null || typeof value !== "object" || JSON.isRawJSON(value)
      || (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key)) || !Object.hasOwn(value, key)) {
      throw new DeveloperInputError("JSON Pointer does not resolve to a value.");
    }
    value = value[key];
  }
  const json = JSON.stringify(value);
  const size_bytes = Buffer.byteLength(json);
  const type = value === null ? "null" : JSON.isRawJSON(value) ? "number" : Array.isArray(value) ? "array" : typeof value;
  const result = { type, size_bytes, truncated: size_bytes > JSON_RESULT_BYTES };
  if (!result.truncated) return { ...result, json };
  if (type === "array") return { ...result, length: value.length };
  if (type === "object") {
    const keys = Object.keys(value);
    return { ...result, key_count: keys.length, sample_keys: keys.slice(0, 12).filter((key) => Buffer.byteLength(key) <= 128) };
  }
  return result;
}

function diagnostic(severity, message, file, line, column, code) {
  if (typeof message !== "string" || !message.trim()) return null;
  const row = { severity, message: message.slice(0, 1000).replace(/[\uD800-\uDBFF]$/, "") };
  if (typeof file === "string" && file && file.length <= 1024) row.file = file;
  if (Number.isSafeInteger(line) && line > 0) row.line = line;
  if (Number.isSafeInteger(column) && column > 0) row.column = column;
  if (typeof code === "string" && code && code.length <= 128) row.code = code;
  if (row.message !== message || (file && !row.file) || (code && !row.code)) row.details_truncated = true;
  return row;
}

const TS_DIAGNOSTIC = /^(?:(.+)\((\d+),(\d+)\): |(.+):(\d+):(\d+) - )?(error|warning|message|suggestion) (TS\d+): (.*)$/;
function* typescriptDiagnostics(text) {
  for (const line of stripVTControlCharacters(text).split(/\r?\n/)) {
    const match = TS_DIAGNOSTIC.exec(line);
    if (!match) continue;
    const [, file, row, col, prettyFile, prettyRow, prettyCol, severity, code, message] = match;
    yield diagnostic(severity, message, file ?? prettyFile, Number(row ?? prettyRow), Number(col ?? prettyCol), code);
  }
}

function* eslintDiagnostics(text) {
  const files = parseJson(text);
  if (!Array.isArray(files)) throw new DeveloperInputError("ESLint output must be the JSON array from --format json.");
  for (const file of files) {
    if (!Array.isArray(file?.messages)) throw new DeveloperInputError("Each ESLint result must contain a messages array.");
    for (const item of file.messages) {
      if (item?.severity !== 1 && item?.severity !== 2) continue;
      yield diagnostic(item.severity === 2 ? "error" : "warning", item.message, file.filePath, item.line, item.column, item.ruleId);
    }
  }
}

const CARGO_LEVELS = new Set(["error", "warning", "note", "help", "failure-note"]);
function* cargoDiagnostics(text) {
  for (const line of text.split(/\r?\n/)) {
    if (!line.trimStart().startsWith("{")) continue;
    let event;
    try { event = JSON.parse(line.trimStart()); } catch { continue; }
    const item = event?.message;
    if (event?.reason !== "compiler-message" || !CARGO_LEVELS.has(item?.level)) continue;
    const primary = Array.isArray(item.spans) ? item.spans.find((span) => span?.is_primary === true) : null;
    yield diagnostic(item.level, item.message, primary?.file_name, primary?.line_start, primary?.column_start, item.code?.code);
  }
}

function parseDiagnostics(text, format) {
  if (!FORMATS.includes(format)) throw new DeveloperInputError("Choose typescript, eslint, or cargo as the diagnostic format.");
  const rows = format === "typescript" ? typescriptDiagnostics(text) : format === "eslint" ? eslintDiagnostics(text) : cargoDiagnostics(text);
  const diagnostics = [];
  let total_count = 0;
  let bytes = 0;
  for (const row of rows) {
    if (!row) continue;
    total_count++;
    if (bytes > DIAGNOSTIC_RESULT_BYTES || diagnostics.length === MAX_DIAGNOSTICS) continue;
    bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
    if (bytes <= DIAGNOSTIC_RESULT_BYTES) diagnostics.push(row);
  }
  return { format, diagnostics, total_count, omitted_count: total_count - diagnostics.length,
    ...(total_count === 0 ? { note: "No recognized diagnostics. This does not establish whether the check passed." } : {}) };
}

function callDeveloperTool(name, args, invalid) {
  const other = name === "query_json" ? "pointer" : "format";
  if (Object.keys(args).some((key) => key !== "text" && key !== other)) return invalid(`Only text and ${other} are accepted.`);
  if (typeof args.text !== "string" || Buffer.byteLength(args.text) > INPUT_BYTES) return invalid("Provide text up to 128 KiB UTF-8.");
  try {
    const value = name === "query_json" ? queryJson(args.text, args.pointer) : parseDiagnostics(args.text, args.format);
    return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError: false };
  } catch (error) {
    if (error instanceof DeveloperInputError) return invalid(error.message);
    throw error;
  }
}

module.exports = { DEVELOPER_TOOL_DEFS, DEVELOPER_TOOLS, callDeveloperTool };
