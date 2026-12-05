import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, expectStatus, listAll } from "./lib/http.ts";
import type { Event, EventBody, World } from "./lib/fixtures.ts";
import { publish, world } from "./lib/fixtures.ts";
import { fetchCover, form, gif, jpeg, png, uploadCover } from "./lib/files.ts";

const MAX = 5_242_880;

async function orgEvent(w: World): Promise<Event> {
  return expectOk(await api<EventBody>("GET", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token })).event;
}

async function publicEvent(w: World): Promise<Event> {
  return expectOk(await api<EventBody>("GET", `/api/events/${w.event.id}`)).event;
}

async function served(w: World): Promise<{ type: string; bytes: Buffer }> {
  const res = await api("GET", `/api/events/${w.event.id}/cover`);
  expectStatus(res, 200);
  return { type: res.headers.get("content-type") ?? "", bytes: res.bytes };
}

describe("cover images", () => {
  test("C-436 C-437 C-474 C-125 the owner uploads a PNG: 200 {cover_url}", async () => {
    const w = await world();
    const body = expectOk(await uploadCover(w.owner.token, w.org.id, w.event.id, png(1)));
    assert.equal(typeof body.cover_url, "string");
    assert.ok(body.cover_url.length > 0);
  });

  test("C-439 C-440 C-480 the cover is served without auth as the uploaded PNG bytes with Content-Type image/png", async () => {
    const w = await world();
    const bytes = png(2);
    const body = expectOk(await uploadCover(w.owner.token, w.org.id, w.event.id, bytes));
    const res = await fetchCover(body.cover_url);
    expectStatus(res, 200);
    assert.match(res.headers.get("content-type") ?? "", /^image\/png/);
    assert.ok(res.bytes.equals(bytes), "served bytes equal the upload");
    const direct = await served(w);
    assert.ok(direct.bytes.equals(bytes));
  });

  test("C-475 C-480 a JPEG is accepted and served as image/jpeg", async () => {
    const w = await world();
    const bytes = jpeg(3);
    expectOk(await uploadCover(w.staff.token, w.org.id, w.event.id, bytes, "cover.jpg", "image/jpeg"));
    const s = await served(w);
    assert.match(s.type, /^image\/jpeg/);
    assert.ok(s.bytes.equals(bytes));
  });

  test("C-436 C-126 staff can upload a cover", async () => {
    const w = await world();
    expectOk(await uploadCover(w.staff.token, w.org.id, w.event.id, png(4)));
  });

  test("C-127 a non-member upload is 404 and leaves no cover", async () => {
    const w = await world();
    expectError(await uploadCover(w.buyer.token, w.org.id, w.event.id, png(5)), 404, "not_found");
    const other = await world();
    expectError(await uploadCover(other.owner.token, w.org.id, w.event.id, png(5)), 404, "not_found");
    expectError(await uploadCover(other.owner.token, other.org.id, w.event.id, png(5)), 404, "not_found");
    assert.equal((await publicEvent(w)).cover_url, null);
  });

  test("C-482 C-483 event objects carry cover_url, null without a cover and set after an upload", async () => {
    const w = await world({ publish: false });
    assert.ok("cover_url" in (await orgEvent(w)), "org event has cover_url");
    assert.equal((await orgEvent(w)).cover_url, null);
    const created = w.event;
    assert.ok("cover_url" in created);
    assert.equal(created.cover_url, null);
    await publish(w.owner.token, w.org.id, w.event.id);
    assert.equal((await publicEvent(w)).cover_url, null);
    const list = await listAll<Event>(`/api/orgs/${w.org.id}/events`, w.owner.token);
    assert.equal(list.find((e) => e.id === w.event.id)?.cover_url, null);
    const body = expectOk(await uploadCover(w.owner.token, w.org.id, w.event.id, png(6)));
    assert.equal((await orgEvent(w)).cover_url, body.cover_url);
    assert.equal((await publicEvent(w)).cover_url, body.cover_url);
    const pub = await listAll<Event>(`/api/events?org=${encodeURIComponent(w.org.slug)}`);
    assert.equal(pub.find((e) => e.id === w.event.id)?.cover_url, body.cover_url);
  });

  test("C-481 a new upload replaces the old one", async () => {
    const w = await world();
    const first = png(7);
    const second = jpeg(8);
    expectOk(await uploadCover(w.owner.token, w.org.id, w.event.id, first));
    assert.ok((await served(w)).bytes.equals(first));
    const body = expectOk(await uploadCover(w.owner.token, w.org.id, w.event.id, second, "c.jpg", "image/jpeg"));
    const s = await served(w);
    assert.ok(s.bytes.equals(second), "the new bytes are served");
    assert.match(s.type, /^image\/jpeg/);
    const viaUrl = await fetchCover(body.cover_url);
    assert.ok(viaUrl.bytes.equals(second));
  });

  test("C-476 C-477 a PNG named .txt and sent as text/plain is accepted and served as image/png", async () => {
    const w = await world();
    const bytes = png(9);
    expectOk(await uploadCover(w.owner.token, w.org.id, w.event.id, bytes, "notes.txt", "text/plain"));
    const s = await served(w);
    assert.match(s.type, /^image\/png/);
    assert.ok(s.bytes.equals(bytes));
  });

  test("C-477 C-480 a JPEG sent as image/png with a .png name is served as image/jpeg", async () => {
    const w = await world();
    const bytes = jpeg(10);
    expectOk(await uploadCover(w.owner.token, w.org.id, w.event.id, bytes, "photo.png", "image/png"));
    assert.match((await served(w)).type, /^image\/jpeg/);
  });

  test("C-478 C-060 C-476 C-477 a GIF named .png and sent as image/png is 400 unsupported_media_type", async () => {
    const w = await world();
    expectError(await uploadCover(w.owner.token, w.org.id, w.event.id, gif(), "cover.png", "image/png"), 400, "unsupported_media_type");
    assert.equal((await publicEvent(w)).cover_url, null);
  });

  test("C-478 text, an empty file and a truncated PNG signature are 400 unsupported_media_type", async () => {
    const w = await world();
    const cases: [Buffer, string, string][] = [
      [Buffer.from("just some text, not an image"), "cover.png", "image/png"],
      [Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), "cover.svg", "image/svg+xml"],
      [Buffer.from([0x89, 0x50, 0x4e]), "cover.png", "image/png"],
      [Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]), "cover.jpg", "image/jpeg"],
    ];
    for (const [bytes, name, type] of cases) {
      expectError(await uploadCover(w.owner.token, w.org.id, w.event.id, bytes, name, type), 400, "unsupported_media_type");
    }
  });

  test("C-478 a rejected upload keeps the previous cover", async () => {
    const w = await world();
    const bytes = png(11);
    expectOk(await uploadCover(w.owner.token, w.org.id, w.event.id, bytes));
    expectError(await uploadCover(w.owner.token, w.org.id, w.event.id, gif(), "x.png", "image/png"), 400, "unsupported_media_type");
    assert.ok((await served(w)).bytes.equals(bytes));
  });

  test("C-479 a PNG of exactly 5,242,880 bytes is accepted", async () => {
    const w = await world();
    const bytes = png(12, MAX);
    assert.equal(bytes.length, MAX);
    expectOk(await uploadCover(w.owner.token, w.org.id, w.event.id, bytes));
    const s = await served(w);
    assert.equal(s.bytes.length, MAX);
  });

  test("C-479 C-082 a PNG of 5,242,881 bytes is 413 payload_too_large and leaves no cover", async () => {
    const w = await world();
    const bytes = png(13, MAX + 1);
    assert.equal(bytes.length, MAX + 1);
    expectError(await uploadCover(w.owner.token, w.org.id, w.event.id, bytes), 413, "payload_too_large");
    assert.equal((await publicEvent(w)).cover_url, null);
  });

  test("C-437 an upload without a file field is 400", async () => {
    const w = await world();
    const path = `/api/orgs/${w.org.id}/events/${w.event.id}/cover`;
    expectError(await api("PUT", path, { token: w.owner.token, raw: form("image", png(14), "c.png", "image/png") }), 400);
    expectError(await api("PUT", path, { token: w.owner.token, body: { file: "iVBORw0KGgo=" } }), 400);
  });

  test("C-441 the public cover of a draft event is 404", async () => {
    const w = await world({ publish: false });
    expectOk(await uploadCover(w.owner.token, w.org.id, w.event.id, png(15)));
    expectError(await api("GET", `/api/events/${w.event.id}/cover`), 404, "not_found");
  });

  test("C-441 the public cover of a cancelled event is 404", async () => {
    const w = await world();
    expectOk(await uploadCover(w.owner.token, w.org.id, w.event.id, png(16)));
    expectStatus(await api("GET", `/api/events/${w.event.id}/cover`), 200);
    expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token }));
    expectError(await api("GET", `/api/events/${w.event.id}/cover`), 404, "not_found");
  });

  test("C-439 a published event without a cover returns 404 for the cover route", async () => {
    const w = await world();
    expectError(await api("GET", `/api/events/${w.event.id}/cover`), 404, "not_found");
    expectError(await api("GET", "/api/events/00000000-0000-4000-8000-000000000000/cover"), 404, "not_found");
  });
});
