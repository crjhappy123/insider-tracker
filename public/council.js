// On-demand "ask the AI Hedge Fund Council" client handler for /council.
(function () {
  "use strict";
  var form = document.getElementById("ccAskForm");
  var input = document.getElementById("ccAskIn");
  var btn = document.getElementById("ccAskBtn");
  var msg = document.getElementById("ccAskMsg");
  var quota = document.getElementById("ccQuota");
  var grid = document.getElementById("ccGrid");
  var suggest = document.getElementById("ccSuggest");
  if (!form || !input || !btn) return;
  var sugItems = [];
  var sugIdx = -1;
  var sugSeq = 0;
  var sugTimer = null;

  var CONS_CLS = { 看多: "bull", 看空: "bear", 分歧: "split", 中性: "flat" };
  var SIG_CLS = { 看多: "bull", 看空: "bear", 中性: "flat" };
  var SHORT = { buffett: "巴菲特", graham: "格雷厄姆", lynch: "林奇", burry: "伯里", technical: "技术面" };

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function setQuota(rem, lim) {
    if (!quota || rem == null || lim == null) return;
    quota.textContent = "今日全站剩余点将额度：" + rem + " / " + lim + " 次";
  }

  function say(text, cls) {
    if (!msg) return;
    msg.textContent = text || "";
    msg.className = "cc-ask-msg" + (cls ? " " + cls : "");
  }

  function metricPills(raw) {
    var m = {};
    try {
      m = typeof raw === "string" ? JSON.parse(raw || "{}") : raw || {};
    } catch (e) {}
    var out = [];
    if (m.piotroski_f_score != null) out.push(["F-Score", m.piotroski_f_score + "/" + (m.f_score_max || 9)]);
    if (m.pe_approx != null) out.push(["PE", m.pe_approx + "x"]);
    if (m.pb_approx != null) out.push(["PB", m.pb_approx + "x"]);
    if (m.roe_pct != null) out.push(["ROE", m.roe_pct + "%"]);
    if (m.gross_margin_pct != null) out.push(["毛利率", m.gross_margin_pct + "%"]);
    if (m.net_margin_pct != null) out.push(["净利率", m.net_margin_pct + "%"]);
    if (m.rev_growth_pct != null) out.push(["营收同比", (m.rev_growth_pct > 0 ? "+" : "") + m.rev_growth_pct + "%"]);
    if (m.ni_growth_pct != null) out.push(["净利同比", (m.ni_growth_pct > 0 ? "+" : "") + m.ni_growth_pct + "%"]);
    if (m.debt_to_equity != null) out.push(["负债/权益", String(m.debt_to_equity)]);
    if (m.debt_ratio_pct != null) out.push(["负债率", m.debt_ratio_pct + "%"]);
    if (m.current_ratio != null) out.push(["流动比", String(m.current_ratio)]);
    return out.slice(0, 7);
  }

  function buildCard(row) {
    var cls = CONS_CLS[row.consensus] || "flat";
    var agents = [];
    try {
      agents = typeof row.agents === "string" ? JSON.parse(row.agents || "[]") : row.agents || [];
    } catch (e) {}
    var metrics = metricPills(row.metrics);
    var seats = agents
      .map(function (a) {
        var sc = SIG_CLS[a.signal] || "flat";
        return '<span class="cc-seat ' + sc + '">' + esc(SHORT[a.id] || a.name || a.id) +
          " <em>" + esc(a.signal) + esc(a.confidence) + "</em></span>";
      })
      .join("");
    var details = agents
      .map(function (a) {
        var sc = SIG_CLS[a.signal] || "flat";
        return '<div class="cc-ag"><div class="cc-ag-h"><b>' + esc(a.name || a.id) + "</b>" +
          (a.role ? "<small>" + esc(a.role) + "</small>" : "") +
          '<span class="cc-cons ' + sc + '">' + esc(a.signal) + " · " + esc(a.confidence) + "%</span></div>" +
          "<p>" + esc(a.reasoning || "无补充说明。") + "</p></div>";
      })
      .join("");
    var seg = function (k, n) { return n > 0 ? '<i class="' + k + '" style="flex:' + n + '"></i>' : ""; };
    var art = document.createElement("article");
    art.className = "card cc cc-new mood-" + cls;
    art.setAttribute("data-sym", row.symbol);
    art.innerHTML =
      '<div class="cc-head">' +
      '<span class="ticker" title="点击查看日K">' + esc(row.symbol) + "</span>" +
      '<span class="cc-co">' + esc(row.company_name || "") + "</span>" +
      '<span class="cc-mkt">' + (row.market === "cn" ? "A股" : "美股") + "</span>" +
      '<div class="cc-right"><span class="cc-cons ' + cls + '">' + esc(row.consensus) + "</span>" +
      '<span class="cc-conf">' + esc(row.confidence) + "%</span></div></div>" +
      '<div class="cc-votes"><div class="cc-vbar">' +
      seg("b", row.bull_count) + seg("f", row.neutral_count) + seg("s", row.bear_count) +
      '</div><span class="cc-vtxt">' + esc(row.bull_count) + "多 · " + esc(row.bear_count) + "空" +
      (row.neutral_count ? " · " + esc(row.neutral_count) + "中" : "") + "</span></div>" +
      (row.verdict ? '<p class="cc-verdict"><b>PM 裁决</b>' + esc(row.verdict) + "</p>" : "") +
      (metrics.length
        ? '<div class="cc-metrics">' + metrics.map(function (p) { return '<span class="cc-m">' + esc(p[0]) + " <b>" + esc(p[1]) + "</b></span>"; }).join("") + "</div>"
        : "") +
      (seats ? '<div class="cc-seats">' + seats + "</div>" : "") +
      (details ? '<details class="cc-debate" open><summary><span>' + esc(row.as_of_date || "") + ' 评审记录</span></summary><div class="cc-alist">' + details + "</div></details>" : "") +
      '<div class="cc-foot"><span>' + esc(row.as_of_date || "") + "</span><span>" + esc(row.model || "Gemini") + "</span></div>";
    return art;
  }

  function hideSug() {
    if (!suggest) return;
    suggest.hidden = true;
    suggest.innerHTML = "";
    sugItems = [];
    sugIdx = -1;
  }

  function paintSug() {
    if (!suggest) return;
    if (!sugItems.length) return hideSug();
    suggest.innerHTML = "";
    sugItems.forEach(function (it, i) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "cc-sug-item" + (i === sugIdx ? " on" : "");
      var left = document.createElement("span");
      var code = document.createElement("b");
      code.textContent = it.symbol;
      left.appendChild(code);
      left.appendChild(document.createTextNode(it.name || ""));
      var mkt = document.createElement("small");
      mkt.textContent = it.market === "cn" ? "A股" : "美股";
      b.appendChild(left);
      b.appendChild(mkt);
      b.addEventListener("mousedown", function (ev) {
        ev.preventDefault();
        input.value = it.symbol;
        hideSug();
        input.focus();
      });
      suggest.appendChild(b);
    });
    suggest.hidden = false;
  }

  if (suggest) {
    input.addEventListener("input", function () {
      var q = (input.value || "").trim();
      clearTimeout(sugTimer);
      if (!q) return hideSug();
      var my = ++sugSeq;
      sugTimer = setTimeout(function () {
        fetch("/api/search?q=" + encodeURIComponent(q))
          .then(function (r) { return r.ok ? r.json() : { results: [] }; })
          .then(function (j) {
            if (my !== sugSeq) return;
            sugItems = (j && j.results) || [];
            sugIdx = -1;
            paintSug();
          })
          .catch(function () {});
      }, 200);
    });
    input.addEventListener("keydown", function (e) {
      if (suggest.hidden || !sugItems.length) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        sugIdx = (sugIdx + 1) % sugItems.length;
        paintSug();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        sugIdx = (sugIdx - 1 + sugItems.length) % sugItems.length;
        paintSug();
      } else if (e.key === "Enter" && sugIdx >= 0) {
        e.preventDefault();
        input.value = sugItems[sugIdx].symbol;
        hideSug();
      } else if (e.key === "Escape") {
        hideSug();
      }
    });
    input.addEventListener("blur", function () { setTimeout(hideSug, 120); });
  }

  // Load current remaining quota on page open.
  fetch("/api/council")
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) { if (j) setQuota(j.remaining, j.limit); })
    .catch(function () {});

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    hideSug();
    var sym = (input.value || "").trim();
    if (!sym) return;
    btn.disabled = true;
    btn.textContent = "5 位大师评审中…";
    say("正在解析并拉取 " + sym + " 的财报与技术指标，召开 5 位大师投委会（约 5–10 秒）…");

    fetch("/api/council", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ symbol: sym }),
    })
      .then(function (r) {
        return r.json().then(function (j) { return { status: r.status, body: j }; }, function () { return { status: r.status, body: {} }; });
      })
      .then(function (res) {
        var j = res.body || {};
        if (j.remaining != null && j.limit != null) setQuota(j.remaining, j.limit);
        if (res.status !== 200 || !j.ok || !j.row) {
          say(j.error || "评审失败（HTTP " + res.status + "）", "err");
          return;
        }
        var empty = document.getElementById("ccEmpty");
        if (empty) empty.remove();
        if (grid) {
          var dup = grid.querySelector('article[data-sym="' + j.row.symbol.replace(/"/g, "") + '"]');
          if (dup) dup.remove();
          grid.insertBefore(buildCard(j.row), grid.firstChild);
        }
        input.value = "";
        var label = j.row.company_name && j.row.company_name !== j.row.symbol
          ? j.row.company_name + "（" + j.row.symbol + "）"
          : j.row.symbol;
        say(
          j.cached
            ? label + " 今日已完成评审，已直接展示最新结果（本次不扣额度）。"
            : label + " 投委会评审完成：" + j.row.consensus + "（置信度 " + j.row.confidence + "%）！",
          "ok"
        );
      })
      .catch(function () {
        say("网络错误，请稍后重试。", "err");
      })
      .finally(function () {
        btn.disabled = false;
        btn.textContent = "召唤 AI 投委会";
      });
  });
})();
