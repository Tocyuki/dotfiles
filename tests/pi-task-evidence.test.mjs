import assert from "node:assert/strict";
import test from "node:test";
import { completedBatch, taskConflict } from "../ansible/files/pi/workspace/task-evidence.mjs";

test("match explicit IDs by namespace and assignment, not just a bag of numbers", () => {
  const rows = [{ name: "設計", output: "PR #301, Issue #402" }, { name: "実装", output: "PR #302, Issue #401" }];
  assert.equal(taskConflict(rows, "設計：PR #302\n実装：PR #301"), "assignment_mismatch");
  assert.equal(taskConflict(rows, "PR #301, PR #401"), "reference_mismatch");
  assert.equal(taskConflict(rows, "実装: PR #302, Issue #401\n設計: PR #301, Issue #402"), undefined);
  assert.equal(taskConflict(rows, "継続中。2026-01-02、401件、2.0秒。"), undefined);
  assert.equal(taskConflict([{ name: "A", output: "ID 01234" }], "ID 1234"), "reference_mismatch");
});

test("ambiguous references and incomplete results do not prove a mismatch", () => {
  for (const text of ["ID 456-abc", "ID 456.7", "ID 456xyz", "valid 456", "PR #456", "ID 123, ID 456"]) {
    assert.equal(taskConflict([{ name: "A", output: "ID 123" }], text), undefined);
  }
  assert.equal(taskConflict([{ name: "A", output: "ID 123, ID 456" }], "A: ID 789"), undefined);
  for (const content of ["not json", "[]", '[{"name":"A","state":"error","output":"ID 123"}]']) {
    assert.equal(completedBatch({ name: "task", content }), undefined);
  }
});
