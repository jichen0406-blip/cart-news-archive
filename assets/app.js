/* ============================================================
   CAR-T 新闻档案站 —— 前端逻辑
   ------------------------------------------------------------
   纯静态、零框架、零构建。数据来自 data/news.json（推送时重新生成）。

   搜索实现说明：用**多词子串匹配**而不是 Fuse.js。
   理由：① 中文没有词形变化，子串匹配比模糊匹配更可预测（搜「西达基奥仑赛」
   不会被近似拼写干扰）；② 数据量只有几百到几千条，线性扫描是毫秒级；
   ③ 少一个 CDN 依赖，站点可以完全自包含（SheetJS 也已本地化）。
   ============================================================ */

(function () {
  "use strict";

  // ---------------- 状态 ----------------

  var CATS = ["会议", "学术", "非骨髓瘤CAR-T", "行业动态"];
  var CAT_CLASS = {
    "学术": "tag-academic",
    "非骨髓瘤CAR-T": "tag-cartother",
    "行业动态": "tag-industry",
    "会议": "tag-conference",
  };

  var state = { q: "", cat: "", from: "", to: "", src: "", page: 1, size: 20 };
  var DATA = [];
  var META = {};
  var filtered = [];
  /** 待测量的摘要：挂上 DOM 后判断是否真的被 3 行截断 */
  var pendingClamp = [];

  /** 知识库数据（data/kb.json）：相关文章、标签、热门主题 */
  var KB = null;
  /** id → 列表项，供「相关文章」取标题/摘要 */
  var byId = {};

  // ---------------- 工具 ----------------

  function $(id) { return document.getElementById(id); }

  function fmtDate(iso) {
    if (!iso) return "—";
    return iso.replace(/-/g, "/");
  }

  function todayStr() {
    var d = new Date();
    var m = String(d.getMonth() + 1).padStart(2, "0");
    var day = String(d.getDate()).padStart(2, "0");
    return d.getFullYear() + "-" + m + "-" + day;
  }

  // ---------------- URL ↔ 状态 ----------------

  function readUrl() {
    var p = new URLSearchParams(location.search);
    state.q = p.get("q") || "";
    state.cat = CATS.indexOf(p.get("cat")) >= 0 ? p.get("cat") : "";
    state.from = p.get("from") || "";
    state.to = p.get("to") || "";
    state.src = p.get("src") || "";
    state.page = Math.max(1, parseInt(p.get("page") || "1", 10) || 1);
    var size = parseInt(p.get("size") || "20", 10);
    state.size = [20, 50, 100].indexOf(size) >= 0 ? size : 20;
  }

  function writeUrl() {
    var p = new URLSearchParams();
    if (state.q) p.set("q", state.q);
    if (state.cat) p.set("cat", state.cat);
    if (state.from) p.set("from", state.from);
    if (state.to) p.set("to", state.to);
    if (state.src) p.set("src", state.src);
    if (state.page > 1) p.set("page", String(state.page));
    if (state.size !== 20) p.set("size", String(state.size));
    var qs = p.toString();
    history.replaceState(null, "", qs ? "?" + qs : location.pathname);
  }

  // ---------------- 过滤 ----------------

  /** 除分类以外的条件（用于算每个分类的 facet 计数） */
  function matchBase(it, terms) {
    if (state.from && it.date < state.from) return false;
    if (state.to && it.date > state.to) return false;
    if (state.src && it.source !== state.src) return false;
    if (terms.length) {
      for (var i = 0; i < terms.length; i++) {
        if (it.hay.indexOf(terms[i]) === -1) return false;
      }
    }
    return true;
  }

  function currentTerms() {
    var q = state.q.trim().toLowerCase();
    return q ? q.split(/\s+/).filter(Boolean) : [];
  }

  function refilter() {
    var terms = currentTerms();
    filtered = DATA.filter(function (it) {
      if (state.cat && it.category !== state.cat) return false;
      return matchBase(it, terms);
    });
    var maxPage = Math.max(1, Math.ceil(filtered.length / state.size));
    if (state.page > maxPage) state.page = maxPage;
    if (state.page < 1) state.page = 1;
  }

  function facetCounts() {
    var terms = currentTerms();
    // 从 CATS 初始化，避免漏写分类（2026-12-22：会议分类未列入 → 计数恒为 0）
    var out = { "": 0 };
    for (var c = 0; c < CATS.length; c++) out[CATS[c]] = 0;
    for (var i = 0; i < DATA.length; i++) {
      var it = DATA[i];
      if (!matchBase(it, terms)) continue;
      out[""] += 1;
      if (out[it.category] !== undefined) out[it.category] += 1;
    }
    return out;
  }

  // ---------------- 渲染 ----------------

  function renderStats() {
    var total = META.total || DATA.length;
    var range =
      META.firstDate && META.lastDate
        ? META.firstDate.slice(0, 7) + " ~ " + META.lastDate.slice(0, 7)
        : "—";
    var updated = META.generatedAt ? fmtDate(META.generatedAt.slice(0, 10)) : "—";

    var mini = $("miniStats");
    if (mini) {
      mini.textContent = "收录 " + total + " 条 · 时间跨度 " + range + " · 最近更新 " + updated;
    }

    $("footMeta").textContent =
      "共 " + (META.total || 0) + " 条 · " +
      (META.firstDate || "—") + " ~ " + (META.lastDate || "—") +
      " · 生成于 " + (META.generatedAt ? META.generatedAt.replace("T", " ").slice(0, 19) : "—") + " UTC";
  }

  function renderChips() {
    var counts = facetCounts();
    var chips = $("chips");
    chips.innerHTML = "";

    var defs = [{ key: "", label: "全部" }].concat(
      CATS.map(function (c) { return { key: c, label: c }; })
    );

    defs.forEach(function (d) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.setAttribute("aria-pressed", String(state.cat === d.key));
      b.dataset.cat = d.key;

      var label = document.createElement("span");
      label.textContent = d.label;
      var n = document.createElement("span");
      n.className = "n";
      n.textContent = String(counts[d.key] || 0);
      b.appendChild(label);
      b.appendChild(n);

      b.addEventListener("click", function () {
        state.cat = d.key;
        state.page = 1;
        update();
      });

      chips.appendChild(b);
    });
  }

  /** 热门主题 chips（来自 kb.json 的 meta.topics） */
  function renderTopics() {
    var box = $("topics");
    if (!box) return;
    var topics = (KB && KB.meta && KB.meta.topics) || [];
    if (!topics.length) { box.hidden = true; return; }

    box.innerHTML = "";
    var label = document.createElement("span");
    label.className = "topics-label";
    label.textContent = "热门主题";
    box.appendChild(label);

    topics.forEach(function (t) {
      var a = document.createElement("a");
      a.className = "chip chip-topic";
      a.href = "topic/" + encodeURIComponent(t.slug) + ".html";
      a.textContent = t.name;
      var c = document.createElement("span");
      c.className = "n";
      c.textContent = String(t.count);
      a.appendChild(c);
      box.appendChild(a);
    });

    box.hidden = false;
  }

  function renderSourceOptions() {
    var sel = $("src");
    var want = state.src;
    sel.innerHTML = "";
    var optAll = document.createElement("option");
    optAll.value = "";
    optAll.textContent = "全部来源";
    sel.appendChild(optAll);

    (META.sources || []).forEach(function (s) {
      var o = document.createElement("option");
      o.value = s;
      o.textContent = s;
      sel.appendChild(o);
    });
    sel.value = want && (META.sources || []).indexOf(want) >= 0 ? want : "";
    state.src = sel.value;
  }

  function buildItem(it) {
    var li = document.createElement("li");
    li.className = "item";
    li.dataset.cat = it.category;
    li.dataset.source = it.source;
    li.dataset.date = it.date;

    var head = document.createElement("div");
    head.className = "item-head";

    var date = document.createElement("span");
    date.className = "item-date";
    date.textContent = it.date;
    head.appendChild(date);

    var tag = document.createElement("span");
    tag.className = "tag " + (CAT_CLASS[it.category] || "tag-academic");
    tag.textContent = it.category;
    head.appendChild(tag);

    if (it.source) {
      var src = document.createElement("span");
      src.className = "item-source";
      src.textContent = it.source;
      head.appendChild(src);
    }
    li.appendChild(head);

    var h3 = document.createElement("h3");
    h3.className = "item-title";
    if (it.url) {
      var a = document.createElement("a");
      a.href = it.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = it.titleCn || it.titleEn || "(无标题)";
      h3.appendChild(a);
    } else {
      // 没有原文链接（29 篇）——不做成 href="#" 的死链，直接纯文本
      var span = document.createElement("span");
      span.className = "item-title-nolink";
      span.textContent = it.titleCn || it.titleEn || "(无标题)";
      h3.appendChild(span);
    }
    li.appendChild(h3);

    if (it.summaryCn) {
      var p = document.createElement("p");
      p.className = "item-summary";
      p.textContent = it.summaryCn;
      li.appendChild(p);

      // 「展开全文」只在**真的被截断**时才显示 —— 不能按字符数猜。
      // 字符数阈值会把「短但宽」的摘要也挂上按钮（实测首屏就有两条误挂）。
      // 这里先建出来隐藏，等挂上 DOM 后量 scrollHeight 再决定（见 renderList）。
      var more = document.createElement("button");
      more.type = "button";
      more.className = "item-more";
      more.textContent = "展开全文";
      more.hidden = true;
      more.addEventListener("click", function () {
        var on = p.classList.toggle("expanded");
        more.textContent = on ? "收起" : "展开全文";
      });
      li.appendChild(more);
      pendingClamp.push([p, more]);
    }

    // ---- 标签（来自知识库）----
    var kb = KB && KB.articles[String(it.id)];
    if (kb) {
      var tagNames = [].concat(
        kb.tags.targets || [],
        kb.tags.drugs || [],
        kb.tags.diseases || [],
        // 主题词（桥接治疗 / MRD / 感染…）放在最后，最多显示 2 个
        (kb.tags.topics || []).slice(0, 2)
      );
      if (kb.tags.studyType && kb.tags.studyType !== "其他") tagNames.unshift(kb.tags.studyType);
      if (kb.offTopic) tagNames.unshift("领域外待清理");
      if (tagNames.length) {
        var tagRow = document.createElement("div");
        tagRow.className = "item-tags";
        tagNames.slice(0, 5).forEach(function (t) {
          var span = document.createElement("span");
          span.className = "mini-tag";
          span.textContent = t;
          tagRow.appendChild(span);
        });
        li.appendChild(tagRow);
      }
    }

    if (it.titleEn || it.summaryEn) {
      var det = document.createElement("details");
      det.className = "item-en";
      var sum = document.createElement("summary");
      sum.textContent = "英文原文";
      det.appendChild(sum);

      var body = document.createElement("div");
      body.className = "en-body";
      if (it.titleEn) {
        var t = document.createElement("div");
        t.textContent = it.titleEn;
        t.style.fontWeight = "600";
        t.style.color = "var(--ink)";
        t.style.marginBottom = "6px";
        body.appendChild(t);
      }
      if (it.summaryEn) {
        var s = document.createElement("div");
        s.textContent = it.summaryEn;
        body.appendChild(s);
      }
      det.appendChild(body);
      li.appendChild(det);
    }

    // ---- 相关文章（知识库预计算，带理由）----
    if (kb && kb.related && kb.related.length) {
      var rel = document.createElement("details");
      rel.className = "item-related";
      var rs = document.createElement("summary");
      var weakCount = kb.related.filter(function (r) { return r.weak; }).length;
      rs.textContent = weakCount === kb.related.length
        ? "同主题近期（" + kb.related.length + "）"
        : "相关文章（" + kb.related.length + "）";
      rel.appendChild(rs);

      var ul = document.createElement("ul");
      ul.className = "rel-list";
      kb.related.forEach(function (r) {
        var target = byId[String(r.id)];
        if (!target) return;
        var li2 = document.createElement("li");
        li2.className = "rel-item" + (r.weak ? " rel-weak" : "");

        var a2 = document.createElement("a");
        a2.className = "rel-title";
        a2.textContent = target.titleCn;
        if (target.url) {
          a2.href = target.url;
          a2.target = "_blank";
          a2.rel = "noopener noreferrer";
        } else {
          // 无原文链接：改成「在档案里搜到它」，比死链有用
          a2.href = "?q=" + encodeURIComponent(target.titleCn.slice(0, 24));
          a2.title = "该条没有原文链接，点此在档案中定位";
        }
        li2.appendChild(a2);

        var why = document.createElement("span");
        why.className = "rel-why";
        why.textContent = (r.weak ? "" : (r.score ? r.score.toFixed(2) + " · " : "")) + r.reason;
        li2.appendChild(why);

        ul.appendChild(li2);
      });
      rel.appendChild(ul);
      li.appendChild(rel);
    }

    return li;
  }

  function renderList() {
    var list = $("list");
    var empty = $("empty");
    list.innerHTML = "";

    var start = (state.page - 1) * state.size;
    var pageItems = filtered.slice(start, start + state.size);

    if (filtered.length === 0) {
      list.hidden = true;
      empty.hidden = false;
    } else {
      list.hidden = false;
      empty.hidden = true;
      var frag = document.createDocumentFragment();
      pageItems.forEach(function (it) { frag.appendChild(buildItem(it)); });
      list.appendChild(frag);

      // DOM 已挂载，可以量真实高度了：只有超出 3 行才放出「展开全文」
      for (var i = 0; i < pendingClamp.length; i++) {
        var pair = pendingClamp[i];
        if (pair[0].scrollHeight > pair[0].clientHeight + 2) pair[1].hidden = false;
      }
      pendingClamp = [];
    }

    var count = $("count");
    count.innerHTML = "";
    var strong = document.createElement("strong");
    strong.textContent = String(filtered.length);
    count.appendChild(document.createTextNode("共 "));
    count.appendChild(strong);
    count.appendChild(
      document.createTextNode(
        " 条" +
          (filtered.length !== DATA.length ? "（全部 " + DATA.length + " 条）" : "") +
          (filtered.length ? " · 第 " + state.page + " / " + Math.max(1, Math.ceil(filtered.length / state.size)) + " 页" : "")
      )
    );

    $("btnDownload").disabled = filtered.length === 0;
  }

  function renderPager() {
    var pager = $("pager");
    pager.innerHTML = "";
    var pages = Math.max(1, Math.ceil(filtered.length / state.size));
    if (pages <= 1) return;

    function btn(label, page, opts) {
      opts = opts || {};
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      if (opts.current) b.setAttribute("aria-current", "page");
      if (opts.disabled) b.disabled = true;
      if (opts.aria) b.setAttribute("aria-label", opts.aria);
      b.addEventListener("click", function () {
        state.page = page;
        update();
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
      return b;
    }

    pager.appendChild(btn("上一页", state.page - 1, { disabled: state.page <= 1, aria: "上一页" }));

    var win = [];
    var add = function (p) { if (win.indexOf(p) === -1) win.push(p); };
    add(1);
    for (var p = state.page - 1; p <= state.page + 1; p++) {
      if (p > 1 && p < pages) add(p);
    }
    add(pages);
    win.sort(function (a, b) { return a - b; });

    var prev = 0;
    win.forEach(function (p) {
      if (prev && p - prev > 1) {
        var gap = document.createElement("span");
        gap.className = "gap";
        gap.textContent = "…";
        pager.appendChild(gap);
      }
      pager.appendChild(btn(String(p), p, { current: p === state.page }));
      prev = p;
    });

    pager.appendChild(btn("下一页", state.page + 1, { disabled: state.page >= pages, aria: "下一页" }));
  }

  // ---------------- 更新 ----------------

  function update(opts) {
    opts = opts || {};
    refilter();
    renderChips();
    renderList();
    renderPager();
    if (!opts.noUrl) writeUrl();
  }

  // ---------------- 导出 Excel ----------------

  function buildFilename() {
    var bits = ["CAR-T新闻"];
    if (state.cat) bits.push(state.cat);
    if (state.from || state.to) bits.push((state.from || "起") + "至" + (state.to || "今"));
    bits.push(filtered.length + "条");
    bits.push(todayStr());
    return bits.join("_").replace(/[\\/:*?"<>|]/g, "-") + ".xlsx";
  }

  function downloadExcel() {
    if (!filtered.length) return;
    if (typeof XLSX === "undefined") {
      alert("导出组件未加载完成，请刷新页面后重试。");
      return;
    }

    var header = ["推送日期", "分类", "新闻来源", "标题（中文）", "简介（中文）", "翻译（英文原文）", "链接"];
    var aoa = [header];

    for (var i = 0; i < filtered.length; i++) {
      var it = filtered[i];
      var en = [it.titleEn, it.summaryEn].filter(Boolean).join("\n\n");
      aoa.push([it.date, it.category, it.source, it.titleCn, it.summaryCn, en, it.url]);
    }

    var ws = XLSX.utils.aoa_to_sheet(aoa);

    // 列宽与网页一致（这就是「下载保留网页格式」的落点）
    ws["!cols"] = [
      { wch: 12 }, { wch: 14 }, { wch: 20 },
      { wch: 46 }, { wch: 72 }, { wch: 72 }, { wch: 58 },
    ];
    ws["!freeze"] = { xSplit: "0", ySplit: "1", topLeftCell: "A2", activePane: "bottomLeft", state: "frozen" };

    // 链接列做成可点击的超链接
    for (var r = 2; r <= filtered.length + 1; r++) {
      var cell = ws["G" + r];
      if (cell && cell.v) {
        cell.l = { Target: String(cell.v), Tooltip: "打开原文" };
        cell.s = { font: { color: { rgb: "FF1668C1" }, underline: true } };
      }
    }

    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "新闻汇总");
    XLSX.writeFile(wb, buildFilename());
  }

  // ---------------- 事件绑定 ----------------

  function bind() {
    var qTimer = null;
    $("q").addEventListener("input", function (e) {
      var v = e.target.value;
      $("qClear").hidden = !v;
      clearTimeout(qTimer);
      qTimer = setTimeout(function () {
        state.q = v;
        state.page = 1;
        update();
      }, 160);
    });

    $("qClear").addEventListener("click", function () {
      $("q").value = "";
      $("qClear").hidden = true;
      state.q = "";
      state.page = 1;
      update();
      $("q").focus();
    });

    $("from").addEventListener("change", function (e) {
      state.from = e.target.value;
      state.page = 1;
      update();
    });
    $("to").addEventListener("change", function (e) {
      state.to = e.target.value;
      state.page = 1;
      update();
    });
    $("src").addEventListener("change", function (e) {
      state.src = e.target.value;
      state.page = 1;
      update();
    });
    $("size").addEventListener("change", function (e) {
      state.size = parseInt(e.target.value, 10) || 20;
      state.page = 1;
      update();
    });

    function resetAll() {
      state.q = ""; state.cat = ""; state.from = ""; state.to = "";
      state.src = ""; state.page = 1;
      $("q").value = "";
      $("qClear").hidden = true;
      $("from").value = "";
      $("to").value = "";
      $("src").value = "";
      update();
    }
    $("btnReset").addEventListener("click", resetAll);
    $("btnClearAll").addEventListener("click", resetAll);

    $("btnDownload").addEventListener("click", downloadExcel);

    // 顶栏常驻（sticky 由 CSS 负责）→ 滚动后加投影做层次；
    // 回到顶部按钮在滚动超过一屏的一半时出现。
    var topbar = document.querySelector(".topbar");
    var toTop = $("toTop");
    var reduceMotion = window.matchMedia
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false;

    var onScroll = function () {
      var y = window.scrollY || document.documentElement.scrollTop || 0;
      if (topbar) topbar.classList.toggle("scrolled", y > 4);
      toTop.hidden = y < 400;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();

    toTop.addEventListener("click", function () {
      window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
    });

    window.addEventListener("popstate", function () {
      readUrl();
      syncFormFromState();
      update({ noUrl: true });
    });
  }

  function syncFormFromState() {
    $("q").value = state.q;
    $("qClear").hidden = !state.q;
    $("from").value = state.from;
    $("to").value = state.to;
    $("size").value = String(state.size);
  }

  // ---------------- 启动 ----------------

  function init() {
    readUrl();
    syncFormFromState();
    bind();

    Promise.all([
      fetch("data/news.json", { cache: "no-cache" }).then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      }),
      // 知识库是可选的：拿不到不影响主列表
      fetch("data/kb.json", { cache: "no-cache" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; }),
    ])
      .then(function (res) {
        var payload = res[0];
        KB = res[1];

        META = payload.meta || {};
        DATA = (payload.items || []).map(function (it) {
          it.hay = [
            it.titleCn, it.summaryCn, it.titleEn, it.summaryEn, it.source,
          ].filter(Boolean).join(" ").toLowerCase();
          byId[String(it.id)] = it;
          return it;
        });

        renderStats();
        renderSourceOptions();
        renderTopics();
        update();

        // 供无头测试读取状态
        window.__archive = {
          get total() { return DATA.length; },
          get filtered() { return filtered; },
          state: state,
        };
      })
      .catch(function (err) {
        $("count").textContent = "数据加载失败：" + err.message;
        $("empty").hidden = false;
        $("empty").querySelector(".empty-title").textContent = "数据加载失败";
        $("empty").querySelector(".empty-hint").textContent =
          "无法读取 data/news.json —— 如果是本地直接打开 index.html，请改用本地服务器访问。";
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
