// The site owner's confidence (1–5 stars) beside every rated ticker, for every
// visitor, plus a star editor in the K-line panel for the owner.
// Owner mode: open any page with #owner and enter OWNER_TOKEN once; it is kept in
// this browser's localStorage until you leave owner mode (#owner again).
// Data: GET /api/ratings (edge-cached 5 min), POST to change (functions/_ratings.js).
(function () {
  "use strict";
  var KEY = "rudy-owner-token";
  var LABELS = ["", "很低", "较低", "中等", "较高", "很高"];
  var US_RE = /^[A-Z][A-Z0-9.\-]{0,9}$/;
  var CN_RE = /^\d{6}$/;

  var ratings = {};
  var token = load();
  var openSym = null; // symbol in the K-line panel, while it is open

  function load() {
    try {
      return localStorage.getItem(KEY) || "";
    } catch (e) {
      return "";
    }
  }

  function store(v) {
    token = v || "";
    try {
      if (token) localStorage.setItem(KEY, token);
      else localStorage.removeItem(KEY);
    } catch (e) {}
  }

  function normalize(text) {
    var s = String(text || "")
      .trim()
      .toUpperCase()
      .replace(/^(NYSE|NASDAQ|AMEX|NYSEARCA|BATS|ARCA):/, "");
    return CN_RE.test(s) || US_RE.test(s) ? s : null;
  }

  function stars(n) {
    return "★★★★★".slice(0, n) + "☆☆☆☆☆".slice(0, 5 - n);
  }

  function describe(r) {
    return "站长信心 " + r.stars + "/5（" + LABELS[r.stars] + "）" + (r.updated_at ? "，" + r.updated_at + " 评" : "");
  }

  // ---------- badges beside tickers ----------

  // The badge goes inside the ticker so it sits on the same line (tickers are
  // block-level); data-copy keeps the click-to-chart/copy text the bare symbol.
  function badges() {
    [].forEach.call(document.querySelectorAll(".ticker"), function (el) {
      var old = el.querySelector(".own-r");
      if (old) old.remove();
      if (!el.hasAttribute("data-copy")) el.setAttribute("data-copy", el.textContent.trim());
      var sym = normalize(el.getAttribute("data-copy"));
      var r = sym && ratings[sym];
      if (!r) return;
      var b = document.createElement("span");
      b.className = "own-r";
      b.textContent = "★" + r.stars;
      b.title = describe(r);
      b.setAttribute("aria-label", describe(r));
      el.appendChild(b);
    });
  }

  // ---------- the K-line panel ----------

  function panel() {
    var slot = document.querySelector(".kd-own");
    if (!slot || !openSym) return;
    var r = ratings[openSym];
    if (!token) {
      slot.hidden = !r;
      slot.innerHTML = r
        ? '<span class="own-k">站长信心</span><span class="own-stars" aria-hidden="true">' + stars(r.stars) + "</span>" +
          '<span class="own-l">' + LABELS[r.stars] + "</span>" +
          (r.updated_at ? '<span class="own-d">' + r.updated_at + " 评</span>" : "")
        : "";
      return;
    }
    var html = '<span class="own-k">我的信心</span><span class="own-pick" role="group" aria-label="设置站长信心">';
    for (var i = 1; i <= 5; i++) {
      var on = r && r.stars >= i;
      html += '<button type="button" data-stars="' + i + '" aria-pressed="' + (r && r.stars === i) + '" title="' +
        i + " 星：" + LABELS[i] + '"' + (on ? ' class="on"' : "") + ">" + (on ? "★" : "☆") + "</button>";
    }
    html += '</span><span class="own-l">' + (r ? LABELS[r.stars] : "未评分") + "</span>" +
      (r ? '<button type="button" class="own-clear">清除</button>' : "") +
      '<span class="own-msg" role="status"></span>';
    slot.hidden = false;
    slot.innerHTML = html;
  }

  function say(text) {
    var m = document.querySelector(".kd-own .own-msg");
    if (m) m.textContent = text;
  }

  function post(body) {
    return fetch("/api/ratings", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify(body),
    }).then(function (r) {
      return r.json().then(
        function (j) {
          return { status: r.status, body: j };
        },
        function () {
          return { status: r.status, body: {} };
        }
      );
    });
  }

  // Show the change at once, then save; put it back if the save fails.
  function save(sym, n) {
    var before = ratings[sym];
    if (n) ratings[sym] = { stars: n, updated_at: new Date().toISOString().slice(0, 10) };
    else delete ratings[sym];
    badges();
    panel();
    post({ symbol: sym, stars: n || null }).then(
      function (res) {
        if (res.status === 200) return say("已保存");
        if (before) ratings[sym] = before;
        else delete ratings[sym];
        if (res.status === 401) store("");
        badges();
        panel();
        say((res.body && res.body.error) || "保存失败（HTTP " + res.status + "）");
      },
      function () {
        if (before) ratings[sym] = before;
        else delete ratings[sym];
        badges();
        panel();
        say("网络错误，未保存");
      }
    );
  }

  document.addEventListener("click", function (e) {
    var b = e.target.closest(".kd-own button");
    if (!b || !openSym || !token) return;
    var n = +b.getAttribute("data-stars") || 0;
    // Clicking the current star again clears it, like the 清除 button.
    if (n && ratings[openSym] && ratings[openSym].stars === n) n = 0;
    save(openSym, n);
  });

  document.addEventListener("rudychart:open", function (e) {
    openSym = e.detail && e.detail.symbol;
    panel();
  });
  document.addEventListener("rudychart:close", function () {
    openSym = null;
  });

  // ---------- owner mode ----------

  function modePill() {
    var pill = document.querySelector(".own-mode");
    if (!token) {
      if (pill) pill.remove();
      return;
    }
    if (pill) return;
    pill = document.createElement("div");
    pill.className = "own-mode";
    pill.innerHTML = "<span>评分模式：点任意代码，在K线面板里打星</span>" +
      '<button type="button">退出</button>';
    pill.querySelector("button").addEventListener("click", function () {
      store("");
      modePill();
      panel();
    });
    document.body.appendChild(pill);
  }

  function ownerHash() {
    if (location.hash !== "#owner") return;
    history.replaceState(null, "", location.pathname + location.search);
    if (token) {
      if (window.confirm("已在评分模式。要退出吗？")) store("");
      modePill();
      panel();
      return;
    }
    var given = (window.prompt("输入站长口令（OWNER_TOKEN）") || "").trim();
    if (!given) return;
    store(given);
    post({ action: "verify" }).then(
      function (res) {
        if (res.status !== 200) {
          store("");
          window.alert((res.body && res.body.error) || "登录失败（HTTP " + res.status + "）");
        }
        modePill();
        panel();
      },
      function () {
        store("");
        window.alert("网络错误，请稍后再试");
      }
    );
  }

  window.addEventListener("hashchange", ownerHash);
  ownerHash();
  modePill();

  // A shared #k= link may have opened the panel before this script ran.
  var root = document.querySelector(".kd-root");
  if (root && !root.hidden) {
    var s = root.querySelector(".kd-sym");
    openSym = normalize(s && s.textContent);
  }

  fetch("/api/ratings")
    .then(function (r) {
      return r.ok ? r.json() : { ratings: {} };
    })
    .then(function (j) {
      ratings = (j && j.ratings) || {};
      badges();
      panel();
    })
    .catch(function () {});
})();
