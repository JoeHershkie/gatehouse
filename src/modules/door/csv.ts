import type { Options } from "csv-parse";
import { parse as parseCsv } from "csv-parse/sync";
import { ApiError, invalid } from "../../shared/errors.ts";

export const IMPORT_MAX_BYTES = 1_048_576;
export const IMPORT_MAX_ROWS = 1_000;
export const IMPORT_COLUMNS = ["email", "name", "ticket_type"] as const;
export const EXPORT_COLUMNS = ["ticket_id", "email", "name", "ticket_type", "seat", "status", "checked_in_at"] as const;

const MAX_EMAIL_LENGTH = 254;
const MAX_NAME_LENGTH = 200;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FORMULA_SIGNS = new Set(["=", "+", "-", "@", "\uff1d", "\uff0b", "\uff0d", "\uff20"]);

const blank = (c: string) => c.charCodeAt(0) <= 0x20 || /\s/u.test(c);

function startsAFormula(value: string): boolean {
  const first = value.charAt(0);
  if (first === "\t" || first === "\r" || first === "\n") return true;
  const sign = [...value].find((c) => !blank(c));
  return sign !== undefined && FORMULA_SIGNS.has(sign);
}

export function exportCell(value: string): string {
  const safe = startsAFormula(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export type ExportRecord = Readonly<Record<(typeof EXPORT_COLUMNS)[number], string>>;

export function exportCsv(records: readonly ExportRecord[]): string {
  const lines = [EXPORT_COLUMNS, ...records.map((r) => EXPORT_COLUMNS.map((c) => r[c]))];
  return lines.map((cells) => cells.map(exportCell).join(",")).join("\n") + "\n";
}

export interface ImportRow {
  row: number;
  email: string;
  name: string;
  ticketType: string;
}

export interface ImportRowError {
  row: number;
  reason: string;
}

export interface ParsedImport {
  rows: ImportRow[];
  errors: ImportRowError[];
}

function decodeUtf8(bytes: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw invalid("The file must be UTF-8");
  }
}

function records(text: string): string[][] {
  try {
    const options: Options = { relax_column_count: true, skip_empty_lines: true };
    return parseCsv(text, options);
  } catch {
    throw invalid("The file is not valid CSV");
  }
}

function headerIndexes(header: string[]): Record<(typeof IMPORT_COLUMNS)[number], number> {
  const names = header.map((h) => h.trim().toLowerCase());
  const indexOf = (col: string) => {
    const at = names.indexOf(col);
    if (at < 0 || names.lastIndexOf(col) !== at) throw invalid(`The header row must name the columns ${IMPORT_COLUMNS.join(",")}`);
    return at;
  };
  return { email: indexOf("email"), name: indexOf("name"), ticket_type: indexOf("ticket_type") };
}

function rowProblem(email: string, name: string, ticketType: string): string | null {
  if (email === "") return "email is required";
  if (email.length > MAX_EMAIL_LENGTH || !EMAIL.test(email)) return "email is not a valid address";
  if (name === "") return "name is required";
  if (name.length > MAX_NAME_LENGTH) return `name is longer than ${MAX_NAME_LENGTH} characters`;
  if (ticketType === "") return "ticket_type is required";
  return null;
}

export function parseImport(bytes: Buffer): ParsedImport {
  if (bytes.length > IMPORT_MAX_BYTES) throw new ApiError("payload_too_large", `The file is larger than ${IMPORT_MAX_BYTES} bytes`);
  const all = records(decodeUtf8(bytes));
  const [header, ...data] = all;
  if (!header) throw invalid(`The file needs a header row: ${IMPORT_COLUMNS.join(",")}`);
  if (data.length > IMPORT_MAX_ROWS) throw new ApiError("payload_too_large", `The file has more than ${IMPORT_MAX_ROWS} data rows`);
  const at = headerIndexes(header);
  const rows: ImportRow[] = [];
  const errors: ImportRowError[] = [];
  data.forEach((cells, i) => {
    const row = i + 1;
    if (cells.length !== header.length) {
      errors.push({ row, reason: `expected ${header.length} columns, found ${cells.length}` });
      return;
    }
    if (cells.some((c) => c.includes("\u0000"))) {
      errors.push({ row, reason: "a cell contains a NUL character" });
      return;
    }
    const email = (cells[at.email] ?? "").trim();
    const name = (cells[at.name] ?? "").trim();
    const ticketType = (cells[at.ticket_type] ?? "").trim();
    const problem = rowProblem(email, name, ticketType);
    if (problem) errors.push({ row, reason: problem });
    else rows.push({ row, email, name, ticketType });
  });
  return { rows, errors };
}
