import { crc32, deflateSync } from "node:zlib";
import { api, BASE_URL } from "./http.ts";
import type { Res } from "./http.ts";

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function png(seed = 0, totalBytes?: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const idat = deflateSync(Buffer.from([0, seed & 0xff, (seed >> 8) & 0xff, 0x40]));
  const head = Buffer.concat([PNG_SIG, chunk("IHDR", ihdr), chunk("IDAT", idat)]);
  const end = chunk("IEND", Buffer.alloc(0));
  if (totalBytes === undefined) return Buffer.concat([head, chunk("tEXt", Buffer.from(`seed\0${seed}`, "latin1")), end]);
  const pad = totalBytes - head.length - end.length - 12;
  if (pad < 0) throw new Error("png too small for padding");
  return Buffer.concat([head, chunk("zzPd", Buffer.alloc(pad, seed & 0xff)), end]);
}

export function jpeg(seed = 0): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const text = Buffer.from(`seed ${seed}`, "latin1");
  const comLen = Buffer.alloc(2);
  comLen.writeUInt16BE(text.length + 2);
  const com = Buffer.concat([Buffer.from([0xff, 0xfe]), comLen, text]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, com, Buffer.from([0xff, 0xd9])]);
}

export function gif(): Buffer {
  return Buffer.concat([
    Buffer.from("GIF89a", "latin1"),
    Buffer.from([0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff]),
    Buffer.from([0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b]),
  ]);
}

export function form(field: string, bytes: Buffer | string, filename: string, type: string): FormData {
  const fd = new FormData();
  const data = typeof bytes === "string" ? Buffer.from(bytes, "utf8") : bytes;
  fd.append(field, new Blob([new Uint8Array(data)], { type }), filename);
  return fd;
}

export function uploadCover(token: string, orgId: string, eventId: string, bytes: Buffer, filename = "cover.png", type = "image/png"): Promise<Res<{ cover_url: string }>> {
  return api<{ cover_url: string }>("PUT", `/api/orgs/${orgId}/events/${eventId}/cover`, { token, raw: form("file", bytes, filename, type) });
}

export function coverPath(coverUrl: string): string {
  return coverUrl.startsWith("http") ? new URL(coverUrl).pathname : coverUrl;
}

export function fetchCover(coverUrl: string): Promise<Res<unknown>> {
  return api("GET", `${BASE_URL}${coverPath(coverUrl)}`);
}

export interface ImportResult {
  imported: number;
  errors: { row: number; reason: string }[];
}

export function csvField(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function csvText(rows: string[][], header = ["email", "name", "ticket_type"]): string {
  return [header, ...rows].map((r) => r.map(csvField).join(",")).join("\n") + "\n";
}

export function importCsv(token: string, orgId: string, eventId: string, csv: string | Buffer, filename = "attendees.csv"): Promise<Res<ImportResult>> {
  return api<ImportResult>("POST", `/api/orgs/${orgId}/events/${eventId}/attendees/import`, { token, raw: form("file", csv, filename, "text/csv") });
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  const src = text.startsWith("﻿") ? text.slice(1) : text;
  while (i < src.length) {
    const ch = src[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      cell += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      i++;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
      i++;
    } else if (ch === "\r" && src[i + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 2;
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i++;
    } else {
      cell += ch;
      i++;
    }
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
