// Workflow status API logic (functions/_workflows.js): next cron calculation and
// mapping GitHub Actions runs.  Run: node --test tests/js
import assert from "node:assert/strict";
import test from "node:test";

import { buildWorkflowStatus, nextCronRun, WORKFLOWS } from "../../functions/_workflows.js";

test("nextCronRun picks the earliest future daily slot and rolls over to next day", () => {
  const sched = [{ h: 3, m: 7 }, { h: 13, m: 7 }];
  assert.equal(nextCronRun(sched, new Date("2026-12-14T01:00:00Z")), "2026-12-14T03:07:00.000Z");
  assert.equal(nextCronRun(sched, new Date("2026-12-14T03:07:00Z")), "2026-12-14T13:07:00.000Z");
  assert.equal(nextCronRun(sched, new Date("2026-12-14T15:00:00Z")), "2026-12-15T03:07:00.000Z");
});

test("nextCronRun handles weekly day-of-week schedule (Sunday)", () => {
  const sched = [{ h: 6, m: 17, dow: 0 }];
  // 2026-12-14 is a Monday; next Sunday is 2026-12-20.
  assert.equal(nextCronRun(sched, new Date("2026-12-14T10:00:00Z")), "2026-12-20T06:17:00.000Z");
  // On Sunday before 06:17 UTC it picks today.
  assert.equal(nextCronRun(sched, new Date("2026-12-20T05:00:00Z")), "2026-12-20T06:17:00.000Z");
  // On Sunday after 06:17 UTC it rolls to next Sunday.
  assert.equal(nextCronRun(sched, new Date("2026-12-20T06:17:00Z")), "2026-12-27T06:17:00.000Z");
});

test("buildWorkflowStatus maps latest run states and survives GitHub API failures", async () => {
  const now = new Date("2026-12-14T10:00:00Z");
  const fakeRuns = [
    {
      path: ".github/workflows/daily-ingest.yml",
      status: "completed",
      conclusion: "success",
      run_started_at: "2026-12-14T03:10:00Z",
      updated_at: "2026-12-14T03:15:00Z",
      event: "schedule",
      html_url: "https://github.com/crjhappy123/insider-tracker/actions/runs/101",
    },
    {
      path: ".github/workflows/daily-ingest.yml",
      status: "completed",
      conclusion: "failure", // older run must be ignored
      updated_at: "2026-12-13T03:15:00Z",
    },
    {
      path: ".github/workflows/hf-council.yml",
      status: "in_progress",
      conclusion: null,
      run_started_at: "2026-12-14T09:58:00Z",
      updated_at: "2026-12-14T09:59:00Z",
      event: "workflow_dispatch",
      html_url: "https://github.com/crjhappy123/insider-tracker/actions/runs/102",
    },
    {
      path: ".github/workflows/cn-daily-ingest.yml",
      status: "completed",
      conclusion: "failure",
      updated_at: "2026-12-14T09:40:00Z",
      html_url: "https://github.com/crjhappy123/insider-tracker/actions/runs/103",
    },
  ];
  const res = await buildWorkflowStatus({}, now, async () => ({ ok: true, runs: fakeRuns }));
  assert.equal(res.live, true);
  assert.equal(res.workflows.length, WORKFLOWS.length);
  const byFile = Object.fromEntries(res.workflows.map((w) => [w.file, w]));
  assert.equal(byFile["daily-ingest.yml"].state, "success");
  assert.equal(byFile["daily-ingest.yml"].next_run, "2026-12-14T13:07:00.000Z");
  assert.equal(byFile["hf-council.yml"].state, "running");
  assert.equal(byFile["cn-daily-ingest.yml"].state, "failure");

  // Rate-limited / offline fallback still returns next_run and workflow URLs.
  const down = await buildWorkflowStatus({}, now, async () => ({ ok: false, runs: [] }));
  assert.equal(down.live, false);
  assert.equal(down.workflows[0].state, "unknown");
  assert.ok(down.workflows[0].next_run);
  assert.match(down.workflows[0].url, /\/actions\/workflows\/daily-ingest\.yml$/);
});
