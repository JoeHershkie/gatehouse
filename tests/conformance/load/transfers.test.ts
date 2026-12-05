import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { refundReq, register } from "../lib/fixtures.ts";
import type { Account } from "../lib/fixtures.ts";
import type { Res } from "../lib/http.ts";
import { checkInReq, held, sold, ticketReq, transferReq } from "../lib/transfers.ts";

const N = 8;

function no5xx(all: Res<unknown>[]): void {
  for (const r of all) assert.ok(r.status < 500, `${r.req}: ${r.status} ${r.text.slice(0, 200)}`);
}

function people(n: number): Promise<Account[]> {
  return Promise.all(Array.from({ length: n }, (_, i) => register({ name: `Recipient ${i + 1}` })));
}

describe("transfer races", () => {
  test("C-861 C-848 C-837 transfer against check-in with the old code: exactly one wins, the transfer gets 409 ticket_checked_in or the check-in gets 404", async () => {
    const s = await sold(N);
    const to = await people(N);
    const runs = await Promise.all(
      s.tickets.map((t, i) => Promise.all([transferReq(s.buyer.token, t.id, { to_email: to[i]?.email }), checkInReq(s, s.staff.token, t.code)])),
    );
    for (const [i, [tr, ci]] of runs.entries()) {
      no5xx([tr, ci]);
      const t = s.tickets[i];
      const who = to[i];
      assert.ok(t && who);
      if (ci.status === 200) {
        assert.equal(tr.status, 409, `ticket ${i}: checked in, so the transfer must be 409, got ${tr.status} ${tr.text.slice(0, 200)}`);
        assert.equal(tr.err?.code, "ticket_checked_in");
        const now = await held(s.buyer.token, t.id);
        assert.equal(now.status, "checked_in");
        assert.equal(now.transfer_count, 0);
      } else {
        assert.equal(tr.status, 200, `ticket ${i}: check-in got ${ci.status} ${ci.text.slice(0, 200)}, so the transfer must have won, got ${tr.status} ${tr.text.slice(0, 200)}`);
        assert.equal(ci.status, 404, `ticket ${i}: transferred, so the old code must be 404, got ${ci.status}`);
        assert.equal(ci.err?.code, "not_found");
        const now = await held(who.token, t.id);
        assert.equal(now.status, "valid");
        assert.equal(now.transfer_count, 1);
      }
    }
  });

  test("C-862 C-836 C-865 transfer against refund: either the ticket is void and the transfer gets 409 ticket_void, or it is transferred and then refunded; the refund always succeeds", async () => {
    const s = await sold(N);
    const to = await people(N);
    const runs = await Promise.all(
      s.tickets.map((t, i) => Promise.all([transferReq(s.buyer.token, t.id, { to_email: to[i]?.email }), refundReq(s.owner.token, s.org.id, s.paid.order.id, [t.id])])),
    );
    for (const [i, [tr, rf]] of runs.entries()) {
      no5xx([tr, rf]);
      const t = s.tickets[i];
      const who = to[i];
      assert.ok(t && who);
      assert.equal(rf.status, 201, `ticket ${i}: the refund must succeed either way, got ${rf.status} ${rf.text.slice(0, 200)}`);
      if (tr.status === 200) {
        const now = await held(who.token, t.id);
        assert.equal(now.status, "void", `ticket ${i}: transferred then refunded, so void for the new holder`);
        assert.equal(now.transfer_count, 1);
      } else {
        assert.equal(tr.status, 409, `ticket ${i}: transfer got ${tr.status} ${tr.text.slice(0, 200)}`);
        assert.equal(tr.err?.code, "ticket_void");
        const now = await held(s.buyer.token, t.id);
        assert.equal(now.status, "void");
        assert.equal(now.transfer_count, 0);
      }
    }
  });

  test("C-863 C-833 two transfers of the same ticket at once: exactly one succeeds and the other gets 404", async () => {
    const s = await sold(N);
    const a = await people(N);
    const b = await people(N);
    const runs = await Promise.all(
      s.tickets.map((t, i) => Promise.all([transferReq(s.buyer.token, t.id, { to_email: a[i]?.email }), transferReq(s.buyer.token, t.id, { to_email: b[i]?.email })])),
    );
    for (const [i, pair] of runs.entries()) {
      no5xx(pair);
      const t = s.tickets[i];
      assert.ok(t);
      const statuses = pair.map((r) => r.status).sort();
      assert.deepEqual(statuses, [200, 404], `ticket ${i}: ${pair.map((r) => `${r.status} ${r.text.slice(0, 120)}`).join(" | ")}`);
      const loser = pair.find((r) => r.status === 404);
      assert.equal(loser?.err?.code, "not_found");
      const winner = pair[0]?.status === 200 ? a[i] : b[i];
      const other = pair[0]?.status === 200 ? b[i] : a[i];
      assert.ok(winner && other);
      const now = await held(winner.token, t.id);
      assert.equal(now.transfer_count, 1);
      assert.equal((await ticketReq(other.token, t.id)).status, 404);
    }
  });

  test("C-863 C-843 many transfers of one ticket at once from its holder: exactly one succeeds and transfer_count is 1", async () => {
    const s = await sold(1);
    const t = s.tickets[0];
    assert.ok(t);
    const to = await people(10);
    const all = await Promise.all(to.map((p) => transferReq(s.buyer.token, t.id, { to_email: p.email })));
    no5xx(all);
    assert.equal(all.filter((r) => r.status === 200).length, 1, all.map((r) => r.status).join(","));
    for (const r of all.filter((x) => x.status !== 200)) assert.equal(r.status, 404, `${r.req}: ${r.status} ${r.text.slice(0, 120)}`);
    const i = all.findIndex((r) => r.status === 200);
    const winner = to[i];
    assert.ok(winner);
    assert.equal((await held(winner.token, t.id)).transfer_count, 1);
  });
});
