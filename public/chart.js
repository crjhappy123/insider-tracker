// K-line panel: click any ticker on the site to see its daily chart without leaving
// the page. Candles, volume and MA5/20/60 come from /api/chart, with this site's own
// data drawn on top: insider buys (▲ under the bar, plus their average price as a
// dashed line), the AI-leaderboard entry, and bloggers' calls (● over the bar:
// green 看多, red 看空, gray 中性). Candle colors follow each market's convention:
// A股 red up / green down, US green up / red down.
// Chart library: TradingView Lightweight Charts (Apache-2.0), loaded on first open.
(function () {
  "use strict";
  var LIB =
    "https://cdn.jsdelivr.net/npm/lightweight-charts@4.2.0/dist/lightweight-charts.standalone.production.js";
  var US_RE = /^[A-Z][A-Z0-9.\-]{0,9}$/;
  var CN_RE = /^\d{6}$/;
  var RANGES = [["3月", 63], ["6月", 126], ["1年", 250], ["全部", 0]];
  var MAS = [[5, "#f59e0b"], [20, "#a855f7"], [60, "#06b6d4"]];
  var MAX_CALLS = 20; // blogger calls listed under the chart (all of them are marked on it)
  var MAX_ROWS = 20; // insider buys listed under the chart (likewise all marked)

  var libPromise = null;
  var root = null;
  var chart = null;
  var current = null; // {symbol, data}
  var rangeBars = 126;
  var pushed = false; // whether opening added a history entry (so close can go back)
  var lastFocus = null;

  function normalize(text) {
    var s = String(text || "")
      .trim()
      .toUpperCase()
      .replace(/^(NYSE|NASDAQ|AMEX|NYSEARCA|BATS|ARCA):/, "");
    return CN_RE.test(s) || US_RE.test(s) ? s : null;
  }

  function hashSymbol() {
    var m = /^#k=(.+)$/.exec(location.hash);
    if (!m) return null;
    try {
      return normalize(decodeURIComponent(m[1]));
    } catch (e) {
      return null;
    }
  }

  function loadLib() {
    if (window.LightweightCharts) return Promise.resolve();
    if (!libPromise) {
      libPromise = new Promise(function (resolve, reject) {
        var s = document.createElement("script");
        s.src = LIB;
        s.async = true;
        s.onload = resolve;
        s.onerror = function () {
          libPromise = null;
          reject(new Error("chart library failed to load"));
        };
        document.head.appendChild(s);
      });
    }
    return libPromise;
  }

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // "#16a34a" + 0.4 → "rgba(22,163,74,0.4)"; anything else is returned unchanged.
  function alpha(color, a) {
    var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
    if (!m) return color;
    return "rgba(" + parseInt(m[1], 16) + "," + parseInt(m[2], 16) + "," + parseInt(m[3], 16) + "," + a + ")";
  }

  function compact(v) {
    var n = Math.abs(Number(v) || 0);
    if (n >= 1e8) return (v / 1e8).toFixed(2) + "亿";
    if (n >= 1e4) return (v / 1e4).toFixed(1) + "万";
    return String(Math.round(v));
  }

  function money(v, market) {
    var n = Number(v) || 0;
    if (market === "cn") return "¥" + compact(n);
    if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
    if (n >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
    if (n >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
    return "$" + n.toFixed(0);
  }

  function px(v) {
    var n = Number(v);
    return n < 1 ? n.toFixed(4) : n.toFixed(2);
  }

  function colors(market) {
    var up = market === "cn" ? cssVar("--sell") : cssVar("--buy");
    var down = market === "cn" ? cssVar("--buy") : cssVar("--sell");
    return { up: up, down: down };
  }

  function stanceColor(stance) {
    return stance === "看多" ? cssVar("--buy") : stance === "看空" ? cssVar("--sell") : cssVar("--muted");
  }

  // ---------- DOM ----------

  function build() {
    root = document.createElement("div");
    root.className = "kd-root";
    root.hidden = true;
    root.innerHTML =
      '<div class="kd-backdrop" data-close></div>' +
      '<aside class="kd" role="dialog" aria-modal="true" aria-labelledby="kdSym" tabindex="-1">' +
      '<header class="kd-head">' +
      '<div class="kd-title"><b id="kdSym" class="kd-sym"></b><span class="kd-name"></span><span class="kd-mkt"></span></div>' +
      '<div class="kd-actions"><button type="button" class="kd-btn kd-copy">复制代码</button>' +
      '<a class="kd-btn kd-ext" target="_blank" rel="noopener">外部行情 ↗</a>' +
      '<button type="button" class="kd-x" data-close aria-label="关闭">×</button></div>' +
      "</header>" +
      '<div class="kd-quote"></div>' +
      '<div class="kd-own" hidden></div>' + // the owner's star rating (public/ratings.js)
      '<div class="kd-tools"><div class="kd-seg" role="group" aria-label="时间范围">' +
      RANGES.map(function (r) {
        return '<button type="button" data-bars="' + r[1] + '">' + r[0] + "</button>";
      }).join("") +
      "</div></div>" +
      '<div class="kd-chart"><div class="kd-canvas"></div><div class="kd-hud"></div></div>' +
      '<div class="kd-keys"></div>' +
      '<div class="kd-events"></div>' +
      '<div class="kd-foot"></div>' +
      "</aside>";
    document.body.appendChild(root);

    root.addEventListener("click", function (e) {
      if (e.target.closest("[data-close]")) return close(true);
      var r = e.target.closest("[data-bars]");
      if (r) {
        rangeBars = +r.getAttribute("data-bars");
        applyRange();
      }
      var c = e.target.closest(".kd-copy");
      if (c && current) copy(current.symbol, c);
      var ask = e.target.closest(".kd-hf-btn");
      if (ask && current && current.data) summonCouncil(ask);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && root && !root.hidden) close(true);
    });
    window.addEventListener("popstate", function () {
      var sym = hashSymbol();
      if (sym) show(sym, false);
      else if (!root.hidden) close(false);
    });
    // Redraw in the new palette when the theme flips while the panel is open.
    var tb = document.getElementById("themeBtn");
    if (tb) {
      tb.addEventListener("click", function () {
        setTimeout(function () {
          if (current && current.data) render(current.data);
        }, 0);
      });
    }
  }

  function $(sel) {
    return root.querySelector(sel);
  }

  function copy(text, btn) {
    var done = function () {
      btn.textContent = "已复制 ✓";
      setTimeout(function () {
        btn.textContent = "复制代码";
      }, 1200);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () {});
    }
  }

  function extUrl(sym, market) {
    if (market === "cn") {
      var ex = /^(92|4|8)/.test(sym) ? "bj" : /^[69]/.test(sym) ? "sh" : "sz";
      return "https://quote.eastmoney.com/" + ex + sym + ".html";
    }
    return "https://finance.yahoo.com/quote/" + encodeURIComponent(sym.replace(/\./g, "-")) + "/chart";
  }

  function setHeader(sym, market, name) {
    $(".kd-sym").textContent = sym;
    $(".kd-name").textContent = name || "";
    $(".kd-mkt").textContent = market === "cn" ? "A股" : "美股";
    $(".kd-ext").href = extUrl(sym, market);
  }

  function message(text) {
    destroyChart();
    $(".kd-canvas").innerHTML = '<div class="kd-msg">' + text + "</div>";
    $(".kd-hud").innerHTML = "";
  }

  // ---------- open / close ----------

  function show(sym, push) {
    if (!root) build();
    if (root.hidden) lastFocus = document.activeElement;
    if (push && hashSymbol() !== sym) {
      history.pushState(null, "", "#k=" + encodeURIComponent(sym));
      pushed = true;
    }
    root.hidden = false;
    document.documentElement.classList.add("kd-open");
    current = { symbol: sym, data: null };
    var market = CN_RE.test(sym) ? "cn" : "us";
    setHeader(sym, market, "");
    $(".kd-quote").innerHTML = "";
    $(".kd-hud").innerHTML = "";
    $(".kd-keys").innerHTML = "";
    $(".kd-events").innerHTML = "";
    $(".kd-foot").textContent = "";
    message("加载中…");
    $(".kd").focus();
    document.dispatchEvent(new CustomEvent("rudychart:open", { detail: { symbol: sym, market: market } }));

    Promise.all([
      loadLib(),
      fetch("/api/chart?symbol=" + encodeURIComponent(sym)).then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      }),
    ]).then(
      function (res) {
        if (!current || current.symbol !== sym) return;
        current.data = res[1];
        render(res[1]);
      },
      function () {
        if (current && current.symbol === sym) {
          message('K线加载失败，请稍后再试，或点「外部行情」查看。');
        }
      }
    );
  }

  function close(byUser) {
    if (!root || root.hidden) return;
    root.hidden = true;
    document.documentElement.classList.remove("kd-open");
    destroyChart();
    current = null;
    document.dispatchEvent(new CustomEvent("rudychart:close"));
    if (byUser && hashSymbol()) {
      if (pushed) history.back();
      else history.replaceState(null, "", location.pathname + location.search);
    }
    pushed = false;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function destroyChart() {
    if (chart) {
      chart.remove();
      chart = null;
    }
  }

  // ---------- render ----------

  function render(data) {
    setHeader(data.symbol, data.market, data.name);
    var bars = data.bars || [];
    var c = colors(data.market);

    if (bars.length) {
      var last = bars[bars.length - 1];
      var prev = bars.length > 1 ? bars[bars.length - 2][4] : last[1];
      var chg = prev ? (last[4] / prev - 1) * 100 : 0;
      var avg = insiderAvg(data.insider);
      var diffHtml = "";
      if (avg && avg > 0) {
        var diff = (last[4] / avg - 1) * 100;
        var curSym = data.market === "cn" ? "¥" : "$";
        diffHtml =
          '<span class="kd-ins-diff ' + (diff <= 0 ? "below" : "above") + '" title="内部人买入均价 ' +
          curSym + px(avg) + (diff <= 0 ? "（当前低于内部人成本）" : "（当前高于内部人成本）") + '">' +
          "较内部人均价 " + (diff >= 0 ? "+" : "") + diff.toFixed(1) + "%</span>";
      }
      $(".kd-quote").innerHTML =
        '<span class="kd-last">' + px(last[4]) + "</span>" +
        '<span class="kd-chg" style="color:' + (chg >= 0 ? c.up : c.down) + '">' +
        (chg >= 0 ? "+" : "") + chg.toFixed(2) + "%</span>" +
        diffHtml +
        '<span class="kd-date">' + esc(data.currency || "") + " · 截至 " + esc(last[0]) + " 收盘</span>";
      draw(data, c);
    } else {
      $(".kd-quote").innerHTML = "";
      message("暂无K线数据（代码不受支持，或数据源暂时不可用）。可以点「外部行情」查看。");
    }

    $(".kd-keys").innerHTML = bars.length
      ? MAS.map(function (m) {
          return '<span><i style="background:' + m[1] + '"></i>MA' + m[0] + "</span>";
        }).join("") +
        '<span style="color:' + cssVar("--accent") + '">▲内 内部人买入 · ▲榜 入AI榜</span>' +
        '<span style="color:' + cssVar("--accent") + '">┄ 内部人均价</span>' +
        '<span style="color:' + cssVar("--buy") + '">● 博主看多</span>' +
        '<span style="color:' + cssVar("--sell") + '">● 博主看空</span>' +
        '<span>● 中性</span>'
      : "";
    $(".kd-events").innerHTML = events(data);
    $(".kd-foot").textContent = bars.length
      ? "日线 · 数据来源：" + data.source + (data.market === "cn" && data.source === "东方财富" ? "（前复权）" : "") +
        " · 行情可能延迟，仅供参考"
      : "";
  }

  function draw(data, c) {
    var LC = window.LightweightCharts;
    var bars = data.bars;
    destroyChart();
    var el = $(".kd-canvas");
    el.innerHTML = "";
    var grid = cssVar("--border");
    chart = LC.createChart(el, {
      autoSize: true,
      layout: {
        background: { type: "solid", color: "transparent" },
        textColor: cssVar("--muted"),
        fontFamily: getComputedStyle(document.body).fontFamily,
        fontSize: 11,
      },
      grid: { vertLines: { color: alpha(grid, 0.6) }, horzLines: { color: alpha(grid, 0.6) } },
      rightPriceScale: { borderColor: grid, scaleMargins: { top: 0.15, bottom: 0.26 } },
      timeScale: { borderColor: grid, rightOffset: 4, minBarSpacing: 1 },
      crosshair: { mode: LC.CrosshairMode.Normal },
      localization: { locale: "zh-CN", dateFormat: "yyyy-MM-dd" },
    });

    var candles = chart.addCandlestickSeries({
      upColor: c.up, downColor: c.down, borderUpColor: c.up, borderDownColor: c.down,
      wickUpColor: c.up, wickDownColor: c.down,
    });
    candles.setData(bars.map(function (b) {
      return { time: b[0], open: b[1], high: b[2], low: b[3], close: b[4] };
    }));

    var vol = chart.addHistogramSeries({
      priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false,
    });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    vol.setData(bars.map(function (b) {
      return { time: b[0], value: b[5], color: alpha(b[4] >= b[1] ? c.up : c.down, 0.45) };
    }));

    MAS.forEach(function (m) {
      var n = m[0];
      var line = chart.addLineSeries({
        color: m[1], lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
      });
      var out = [];
      var sum = 0;
      for (var i = 0; i < bars.length; i++) {
        sum += bars[i][4];
        if (i >= n) sum -= bars[i - n][4];
        if (i >= n - 1) out.push({ time: bars[i][0], value: +(sum / n).toFixed(4) });
      }
      line.setData(out);
    });

    var marks = markers(data, bars);
    candles.setMarkers(marks);

    var avg = insiderAvg(data.insider);
    if (avg) {
      candles.createPriceLine({
        price: avg, color: cssVar("--accent"), lineWidth: 1, lineStyle: LC.LineStyle.Dashed,
        axisLabelVisible: true, title: "内部人均价",
      });
    }

    var index = {};
    bars.forEach(function (b, i) {
      index[b[0]] = i;
    });
    var hud = $(".kd-hud");
    function showBar(i) {
      var b = bars[i];
      var p = i > 0 ? bars[i - 1][4] : b[1];
      var chg = p ? (b[4] / p - 1) * 100 : 0;
      hud.innerHTML =
        "<span>" + esc(b[0]) + "</span>" +
        "<span>开 " + px(b[1]) + "</span>" +
        "<span>高 " + px(b[2]) + "</span>" +
        "<span>低 " + px(b[3]) + "</span>" +
        "<span>收 " + px(b[4]) + "</span>" +
        '<span style="color:' + (chg >= 0 ? c.up : c.down) + ';font-weight:700">' + (chg >= 0 ? "+" : "") + chg.toFixed(2) + "%</span>" +
        "<span>量 " + compact(b[5]) + "</span>";
    }
    showBar(bars.length - 1);
    chart.subscribeCrosshairMove(function (param) {
      var i = param && param.time != null ? index[param.time] : undefined;
      showBar(i === undefined ? bars.length - 1 : i);
    });
    applyRange();
  }

  // Events land on the first trading day on or after their date (a filing made on
  // a weekend shows on Monday); anything newer than the last bar sits on the last.
  function snapper(bars) {
    return function (date) {
      for (var i = 0; i < bars.length; i++) if (bars[i][0] >= date) return bars[i][0];
      return bars[bars.length - 1][0];
    };
  }

  function markers(data, bars) {
    var snap = snapper(bars);
    var accent = cssVar("--accent");
    var out = [];
    var insiderDays = {};
    (data.insider || []).forEach(function (r) {
      if (!r.date) return;
      var t = snap(r.date);
      insiderDays[t] = (insiderDays[t] || 0) + (Number(r.value) || 0);
    });
    // Labels stay one or two characters: insiders often buy on consecutive days, and
    // longer text overlaps. Amounts are in the list under the chart.
    Object.keys(insiderDays).forEach(function (t) {
      out.push({ time: t, position: "belowBar", color: accent, shape: "arrowUp", text: "内" });
    });
    if (data.board && data.board.date) {
      var bt = snap(data.board.date);
      if (!insiderDays[bt]) {
        out.push({ time: bt, position: "belowBar", color: accent, shape: "arrowUp", text: "榜" });
      }
    }
    var callDays = {};
    (data.calls || []).forEach(function (cl) {
      var t = snap(cl.date);
      var d = callDays[t] || (callDays[t] = { n: 0, bull: 0, bear: 0 });
      d.n += 1;
      if (cl.stance === "看多") d.bull += 1;
      if (cl.stance === "看空") d.bear += 1;
    });
    Object.keys(callDays).forEach(function (t) {
      var d = callDays[t];
      var stance = d.bull > d.bear ? "看多" : d.bear > d.bull ? "看空" : "中性";
      out.push({ time: t, position: "aboveBar", color: stanceColor(stance), shape: "circle", text: "博" + (d.n > 1 ? "×" + d.n : "") });
    });
    return out.sort(function (a, b) {
      return a.time < b.time ? -1 : a.time > b.time ? 1 : 0;
    });
  }

  // Share-weighted average price the insiders paid, or null.
  function insiderAvg(rows) {
    var shares = 0;
    var value = 0;
    (rows || []).forEach(function (r) {
      if (r.shares > 0 && r.value > 0) {
        shares += Number(r.shares);
        value += Number(r.value);
      }
    });
    return shares ? +(value / shares).toFixed(4) : null;
  }

  function applyRange() {
    if (!root) return;
    [].forEach.call(root.querySelectorAll("[data-bars]"), function (b) {
      b.classList.toggle("on", +b.getAttribute("data-bars") === rangeBars);
    });
    if (!chart || !current || !current.data) return;
    var n = current.data.bars.length;
    if (!rangeBars || rangeBars >= n) chart.timeScale().fitContent();
    else chart.timeScale().setVisibleLogicalRange({ from: n - rangeBars, to: n + 3 });
  }

  function events(data) {
    var m = data.market;
    var html = "";
    if (data.insider && data.insider.length) {
      var ni = data.insider.length;
      html += '<section class="kd-sec"><h4>内部人买入<span>' + (m === "cn" ? "董监高增持" : "Form 4") + " · " +
        (ni > MAX_ROWS ? "最近 " + MAX_ROWS + " 笔，共 " + ni + " 笔" : ni + " 笔") + "（自 " + esc(data.insider[0].date) + "）</span></h4>" +
        data.insider.slice(-MAX_ROWS).reverse().map(function (r) {
          return '<div class="kd-row"><span class="kd-d">' + esc(String(r.date || "").slice(5)) + "</span>" +
            '<span class="kd-who">' + esc(r.name) + (r.title ? " · " + esc(r.title) : "") + "</span>" +
            '<span class="kd-num">' + Number(r.shares || 0).toLocaleString() + " 股 @ " + (m === "cn" ? "¥" : "$") + px(r.price || 0) + "</span>" +
            "<b>" + money(r.value, m) + "</b></div>";
        }).join("") + "</section>";
    }
    if (data.council && data.council.consensus) {
      var hf = data.council;
      var hcls = hf.consensus === "看多" ? "bull" : hf.consensus === "看空" ? "bear" : hf.consensus === "分歧" ? "split" : "flat";
      html += '<section class="kd-sec"><h4>AI 投委会<span>' + esc(hf.date || "") + " · " +
        esc(hf.bull) + "多 " + esc(hf.bear) + "空" + (hf.neutral ? " " + esc(hf.neutral) + "中" : "") +
        " · 置信度 " + esc(hf.confidence) + "%</span></h4>" +
        '<div class="kd-hf-box"><div class="kd-hf-head"><span class="kd-st ' + hcls + '">' + esc(hf.consensus) +
        '</span><a href="/council?q=' + encodeURIComponent(data.symbol) + '">去投委会查看完整财报 ↗</a></div>' +
        (hf.verdict ? "<div>" + esc(hf.verdict) + "</div>" : "") + "</div>" +
        (hf.agents || []).map(function (a) {
          var ac = a.signal === "看多" ? "bull" : a.signal === "看空" ? "bear" : "flat";
          return '<div class="kd-row"><strong>' + esc(a.name || a.id) + "</strong>" +
            '<span class="kd-st ' + ac + '">' + esc(a.signal) + " " + esc(a.confidence) + "%</span>" +
            (a.reasoning ? '<span class="kd-why">' + esc(a.reasoning) + "</span>" : "") + "</div>";
        }).join("") + "</section>";
    } else {
      html += '<section class="kd-sec"><h4>AI 投委会<span>5 位大师评委 + PM 实时裁决</span></h4>' +
        '<div class="kd-hf-ask"><span>尚未评审此股，可以立刻召唤投委会开会（约 5–10 秒）</span>' +
        '<button type="button" class="kd-hf-btn">召唤 AI 投委会</button>' +
        '<div class="kd-hf-msg" role="status"></div></div></section>';
    }
    if (data.board && data.board.date) {
      var b = data.board;
      html += '<section class="kd-sec"><h4>AI 榜单</h4><div class="kd-row">首次入榜 ' + esc(b.date) +
        (b.price != null ? " · 入榜价 " + (m === "cn" ? "¥" : "$") + px(b.price) : "") +
        (b.score != null ? " · 最高 " + esc(b.score) + " 分" : "") +
        (b.rating ? " · " + esc(b.rating) : "") + "</div></section>";
    }
    if (data.calls && data.calls.length) {
      var n = data.calls.length;
      html += '<section class="kd-sec"><h4>博主观点<span>近 30 天 · ' +
        (n > MAX_CALLS ? "最近 " + MAX_CALLS + " 条，共 " + n + " 条" : n + " 条") + "</span></h4>" +
        data.calls.slice(-MAX_CALLS).reverse().map(function (cl) {
          var cls = cl.stance === "看多" ? "bull" : cl.stance === "看空" ? "bear" : "flat";
          return '<div class="kd-row"><span class="kd-d">' + esc(String(cl.date).slice(5)) + "</span>" +
            '<a href="https://www.youtube.com/watch?v=' + encodeURIComponent(cl.video_id) + '" target="_blank" rel="noopener">' + esc(cl.channel) + "</a>" +
            '<span class="kd-st ' + cls + '">' + esc(cl.stance) + "</span>" +
            (cl.score != null ? '<span class="kd-num">Score ' + esc(cl.score) + "</span>" : "") +
            (cl.price_note ? '<span class="kd-pn">' + esc(cl.price_note) + "</span>" : "") +
            (cl.reason ? '<span class="kd-why">' + esc(cl.reason) + "</span>" : "") + "</div>";
        }).join("") + "</section>";
    }
    return html;
  }

  function summonCouncil(btn) {
    if (!current || !current.data || btn.disabled) return;
    var sym = current.symbol;
    var msgEl = root.querySelector(".kd-hf-msg");
    btn.disabled = true;
    btn.textContent = "5 位大师评审中…";
    if (msgEl) {
      msgEl.textContent = "正在拉取财报并召开投委会，请稍候…";
      msgEl.className = "kd-hf-msg";
    }
    fetch("/api/council", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ symbol: sym }),
    })
      .then(function (r) {
        return r.json().then(function (j) { return { status: r.status, body: j }; }, function () { return { status: r.status, body: {} }; });
      })
      .then(function (res) {
        if (!current || current.symbol !== sym) return;
        var j = res.body || {};
        if (res.status !== 200 || !j.ok || !j.council) {
          btn.disabled = false;
          btn.textContent = "召唤 AI 投委会";
          if (msgEl) {
            msgEl.textContent = j.error || "评审失败（HTTP " + res.status + "）";
            msgEl.className = "kd-hf-msg err";
          }
          return;
        }
        current.data.council = j.council;
        $(".kd-events").innerHTML = events(current.data);
      })
      .catch(function () {
        if (!current || current.symbol !== sym) return;
        btn.disabled = false;
        btn.textContent = "召唤 AI 投委会";
        if (msgEl) {
          msgEl.textContent = "网络错误，请稍后重试。";
          msgEl.className = "kd-hf-msg err";
        }
      });
  }

  // ---------- public ----------

  // Returns true when `text` is a chartable symbol (and the panel opened).
  function open(text) {
    var sym = normalize(text);
    if (!sym) return false;
    show(sym, true);
    return true;
  }

  window.RudyChart = { open: open };

  // Hint on every chartable ticker, and open straight away for a shared #k= link.
  [].forEach.call(document.querySelectorAll(".ticker"), function (el) {
    if (normalize(el.getAttribute("data-copy") || el.textContent)) el.title = "点击查看日K";
  });
  var initial = hashSymbol();
  if (initial) show(initial, false);
})();
