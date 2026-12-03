/* ============================================================
   知识星图（2026-12-02）
   ------------------------------------------------------------
   坐标已经在构建期算好（src/kb/graph.ts 的力导向布局），
   这里只负责画图与交互 —— 打开即成型，不用等物理模拟。
   SVG 而不是 Canvas：节点数在千级以内，SVG 的命中测试、hover、
   键盘可达性都更省事，而且缩放时文字不会糊。
   ============================================================ */

(function () {
  "use strict";

  var NS = "http://www.w3.org/2000/svg";

  var GROUPS = {
    target:   { label: "靶点",          color: "#1668c1", r: 9 },
    drug:     { label: "产品",          color: "#0e7c7b", r: 9 },
    disease:  { label: "疾病",          color: "#9a6a12", r: 11 },
    academic: { label: "学术",          color: "#4a7fc1", r: 3.2 },
    cartother:{ label: "非骨髓瘤CAR-T", color: "#0e7c7b", r: 3.6 },
    industry: { label: "行业动态",      color: "#b08327", r: 3.2 },
    article:  { label: "新闻",          color: "#7c8fa6", r: 3.4 },
  };

  var state = { mode: "articles", data: null, adj: {}, tx: 0, ty: 0, k: 1, hl: null, locked: null, base: null };

  var svg = document.getElementById("svg");
  var viewport = document.getElementById("viewport");
  var gEdges = document.getElementById("edges");
  var gNodes = document.getElementById("nodes");
  var panel = document.getElementById("gpanel");
  var hideTimer = null;
  var hoverTimer = null;
  var stage = document.getElementById("stage");

  function el(name, attrs) {
    var n = document.createElementNS(NS, name);
    for (var k in attrs) if (attrs[k] !== undefined) n.setAttribute(k, attrs[k]);
    return n;
  }

  function stageSize() {
    return {
      w: stage.clientWidth || 900,
      h: stage.clientHeight || 600,
    };
  }

  function applyTransform() {
    var s = stageSize();
    viewport.setAttribute(
      "transform",
      "translate(" + (s.w / 2 + state.tx) + "," + (s.h / 2 + state.ty) + ") scale(" + state.k + ")"
    );
  }

  // ---------------- 渲染 ----------------

  function render(mode) {
    state.mode = mode;
    var g = state.data[mode];
    if (!g) return;

    gEdges.textContent = "";
    gNodes.textContent = "";
    state.adj = {};

    var isConcept = mode === "concepts";
    var maxVal = Math.max.apply(null, g.nodes.map(function (n) { return n.value; }).concat([1]));

    // 邻接表（hover 高亮用）
    g.edges.forEach(function (e) {
      (state.adj[e.s] = state.adj[e.s] || {})[e.t] = 1;
      (state.adj[e.t] = state.adj[e.t] || {})[e.s] = 1;
    });

    // 边：权重映射到粗细与透明度
    var maxW = Math.max.apply(null, g.edges.map(function (e) { return e.w; }).concat([1]));
    g.edges.forEach(function (e) {
      var a = nodeById(g, e.s), b = nodeById(g, e.t);
      if (!a || !b) return;
      var t = e.w / maxW;
      var line = el("line", {
        x1: a.x, y1: a.y, x2: b.x, y2: b.y,
        stroke: isConcept ? "#c3d4e8" : "#dbe6f2",
        "stroke-width": isConcept ? 0.8 + t * 3 : 0.5 + t * 1.2,
        "stroke-opacity": isConcept ? 0.35 + t * 0.5 : 0.32,
      });
      line.dataset.s = e.s;
      line.dataset.t = e.t;
      gEdges.appendChild(line);
    });

    // 节点
    g.nodes.forEach(function (n) {
      var grp = GROUPS[n.group] || GROUPS.academic;
      var r = isConcept ? 7 + Math.sqrt(n.value / maxVal) * 20 : grp.r + Math.sqrt(n.value) * 1.1;

      var c = el("circle", {
        cx: n.x, cy: n.y, r: r,
        fill: grp.color,
        "fill-opacity": isConcept ? 0.88 : 0.72,
        stroke: "#fff",
        "stroke-width": isConcept ? 2 : 1,
        class: "g-node",
      });
      c.dataset.id = n.id;
      c.dataset.group = n.group;
      gNodes.appendChild(c);

      // 主题图直接标名字；文章图只在大节点上标
      var showLabel = isConcept ? n.group !== "article" : n.value >= 3;
      if (showLabel) {
        // 上下交替放标签，缓解稠密区的标签互相压盖
        var idx = g.nodes.indexOf(n);
        var offset = (isConcept ? 14 : 10) + r;
        var up = isConcept && idx % 2 === 1;
        var t = el("text", {
          x: n.x, y: up ? n.y - offset : n.y + offset,
          "text-anchor": "middle",
          class: isConcept ? "g-label g-label-big" : "g-label",
        });
        t.textContent = isConcept ? n.label : "";
        t.dataset.id = n.id;              // 标签也算这个节点的一部分
        t.dataset.group = n.group;
        if (isConcept) gNodes.appendChild(t);
      }
    });

    applyTransform();
    renderLegend(mode);
    var stat = g.nodes.length + " 个节点 · " + g.edges.length + " 条关联";
    if (mode === "articles" && g.unlinked) {
      stat += " · 另有 " + g.unlinked + " 篇无强关联未入图";
    }
    document.getElementById("gstat").textContent = stat;
    bindNodes(g, isConcept);
  }

  function nodeById(g, id) {
    if (!g._map) {
      g._map = {};
      g.nodes.forEach(function (n) { g._map[n.id] = n; });
    }
    return g._map[id];
  }

  function renderLegend(mode) {
    var box = document.getElementById("legend");
    box.textContent = "";

    // 每个模式把「节点/连线代表什么」写清楚，避免只看到一堆点线不知道在表达什么
    var desc = document.getElementById("gdesc");
    if (desc) {
      desc.textContent = mode === "concepts"
        ? "三层：靶点 → 产品 → 新闻　·　靶点—产品为人工核对，产品—新闻为该报道确实提到这个产品"
        : "节点 = 单篇文章　·　连线 = 内容相关（共同靶点或药物，或用词高度相似）";
    }
    var groups = mode === "concepts" ? ["target", "drug", "article"] : ["academic", "cartother", "industry"];
    groups.forEach(function (key) {
      var grp = GROUPS[key];
      var s = document.createElement("span");
      s.className = "legend-item";
      var dot = document.createElement("i");
      dot.style.background = grp.color;
      s.appendChild(dot);
      s.appendChild(document.createTextNode(grp.label));
      box.appendChild(s);
    });
  }

  // ---------------- 交互 ----------------

  function bindNodes(g, isConcept) {
    // 画布上的**文字标签**也要能点（2026-12-02：用户反馈「星图文本链接不能跳转」）
    var circles = gNodes.querySelectorAll("circle, text.g-label, text.g-label-big");
    Array.prototype.forEach.call(circles, function (c) {
      // 锁定时不受悬停干扰
      // 停留 200ms 才切面板（2026-12-03）：原来鼠标一划过节点面板就换，
      // 用户在图上移动鼠标时内容不停跳，反而看不清。
      c.addEventListener("mouseenter", function () {
        if (state.locked) return;
        clearTimeout(hoverTimer);
        var id = c.dataset.id;
        hoverTimer = setTimeout(function () {
          highlight(id);
          showPanel(g, id, isConcept);
        }, 200);
      });
      // 离开节点：**只取消待触发的面板切换，不收起面板**。
      // 不收起的原因（2026-12-02 实测）：原来 220ms 就收起，而鼠标从节点移到
      // 右侧面板要 600-900ms，面板先消失 → 点击落到画布上，
      // 表现就是「星图文本链接点不动」。改为指针离开绘图区才收。
      c.addEventListener("mouseleave", function () {
        clearTimeout(hoverTimer);
      });
      /**
       * 点击 = 锁定这条关联路径（2026-12-02 用户要求）：
       *   第一次点某个点 → 锁定它的关联，鼠标移开也不消失；
       *   再点同一个点   → 取消锁定；
       *   点另一个点     → 切换成新点的路径；
       *   双击           → 打开该点（靶点/产品进主题页，文章开原文）。
       */
      c.addEventListener("click", function (e) {
        e.stopPropagation();
        var id = c.dataset.id;
        if (state.locked === id) { unlock(); return; }
        state.locked = id;
        highlight(id);
        showPanel(g, id, isConcept);
      });
      c.addEventListener("dblclick", function (e) {
        e.stopPropagation();
        openNode(g, c.dataset.id, isConcept);
      });
    });
  }

  function highlight(id) {
    state.hl = id;
    var adj = id ? state.adj[id] || {} : null;
    Array.prototype.forEach.call(gEdges.children, function (line) {
      if (!id) {
        line.style.stroke = "";
        line.style.strokeOpacity = "";
        line.style.strokeWidth = "";
        return;
      }
      var on = line.dataset.s === id || line.dataset.t === id;
      line.style.stroke = on ? "#1668c1" : "#dfe7f0";
      line.style.strokeOpacity = on ? 0.95 : 0.15;
    });
    Array.prototype.forEach.call(gNodes.querySelectorAll("circle"), function (c) {
      var on = !id || c.dataset.id === id || (adj && adj[c.dataset.id]);
      c.style.opacity = on ? 1 : 0.18;
      c.style.stroke = "";
      c.style.strokeWidth = "";
    });
  }

  /**
   * 悬停常驻面板（2026-12-02 按用户要求）。
   *
   * 原来是一个跟随鼠标的小 tooltip —— 只显示节点自己的名字，鼠标一动就消失，
   * 根本来不及看「这个点连着哪些点」。改成停靠在右上角的常驻面板：
   * 列出该节点的全部关联（最多 20 条），可以慢慢看、直接点进去。
   * 鼠标移到面板上不会消失（有 220ms 延迟，进出面板会取消隐藏）。
   */
  /** 节点打开的目标：靶点/产品 → 主题页；文章 → 原文；没有就返回空 */
  function nodeHref(m, isConcept) {
    // 顺序要紧：新闻节点（两种模式都有）先走外链；概念节点走主题页；
    // 没到建页门槛的概念兜底跳首页搜索。
    if (m.url) return m.url;
    if (m.slug) return "topic/" + encodeURIComponent(m.slug) + ".html";
    if (isConcept) return "index.html?q=" + encodeURIComponent(m.label);
    return "";
  }

  function showPanel(g, id, isConcept) {
    clearTimeout(hideTimer);
    var n = nodeById(g, id);
    if (!n) return;

    state.base = id;
    var adj = Object.keys(state.adj[id] || {});
    panel.textContent = "";

    // 标题本身也是链接（2026-12-02 用户要求：右侧面板整体可点跳转）
    var title = document.createElement("a");
    title.className = "gp-title";
    title.textContent = n.label;
    var selfHref = nodeHref(n, isConcept);
    if (selfHref) {
      title.href = selfHref;
      if (!isConcept) { title.target = "_blank"; title.rel = "noopener noreferrer"; }
    } else {
      title.href = "#";
      title.addEventListener("click", function (e) { e.preventDefault(); });
    }
    title.addEventListener("mouseenter", function () { spotlightOn(id); });
    title.addEventListener("mouseleave", clearSpotlight);
    panel.appendChild(title);

    var meta = document.createElement("div");
    meta.className = "gp-meta";
    var grp = GROUPS[n.group] ? GROUPS[n.group].label : "";
    meta.textContent = grp + (isConcept ? " · 关联 " + adj.length + " 个" : " · 关联 " + adj.length + " 篇");
    panel.appendChild(meta);

    if (adj.length === 0) {
      var none = document.createElement("p");
      none.className = "gp-empty";
      none.textContent = isConcept ? "这个靶点没有已映射的产品" : "没有强关联的文章";
      panel.appendChild(none);
    } else {
      var ul = document.createElement("ul");
      ul.className = "gp-list";
      adj.slice(0, 20).forEach(function (nid) {
        var m = nodeById(g, nid);
        if (!m) return;
        var href = nodeHref(m, isConcept);
        var a = document.createElement("a");
        a.className = "gp-link";
        a.textContent = m.label;
        if (href) {
          a.href = href;
          if (!isConcept) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
        } else {
          // 没有原文链接（少数文章）：点击改为「在图上定位到它」，不做死链
          a.href = "#";
          a.title = "该条没有原文链接，点此在图上定位";
          a.addEventListener("click", function (e) {
            e.preventDefault();
            e.stopPropagation();
            state.locked = m.id;
            highlight(m.id);
            showPanel(g, m.id, isConcept);
          });
        }
        var dot = document.createElement("i");
        dot.style.background = (GROUPS[m.group] || {}).color || "#999";
        // 整行就是一个链接：点圆点、空白、文字都能跳
        var li = document.createElement("li");
        li.addEventListener("mouseenter", function () { spotlightOn(m.id); });
        li.addEventListener("mouseleave", clearSpotlight);
        li.appendChild(a);
        li.insertBefore(dot, a);
        ul.appendChild(li);
      });
      panel.appendChild(ul);
      if (adj.length > 20) {
        var more = document.createElement("p");
        more.className = "gp-empty";
        more.textContent = "… 还有 " + (adj.length - 20) + " 个";
        panel.appendChild(more);
      }
    }

    panel.hidden = false;
  }

  /**
   * 反向联动（2026-12-02 用户要求）：鼠标停在右侧面板的某条关联上时，
   * 画布上对应的那个点也要亮起来，让人知道「这条关联在图里的哪儿」。
   */
  function spotlightOn(id) {
    Array.prototype.forEach.call(gNodes.querySelectorAll("circle"), function (c) {
      var on = c.dataset.id === id;
      c.style.opacity = on ? 1 : 0.1;
      c.style.stroke = on ? "#0a3d6b" : "#fff";
      c.style.strokeWidth = on ? "3" : "1";
    });
    Array.prototype.forEach.call(gEdges.children, function (l) {
      var on = l.dataset.s === id || l.dataset.t === id;
      l.style.stroke = on ? "#1668c1" : "#e6edf6";
      l.style.strokeOpacity = on ? 0.95 : 0.08;
    });
  }

  /** 退出聚光灯，恢复成「当前锁定的那条路径」 */
  function clearSpotlight() {
    highlight(state.locked || state.base || null);
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(function () {
      if (state.locked) return; // 已锁定就不自动收起
      panel.hidden = true;
      highlight(null);
    }, 420);
  }

  function unlock() {
    state.locked = null;
    panel.hidden = true;
    highlight(null);
  }

  /** 打开节点：靶点/产品进主题页，文章开原文 */
  function openNode(g, id, isConcept) {
    var n = nodeById(g, id);
    if (!n) return;
    if (isConcept && n.slug) location.href = "topic/" + encodeURIComponent(n.slug) + ".html";
    else if (!isConcept && n.url) window.open(n.url, "_blank", "noopener");
  }

  function zoomAt(clientX, clientY, factor) {
    var r = stage.getBoundingClientRect();
    var mx = clientX - r.left - r.width / 2;
    var my = clientY - r.top - r.height / 2;
    var nk = Math.min(8, Math.max(0.25, state.k * factor));
    var ratio = nk / state.k;
    state.tx = mx - (mx - state.tx) * ratio;
    state.ty = my - (my - state.ty) * ratio;
    state.k = nk;
    applyTransform();
  }

  /**
   * 视图自适应：**按当前图的节点包围盒**拟合舞台，而不是按固定画布。
   *
   * 踩过两次坑：① 固定 viewBox 1400×900 + CSS 100% 会再叠一层缩放，
   * 结果整张图缩成中间一小坨；② 构建期布局的坐标范围随数据变化，
   * 写死尺寸迟早对不上。所以 viewBox 直接等于舞台像素尺寸，
   * 缩放/平移全在像素坐标系里算。
   */
  function resetView() {
    var s = stageSize();
    svg.setAttribute("viewBox", "0 0 " + s.w + " " + s.h);

    var g = state.data && state.data[state.mode];
    if (!g || !g.nodes.length) { applyTransform(); return; }

    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    g.nodes.forEach(function (nd) {
      if (nd.x < minX) minX = nd.x;
      if (nd.x > maxX) maxX = nd.x;
      if (nd.y < minY) minY = nd.y;
      if (nd.y > maxY) maxY = nd.y;
    });

    var pad = 56;
    var k = Math.min(
      (s.w - pad * 2) / Math.max(1, maxX - minX),
      (s.h - pad * 2) / Math.max(1, maxY - minY)
    );
    state.k = Math.max(0.2, Math.min(6, k));
    state.tx = -((minX + maxX) / 2) * state.k;
    state.ty = -((minY + maxY) / 2) * state.k;
    applyTransform();
  }

  function bindInteractions() {
    stage.addEventListener("wheel", function (e) {
      e.preventDefault();
      zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.12 : 0.89);
    }, { passive: false });

    var drag = null;
    stage.addEventListener("pointerdown", function (e) {
      // ⚠️ 关键修复（2026-12-02）：点**面板里的链接**时不能进入拖拽分支。
      // 原来只排除了 circle，于是点击 <a> 也会 setPointerCapture 到 stage 上，
      // 指针被画布捕获 → 浏览器不再把这次点击当成链接激活 →
      // 表现就是「星图文本链接点不动」。合成事件不走 pointerdown/up 周期，所以测不出来。
      if (e.target.closest && e.target.closest(".gpanel")) return;
      if (e.target.tagName === "circle" || e.target.tagName === "text" || e.target.tagName === "A") return;
      drag = { x: e.clientX, y: e.clientY, tx: state.tx, ty: state.ty };
      stage.setPointerCapture(e.pointerId);
      stage.classList.add("dragging");
    });
    stage.addEventListener("pointermove", function (e) {
      if (!drag) return;
      state.tx = drag.tx + (e.clientX - drag.x);
      state.ty = drag.ty + (e.clientY - drag.y);
      applyTransform();
    });
    var end = function () { drag = null; stage.classList.remove("dragging"); };
    stage.addEventListener("pointerup", end);
    stage.addEventListener("pointercancel", end);

    document.getElementById("greset").addEventListener("click", function () {
      // 重置视图时把搜索关键字一起清掉（2026-12-03 用户要求）
      var si = document.getElementById("gsearch");
      si.value = "";
      applySearch("");
      hideResults();
      resetView();
    });
    window.addEventListener("resize", resetView);

    document.querySelectorAll(".seg-btn").forEach(function (b) {
      b.addEventListener("click", function () {
        document.querySelectorAll(".seg-btn").forEach(function (x) {
          x.setAttribute("aria-pressed", String(x === b));
        });
        unlock();
        render(b.dataset.mode);
        resetView();
      });
    });

    panel.addEventListener("click", function (e) { e.stopPropagation(); });
    panel.addEventListener("mouseenter", function () { clearTimeout(hideTimer); });
    // 指针从面板回到图上时也不收起（内容仍是刚才那个节点）

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") unlock();
    });
    stage.addEventListener("click", function (e) {
      // 点空白处解除锁定（点节点时已 stopPropagation）
      if (e.target.tagName !== "circle" && state.locked) unlock();
    });

    stage.addEventListener("mouseleave", function () {
      if (!state.locked) scheduleHide();
    });

    var search = document.getElementById("gsearch");
    var t = null;
    search.addEventListener("input", function () {
      clearTimeout(t);
      t = setTimeout(function () { applySearch(search.value.trim()); }, 180);
    });
  }

  /** 关键字高亮：匹配的节点保持不透明，其余变淡 */
  function applySearch(q) {
    var g = state.data[state.mode];
    if (!g) return;

    // 多关键字（空格分隔）：**全命中优先，没有就退回部分匹配**。
    // 为什么不是纯 AND：星图节点的 label 就是标题/名字，很短 ——
    // 「BCMA 桥接」在标题上往往一个都匹配不到，纯 AND 会直接给 0 条死胡同。
    // 现在的行为：能收窄就收窄（全命中），收不到就展示部分命中并注明。
    var terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    var all = [];
    var partial = [];

    Array.prototype.forEach.call(gNodes.querySelectorAll("circle"), function (c) {
      var n = nodeById(g, c.dataset.id);
      if (!n) return;

      if (!terms.length) {
        c.style.opacity = "";
        c.style.stroke = "";
        c.style.strokeWidth = "";
        return;
      }

      var label = String(n.label).toLowerCase();
      var matched = 0;
      for (var i = 0; i < terms.length; i++) {
        if (label.indexOf(terms[i]) !== -1) matched++;
      }

      var hit = matched > 0;
      c.style.opacity = hit ? 1 : 0.08;
      c.style.stroke = hit ? "#0a3d6b" : "#fff";
      c.style.strokeWidth = hit ? "2.5" : "1";

      if (matched === terms.length) all.push(n);
      else if (matched > 0) partial.push(n);
    });

    if (all.length) renderResults(g, all, q, false);
    else renderResults(g, partial, q, partial.length > 0);
  }

  /**
   * 搜索结果的跳转列表（2026-12-03）。
   * 原来只能靠「画布上找到那个亮点」，节点多的时候根本找不到；
   * 现在把匹配项列出来，点一下直接居中并锁定该节点。
   */
  function renderResults(g, hits, q, partial) {
    var box = document.getElementById("gresults");
    if (!box) return;
    box.textContent = "";

    if (!q) { box.hidden = true; return; }
    if (!hits.length) {
      var none = document.createElement("p");
      none.className = "gres-empty";
      none.textContent = "没有匹配的节点";
      box.appendChild(none);
      box.hidden = false;
      return;
    }

    if (partial) {
      var note = document.createElement("p");
      note.className = "gres-empty";
      note.textContent = "没有同时包含全部词的节点，以下是部分匹配：";
      box.appendChild(note);
    }

    hits.slice(0, 8).forEach(function (hd) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "gres-item";
      var dot = document.createElement("i");
      dot.style.background = (GROUPS[hd.group] || {}).color || "#999";
      b.appendChild(dot);
      var span = document.createElement("span");
      span.textContent = hd.label;
      b.appendChild(span);
      b.addEventListener("click", function () { focusNode(g, hd.id); });
      box.appendChild(b);
    });

    if (hits.length > 8) {
      var more = document.createElement("p");
      more.className = "gres-empty";
      more.textContent = "…共 " + hits.length + " 个，继续输入缩小范围";
      box.appendChild(more);
    }
    box.hidden = false;
  }

  function hideResults() {
    var box = document.getElementById("gresults");
    if (box) box.hidden = true;
  }

  /** 把某个节点移到画布中心并锁定 */
  function focusNode(g, id) {
    var nd = nodeById(g, id);
    if (!nd) return;
    hideResults();
    state.locked = id;
    state.tx = -nd.x * state.k;
    state.ty = -nd.y * state.k;
    applyTransform();
    highlight(id);
    showPanel(g, id, state.mode === "concepts");
  }

  // ---------------- 启动 ----------------

  fetch("data/graph.json", { cache: "no-cache" })
    .then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    })
    .then(function (data) {
      state.data = data;
      render("articles");
      resetView();
      bindInteractions();
      document.getElementById("hint").hidden = false;
      window.__graph = { state: state, render: render };
    })
    .catch(function (err) {
      document.getElementById("gstat").textContent = "加载失败：" + err.message;
    });
})();
