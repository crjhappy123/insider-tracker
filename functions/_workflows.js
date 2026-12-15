// GET /api/workflows — status of every scheduled GitHub Actions pipeline:
// last run time, success/failure/running state, direct run URL, and the exact
// next scheduled trigger time computed from each workflow's UTC cron schedule.
// Files prefixed with "_" are not routed by Cloudflare Pages.

export const REPO = "crjhappy123/insider-tracker";

// Mirrors the UTC `on.schedule.cron` entries in .github/workflows/*.yml.
export const WORKFLOWS = [
  {
    file: "daily-ingest.yml",
    name: "美股每日抓取 + AI 评分",
    group: "us",
    groupLabel: "美股",
    primary: true,
    schedules: [
      { h: 3, m: 7 },
      { h: 13, m: 7 },
    ],
  },
  {
    file: "leaderboard.yml",
    name: "美股 AI 榜单刷新",
    group: "us",
    groupLabel: "美股",
    schedules: [
      { h: 3, m: 43 },
      { h: 13, m: 43 },
    ],
  },
  {
    file: "weekly-marketcap.yml",
    name: "美股周度市值刷新",
    group: "us",
    groupLabel: "美股",
    schedules: [{ h: 6, m: 17, dow: 0 }],
  },
  {
    file: "cn-daily-ingest.yml",
    name: "A股每日抓取 + K线 + AI",
    group: "cn",
    groupLabel: "A股",
    primary: true,
    schedules: [
      { h: 1, m: 7 },
      { h: 9, m: 37 },
    ],
  },
  {
    file: "cn-leaderboard.yml",
    name: "A股 AI 榜单刷新",
    group: "cn",
    groupLabel: "A股",
    schedules: [
      { h: 1, m: 43 },
      { h: 10, m: 13 },
    ],
  },
  {
    file: "yt-views.yml",
    name: "博主视频 + 宏观报告",
    group: "yt",
    groupLabel: "博主",
    primary: true,
    schedules: [
      { h: 1, m: 23 },
      { h: 13, m: 23 },
    ],
  },
  {
    file: "hf-council.yml",
    name: "AI 投委会评审",
    group: "council",
    groupLabel: "投委会",
    primary: true,
    schedules: [{ h: 14, m: 17 }],
  },
];

// Earliest future UTC occurrence across `schedules` strictly after `now`.
export function nextCronRun(schedules, now = new Date()) {
  const y = now.getUTCFullYear();
  const mo = now.getUTCMonth();
  const day = now.getUTCDate();
  const nowMs = now.getTime();
  let best = Infinity;
  for (let d = 0; d <= 8; d++) {
    for (const s of schedules) {
      const ts = Date.UTC(y, mo, day + d, s.h, s.m, 0);
      if (ts <= nowMs) continue;
      if (s.dow != null && new Date(ts).getUTCDay() !== s.dow) continue;
      if (ts < best) best = ts;
    }
  }
  return Number.isFinite(best) ? new Date(best).toISOString() : null;
}

// Fetch the most recent runs for the repo in one GitHub REST API call.
export async function fetchWorkflowRuns(token = null) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "rudystock-workflow-status",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    const resp = await fetch(
      `https://api.github.com/repos/${REPO}/actions/runs?per_page=50`,
      { headers, signal: AbortSignal.timeout(5000) }
    );
    if (!resp.ok) return { ok: false, runs: [] };
    const data = await resp.json();
    return { ok: true, runs: Array.isArray(data.workflow_runs) ? data.workflow_runs : [] };
  } catch {
    return { ok: false, runs: [] };
  }
}

// Match each scheduled workflow to its latest run and compute its next trigger.
export async function buildWorkflowStatus(env = {}, now = new Date(), fetcher = fetchWorkflowRuns) {
  const token = (env && env.GITHUB_TOKEN) || null;
  const { ok, runs } = await fetcher(token);

  const latestByFile = {};
  for (const r of runs) {
    const path = String(r.path || "");
    const file = path.split("/").pop();
    if (!file || latestByFile[file]) continue;
    latestByFile[file] = r;
  }

  const workflows = WORKFLOWS.map((w) => {
    const r = latestByFile[w.file] || null;
    const status = r ? r.status || null : null;
    const conclusion = r ? r.conclusion || null : null;
    let state = "unknown";
    if (status === "in_progress" || status === "queued" || status === "waiting" || status === "pending") {
      state = "running";
    } else if (conclusion === "success") {
      state = "success";
    } else if (conclusion === "failure" || conclusion === "timed_out" || conclusion === "action_required") {
      state = "failure";
    } else if (conclusion) {
      state = conclusion;
    }
    return {
      file: w.file,
      name: w.name,
      group: w.group,
      groupLabel: w.groupLabel,
      primary: !!w.primary,
      state,
      status,
      conclusion,
      started_at: r ? r.run_started_at || r.created_at || null : null,
      finished_at: r ? r.updated_at || null : null,
      event: r ? r.event || null : null,
      url: (r && r.html_url) || `https://github.com/${REPO}/actions/workflows/${w.file}`,
      next_run: nextCronRun(w.schedules, now),
    };
  });

  return {
    live: ok,
    repo: REPO,
    checked_at: now.toISOString(),
    workflows,
  };
}
