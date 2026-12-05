import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../../../src/shared/errors.ts";
import { INVALID_JSON } from "../../../src/shared/validate.ts";
import { parseRecipient, refusalError, transferRefusal } from "../../../src/modules/transfers/rules.ts";

const open = { status: "valid" as const, transferCount: 0, eventOpen: true };

test("a valid ticket of an open event under the limit is transferable", () => {
  assert.equal(transferRefusal(open), null);
  assert.equal(transferRefusal({ ...open, transferCount: 2 }), null);
});

test("refusals follow D5: void, checked in, closed, then the limit", () => {
  assert.equal(transferRefusal({ status: "void", transferCount: 3, eventOpen: false }), "ticket_void");
  assert.equal(transferRefusal({ status: "checked_in", transferCount: 3, eventOpen: false }), "ticket_checked_in");
  assert.equal(transferRefusal({ status: "valid", transferCount: 3, eventOpen: false }), "transfer_closed");
  assert.equal(transferRefusal({ status: "valid", transferCount: 3, eventOpen: true }), "transfer_limit_reached");
});

test("each refusal is a 409 with its own code", () => {
  for (const code of ["ticket_void", "ticket_checked_in", "transfer_closed", "transfer_limit_reached"] as const) {
    const err = refusalError(code);
    assert.equal(err.status, 409);
    assert.equal(err.code, code);
  }
});

function rejects(body: unknown, holder = "holder@example.test"): void {
  assert.throws(
    () => parseRecipient(body, holder),
    (e: unknown) => e instanceof ApiError && e.status === 400 && e.code === "validation_error",
  );
}

test("to_email is kept as sent when valid and different from the holder", () => {
  assert.equal(parseRecipient({ to_email: "Friend@Example.test" }, "holder@example.test"), "Friend@Example.test");
  assert.equal(parseRecipient({ to_email: "friend@example.test", extra: 1 }, "holder@example.test"), "friend@example.test");
});

test("to_email missing, not a string, not an email, too long or holding NUL is 400", () => {
  rejects({});
  rejects(undefined);
  rejects(INVALID_JSON);
  rejects({ to_email: null });
  rejects({ to_email: 42 });
  rejects({ to_email: ["a@b.co"] });
  rejects({ to_email: "" });
  rejects({ to_email: "not-an-email" });
  rejects({ to_email: "a b@example.test" });
  rejects({ to_email: "a@example" });
  rejects({ to_email: `${"a".repeat(250)}@example.test` });
  rejects({ to_email: "a\u0000b@example.test" });
});

test("to_email equal to the holder's email in any case is 400", () => {
  rejects({ to_email: "holder@example.test" });
  rejects({ to_email: "HOLDER@Example.TEST" }, "holder@example.test");
});
