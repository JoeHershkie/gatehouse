import { IANAZone } from "luxon";
import { ApiError, invalid } from "../../shared/errors.ts";

const LOCAL_FORMAT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::00)?$/;
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;
const MINUTE_MS = 60_000;
const PROBE_OFFSETS_MS = [-48, -24, -12, 0, 12, 24, 48].map((h) => h * 3_600_000);

export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export function isKnownZone(name: string): boolean {
  return ZONE_NAME.test(name) && IANAZone.isValidZone(name);
}

export function parseWallClock(value: string): WallClock {
  const m = LOCAL_FORMAT.exec(value);
  if (!m) throw invalid("Local times must look like YYYY-MM-DDTHH:mm, with no offset");
  const [year, month, day, hour, minute] = m.slice(1, 6).map(Number) as [number, number, number, number, number];
  const probe = new Date(Date.UTC(2000, month - 1, day, hour, minute));
  probe.setUTCFullYear(year);
  const valid =
    year >= 1 &&
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day &&
    probe.getUTCHours() === hour &&
    probe.getUTCMinutes() === minute;
  if (!valid) throw invalid("Local time is not a real calendar date and time");
  return { year, month, day, hour, minute };
}

export function formatWallClock(w: WallClock): string {
  const p = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${p(w.year, 4)}-${p(w.month)}-${p(w.day)}T${p(w.hour)}:${p(w.minute)}`;
}

function wallAsUtcMs(w: WallClock): number {
  const d = new Date(Date.UTC(2000, w.month - 1, w.day, w.hour, w.minute));
  d.setUTCFullYear(w.year);
  return d.getTime();
}

function offsetMs(zone: IANAZone, instantMs: number): number {
  return zone.offset(instantMs) * MINUTE_MS;
}

export function instantsFor(w: WallClock, zoneName: string): number[] {
  const zone = IANAZone.create(zoneName);
  const wall = wallAsUtcMs(w);
  const candidates = new Set<number>();
  for (const probe of PROBE_OFFSETS_MS) {
    const offset = offsetMs(zone, wall + probe);
    const instant = wall - offset;
    if (offsetMs(zone, instant) === offset) candidates.add(instant);
  }
  return [...candidates].sort((a, b) => a - b);
}

export function resolveLocalTime(w: WallClock, zoneName: string): Date {
  const [earliest] = instantsFor(w, zoneName);
  if (earliest === undefined) {
    throw new ApiError("invalid_local_time", `${formatWallClock(w)} does not exist in ${zoneName} (DST jump forward)`);
  }
  return new Date(earliest);
}

export interface ResolvedTimes {
  timezone: string;
  startsAtLocal: string;
  endsAtLocal: string;
  startsAt: Date;
  endsAt: Date;
}

export function resolveEventTimes(timezone: string, startsAtLocal: string, endsAtLocal: string): ResolvedTimes {
  if (!isKnownZone(timezone)) throw invalid("timezone: unknown IANA time zone");
  const start = parseWallClock(startsAtLocal);
  const end = parseWallClock(endsAtLocal);
  const startsAt = resolveLocalTime(start, timezone);
  const endsAt = resolveLocalTime(end, timezone);
  if (endsAt.getTime() <= startsAt.getTime()) throw invalid("ends_at must be after starts_at");
  return { timezone, startsAtLocal: formatWallClock(start), endsAtLocal: formatWallClock(end), startsAt, endsAt };
}
