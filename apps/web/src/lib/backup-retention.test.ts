import assert from "node:assert/strict";
import test from "node:test";
import { backupFileName, parseBackupFileName, readRetention, selectBackupsToKeep } from "./backup-retention";

const day = (d: number, h = 3) => backupFileName(new Date(Date.UTC(2026, 10, d, h, 0, 0)));

test("file names round trip and reject lookalikes", () => {
  const d = new Date(Date.UTC(2026, 11, 3, 3, 15, 0));
  assert.equal(parseBackupFileName(backupFileName(d))?.getTime(), d.getTime());
  assert.equal(parseBackupFileName("pennyats-backup-20261340T000000Z.tar.enc"), null);
  assert.equal(parseBackupFileName("notes.txt"), null);
  assert.equal(parseBackupFileName("../pennyats-backup-20261203T031500Z.tar.enc"), null);
});

test("keeps newest per day, week and month, never unknown files", () => {
  const names = [];
  for (let d = 1; d <= 30; d++) names.push(day(d), day(d, 15));
  names.push("README.txt");
  const { keep, remove } = selectBackupsToKeep(names, { daily: 3, weekly: 2, monthly: 1 });
  assert.ok(keep.includes(day(30, 15)));
  assert.ok(!keep.includes(day(30)), "only the newest backup of a day is kept");
  assert.ok(!remove.includes("README.txt") && !keep.includes("README.txt"));
  assert.ok(remove.includes(day(1)));
  assert.ok(keep.length <= 6);
});

test("always keeps the newest backup, even with zero limits", () => {
  const { keep } = selectBackupsToKeep([day(1), day(2)], { daily: 0, weekly: 0, monthly: 0 });
  assert.deepEqual(keep, [day(2)]);
});

test("retention env is clamped", () => {
  assert.deepEqual(readRetention({ PENNYATS_BACKUP_KEEP_DAILY: "-1", PENNYATS_BACKUP_KEEP_WEEKLY: "x" }), { daily: 7, weekly: 4, monthly: 6 });
});
