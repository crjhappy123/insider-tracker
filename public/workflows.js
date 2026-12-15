// Renders the Workflow Status bar (#wfBox) on every page from GET /api/workflows:
// last run time, success/failure/running state, and live countdown until the next
// scheduled GitHub Actions trigger. Refreshes countdown text every minute.
(function () {
  "use strict";
  var box = document.getElementById("wfBox");
  if (!box) return;
  var summary = box.querySelector("summary");
  var list = box.querySelector(".wf-list");
  var group = box.getAttribute("data-group") || "us";
  var data = null;

  var STATE = {
    success: { cls: "ok", text: "成功" },
    failure: { cls: "fail", text: "失败" },
    running: { cls: "run", text: "运行中" },
    cancelled: { cls: "idle", text: "已取消" },
    skipped: { cls: "idle", text: "已跳过" },
    unknown: { cls: "idle", text: "暂无记录" },
  };

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function stateInfo(s) {
    return STATE[s] || { cls: "idle", text: s || "未知" };
  }

  function pad(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function fmtLocal(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    return pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function fmtAgo(iso) {
    if (!iso) return "未运行";
    var ms = Date.now() - Date.parse(iso);
    if (!isFinite(ms)) return "—";
    var m = Math.max(0, Math.round(ms / 60000));
    if (m < 1) return "刚刚";
    if (m < 60) return m + " 分钟前";
    var h = Math.floor(m / 60);
    var rm = m % 60;
    if (h < 24) return h + " 小时" + (rm ? " " + rm + " 分" : "") + "前";
    var days = Math.floor(h / 24);
    var rh = h % 24;
    return days + " 天" + (rh ? " " + rh + " 小时" : "") + "前";
  }

  function fmtCountdown(iso) {
    if (!iso) return "—";
    var ms = Date.parse(iso) - Date.now();
    if (!isFinite(ms)) return "—";
    if (ms <= 60000) return "即将触发";
    var m = Math.ceil(ms / 60000);
    var d = Math.floor(m / 1440);
    var h = Math.floor((m % 1440) / 60);
    var rm = m % 60;
    if (d > 0) return "约 " + d + " 天 " + h + " 小时后";
    if (h > 0) return "约 " + h + " 小时" + (rm ? " " + rm + " 分钟" : "") + "后";
    return "约 " + rm + " 分钟后";
  }

  function pickPrimary(workflows) {
    var i;
    for (i = 0; i < workflows.length; i++) {
      if (workflows[i].group === group && workflows[i].primary) return workflows[i];
    }
    for (i = 0; i < workflows.length; i++) {
      if (workflows[i].group === group) return workflows[i];
    }
    return workflows[0] || null;
  }

  function render() {
    if (!data || !data.workflows || !data.workflows.length) return;
    var wfs = data.workflows;
    var p = pickPrimary(wfs);
    var st = p ? stateInfo(p.state) : stateInfo("unknown");
    var failed = wfs.filter(function (w) { return w.state === "failure"; }).length;
    var lastTs = p && (p.finished_at || p.started_at);

    summary.innerHTML =
      '<span class="wf-dot ' + st.cls + '"></span>' +
      '<span class="wf-title">' + esc(p ? p.name : "同步任务") + "</span>" +
      '<span class="wf-pill ' + st.cls + '">' + esc(st.text) + "</span>" +
      '<span class="wf-meta">上次：' +
      (lastTs ? esc(fmtAgo(lastTs)) + "（" + esc(fmtLocal(lastTs)) + "）" : data.live ? "暂无记录" : "暂未获取") +
      "</span>" +
      '<span class="wf-next">下次：' + esc(fmtCountdown(p && p.next_run)) + "</span>" +
      '<span class="wf-more">' +
      (failed ? "⚠ " + failed + " 项失败 · " : "") +
      "全部 " + wfs.length + " 个任务 ▾</span>";

    var rows =
      '<div class="wf-row head"><span>Workflow 任务</span><span>状态</span><span>上次运行（本地时间）</span><span>下次计划触发</span></div>' +
      wfs
        .map(function (w) {
          var s = stateInfo(w.state);
          var ts = w.finished_at || w.started_at;
          var lastCell = ts
            ? esc(fmtAgo(ts)) + "<small>" + esc(fmtLocal(ts)) + "</small>"
            : data.live
              ? "暂无记录"
              : "暂不可达";
          var nextCell = esc(fmtCountdown(w.next_run)) + "<small>" + esc(fmtLocal(w.next_run)) + "</small>";
          return (
            '<div class="wf-row">' +
            '<span class="wf-name"><span class="wf-grp">' + esc(w.groupLabel) + "</span>" +
            '<a href="' + esc(w.url) + '" target="_blank" rel="noopener">' + esc(w.name) + "</a></span>" +
            '<span class="wf-pill ' + s.cls + '">' + esc(s.text) + "</span>" +
            '<span class="wf-time">' + lastCell + "</span>" +
            '<span class="wf-time">' + nextCell + "</span>" +
            "</div>"
          );
        })
        .join("");

    var note = data.live
      ? "注：GitHub 定时任务在高峰期可能延后启动；点击任务名可查看详细日志。"
      : "GitHub API 暂时限流，当前仅展示计划倒计时；点击任务名可直接前往 Actions 查看。";
    list.innerHTML =
      rows +
      '<div class="wf-foot"><span>' + esc(note) + "</span>" +
      '<a href="https://github.com/' + esc(data.repo) + '/actions" target="_blank" rel="noopener">打开 GitHub Actions ↗</a></div>';
  }

  function mergeRuns(runs) {
    if (!data || !Array.isArray(runs) || !runs.length) return;
    var latest = {};
    for (var i = 0; i < runs.length; i++) {
      var r = runs[i];
      var file = String((r && r.path) || "").split("/").pop();
      if (file && !latest[file]) latest[file] = r;
    }
    data.workflows.forEach(function (w) {
      var r = latest[w.file];
      if (!r) return;
      var st = r.status || null;
      var c = r.conclusion || null;
      if (st === "in_progress" || st === "queued" || st === "waiting" || st === "pending") w.state = "running";
      else if (c === "success") w.state = "success";
      else if (c === "failure" || c === "timed_out" || c === "action_required") w.state = "failure";
      else if (c) w.state = c;
      w.started_at = r.run_started_at || r.created_at || null;
      w.finished_at = r.updated_at || null;
      if (r.html_url) w.url = r.html_url;
    });
    data.live = true;
    render();
  }

  // Cloudflare egress IPs share GitHub's anonymous 60/hr limit; when the edge
  // endpoint reports live=false, fall back to a browser-side public fetch
  // (cached 3 minutes in sessionStorage so navigating pages costs 1 call).
  function hydrateFromGitHub() {
    if (!data || data.live || !data.repo) return;
    var CACHE_KEY = "rudy-wf-runs-v1";
    try {
      var raw = sessionStorage.getItem(CACHE_KEY);
      if (raw) {
        var cached = JSON.parse(raw);
        if (cached && Date.now() - cached.at < 180000 && Array.isArray(cached.runs)) {
          mergeRuns(cached.runs);
          return;
        }
      }
    } catch (e) {}
    fetch("https://api.github.com/repos/" + data.repo + "/actions/runs?per_page=50", {
      headers: { Accept: "application/vnd.github+json" },
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || !Array.isArray(j.workflow_runs)) return;
        try {
          sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), runs: j.workflow_runs }));
        } catch (e) {}
        mergeRuns(j.workflow_runs);
      })
      .catch(function () {});
  }

  fetch("/api/workflows")
    .then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    })
    .then(function (j) {
      data = j;
      render();
      if (!data.live) hydrateFromGitHub();
      setInterval(render, 60000);
    })
    .catch(function () {
      summary.innerHTML =
        '<span class="wf-dot"></span><span class="wf-title">同步任务</span>' +
        '<span class="wf-meta">状态加载失败</span>' +
        '<a class="wf-more" href="https://github.com/crjhappy123/insider-tracker/actions" target="_blank" rel="noopener">查看 Actions ↗</a>';
    });
})();
