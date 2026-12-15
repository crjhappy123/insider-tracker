// Presentation layer shared by every page: the app shell (top bar + a sidebar with
// the three sections — 美股 Insider, A股 Insider, 博主汇总), theme CSS, client-side
// enhancements, and the market-agnostic pieces of the AI leaderboard. Anything
// currency- or language-specific stays in the per-page module (`_query.js` for US,
// `_cn.js` for A-shares, `_yt.js` for the YouTuber pages), which passes in a `fmt`
// (formatters) and `L` (labels) object where needed.
//
// Files prefixed with "_" are not routed by Cloudflare Pages.

// Applied inline in <head> so the persisted theme lands before first paint.
export const THEME_BOOT =
  `<script>try{var t=localStorage.getItem('theme');` +
  `if(t)document.documentElement.setAttribute('data-theme',t);}catch(e){}</script>`;

// Client-side enhancements (no framework): market clock, theme toggle, click-to-copy
// tickers, clickable column sorting, AI-detail disclosure rows, and zebra striping
// that survives sorting.
export const PAGE_SCRIPT = `<script>
(function(){
  // Market clock in the top bar: the page's market date and session. Weekends show
  // 休市; exchange holidays aren't known here, so they read as a normal weekday.
  var clk=document.getElementById('mclock');
  function tick(){
    if(!clk)return;
    var cn=clk.getAttribute('data-market')==='cn', p={};
    try{
      new Intl.DateTimeFormat('en-US',{timeZone:cn?'Asia/Shanghai':'America/New_York',
        weekday:'short',month:'numeric',day:'numeric',hour:'numeric',minute:'numeric',hourCycle:'h23'})
        .formatToParts(new Date()).forEach(function(x){p[x.type]=x.value;});
    }catch(e){return;}
    var m=(+p.hour%24)*60+(+p.minute), st, open=false;
    if(p.weekday==='Sat'||p.weekday==='Sun')st='休市';
    else if(cn){
      if(m>=555&&m<570)st='集合竞价';
      else if((m>=570&&m<690)||(m>=780&&m<900)){st='交易中';open=true;}
      else if(m>=690&&m<780)st='午间休市';
      else st='已收盘';
    }else{
      if(m>=240&&m<570)st='盘前';
      else if(m>=570&&m<960){st='交易中';open=true;}
      else if(m>=960&&m<1200)st='盘后';
      else st='已收盘';
    }
    clk.lastElementChild.textContent=(cn?'北京 ':'美东 ')+p.month+'/'+p.day+' · '+st;
    clk.classList.toggle('open',open);
  }
  tick(); setInterval(tick,30000);

  // Theme toggle (persisted; initial theme applied by the inline <head> script).
  var btn=document.getElementById('themeBtn');
  if(btn)btn.addEventListener('click',function(){
    var el=document.documentElement, cur=el.getAttribute('data-theme');
    if(!cur)cur=matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light';
    var next=cur==='dark'?'light':'dark';
    el.setAttribute('data-theme',next);
    try{localStorage.setItem('theme',next);}catch(e){}
  });

  // Click a ticker to open its daily K-line panel (public/chart.js). Anything that
  // isn't a chartable symbol (a company name, or a click before chart.js loads) is
  // copied instead. Delegated from the document (not the table) so the same
  // handler covers every place a ticker renders: tables, AI picks, leaderboards.
  function copyText(text){
    if(navigator.clipboard&&navigator.clipboard.writeText)
      return navigator.clipboard.writeText(text);
    // Fallback for non-secure contexts / older browsers.
    return new Promise(function(resolve,reject){
      var ta=document.createElement('textarea');
      ta.value=text; ta.setAttribute('readonly','');
      ta.style.cssText='position:fixed;top:-9999px;opacity:0';
      document.body.appendChild(ta); ta.select();
      var ok=false; try{ ok=document.execCommand('copy'); }catch(e){}
      document.body.removeChild(ta);
      ok?resolve():reject();
    });
  }
  document.addEventListener('click',function(e){
    var el=e.target.closest('.ticker'); if(!el)return;
    // Drop any leftover ✓ BEFORE reading the text, or a rapid second click would
    // copy "600801✓".
    var old=el.querySelector('.copied'); if(old)old.remove();
    var text=(el.getAttribute('data-copy')||el.textContent||'').trim();
    if(!text||text==='\\u2014')return; // the "—" placeholder isn't a ticker
    if(el.closest('summary'))e.preventDefault();
    if(window.RudyChart&&window.RudyChart.open(text))return;
    copyText(text).then(function(){
      var tick=document.createElement('span');
      tick.className='copied'; tick.textContent='✓';
      el.appendChild(tick);
      // Re-read the node on cleanup: sorting can move the row in between.
      setTimeout(function(){ if(tick.parentNode)tick.remove(); },1200);
    }).catch(function(){});
  });

  // Phones: swipe left / right for the next / previous page in nav order
  // (美股 → A股 → 个股观点 → 宏观报告 → 热力图), read from the sidebar links.
  // Skipped where a sideways swipe already means something: areas that scroll
  // sideways, form fields, the K-line panel, and the screen edges (the browser's
  // own back gesture). A pill names the target page while the finger moves.
  (function(){
    var mq=matchMedia('(max-width:860px)'), pages=[];
    [].forEach.call(document.querySelectorAll('.side > a.nav-item'),function(a){
      var sub=a.nextElementSibling;
      if(sub&&sub.classList.contains('nav-sub'))[].forEach.call(sub.querySelectorAll('a'),function(s){pages.push(s);});
      else pages.push(a);
    });
    function norm(p){ return p.length>1&&p.charAt(p.length-1)==='/'?p.slice(0,-1):p; }
    var here=norm(location.pathname), cur=-1;
    pages.forEach(function(a,i){ if(norm(new URL(a.href).pathname)===here)cur=i; });
    if(cur<0)return;
    var hint=document.createElement('div');
    hint.className='swipe-hint'; hint.setAttribute('aria-hidden','true');
    document.body.appendChild(hint);
    var x0=0,y0=0,t0=0,on=false, GO=70;
    function reset(){ on=false; hint.className='swipe-hint'; }
    function scrollsX(el){
      for(;el&&el!==document.body;el=el.parentElement){
        if(el.scrollWidth>el.clientWidth+2){
          var o=getComputedStyle(el).overflowX; if(o==='auto'||o==='scroll')return true;
        }
      }
      return false;
    }
    function target(dx){ var n=cur+(dx<0?1:-1); return n>=0&&n<pages.length?n:-1; }
    document.addEventListener('touchstart',function(e){
      reset();
      if(!mq.matches||e.touches.length!==1||document.documentElement.classList.contains('kd-open'))return;
      var t=e.touches[0];
      if(t.clientX<24||t.clientX>innerWidth-24)return;
      if(e.target.closest('input,select,textarea,.kd-root')||scrollsX(e.target))return;
      x0=t.clientX; y0=t.clientY; t0=Date.now(); on=true;
    },{passive:true});
    document.addEventListener('touchmove',function(e){
      if(!on)return;
      var t=e.touches[0], dx=t.clientX-x0, dy=t.clientY-y0;
      if(Math.abs(dy)>12&&Math.abs(dy)>Math.abs(dx)){ reset(); return; }
      var n=target(dx);
      if(Math.abs(dx)<30||n<0){ hint.className='swipe-hint'; return; }
      var name=pages[n].textContent.trim();
      hint.textContent=dx<0?name+' \\u203a':'\\u2039 '+name;
      hint.className='swipe-hint show '+(dx<0?'r':'l')+(Math.abs(dx)>=GO?' go':'');
    },{passive:true});
    document.addEventListener('touchend',function(e){
      if(!on)return;
      on=false;
      var t=e.changedTouches[0], dx=t.clientX-x0, dy=t.clientY-y0, n=target(dx);
      if(n>=0&&Math.abs(dx)>=GO&&Math.abs(dx)>2*Math.abs(dy)&&Date.now()-t0<800)location.href=pages[n].href;
      else reset();
    },{passive:true});
    document.addEventListener('touchcancel',reset,{passive:true});
    window.addEventListener('pageshow',reset); // back from the next page (bfcache)
  })();

  // Command palette (Cmd+K / Ctrl+K / "/"): jump to any ticker's K-line or section.
  (function(){
    var root=null, inp=null, list=null, items=[], active=0, pageStocks=[], remote=[], seq=0, timer=null;
    var CN_RE=/^\\d{6}$/, US_RE=/^[A-Z][A-Z0-9.\\-]{0,9}$/;
    var PAGES=[
      {kind:'nav',title:'美股 Insider',sub:'SEC Form 4 内部人买入',tag:'页面',href:'/'},
      {kind:'nav',title:'A股 Insider',sub:'董监高二级市场增持',tag:'页面',href:'/cn'},
      {kind:'nav',title:'AI 投委会',sub:'5 位大师评委 + 投资总监并行评审',tag:'页面',href:'/council'},
      {kind:'nav',title:'博主 · 个股观点',sub:'财经 YouTuber 个股表态与 Score',tag:'页面',href:'/yt'},
      {kind:'nav',title:'博主 · 宏观报告',sub:'每日 AI 宏观情绪汇总',tag:'页面',href:'/yt/macro'},
      {kind:'nav',title:'博主 · 热力图',sub:'个股多空热力分布与推荐榜',tag:'页面',href:'/yt/heatmap'},
      {kind:'theme',title:'切换深浅色主题',sub:'Light / Dark',tag:'操作'}
    ];
    function normSym(raw){
      var s=String(raw||'').trim().toUpperCase().replace(/^(NYSE|NASDAQ|AMEX|NYSEARCA|BATS|ARCA):/,'');
      return CN_RE.test(s)||US_RE.test(s)?s:null;
    }
    function collectStocks(){
      var seen={}, out=[];
      [].forEach.call(document.querySelectorAll('.ticker'),function(el){
        var sym=normSym(el.getAttribute('data-copy')||el.textContent);
        if(!sym||seen[sym])return;
        seen[sym]=1;
        var row=el.closest('tr,.lb-row,.pick,.rec,.cc');
        var co=row&&row.querySelector('.co,.lb-co,.pick-co,.stk-name,.rec-name,.cc-co');
        var name=co?(co.textContent||'').trim():'';
        out.push({kind:'stock',sym:sym,title:sym,sub:name,tag:'日K'});
      });
      return out;
    }
    function openChart(sym){
      if(window.RudyChart&&window.RudyChart.open(sym))return;
      location.hash='#k='+encodeURIComponent(sym);
    }
    function run(it){
      close();
      if(!it)return;
      if(it.kind==='stock')openChart(it.sym);
      else if(it.kind==='nav')location.href=it.href;
      else if(it.kind==='theme'){ var tb=document.getElementById('themeBtn'); if(tb)tb.click(); }
    }
    function paint(){
      list.innerHTML='';
      if(!items.length){
        var em=document.createElement('div'); em.className='cmd-empty';
        em.textContent='输入美股代码（如 NVDA）、6 位 A 股代码或中文名（如 茅台、招商银行）直接看日 K';
        list.appendChild(em); return;
      }
      items.forEach(function(it,i){
        var b=document.createElement('button');
        b.type='button'; b.className='cmd-item'+(i===active?' on':'');
        var left=document.createElement('span'); left.className='cmd-l';
        var t=document.createElement('b'); t.textContent=it.title;
        left.appendChild(t);
        if(it.sub){ var s=document.createElement('small'); s.textContent=it.sub; left.appendChild(s); }
        var tag=document.createElement('span'); tag.className='cmd-tag '+(it.kind==='stock'?'k':'');
        tag.textContent=it.tag;
        b.appendChild(left); b.appendChild(tag);
        b.addEventListener('mouseenter',function(){ active=i; syncActive(); });
        b.addEventListener('click',function(){ run(it); });
        list.appendChild(b);
      });
    }
    function syncActive(){
      [].forEach.call(list.children,function(el,i){
        el.classList.toggle('on',i===active);
        if(i===active&&el.scrollIntoView)el.scrollIntoView({block:'nearest'});
      });
    }
    function renderList(){
      var raw=(inp.value||'').trim(), q=raw.toLowerCase(), out=[], seen={};
      var direct=normSym(raw);
      if(direct){
        seen[direct]=1;
        out.push({kind:'stock',sym:direct,title:'查看 '+direct+' 日K线',sub:'直接打开 K 线抽屉与本站信号',tag:'日K'});
      }
      remote.forEach(function(r){
        if(!seen[r.symbol]){
          seen[r.symbol]=1;
          out.push({kind:'stock',sym:r.symbol,title:r.symbol,sub:r.name,tag:r.market==='cn'?'A股·日K':'美股·日K'});
        }
      });
      var matched=pageStocks.filter(function(s){
        return !q||(s.sym+' '+s.sub).toLowerCase().indexOf(q)>=0;
      });
      matched.slice(0,q?6:4).forEach(function(s){
        if(!seen[s.sym]){ seen[s.sym]=1; out.push(s); }
      });
      PAGES.forEach(function(p){
        if(!q||(p.title+' '+p.sub+' '+(p.href||'')).toLowerCase().indexOf(q)>=0)out.push(p);
      });
      items=out; active=0; paint();
    }
    function filter(){
      var raw=(inp.value||'').trim();
      clearTimeout(timer);
      if(!raw){ remote=[]; renderList(); return; }
      renderList();
      var my=++seq;
      timer=setTimeout(function(){
        fetch('/api/search?q='+encodeURIComponent(raw))
          .then(function(r){ return r.ok?r.json():{results:[]}; })
          .then(function(j){
            if(my!==seq||!root||root.hidden)return;
            remote=(j&&j.results)||[];
            renderList();
          })
          .catch(function(){});
      },200);
    }
    function build(){
      root=document.createElement('div'); root.className='cmd-root'; root.hidden=true;
      root.innerHTML='<div class="cmd-backdrop" data-cmd-close></div>'+
        '<div class="cmd-box" role="dialog" aria-modal="true" aria-label="快捷命令面板">'+
        '<div class="cmd-head"><input class="cmd-in" type="text" placeholder="输入美股代码、A 股代码或中文名（如 NVDA / 茅台 / 600519）…" autocomplete="off" spellcheck="false"><kbd>ESC</kbd></div>'+
        '<div class="cmd-list"></div>'+
        '<div class="cmd-foot"><span>↑↓ 选择</span><span>↵ 打开</span><span>支持中文名搜 A 股直达日K</span></div></div>';
      document.body.appendChild(root);
      inp=root.querySelector('.cmd-in'); list=root.querySelector('.cmd-list');
      root.addEventListener('click',function(e){ if(e.target.closest('[data-cmd-close]'))close(); });
      inp.addEventListener('input',filter);
      inp.addEventListener('keydown',function(e){
        if(e.key==='ArrowDown'){ e.preventDefault(); if(items.length){ active=(active+1)%items.length; syncActive(); } }
        else if(e.key==='ArrowUp'){ e.preventDefault(); if(items.length){ active=(active-1+items.length)%items.length; syncActive(); } }
        else if(e.key==='Enter'){ e.preventDefault(); run(items[active]); }
        else if(e.key==='Escape'){ e.preventDefault(); close(); }
      });
    }
    function open(){
      if(!root)build();
      pageStocks=collectStocks();
      root.hidden=false; inp.value=''; filter();
      setTimeout(function(){ inp.focus(); },0);
    }
    function close(){ if(root)root.hidden=true; }
    var btn=document.getElementById('cmdBtn');
    if(btn)btn.addEventListener('click',open);
    document.addEventListener('keydown',function(e){
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){ e.preventDefault(); root&&!root.hidden?close():open(); return; }
      if(e.key==='/'&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&!(root&&!root.hidden)){
        var tag=(e.target&&e.target.tagName)||'';
        if(tag!=='INPUT'&&tag!=='TEXTAREA'&&tag!=='SELECT'&&!(e.target&&e.target.isContentEditable)){
          e.preventDefault(); open();
        }
      }
    });
  })();

  var tbody=document.querySelector('table tbody');
  if(!tbody)return;

  // Pair each main row with its (optional) detail row so they move together.
  Array.prototype.forEach.call(tbody.querySelectorAll('tr.detail'),function(d){
    var prev=d.previousElementSibling; if(prev)prev._detail=d;
  });

  function mainRows(){
    return Array.prototype.filter.call(tbody.children,function(r){
      return !r.classList.contains('detail') && !r.querySelector('.empty');
    });
  }
  function stripe(){ mainRows().forEach(function(r,i){ r.classList.toggle('alt', i%2===1); }); }

  // Click an AI pill to expand/collapse its detail row.
  tbody.addEventListener('click',function(e){
    var pill=e.target.closest('.ai[data-detail]'); if(!pill)return;
    var d=pill.closest('tr')._detail;
    if(d){ d.hidden=!d.hidden; pill.classList.toggle('open',!d.hidden); }
  });

  // Sortable headers.
  var ths=[].slice.call(document.querySelectorAll('thead th[data-type]'));
  function val(tr,idx,type){
    var td=tr.children[idx]; if(!td)return type==='num'?-Infinity:'';
    if(type==='num'){
      var dv=td.getAttribute('data-v');
      var n=dv!==null?parseFloat(dv):parseFloat((td.textContent||'').replace(/[^0-9.\\-]/g,''));
      return isNaN(n)?-Infinity:n;
    }
    return (td.textContent||'').trim().toLowerCase();
  }
  ths.forEach(function(th){
    th.addEventListener('click',function(){
      var idx=[].indexOf.call(th.parentNode.children,th), type=th.dataset.type;
      var asc=th.dataset.dir!=='asc';
      ths.forEach(function(o){ if(o!==th)o.removeAttribute('data-dir'); });
      th.dataset.dir=asc?'asc':'desc';
      mainRows().sort(function(a,b){
        var x=val(a,idx,type),y=val(b,idx,type);
        return (x<y?-1:x>y?1:0)*(asc?1:-1);
      }).forEach(function(r){ tbody.appendChild(r); if(r._detail)tbody.appendChild(r._detail); });
      stripe();
    });
  });
  stripe();
})();
</script>`;

// Theme tokens. Light is the default (it follows the OS), dark via the OS or the
// toggle; both palettes are declared once and applied in all four places.
const LIGHT = `color-scheme:light;
  --plane:#f4f6fb; --surface:#fff; --surface-glass:rgba(255,255,255,.78);
  --side:#fafbfd; --glass:rgba(15,23,42,.032);
  --hover:rgba(15,23,42,.048); --thead:#f1f3f9;
  --ink:#161922; --ink2:#4a505e; --muted:#868d9c;
  --border:#e4e7f0; --zebra:rgba(15,23,42,.022);
  --buy:#15803d; --sell:#dc2626; --accent:#2f5bea; --accent-soft:rgba(47,91,234,.09);
  --own:#b45309; --own-soft:rgba(217,119,6,.12);
  --depth:rgba(21,128,61,.17);
  --card-rim:inset 0 1px 0 rgba(255,255,255,.85);
  --shadow:0 1px 2px rgba(16,24,40,.05),0 4px 14px rgba(16,24,40,.045);`;
const DARK = `color-scheme:dark;
  --plane:#0b0d12; --surface:#13161e; --surface-glass:rgba(15,18,24,.76);
  --side:#0f1218; --glass:rgba(255,255,255,.04);
  --hover:rgba(255,255,255,.055); --thead:#191d27;
  --ink:#eef0f5; --ink2:#b1b7c5; --muted:#7c8496;
  --border:rgba(255,255,255,.085); --zebra:rgba(255,255,255,.024);
  --buy:#34d399; --sell:#f87171; --accent:#6d95ff; --accent-soft:rgba(109,149,255,.15);
  --own:#fbbf24; --own-soft:rgba(251,191,36,.15);
  --depth:rgba(52,211,153,.22);
  --card-rim:inset 0 1px 0 rgba(255,255,255,.065);
  --shadow:0 1px 2px rgba(0,0,0,.35),0 8px 24px rgba(0,0,0,.28);`;

// The full stylesheet, shared by every page so they read as one site. Market-cap
// *tier thresholds* differ per market (see each module's mcapTier), but the tier
// class names — and therefore these styles — are the same.
export const PAGE_CSS = `
:root{--font-mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;${LIGHT}}
@media (prefers-color-scheme:dark){:root{${DARK}}}
/* explicit theme override (toggle button); beats the media query by specificity */
html[data-theme="light"]{${LIGHT}}
html[data-theme="dark"]{${DARK}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;min-height:100vh;line-height:1.45;color:var(--ink);background:var(--plane);
  font-family:"Inter",system-ui,-apple-system,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  -webkit-font-smoothing:antialiased}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
/* ---- app shell: top bar + sidebar ---- */
.topbar{position:sticky;top:0;z-index:30;height:60px;display:flex;align-items:center;gap:1rem;
  padding:0 clamp(.9rem,2vw,1.5rem);background:var(--surface-glass);
  backdrop-filter:blur(16px) saturate(160%);-webkit-backdrop-filter:blur(16px) saturate(160%);
  border-bottom:1px solid var(--border)}
.brand{display:flex;align-items:center;gap:.6rem;font-size:1.18rem;font-weight:800;letter-spacing:-.02em;
  color:var(--ink);text-decoration:none;white-space:nowrap}
.brand-mark{width:32px;height:32px;flex:none;border-radius:10px;display:grid;place-items:center;color:#fff;
  background:linear-gradient(135deg,var(--accent),color-mix(in srgb,var(--accent) 72%,#8b5cf6));
  box-shadow:0 2px 10px color-mix(in srgb,var(--accent) 32%,transparent)}
.top-right{margin-left:auto;display:flex;align-items:center;gap:.6rem}
.cmd-trigger{display:inline-flex;align-items:center;gap:.45rem;height:34px;padding:0 .65rem 0 .7rem;
  border-radius:999px;font-size:.78rem;font-weight:500;color:var(--muted);background:var(--glass);
  border:1px solid var(--border);cursor:pointer;transition:color .15s,border-color .15s,background .15s}
.cmd-trigger:hover{color:var(--ink);border-color:color-mix(in srgb,var(--accent) 45%,var(--border));
  background:var(--accent-soft);filter:none}
.cmd-trigger kbd{padding:.06rem .35rem;border-radius:5px;font-family:var(--font-mono);font-size:.66rem;
  color:var(--muted);background:var(--surface);border:1px solid var(--border)}
@media (max-width:720px){.cmd-trigger span,.cmd-trigger kbd{display:none}.cmd-trigger{width:34px;padding:0;justify-content:center}}
/* ---- Command palette (Cmd+K / "/") ---- */
.cmd-root[hidden]{display:none}
.cmd-backdrop{position:fixed;inset:0;z-index:70;background:rgba(8,10,16,.52);
  backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);animation:kd-fade .12s ease-out}
.cmd-box{position:fixed;z-index:71;top:min(14vh,120px);left:50%;transform:translateX(-50%);
  width:min(540px,calc(100vw - 1.5rem));background:var(--surface);border:1px solid var(--border);
  border-radius:16px;box-shadow:var(--card-rim),0 24px 64px rgba(0,0,0,.34);overflow:hidden;
  animation:cmd-pop .14s ease-out}
@keyframes cmd-pop{from{opacity:0;transform:translate(-50%,-6px) scale(.985)}to{opacity:1;transform:translateX(-50%) scale(1)}}
.cmd-head{display:flex;align-items:center;gap:.6rem;padding:.75rem .95rem;border-bottom:1px solid var(--border)}
.cmd-in{flex:1;min-width:0;padding:.2rem 0;border:none;background:transparent;font-size:.95rem;color:var(--ink)}
.cmd-in:focus{outline:none;box-shadow:none}
.cmd-head kbd{padding:.12rem .4rem;border-radius:6px;font-family:var(--font-mono);font-size:.68rem;
  color:var(--muted);background:var(--glass);border:1px solid var(--border)}
.cmd-list{max-height:min(56vh,360px);overflow-y:auto;padding:.45rem}
.cmd-item{width:100%;display:flex;align-items:center;justify-content:space-between;gap:.7rem;
  padding:.58rem .75rem;border:none;border-radius:10px;background:transparent;color:var(--ink);
  text-align:left;cursor:pointer;font-weight:500;transition:background .1s}
.cmd-item:hover,.cmd-item.on{background:var(--accent-soft);filter:none}
.cmd-l{display:flex;align-items:baseline;gap:.55rem;min-width:0;overflow:hidden}
.cmd-l b{font-family:var(--font-mono);font-size:.88rem;font-weight:700;white-space:nowrap}
.cmd-l small{font-size:.76rem;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cmd-tag{flex:none;padding:.1rem .42rem;border-radius:6px;font-size:.68rem;font-weight:600;
  color:var(--muted);background:var(--glass);border:1px solid var(--border)}
.cmd-tag.k{color:var(--accent);background:var(--accent-soft);border-color:color-mix(in srgb,var(--accent) 28%,transparent)}
.cmd-empty{padding:1.4rem 1rem;text-align:center;font-size:.82rem;color:var(--muted)}
.cmd-foot{display:flex;gap:1rem;padding:.48rem .95rem;border-top:1px solid var(--border);
  font-size:.7rem;color:var(--muted);background:var(--glass)}
/* ---- Workflow status bar (public/workflows.js) ---- */
.wf{margin:0 0 1rem;overflow:hidden}
.wf>summary{display:flex;align-items:center;gap:.55rem .9rem;flex-wrap:wrap;padding:.68rem 1rem;
  cursor:pointer;list-style:none;font-size:.82rem;color:var(--ink2)}
.wf>summary::-webkit-details-marker{display:none}
.wf>summary:hover{background:var(--glass)}
.wf-dot{width:8px;height:8px;flex:none;border-radius:50%;background:var(--muted)}
.wf-dot.ok{background:var(--buy);box-shadow:0 0 0 3px color-mix(in srgb,var(--buy) 20%,transparent)}
.wf-dot.fail{background:var(--sell);box-shadow:0 0 0 3px color-mix(in srgb,var(--sell) 22%,transparent)}
.wf-dot.run{background:var(--accent);animation:pulse-live 1.8s infinite}
.wf-title{font-weight:700;color:var(--ink)}
.wf-pill{display:inline-flex;align-items:center;gap:.3rem;padding:.1rem .48rem;border-radius:999px;
  font-size:.72rem;font-weight:700}
.wf-pill.ok{color:var(--buy);background:color-mix(in srgb,var(--buy) 14%,transparent)}
.wf-pill.fail{color:var(--sell);background:color-mix(in srgb,var(--sell) 14%,transparent)}
.wf-pill.run{color:var(--accent);background:var(--accent-soft)}
.wf-pill.idle{color:var(--muted);background:var(--glass)}
.wf-meta{font-family:var(--font-mono);font-size:.76rem;color:var(--ink2);font-variant-numeric:tabular-nums}
.wf-next{font-family:var(--font-mono);font-size:.76rem;color:var(--accent);font-weight:600;font-variant-numeric:tabular-nums}
.wf-more{margin-left:auto;font-size:.74rem;color:var(--muted);white-space:nowrap}
.wf[open] .wf-more{color:var(--accent)}
.wf-list{border-top:1px solid var(--border);padding:.35rem .85rem .65rem;display:flex;flex-direction:column;gap:.1rem}
.wf-row{display:grid;grid-template-columns:minmax(9rem,1.4fr) auto minmax(9rem,1fr) minmax(9rem,1fr);
  align-items:center;gap:.4rem .8rem;padding:.46rem .35rem;border-bottom:1px solid var(--border);font-size:.78rem}
.wf-row:last-child{border-bottom:none}
.wf-row.head{font-size:.7rem;font-weight:600;color:var(--muted);padding-bottom:.3rem}
.wf-name{display:flex;align-items:center;gap:.45rem;min-width:0}
.wf-name a{font-weight:600;color:var(--ink);text-decoration:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wf-name a:hover{color:var(--accent);text-decoration:underline}
.wf-grp{padding:.05rem .36rem;border-radius:5px;font-size:.66rem;font-weight:600;color:var(--muted);
  background:var(--glass);border:1px solid var(--border);flex:none}
.wf-time{font-family:var(--font-mono);font-size:.74rem;color:var(--ink2);font-variant-numeric:tabular-nums}
.wf-time small{margin-left:.35rem;color:var(--muted)}
.wf-foot{padding:.35rem .35rem 0;font-size:.7rem;color:var(--muted);display:flex;justify-content:space-between;flex-wrap:wrap;gap:.4rem}
.wf-foot a{color:var(--accent);text-decoration:none}
.wf-foot a:hover{text-decoration:underline}
@media (max-width:760px){
  .wf-row.head{display:none}
  .wf-row{grid-template-columns:minmax(0,1fr) auto;gap:.2rem .5rem;padding:.55rem .2rem}
  .wf-time{grid-column:1/-1;font-size:.72rem}
}
.mclock{display:flex;align-items:center;gap:.45rem;padding:.24rem .62rem;border-radius:999px;
  font-family:var(--font-mono);font-size:.76rem;color:var(--muted);white-space:nowrap;
  background:var(--glass);border:1px solid var(--border);font-variant-numeric:tabular-nums}
.mclock i{width:7px;height:7px;border-radius:50%;background:var(--muted);opacity:.6}
.mclock.open{color:var(--ink2);border-color:color-mix(in srgb,var(--buy) 30%,var(--border))}
.mclock.open i{background:var(--buy);opacity:1;box-shadow:0 0 0 0 color-mix(in srgb,var(--buy) 50%,transparent);
  animation:pulse-live 2.2s cubic-bezier(.4,0,.2,1) infinite}
@keyframes pulse-live{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--buy) 52%,transparent)}
  70%{box-shadow:0 0 0 6px transparent}100%{box-shadow:0 0 0 0 transparent}}
.theme-btn{width:36px;height:36px;flex:none;display:grid;place-items:center;padding:0;border-radius:50%;
  background:var(--glass);color:var(--ink2);border:1px solid var(--border);cursor:pointer;
  transition:color .15s,border-color .15s,background .15s}
.theme-btn:hover{color:var(--accent);border-color:var(--accent);background:var(--accent-soft);filter:none}
.layout{display:grid;grid-template-columns:212px minmax(0,1fr);min-height:calc(100vh - 60px)}
.side{position:sticky;top:60px;align-self:start;height:calc(100vh - 60px);overflow-y:auto;
  padding:1rem .75rem;background:var(--side);border-right:1px solid var(--border)}
.nav-item{display:flex;align-items:center;gap:.7rem;padding:.62rem .85rem;margin-bottom:.2rem;border-radius:10px;
  font-size:.92rem;font-weight:500;color:var(--ink2);text-decoration:none;white-space:nowrap}
.nav-item svg{flex:none}
.nav-item:hover{background:var(--hover);color:var(--ink)}
.nav-item.on{background:var(--accent-soft);color:var(--accent);font-weight:700}
.nav-sub{display:flex;flex-direction:column;gap:.1rem;margin:.1rem 0 .5rem 1.45rem;padding-left:.6rem;
  border-left:1px solid var(--border)}
.nav-sub a{padding:.42rem .7rem;border-radius:8px;font-size:.85rem;color:var(--muted);text-decoration:none}
.nav-sub a:hover{color:var(--ink);background:var(--hover)}
.nav-sub a.on{color:var(--accent);font-weight:600;background:var(--accent-soft)}
.subnav{display:none}
.main{min-width:0;padding:1.25rem clamp(.9rem,2.4vw,1.75rem) 3rem}
.main>*{max-width:1320px}
.page-head{display:flex;align-items:center;gap:.7rem;flex-wrap:wrap;margin:.1rem 0 1.1rem}
.page-head h1{margin:0;font-size:1.45rem;font-weight:800;letter-spacing:-.01em}
.page-head .tag{color:var(--muted);font-size:.82rem}
@media (max-width:860px){
  .layout{grid-template-columns:1fr}
  .side{top:60px;z-index:25;height:auto;display:flex;gap:.3rem;overflow-x:auto;padding:.45rem .7rem;
    border-right:none;border-bottom:1px solid var(--border);background:var(--surface)}
  .nav-item{margin:0;padding:.45rem .8rem;font-size:.86rem}
  .nav-sub{display:none}
  .subnav{display:flex;gap:.3rem;width:fit-content;max-width:100%;overflow-x:auto;margin-bottom:1rem;
    padding:.25rem;background:var(--surface);border:1px solid var(--border);border-radius:12px}
  .subnav a{padding:.38rem .8rem;border-radius:9px;font-size:.84rem;color:var(--ink2);text-decoration:none;white-space:nowrap}
  .subnav a.on{background:var(--accent);color:#fff;font-weight:600}
}
@media (max-width:520px){
  .topbar{gap:.5rem}
  .brand{font-size:1.05rem}
  .mclock{font-size:.72rem}
  .side{scrollbar-width:none;justify-content:space-between}
  .nav-item svg{display:none}
}
/* ---- components ---- */
.card{background:var(--surface);border:1px solid var(--border);border-radius:14px;
  box-shadow:var(--card-rim),var(--shadow)}
.tablecard{border-radius:14px;box-shadow:var(--card-rim),var(--shadow)}
.tag{color:var(--muted);font-size:.82rem}
/* filters: a plain row above the table, not another card */
form.filters{display:flex;flex-wrap:wrap;gap:.7rem;align-items:end;margin:1.4rem 0 .9rem}
.filters label{display:flex;flex-direction:column;font-size:.72rem;font-weight:600;color:var(--muted);gap:.35rem}
input,select{padding:.5rem .7rem;font-size:.9rem;color:var(--ink);background:var(--surface);
  border:1px solid var(--border);border-radius:10px;font-family:inherit}
input:focus,select:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
button{padding:.55rem 1.1rem;font-size:.9rem;font-weight:600;cursor:pointer;color:#fff;
  background:var(--accent);border:none;border-radius:10px;font-family:inherit}
button:hover{filter:brightness(1.08)}
.reset{align-self:center;font-size:.8rem;color:var(--muted);text-decoration:none}
.reset:hover{color:var(--ink)}
/* table */
.tablecard{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:.84rem}
th,td{padding:.6rem .7rem;text-align:left;white-space:nowrap;border-bottom:1px solid var(--border)}
thead th{position:sticky;top:0;background:var(--thead);z-index:1;color:var(--ink2);
  font-size:.8rem;font-weight:700}
thead th[data-type]{cursor:pointer;user-select:none}
thead th[data-type]:hover{color:var(--ink)}
thead th[data-type]::after{content:"⇅";margin-left:.3rem;opacity:.45;font-size:.72rem}
thead th[data-dir=asc]::after{content:"▲";opacity:.9}
thead th[data-dir=desc]::after{content:"▼";opacity:.9}
tbody tr:last-child td{border-bottom:none}
tbody tr{transition:background .12s}
tbody tr:hover{background:var(--hover)}
/* zebra striping (JS-tagged so it survives sorting & detail rows) */
tbody tr.alt td:not(.val){background-image:linear-gradient(var(--zebra),var(--zebra))}
td.n{text-align:right;font-family:var(--font-mono);font-size:.82rem;font-variant-numeric:tabular-nums}
td.dim{color:var(--muted)}
td.co{max-width:200px;overflow:hidden;text-overflow:ellipsis}
/* With the sidebar, a 1280px laptop has ~1000px for the 9-column insider tables:
   share count is the column that can go. */
@media (max-width:1360px){th.qty,td.qty{display:none}}
/* Orderbook-style depth bar: right-aligned subtle fill proportional to --bar. */
td.val{font-weight:600;
  background-image:linear-gradient(90deg,transparent calc(100% - var(--bar,0%)),
    color-mix(in srgb,var(--buy) 4%,transparent) calc(100% - var(--bar,0%)),var(--depth) 100%)}
tbody tr.alt td.val{
  background-image:linear-gradient(90deg,transparent calc(100% - var(--bar,0%)),
    color-mix(in srgb,var(--buy) 4%,transparent) calc(100% - var(--bar,0%)),var(--depth) 100%),
    linear-gradient(var(--zebra),var(--zebra))}
td.tk{line-height:1.2}
/* Tickers are click-to-copy. width:fit-content so the hover underline hugs the
   text instead of spanning the whole cell. */
.ticker{display:block;width:fit-content;font-family:var(--font-mono);font-weight:700;letter-spacing:.01em;
  color:var(--accent);cursor:pointer}
.ticker:hover{text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:2px}
/* The "copied" ✓: zero width + visible overflow, so it draws beside the ticker
   without widening the column — a 1-char reflow mid-click reads as a jump. */
.copied{display:inline-block;width:0;overflow:visible;position:relative;left:.28rem;
  white-space:nowrap;color:var(--buy);font-weight:700;animation:copied-in .12s ease-out}
@keyframes copied-in{from{opacity:0;transform:translateY(-2px)}to{opacity:1;transform:none}}
.mcap{display:block;font-family:var(--font-mono);font-size:.67rem;color:var(--muted);font-variant-numeric:tabular-nums}
.code{color:var(--muted);font-size:.72rem}
tbody tr.buy td:first-child{box-shadow:inset 3px 0 0 var(--buy)}
.empty{text-align:center;padding:2.5rem;color:var(--muted)}
.count{font-size:.78rem;color:var(--muted);margin:.2rem 0 .6rem}
h2{margin:0;font-size:1rem;font-weight:700}
.report{padding:1.1rem 1.3rem .95rem;margin-bottom:1rem;
  background:radial-gradient(680px 200px at 12% -25%,color-mix(in srgb,var(--accent) 17%,transparent),transparent 72%),var(--surface)}
.report-head{display:flex;align-items:baseline;gap:.6rem;margin-bottom:.45rem}
.report-head .dim{font-size:.8rem;color:var(--muted);font-variant-numeric:tabular-nums}
.report-body{max-width:56em;margin:0 0 .7rem;font-size:.9rem;line-height:1.65;color:var(--ink2)}
.report-foot{font-size:.7rem;color:var(--muted);margin-top:.7rem}
.picks{border-top:1px solid var(--border)}
.pick{border-bottom:1px solid var(--border)}
.pick>summary{display:grid;grid-template-columns:4.6rem minmax(0,11rem) auto minmax(0,1fr) 1rem;align-items:center;
  gap:.75rem;padding:.55rem .1rem;cursor:pointer;list-style:none}
.pick>summary::-webkit-details-marker{display:none}
.pick>summary::after{content:"";width:.42rem;height:.42rem;justify-self:end;border-right:1.5px solid var(--muted);
  border-bottom:1.5px solid var(--muted);transform:rotate(-45deg);transition:transform .15s}
.pick[open]>summary::after{transform:rotate(45deg)}
.pick>summary:hover{background:var(--glass)}
.pick-co{font-size:.82rem;color:var(--ink2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pick-co small{margin-left:.35rem;color:var(--muted);font-variant-numeric:tabular-nums}
.pick-gist{font-size:.85rem;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pick-comment{max-width:60em;padding:.1rem .1rem .8rem 5.35rem;font-size:.84rem;line-height:1.65;color:var(--ink2);
  white-space:pre-wrap}
@media (max-width:760px){
  .pick>summary{grid-template-columns:auto minmax(0,1fr) auto 1rem;gap:.2rem .6rem}
  .pick-gist{grid-column:1/-1;grid-row:2;white-space:normal;color:var(--ink2);font-size:.82rem}
  .pick-comment{padding-left:0}
}
.ai{display:inline-flex;align-items:center;gap:.35rem;padding:.14rem .48rem;border-radius:7px;
  font-weight:700;font-size:.72rem;cursor:help;vertical-align:middle;
  border:1px solid color-mix(in srgb,currentColor 16%,transparent);transition:filter .12s}
.ai .ai-n{min-width:1.3rem;text-align:center;font-family:var(--font-mono);font-variant-numeric:tabular-nums}
.ai .ai-bar{width:2.1rem;height:.32rem;border-radius:3px;background:color-mix(in srgb,currentColor 22%,transparent);overflow:hidden}
.ai .ai-bar>span{display:block;height:100%;background:currentColor;border-radius:3px}
.ai.hi{color:var(--buy);background:color-mix(in srgb,var(--buy) 15%,transparent)}
.ai.mid{color:var(--accent);background:color-mix(in srgb,var(--accent) 14%,transparent)}
.ai.lo{color:var(--muted);background:var(--glass);border-color:var(--border)}
/* clickable AI pill that expands a detail row (mobile-friendly, no hover needed) */
.ai[data-detail]{cursor:pointer}
.ai[data-detail]::after{content:"›";opacity:.55;transition:transform .15s;display:inline-block}
.ai[data-detail].open::after{transform:rotate(90deg)}
tr.detail>td{white-space:normal;background:var(--surface);color:var(--ink2);
  font-size:.8rem;line-height:1.5;padding:.55rem .95rem}
tr.detail .r{color:var(--ink);font-weight:700;font-size:.74rem;margin-right:.5rem}
/* AI leaderboard (pure-CSS tabs) */
.lb{padding:1.05rem 1.25rem;margin-bottom:1rem;overflow-x:auto}
.lb>input{position:absolute;opacity:0;pointer-events:none}
.lb-head{display:flex;align-items:center;justify-content:space-between;gap:1rem;margin-bottom:.7rem;flex-wrap:wrap}
.lb-tabs{display:flex;gap:.3rem}
.lb-tab{font-size:.8rem;font-weight:600;color:var(--muted);min-width:2.2rem;text-align:center;
  padding:.26rem .65rem;border:1px solid var(--border);border-radius:8px;cursor:pointer;
  transition:background .15s,color .15s,border-color .15s}
.lb>input:focus-visible~.lb-head .lb-tabs{outline:2px solid var(--accent);outline-offset:3px;border-radius:8px}
.lb-tab:hover{color:var(--ink)}
#lb-d:checked~.lb-head .lb-tab-d,#lb-w:checked~.lb-head .lb-tab-w,
#lb-q:checked~.lb-head .lb-tab-q,#lb-y:checked~.lb-head .lb-tab-y{
  color:#fff;background:var(--accent);border-color:transparent;
  box-shadow:0 2px 8px color-mix(in srgb,var(--accent) 32%,transparent)}
.lb-panel{display:none;flex-direction:column;gap:.2rem;min-width:35rem}
#lb-d:checked~.lb-panel-d,#lb-w:checked~.lb-panel-w,
#lb-q:checked~.lb-panel-q,#lb-y:checked~.lb-panel-y{display:flex}
.lb-row{display:grid;
  grid-template-columns:1.65rem minmax(6rem,1fr) auto 5.6rem 4.6rem 4.8rem 5rem;
  align-items:center;gap:.6rem;padding:.42rem .55rem;border-radius:8px;transition:background .12s}
.lb-row:hover{background:var(--glass)}
.lb-colhead{color:var(--muted);font-size:.72rem;
  padding-bottom:.2rem;border-bottom:1px solid var(--border);border-radius:0}
.lb-colhead:hover{background:none}
.lb-rank{color:var(--muted);font-family:var(--font-mono);font-variant-numeric:tabular-nums;
  font-size:.76rem;text-align:center;width:1.45rem;height:1.45rem;line-height:1.45rem;border-radius:6px;justify-self:center}
.lb-rank.r1{color:var(--own);background:var(--own-soft);font-weight:800}
.lb-rank.r2{color:var(--ink2);background:color-mix(in srgb,var(--muted) 18%,transparent);font-weight:700}
.lb-rank.r3{color:#c2672d;background:rgba(194,103,45,.15);font-weight:700}
.lb-tk{display:flex;flex-direction:column;line-height:1.15;overflow:hidden}
.lb-co{color:var(--ink2);font-size:.72rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lb-entry{display:flex;flex-direction:column;line-height:1.15;text-align:right}
.lb-px{font-family:var(--font-mono);font-size:.79rem;font-variant-numeric:tabular-nums;text-align:right}
.lb-date{font-family:var(--font-mono);font-size:.63rem;color:var(--muted)}
.lb-gain{font-family:var(--font-mono);font-size:.76rem;font-weight:700;font-variant-numeric:tabular-nums;
  text-align:right;justify-self:end}
.lb-gain.up,.lb-gain.down{padding:.12rem .45rem;border-radius:6px;line-height:1.3}
.lb-gain.up{color:var(--buy);background:color-mix(in srgb,var(--buy) 14%,transparent)}
.lb-gain.down{color:var(--sell);background:color-mix(in srgb,var(--sell) 14%,transparent)}
.lb-gain.dim{color:var(--muted);font-weight:400}
.lb-val{font-family:var(--font-mono);font-size:.79rem;font-weight:600;font-variant-numeric:tabular-nums;text-align:right}
/* Market-cap tiers: a left stripe and coloured cap text. Rows stay neutral so the
   green/red of money and the AI pills are the only fills in the table. */
:root{--mc-mega:#c8911c;--mc-large:var(--accent);--mc-mid:#1f9e8f;--mc-small:#9aa0aa;--mc-micro:var(--border)}
tbody tr.mc-micro,tbody tr.mc-unknown{color:var(--muted)}
tbody tr.mc-mega  td:first-child{box-shadow:inset 3px 0 0 var(--mc-mega)}
tbody tr.mc-large td:first-child{box-shadow:inset 3px 0 0 var(--mc-large)}
tbody tr.mc-mid   td:first-child{box-shadow:inset 3px 0 0 var(--mc-mid)}
tbody tr.mc-small td:first-child{box-shadow:inset 3px 0 0 var(--mc-small)}
tbody tr.mc-micro td:first-child,tbody tr.mc-unknown td:first-child{box-shadow:inset 3px 0 0 var(--mc-micro)}
tbody tr.mc-mega  .mcap{color:var(--mc-mega);font-weight:700}
tbody tr.mc-large .mcap{color:var(--mc-large);font-weight:600}
tbody tr.mc-mid   .mcap{color:var(--mc-mid)}
.legend{display:flex;gap:.4rem .9rem;flex-wrap:wrap;font-size:.72rem;color:var(--muted);margin:0 0 .6rem}
.legend .k{display:inline-flex;align-items:center;gap:.3rem}
.legend .sw{width:3px;height:.85rem;border-radius:2px;display:inline-block}
.disclaimer{max-width:60em;margin-top:2rem;padding-top:1rem;border-top:1px solid var(--border);font-size:.72rem;
  line-height:1.65;color:var(--muted)}
.disclaimer b{color:var(--ink2);display:block;font-size:.76rem;margin-bottom:.4rem}
.disclaimer p{margin:0 0 .5rem}
.disclaimer p:last-child{margin:0}
/* Phones: each insider row becomes a compact entry (code and amount first),
   since a 9-column table only shows date, code and name at 375px. */
@media (max-width:640px){
  .tablecard:has(table.ins){overflow:visible}
  table.ins thead{display:none}
  table.ins,table.ins tbody{display:block}
  table.ins tbody tr:not(.detail){display:grid;grid-template-columns:auto auto auto minmax(0,1fr);
    grid-template-areas:"tk tk tk val" "co co co aic" "dt ic bc px";gap:.2rem .7rem;align-items:center;
    padding:.7rem .9rem .7rem 1rem;border-bottom:1px solid var(--border)}
  table.ins td{display:block;padding:0;border:none;white-space:nowrap}
  table.ins td.qty{display:none}
  table.ins tbody tr td:first-child{box-shadow:none}
  table.ins tbody tr.alt td{background-image:none}
  table.ins td.tk{grid-area:tk;display:flex;align-items:baseline;gap:.5rem}
  table.ins td.tk .mcap{display:inline}
  table.ins td.val{grid-area:val;font-size:.95rem;background-image:none}
  /* width:0 + min-width:100%: a long name fills its area without widening the
     auto columns the bottom line (date, people, buys, price) sits in. */
  table.ins td.co{grid-area:co;width:0;min-width:100%;max-width:none;color:var(--ink2)}
  table.ins td.aic{grid-area:aic;justify-self:end}
  table.ins td.dt,table.ins td.ic,table.ins td.bc,table.ins td.px{font-size:.74rem;color:var(--muted);text-align:left}
  table.ins td.dt{grid-area:dt}
  table.ins td.ic{grid-area:ic}
  table.ins td.ic::after{content:" 人"}
  table.ins td.bc{grid-area:bc}
  table.ins td.bc::after{content:" 笔"}
  table.ins td.px{grid-area:px}
  table.ins td.px::before{content:"均价 "}
  table.ins tbody tr.buy{box-shadow:inset 3px 0 0 var(--buy)}
  table.ins tbody tr.mc-mega{box-shadow:inset 3px 0 0 var(--mc-mega)}
  table.ins tbody tr.mc-large{box-shadow:inset 3px 0 0 var(--mc-large)}
  table.ins tbody tr.mc-mid{box-shadow:inset 3px 0 0 var(--mc-mid)}
  table.ins tbody tr.mc-small{box-shadow:inset 3px 0 0 var(--mc-small)}
  table.ins tbody tr.mc-micro,table.ins tbody tr.mc-unknown{box-shadow:inset 3px 0 0 var(--mc-micro)}
  table.ins tr.detail:not([hidden]){display:block;border-bottom:1px solid var(--border)}
  table.ins tr.detail>td{display:block;padding:.2rem 1rem .8rem;white-space:pre-wrap}
  table.ins tbody tr:last-child{border-bottom:none}
}
/* Phones: the pill naming the page a sideways swipe will open (PAGE_SCRIPT). */
.swipe-hint{position:fixed;top:50%;z-index:40;padding:.45rem .85rem;border-radius:999px;font-size:.84rem;font-weight:600;
  color:var(--ink2);background:var(--surface);border:1px solid var(--border);box-shadow:0 4px 16px rgba(0,0,0,.12);
  opacity:0;pointer-events:none;transform:translateY(-50%);transition:opacity .12s,color .12s,background .12s}
.swipe-hint.r{right:.75rem}
.swipe-hint.l{left:.75rem}
.swipe-hint.show{opacity:1}
.swipe-hint.go{color:#fff;background:var(--accent);border-color:transparent}
/* ---- K-line panel (public/chart.js): a right-hand drawer, a bottom sheet on phones ---- */
html.kd-open{overflow:hidden}
.kd-root[hidden]{display:none}
.kd-backdrop{position:fixed;inset:0;z-index:60;background:rgba(8,10,16,.48);
  backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);animation:kd-fade .15s ease-out}
.kd{position:fixed;z-index:61;top:0;right:0;bottom:0;width:min(780px,100vw);display:flex;flex-direction:column;gap:.65rem;
  padding:1rem 1.25rem 1.2rem;overflow-y:auto;background:var(--surface);border-left:1px solid var(--border);
  box-shadow:var(--card-rim),-18px 0 44px rgba(0,0,0,.22);animation:kd-in .18s ease-out;outline:none}
@keyframes kd-in{from{transform:translateX(28px)}to{transform:none}}
@keyframes kd-up{from{transform:translateY(36px)}to{transform:none}}
@keyframes kd-fade{from{opacity:0}to{opacity:1}}
.kd-head{display:flex;align-items:center;gap:.8rem;flex-wrap:wrap}
.kd-title{display:flex;align-items:baseline;gap:.55rem;flex-wrap:wrap;min-width:0}
.kd-sym{font-family:var(--font-mono);font-size:1.35rem;font-weight:800;letter-spacing:-.01em}
.kd-name{font-size:.9rem;color:var(--ink2)}
.kd-mkt{padding:.08rem .45rem;border-radius:6px;font-size:.7rem;font-weight:700;color:var(--accent);background:var(--accent-soft)}
.kd-actions{margin-left:auto;display:flex;align-items:center;gap:.4rem}
.kd-btn{padding:.38rem .7rem;font-size:.8rem;font-weight:600;color:var(--ink2);background:var(--plane);
  border:1px solid var(--border);border-radius:8px;text-decoration:none;cursor:pointer}
.kd-btn:hover{color:var(--accent);border-color:var(--accent);filter:none}
.kd-x{width:34px;height:34px;padding:0;font-size:1.35rem;line-height:1;color:var(--ink2);background:transparent;border-radius:8px}
.kd-x:hover{background:var(--hover);filter:none}
.kd-quote{display:flex;align-items:baseline;gap:.7rem;flex-wrap:wrap;font-variant-numeric:tabular-nums}
/* ---- The owner's confidence, 1–5 stars (public/ratings.js) ---- */
/* inline-block: an ancestor's hover underline doesn't reach into it */
.own-r{display:inline-block;margin-left:.3rem;padding:0 .32rem;border-radius:999px;font-size:.68rem;
  font-weight:700;line-height:1.35;letter-spacing:0;color:var(--own);background:var(--own-soft);
  vertical-align:.08em;font-variant-numeric:tabular-nums}
.kd-own{display:flex;align-items:center;gap:.55rem;flex-wrap:wrap;font-size:.85rem}
.kd-own[hidden]{display:none}
.own-k{color:var(--muted)}
.own-stars{color:var(--own);letter-spacing:.08em}
.own-l{font-weight:600;color:var(--ink2)}
.own-d,.own-msg{font-size:.75rem;color:var(--muted)}
.own-pick{display:inline-flex}
.own-pick button{padding:0 .1rem;font-size:1.35rem;line-height:1;color:var(--muted);background:none;border:0;
  border-radius:4px;cursor:pointer}
.own-pick button.on{color:var(--own)}
.own-pick button:hover{color:var(--own);filter:none}
.own-clear{padding:.15rem .5rem;font-size:.75rem;color:var(--ink2);background:transparent;
  border:1px solid var(--border);border-radius:6px;cursor:pointer}
.own-clear:hover{color:var(--accent);border-color:var(--accent);filter:none}
.own-mode{position:fixed;left:12px;bottom:12px;z-index:59;display:flex;align-items:center;gap:.6rem;
  padding:.4rem .5rem .4rem .8rem;font-size:.78rem;color:var(--ink2);background:var(--surface);
  border:1px solid var(--own);border-radius:999px;box-shadow:var(--shadow)}
.own-mode button{padding:.15rem .55rem;font-size:.75rem;color:var(--own);background:var(--own-soft);
  border:0;border-radius:999px;cursor:pointer}
.kd-last{font-family:var(--font-mono);font-size:1.6rem;font-weight:800;letter-spacing:-.02em}
.kd-chg{font-family:var(--font-mono);font-weight:700}
.kd-ins-diff{display:inline-flex;align-items:center;gap:.25rem;padding:.14rem .5rem;border-radius:999px;
  font-family:var(--font-mono);font-size:.73rem;font-weight:700;cursor:help}
.kd-ins-diff.below{color:var(--buy);background:color-mix(in srgb,var(--buy) 14%,transparent);
  border:1px solid color-mix(in srgb,var(--buy) 28%,transparent)}
.kd-ins-diff.above{color:var(--ink2);background:var(--glass);border:1px solid var(--border)}
.kd-date{font-size:.78rem;color:var(--muted)}
.kd-tools{display:flex;align-items:center;justify-content:space-between;gap:.8rem;flex-wrap:wrap}
.kd-seg{display:inline-flex;gap:.2rem;padding:.2rem;background:var(--plane);border:1px solid var(--border);border-radius:10px}
.kd-seg button{padding:.3rem .75rem;font-size:.8rem;font-weight:600;color:var(--ink2);background:transparent;border-radius:8px;
  transition:background .15s,color .15s}
.kd-seg button.on{color:#fff;background:var(--accent);box-shadow:0 2px 8px color-mix(in srgb,var(--accent) 30%,transparent)}
.kd-chart{position:relative;flex:none;height:430px;border-radius:10px;overflow:hidden}
.kd-canvas{width:100%;height:100%}
.kd-hud{position:absolute;top:8px;left:10px;right:64px;z-index:4;pointer-events:none;
  display:inline-flex;flex-wrap:wrap;gap:.15rem .5rem;width:fit-content;max-width:calc(100% - 76px);
  padding:.26rem .55rem;border-radius:8px;background:var(--surface-glass);
  backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);border:1px solid var(--border);
  font-family:var(--font-mono);font-size:.71rem;color:var(--ink2);font-variant-numeric:tabular-nums}
.kd-hud:empty{display:none}
.kd-msg{display:grid;place-items:center;height:100%;padding:1rem;font-size:.9rem;color:var(--muted);text-align:center}
.kd-keys{display:flex;flex-wrap:wrap;gap:.35rem .9rem;font-size:.72rem;color:var(--muted)}
.kd-keys i{display:inline-block;width:.9rem;height:2px;margin-right:.3rem;vertical-align:middle}
.kd-sec h4{margin:.5rem 0 .35rem;font-size:.9rem}
.kd-sec h4 span{margin-left:.4rem;font-size:.75rem;font-weight:500;color:var(--muted)}
.kd-row{display:flex;flex-wrap:wrap;align-items:baseline;gap:.2rem .6rem;padding:.48rem 0;border-top:1px solid var(--border);
  font-size:.82rem;line-height:1.55}
.kd-d{min-width:3.2em;color:var(--muted);font-variant-numeric:tabular-nums}
.kd-num{color:var(--ink2);font-variant-numeric:tabular-nums}
.kd-row b{margin-left:auto;font-variant-numeric:tabular-nums}
.kd-row a{font-weight:600;color:var(--ink);text-decoration:none}
.kd-row a:hover{color:var(--accent)}
.kd-st{padding:.04rem .4rem;border-radius:6px;font-size:.7rem;font-weight:700}
.kd-st.bull{color:var(--buy);background:color-mix(in srgb,var(--buy) 14%,transparent)}
.kd-st.bear{color:var(--sell);background:color-mix(in srgb,var(--sell) 14%,transparent)}
.kd-st.flat{color:var(--muted);background:var(--glass)}
.kd-st.split{color:var(--own);background:var(--own-soft)}
.kd-pn{font-weight:700;color:var(--accent)}
.kd-why{flex-basis:100%;color:var(--ink2)}
/* Parallel AI Hedge Fund Council badges (tables) & drawer section */
.hf-tag{display:inline-flex;align-items:center;margin-left:.32rem;padding:.08rem .38rem;border-radius:6px;
  font-family:var(--font-mono);font-size:.66rem;font-weight:700;text-decoration:none;vertical-align:middle;
  border:1px solid var(--border);transition:filter .12s}
.hf-tag:hover{filter:brightness(1.08)}
.hf-tag.bull{color:var(--buy);background:color-mix(in srgb,var(--buy) 12%,transparent);
  border-color:color-mix(in srgb,var(--buy) 30%,transparent)}
.hf-tag.bear{color:var(--sell);background:color-mix(in srgb,var(--sell) 12%,transparent);
  border-color:color-mix(in srgb,var(--sell) 30%,transparent)}
.hf-tag.split{color:var(--own);background:var(--own-soft);border-color:color-mix(in srgb,var(--own) 32%,transparent)}
.hf-tag.flat{color:var(--muted);background:var(--glass)}
.kd-hf-box{padding:.55rem .72rem;margin-bottom:.4rem;border-radius:10px;background:var(--glass);
  border:1px solid var(--border);font-size:.82rem;line-height:1.55;color:var(--ink)}
.kd-hf-head{display:flex;align-items:center;gap:.45rem;flex-wrap:wrap;margin-bottom:.25rem}
.kd-hf-head a{margin-left:auto;font-size:.72rem;color:var(--accent);text-decoration:none;font-weight:600}
.kd-hf-head a:hover{text-decoration:underline}
.kd-hf-ask{display:flex;flex-wrap:wrap;align-items:center;gap:.55rem .8rem;padding:.65rem .8rem;
  border-radius:10px;background:var(--glass);border:1px dashed var(--border);font-size:.8rem;color:var(--ink2)}
.kd-hf-btn{margin-left:auto;padding:.36rem .85rem;font-size:.78rem;border-radius:8px}
.kd-hf-btn:disabled{opacity:.6;cursor:wait}
.kd-hf-msg{flex-basis:100%;font-size:.75rem;color:var(--muted)}
.kd-hf-msg.err{color:var(--sell)}
.kd-foot{margin-top:auto;padding-top:.4rem;font-size:.7rem;color:var(--muted)}
@media (max-width:700px){
  .kd{top:auto;left:0;width:100vw;height:90vh;padding:.9rem .9rem 1.1rem;border-left:none;border-top:1px solid var(--border);
    border-radius:16px 16px 0 0;animation-name:kd-up}
  .kd-chart{height:320px}
  .kd-sym{font-size:1.15rem}
  .kd-actions{margin-left:0;width:100%}
  .kd-x{margin-left:auto}
}
`;

// Stroke icons (Feather-style), drawn in currentColor.
const ICONS = {
  us: '<path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/>',
  cn: '<path d="M3 3v18h18"/><path d="M8 16v-5"/><path d="M13 16V7"/><path d="M18 16v-3"/>',
  yt:
    '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>' +
    '<path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  council:
    '<path d="M12 3v18"/><path d="M5 7h14"/><path d="m5 7-2 7a3 3 0 0 0 6 0l-2-7"/>' +
    '<path d="m19 7-2 7a3 3 0 0 0 6 0l-2-7"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
};

function icon(name, size = 18, width = 1.8) {
  return (
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    `${ICONS[name]}</svg>`
  );
}

// The site's three sections. 博主汇总 has sub-pages, listed under it in the sidebar
// (and as a segmented control on narrow screens, where the sidebar is a tab strip).
const YT_PAGES = [
  { key: "yt", href: "/yt", label: "个股观点" },
  { key: "yt-macro", href: "/yt/macro", label: "宏观报告" },
  { key: "yt-heat", href: "/yt/heatmap", label: "热力图" },
];
const NAV = [
  { key: "us", href: "/", label: "美股 Insider", icon: "us" },
  { key: "cn", href: "/cn", label: "A股 Insider", icon: "cn" },
  { key: "council", href: "/council", label: "AI 投委会", icon: "council" },
  { key: "yt", href: "/yt", label: "博主汇总", icon: "yt", sub: YT_PAGES },
];

const FAVICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
      '<rect width="32" height="32" rx="8" fill="#3b6cf6"/>' +
      '<path d="M7 21l6-6 4 4 8-8" fill="none" stroke="#fff" stroke-width="3" ' +
      'stroke-linecap="round" stroke-linejoin="round"/></svg>'
  );

// A full page: top bar (brand, market clock, theme toggle), sidebar, and `body` in
// the main column. `active` is a NAV key or a YT_PAGES key; `market` picks the
// clock's exchange ("us" or "cn").
export function renderShell({ active, title, body, css = "", lang = "zh-CN", market = "us" }) {
  const group = active.split("-")[0];
  const subLinks = (cls) =>
    YT_PAGES.map(
      (p) =>
        `<a href="${p.href}"${p.key === active ? ` class="${cls}" aria-current="page"` : ""}>${p.label}</a>`
    ).join("");
  const nav = NAV.map((n) => {
    const on = n.key === group;
    const current = on && !n.sub ? ' aria-current="page"' : "";
    const sub = n.sub ? `<div class="nav-sub">${subLinks("on")}</div>` : "";
    return (
      `<a class="nav-item${on ? " on" : ""}" href="${n.href}"${current}>` +
      `${icon(n.icon)}<span>${n.label}</span></a>${sub}`
    );
  }).join("");
  const subnav = group === "yt" ? `<nav class="subnav" aria-label="博主汇总">${subLinks("on")}</nav>` : "";
  return `<!DOCTYPE html>
<html lang="${lang}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · RudyStock</title>
<link rel="icon" href="${FAVICON}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@500;600;700&display=swap">
${THEME_BOOT}
<style>${PAGE_CSS}${css}</style></head><body>
<header class="topbar">
  <a class="brand" href="/"><span class="brand-mark">${icon("us", 18, 2.4)}</span>RudyStock</a>
  <div class="top-right">
    <button class="cmd-trigger" id="cmdBtn" type="button" aria-label="快捷搜索 (Ctrl+K / ⌘K)" title="搜股票中文名/代码或切换页面 (⌘K / /)">${icon("search", 14, 2.1)}<span>搜股票 / 代码…</span><kbd>⌘K</kbd></button>
    <span class="mclock" id="mclock" data-market="${market === "cn" ? "cn" : "us"}"><i></i><span>${
      market === "cn" ? "北京" : "美东"
    }</span></span>
    <button class="theme-btn" id="themeBtn" type="button" aria-label="切换深浅色" title="切换深浅色">${icon("moon")}</button>
  </div>
</header>
<div class="layout">
  <nav class="side" aria-label="板块">${nav}</nav>
  <main class="main">${subnav}${body}</main>
</div>
${PAGE_SCRIPT}
<script src="/chart.js?v=8" defer></script>
<script src="/ratings.js?v=1" defer></script>
<script src="/workflows.js?v=2" defer></script>
</body></html>`;
}

export function esc(s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

export function num(v, digits = 0) {
  if (v === null || v === undefined) return "";
  return Number(v).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

// Market-cap tier → CSS class, so larger companies stand out visually.
// `tiers` is a descending [threshold, class] list supplied by the market module.
export function mcapTier(v, tiers) {
  if (v === null || v === undefined) return "mc-unknown";
  const n = Number(v);
  for (const [floor, cls] of tiers) if (n >= floor) return cls;
  return "mc-micro";
}

// AI score pill: color by conviction + a mini progress bar (score/100).
// `detail` makes it a clickable disclosure (caret) for the table's expand row.
export function aiPill(score, { rating, comment, detail } = {}) {
  if (score == null || score === "") return `<span class="dim">—</span>`;
  const s = Number(score);
  const cls = s >= 70 ? "hi" : s >= 40 ? "mid" : "lo";
  const w = Math.max(0, Math.min(100, s));
  const title = esc(`${rating || ""}${rating ? ": " : ""}${comment || ""}`);
  return `<span class="ai ${cls}"${detail ? " data-detail" : ""} title="${title}">` +
    `<span class="ai-n">${s}</span>` +
    `<span class="ai-bar"><span style="width:${w}%"></span></span></span>`;
}

// Table AI cell: pill + click-to-expand detail (rendered as a sibling row).
export function aiCell(r) {
  return aiPill(r.ai_score, {
    rating: r.ai_rating,
    comment: r.ai_comment,
    detail: r.ai_score != null && !!r.ai_comment,
  });
}

// The one-line gist of a four-part AI comment: its 【总结】 section's first point,
// else the first point anywhere. Points may share a line ("• a。• b。").
export function commentGist(comment) {
  const text = String(comment || "");
  const sec = text.match(/【总结】([\s\S]*)/);
  const points = (sec ? sec[1] : text)
    .split(/\n|(?=•)/)
    .map((l) => l.replace(/^[\s•\-]+/, "").trim())
    .filter((l) => l && !l.startsWith("【"));
  return points[0] || "";
}

// Collapsible GitHub Actions workflow status bar (hydrated by public/workflows.js).
export function renderWorkflowBar(group = "us") {
  return (
    `<details class="card wf" id="wfBox" data-group="${esc(group)}">` +
    `<summary><span class="wf-dot"></span><span class="wf-title">同步任务</span>` +
    `<span class="wf-meta">正在读取最近一次 Workflow 状态…</span>` +
    `<span class="wf-more">查看全部 ▾</span></summary>` +
    `<div class="wf-list"></div></details>`
  );
}

// The AI daily report on the insider pages: its summary, then one line per pick
// (code, company, score, gist) that opens to the full comment. Picks are
// {ticker, name, score, rating, comment, date?}.
export function renderReport({ title, date, summary, picks = [], foot }) {
  if (!summary && !picks.length) return "";
  const rows = picks
    .map(
      (p) => `<details class="pick"><summary>
        <span class="ticker">${esc(p.ticker || "—")}</span>
        <span class="pick-co">${esc(p.name || "")}${p.date ? `<small>${esc(String(p.date).slice(5))}</small>` : ""}</span>
        ${aiPill(p.score, { rating: p.rating })}
        <span class="pick-gist">${esc(commentGist(p.comment))}</span>
      </summary><div class="pick-comment">${esc(p.comment || "")}</div></details>`
    )
    .join("");
  return `<section class="card report">
    <div class="report-head"><h2>${esc(title)}</h2><span class="dim">${esc(date || "")}</span></div>
    ${summary ? `<p class="report-body">${esc(summary)}</p>` : ""}
    ${rows ? `<div class="picks">${rows}</div>` : ""}
    <div class="report-foot">${esc(foot || "")}</div>
  </section>`;
}

// Signed percent gain, colored (green up / red down). "—" when unknown.
export function gainCell(g) {
  if (g == null || !isFinite(g)) return `<span class="lb-gain dim">—</span>`;
  const cls = g >= 0 ? "up" : "down";
  const sign = g >= 0 ? "+" : "";
  return `<span class="lb-gain ${cls}">${sign}${g.toFixed(1)}%</span>`;
}

// AI leaderboards over four windows, as a pure-CSS tabbed card. `fmt` supplies
// the market's currency formatters ({money, px}); `L` supplies its labels.
const BOARD_TABS = [
  ["daily", "d"],
  ["weekly", "w"],
  ["quarterly", "q"],
  ["yearly", "y"],
];

export function renderBoards(boards, fmt, L) {
  if (!boards || !BOARD_TABS.some(([k]) => boards[k] && boards[k].length)) return "";
  const header = `<div class="lb-row lb-colhead">
    <span class="lb-rank">#</span><span class="lb-tk">${esc(L.colTicker)}</span>
    <span>AI</span><span class="lb-entry">${esc(L.colEntry)}</span>
    <span class="lb-px">${esc(L.colNow)}</span><span class="lb-gain">${esc(L.colGain)}</span>
    <span class="lb-val">${esc(L.colBought)}</span></div>`;
  const row = (r, i) => `<div class="lb-row">
    <span class="lb-rank${i < 3 ? ` r${i + 1}` : ""}">${i + 1}</span>
    <span class="lb-tk"><span class="ticker">${esc(r.ticker || "—")}</span>
      <span class="lb-co">${esc(r.company_name || "")}</span></span>
    ${aiPill(r.score, { rating: r.rating, comment: r.comment })}
    <span class="lb-entry"><span class="lb-px">${fmt.px(r.entry_price)}</span>
      <span class="lb-date">${esc(r.first_added || "")}</span></span>
    <span class="lb-px">${fmt.px(r.current_price)}</span>
    ${gainCell(r.gain)}
    <span class="lb-val">${fmt.money(r.value)}</span>
  </div>`;
  const list = (rows) =>
    rows && rows.length
      ? header + rows.map(row).join("")
      : `<div class="empty">${esc(L.boardEmpty)}</div>`;
  const inputs = BOARD_TABS.map(
    ([, s], i) => `<input type="radio" name="lbtab" id="lb-${s}"${i === 0 ? " checked" : ""}>`
  ).join("");
  const labels = BOARD_TABS.map(
    ([k, s]) => `<label for="lb-${s}" class="lb-tab lb-tab-${s}">${esc(L.tabs[k])}</label>`
  ).join("");
  const panels = BOARD_TABS.map(
    ([k, s]) => `<div class="lb-panel lb-panel-${s}">${list(boards[k])}</div>`
  ).join("");
  return `<section class="card lb">
    ${inputs}
    <div class="lb-head">
      <h2>${esc(L.boardTitle)}</h2>
      <div class="lb-tabs">${labels}</div>
    </div>
    ${panels}
  </section>`;
}

// Rank leaderboard rows by best score (top 15) and compute gain since entry.
// Shared by both markets: the `leaderboard`/`cn_leaderboard` tables are identical
// in shape, so windowing and ranking are market-agnostic.
const BOARD_WINDOWS = { daily: 0, weekly: 7, quarterly: 90, yearly: 365 };

export function rankBoard(rows) {
  return [...rows]
    .sort((a, b) => (b.best_score || 0) - (a.best_score || 0))
    .slice(0, 15)
    .map((r) => {
      const entry = r.entry_price != null ? Number(r.entry_price) : null;
      const cur = r.current_price != null ? Number(r.current_price) : null;
      const gain = entry && cur ? (cur / entry - 1) * 100 : null;
      return {
        ticker: r.ticker,
        company_name: r.company_name,
        score: r.best_score,
        rating: r.best_rating,
        comment: r.best_comment,
        value: r.total_value,
        first_added: r.first_added_date,
        entry_price: entry,
        current_price: cur,
        gain,
      };
    });
}

// Read a durable leaderboard table and split it into the four windowed boards.
export async function loadBoards(db, table) {
  try {
    const { results } = await db
      .prepare(`SELECT * FROM ${table} WHERE best_score IS NOT NULL`)
      .all();
    const rows = results || [];
    if (!rows.length) return { daily: [], weekly: [], quarterly: [], yearly: [] };

    // Anchor windows to the most recent day any pick was seen (data day, not now).
    const latest = rows.reduce(
      (m, r) => (r.last_seen_date > m ? r.last_seen_date : m),
      ""
    );
    const cutoff = (days) => {
      const d = new Date(latest + "T00:00:00Z");
      d.setUTCDate(d.getUTCDate() - days);
      return d.toISOString().slice(0, 10);
    };
    const board = (days) =>
      rankBoard(
        days === 0
          ? rows.filter((r) => r.last_seen_date === latest)
          : rows.filter((r) => r.last_seen_date >= cutoff(days))
      );
    return {
      daily: board(BOARD_WINDOWS.daily),
      weekly: board(BOARD_WINDOWS.weekly),
      quarterly: board(BOARD_WINDOWS.quarterly),
      yearly: board(BOARD_WINDOWS.yearly),
    };
  } catch {
    return { daily: [], weekly: [], quarterly: [], yearly: [] };
  }
}

// Parse filter params from the request URL, coercing blanks to null.
export function parseFilters(url) {
  const g = (k) => {
    const v = url.searchParams.get(k);
    return v && v.trim() !== "" ? v.trim() : null;
  };
  const parseNum = (k) => {
    const raw = g(k);
    if (raw === null) return null;
    const n = parseFloat(raw.replace(/,/g, ""));
    return Number.isNaN(n) ? null : n;
  };
  const minValue = parseNum("min_value");
  const minMarketCap = parseNum("min_market_cap");
  let limit = parseInt(g("limit") || "200", 10);
  if (Number.isNaN(limit) || limit < 1) limit = 200;
  limit = Math.min(limit, 1000);
  return {
    ticker: g("ticker"),
    insider: g("insider"),
    code: g("code"),
    minValue,
    minMarketCap,
    limit,
  };
}

// Every query parameter any page or API reads. Anything else is ignored by the
// handlers, so it must not split the cache either: otherwise `?x=<random>` turns
// each request into a cache miss that reaches D1 (and, for /api/chart, Yahoo).
const CACHE_PARAMS = [
  "ticker", "insider", "code", "min_value", "min_market_cap", "limit",
  "date", "channel", "stance", "q", "range", "symbol", "market", "verdict",
];

// The cache key for a request: path plus the known, non-empty params in a fixed
// order, so `?b=1&a=2`, `?a=2&b=1&utm=x` and `?a=2&b=1&c=` share one entry.
export function cacheKey(request) {
  const url = new URL(request.url);
  const key = new URL(url.origin + url.pathname);
  for (const p of CACHE_PARAMS) {
    const v = (url.searchParams.get(p) || "").trim();
    if (v) key.searchParams.set(p, v);
  }
  return new Request(key.toString(), { method: "GET" });
}

// Serve GETs from Cloudflare's edge cache when possible, so repeated/burst
// traffic is absorbed at the edge and never reaches D1. Data changes ~daily, so
// a short TTL is plenty fresh. This is the main app-level DDoS mitigation.
//
// `build` returns the body, or {body, sMaxAge} to pick the edge TTL per response
// (e.g. cache a failed upstream fetch briefly and a good one for longer).
//
// Data lands about twice a day, so 30 minutes at the edge costs little freshness,
// and every miss is billed by D1 as rows read (the free plan stops at 5M a day).
export async function serveCached(context, contentType, build, sMaxAge = 1800) {
  const request = cacheKey(context.request);
  const cache = caches.default;
  const cached = await cache.match(request);
  if (cached) return cached;

  // The page modules swallow query errors and render that section empty, so
  // watch the binding: a page built while D1 failed must not be cached.
  const state = { failed: false };
  if (context.env && context.env.DB) context.env = { ...context.env, DB: watchDb(context.env.DB, state) };

  const out = await build();
  const body = typeof out === "string" ? out : out.body;
  const ttl = typeof out === "string" ? sMaxAge : out.sMaxAge ?? sMaxAge;
  const resp = new Response(body, {
    headers: {
      "content-type": contentType,
      // s-maxage: edge cache TTL; max-age: browser TTL.
      "cache-control": state.failed ? "no-store" : `public, max-age=60, s-maxage=${ttl}`,
      "access-control-allow-origin": "*",
    },
  });
  if (!state.failed) context.waitUntil(cache.put(request, resp.clone()));
  return resp;
}

// A D1 binding that sets state.failed when any query rejects (and still rejects).
export function watchDb(db, state) {
  const fail = (e) => {
    state.failed = true;
    throw e;
  };
  const wrap = (stmt) => ({
    bind: (...args) => wrap(stmt.bind(...args)),
    all: (...args) => stmt.all(...args).catch(fail),
    first: (...args) => stmt.first(...args).catch(fail),
    raw: (...args) => stmt.raw(...args).catch(fail),
    run: (...args) => stmt.run(...args).catch(fail),
  });
  return { prepare: (sql) => wrap(db.prepare(sql)) };
}
