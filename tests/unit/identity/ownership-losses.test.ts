import { test } from "node:test";
import assert from "node:assert/strict";
import { OwnershipLosses } from "../../../src/modules/identity/ownership-losses.ts";

function clocked(start = 1_000): { losses: OwnershipLosses; tick: (ms: number) => number } {
  let now = start;
  return {
    losses: new OwnershipLosses(() => now, 60_000),
    tick: (ms) => (now += ms),
  };
}

test("nobody held an ownership that was never lost", () => {
  const { losses } = clocked();
  assert.equal(losses.heldOwnerAt("org", "u", 0), false);
});

test("a request that arrived before the loss committed was made by an owner; one that arrived after was not", () => {
  const { losses, tick } = clocked();
  const arrivedBefore = 1_000;
  tick(5);
  const loss = losses.track("org", "u");
  loss.mark();
  assert.equal(losses.heldOwnerAt("org", "u", arrivedBefore), true, "pending loss counts as not yet lost");
  tick(5);
  loss.settle(true);
  assert.equal(losses.heldOwnerAt("org", "u", arrivedBefore), true);
  assert.equal(losses.heldOwnerAt("org", "u", tick(1)), false);
  assert.equal(losses.heldOwnerAt("other-org", "u", arrivedBefore), false);
  assert.equal(losses.heldOwnerAt("org", "other", arrivedBefore), false);
});

test("a rolled-back loss leaves no trace, and restores an earlier committed loss", () => {
  const { losses, tick } = clocked();
  const first = losses.track("org", "u");
  first.mark();
  first.settle(true);
  const committedAt = 1_000;
  tick(10);
  const second = losses.track("org", "u");
  second.mark();
  assert.equal(losses.heldOwnerAt("org", "u", committedAt + 5), true);
  second.settle(false);
  assert.equal(losses.heldOwnerAt("org", "u", committedAt + 5), false);
  assert.equal(losses.heldOwnerAt("org", "u", committedAt - 1), true);

  const never = losses.track("org", "v");
  never.mark();
  never.settle(false);
  assert.equal(losses.heldOwnerAt("org", "v", 0), false);
});

test("a retried transaction that unmarks before retrying records nothing unless it marks again", () => {
  const { losses } = clocked();
  const loss = losses.track("org", "u");
  loss.mark();
  loss.unmark();
  loss.settle(true);
  assert.equal(losses.heldOwnerAt("org", "u", 0), false);
  assert.equal(losses.size(), 0);
});

test("an unmarked tracker settles to nothing", () => {
  const { losses } = clocked();
  losses.track("org", "u").settle(true);
  assert.equal(losses.size(), 0);
});

test("losses older than the retention window are dropped, so the journal stays bounded", () => {
  const { losses, tick } = clocked();
  const old = losses.track("org", "old");
  old.mark();
  old.settle(true);
  tick(60_001);
  const fresh = losses.track("org", "fresh");
  fresh.mark();
  fresh.settle(true);
  assert.equal(losses.size(), 1);
  assert.equal(losses.heldOwnerAt("org", "old", 0), false);
});

test("an org id and user id cannot combine into another pair's key", () => {
  const { losses } = clocked();
  const loss = losses.track("a-b", "c");
  loss.mark();
  loss.settle(true);
  assert.equal(losses.heldOwnerAt("a", "b-c", 0), false);
});
