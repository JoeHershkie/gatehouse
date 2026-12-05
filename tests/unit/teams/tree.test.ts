import { test } from "node:test";
import assert from "node:assert/strict";
import { planMove } from "../../../src/modules/teams/tree.ts";

const node = (id: string, parent: string | null, depth: number) => ({ id, parent_team_id: parent, depth });
const tree = [
  node("a", null, 1),
  node("a2", "a", 2),
  node("a3", "a2", 3),
  node("b", null, 1),
  node("b2", "b", 2),
  node("b3", "b2", 3),
  node("b4", "b3", 4),
];

test("a move to the team itself or any descendant is a cycle, even when it would also be too deep", () => {
  assert.deepEqual(planMove(tree, "a", "a"), { error: "team_cycle" });
  assert.deepEqual(planMove(tree, "a", "a3"), { error: "team_cycle" });
  assert.deepEqual(planMove(tree, "b", "b4"), { error: "team_cycle" });
});

test("a move is too deep when the deepest descendant would pass level 5", () => {
  assert.deepEqual(planMove(tree, "a", "b3"), { error: "team_too_deep" });
  assert.deepEqual(planMove(tree, "a2", "b4"), { error: "team_too_deep" });
});

test("a legal move shifts the whole subtree by the same delta", () => {
  const plan = planMove(tree, "a2", "b3");
  assert.ok(!("error" in plan));
  assert.deepEqual([plan.depth, plan.delta, [...plan.subtree].sort()], [4, 2, ["a2", "a3"]]);
  const root = planMove(tree, "b2", null);
  assert.ok(!("error" in root));
  assert.deepEqual([root.depth, root.delta, [...root.subtree].sort()], [1, -1, ["b2", "b3", "b4"]]);
  const level5 = planMove(tree, "a3", "b4");
  assert.ok(!("error" in level5));
  assert.equal(level5.depth, 5);
});
