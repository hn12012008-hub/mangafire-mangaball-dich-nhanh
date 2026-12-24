// MangaBall Dịch Nhanh v2.0.0 - Lean 2-Side Margin Callouts + SVG Pointer Arrows ONLY
"use strict";

(() => {
  if (window.__MB_VI_LOADED__) return;
  window.__MB_VI_LOADED__ = true;

  const IS_MANGABALL = /(^|\.)mangaball\.net$/i.test(location.hostname);
  const IS_MANGAFIRE = /(^|\.)mangafire\.to$/i.test(location.hostname);
  const SVG_NS = "http://www.w3.org/2000/svg";

  let settings = {
    globalEnabled: true,
    apiKey: "",
    model: "gemini-flash-lite-latest",
    sourceLang: "auto",
    marginFontSize: 13.5,
    autoMangaball: true,
    autoMangafire: true,
    enabledHosts: [],
    maxImageSize: 896,
    concurrency: 2,
    prefetchCount: 4,
    freeTierSafe: true,
    includeSfx: false,
  };

  let isActive = false;
  let showOriginal = false;
  let altPeeking = false;
  let toolbarCollapsed = false;

  // DOM refs
  let overlayRoot = null;
  let toolbarEl = null;
  let mutationObserver = null;
  let intersectionObserver = null;
  let resizeObserver = null;
  let cleanupTimer = null;
  let scanTimer = null;
  let elapsedTimer = null;
  let scrollPumpTimer = null;
  let syncRaf = 0;

  // Element tracking: Map<HTMLElement, PageEntry>
  const pages = new Map();
  const pendingQueue = new Set();
  let activeCount = 0;
  let lastErrorText = "";
  let lastSpeedSec = "";
  let lastHref = location.href;
  let routeWatchTimer = null;

  function safeSendMessage(payload) {
    return new Promise((resolve) => {
      try {
        if (!chrome?.runtime?.id) {
          resolve({ ok: false, error: "Extension vừa được tải lại. Hãy F5 trang web." });
          return;
        }
        chrome.runtime.sendMessage(payload, (response) => {
          if (chrome.runtime.lastError) {
            resolve({
              ok: false,
              error: chrome.runtime.lastError.message || "Lỗi kết nối background",
            });
          } else {
            resolve(response || { ok: false, error: "Không nhận được phản hồi" });
          }
        });
      } catch (err) {
        resolve({ ok: false, error: err?.message || "Lỗi gửi yêu cầu" });
      }
    });
  }

  function isNonReaderMangaballPage() {
    if (!IS_MANGABALL) return false;
    const p = (location.pathname || "/").toLowerCase();
    if (p === "/" || p === "") return true;
    const nonReaderPrefixes = [
      "/title-detail",
      "/search",
      "/browse",
      "/latest",
      "/popular",
      "/genre",
      "/genres",
      "/list",
      "/bookmark",
      "/bookmarks",
      "/history",
      "/login",
      "/register",
      "/profile",
      "/account",
      "/settings",
      "/about",
      "/contact",
    ];
    return nonReaderPrefixes.some((prefix) => p.startsWith(prefix));
  }

  function isNonReaderMangafirePage() {
    if (!IS_MANGAFIRE) return false;
    const p = (location.pathname || "/").toLowerCase();
    if (/^\/read(?:\/|$)/i.test(p)) return false;
    if (/\/(?:chapter|chapters|ch|volume|vol|read)\//i.test(p)) return false;
    return true;
  }

  function shouldBeActiveForHost(cfg) {
    if (cfg.globalEnabled === false) return false;
    const hosts = Array.isArray(cfg.enabledHosts) ? cfg.enabledHosts : [];
    if (cfg.autoMangaball && IS_MANGABALL) {
      return !isNonReaderMangaballPage();
    }
    if (cfg.autoMangafire && IS_MANGAFIRE) {
      return !isNonReaderMangafirePage();
    }
    if (hosts.includes(location.hostname)) {
      if (IS_MANGABALL && isNonReaderMangaballPage()) return false;
      if (IS_MANGAFIRE && isNonReaderMangafirePage()) return false;
      return true;
    }
    return false;
  }

  function checkRouteChange() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    const wantActive = shouldBeActiveForHost(settings);
    if (wantActive && !isActive) {
      activate();
    } else if (!wantActive && isActive) {
      deactivate();
    } else if (isActive) {
      pruneRemovedElements();
      scanDocument();
    }
  }

  function startRouteWatcher() {
    if ((!IS_MANGABALL && !IS_MANGAFIRE) || routeWatchTimer) return;
    window.addEventListener("popstate", checkRouteChange);
    routeWatchTimer = window.setInterval(checkRouteChange, 1200);
  }

  async function init() {
    const res = await safeSendMessage({ action: "GET_SETTINGS" });
    if (res.ok && res.settings) {
      settings = { ...settings, ...res.settings };
    }
    startRouteWatcher();
    if (shouldBeActiveForHost(settings)) {
      activate();
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.action) return;
    if (msg.action === "SETTINGS_UPDATED" && msg.settings) {
      const prevPrefetchCount = settings.prefetchCount;
      const prevFontSize = settings.marginFontSize;
      settings = { ...settings, ...msg.settings };
      const wantActive = shouldBeActiveForHost(settings);
      if (wantActive && !isActive) {
        activate();
      } else if (!wantActive && isActive) {
        deactivate();
      } else if (isActive) {
        if (prevPrefetchCount !== settings.prefetchCount) {
          rebuildIntersectionObserver();
          schedulePrefetchAroundCurrent();
        }
        if (prevFontSize !== settings.marginFontSize) {
          relayoutAllPages();
        }
        pumpQueue();
        updateToolbar();
      }
      sendResponse({ ok: true });
    } else if (msg.action === "SET_TAB_ENABLED") {
      if (msg.enabled) {
        if (!isActive) activate();
      } else {
        if (isActive) deactivate();
      }
      sendResponse({ ok: true });
    } else if (msg.action === "FORCE_TRANSLATE_IMG") {
      if (!isActive) activate();
      forceTranslateBySrc(msg.srcUrl || "");
      sendResponse({ ok: true });
    } else if (msg.action === "GET_TAB_STATE") {
      sendResponse({
        ok: true,
        active: isActive,
        hostname: location.hostname,
        counts: getCounts(),
      });
    }
  });

  function activate() {
    if (isActive) return;
    isActive = true;
    ensureOverlayRoot();
    ensureToolbar();
    rebuildIntersectionObserver();
    setupResizeObserver();
    setupMutationObserver();
    bindGlobalEvents();
    scanDocument();

    cleanupTimer = window.setInterval(() => {
      pruneRemovedElements();
      scanDocument();
    }, 2500);
    updateToolbar();
  }

  function deactivate() {
    if (!isActive) return;
    isActive = false;

    if (mutationObserver) {
      mutationObserver.disconnect();
      mutationObserver = null;
    }
    if (intersectionObserver) {
      intersectionObserver.disconnect();
      intersectionObserver = null;
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (cleanupTimer) {
      clearInterval(cleanupTimer);
      cleanupTimer = null;
    }
    if (scanTimer) {
      clearTimeout(scanTimer);
      scanTimer = null;
    }
    if (elapsedTimer) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
    if (scrollPumpTimer) {
      clearTimeout(scrollPumpTimer);
      scrollPumpTimer = null;
    }
    if (syncRaf) {
      cancelAnimationFrame(syncRaf);
      syncRaf = 0;
    }
    unbindGlobalEvents();

    pages.clear();
    pendingQueue.clear();
    activeCount = 0;
    showOriginal = false;
    altPeeking = false;
    lastErrorText = "";
    lastSpeedSec = "";

    if (overlayRoot) {
      overlayRoot.remove();
      overlayRoot = null;
    }
    if (toolbarEl) {
      toolbarEl.remove();
      toolbarEl = null;
    }
  }

  function ensureOverlayRoot() {
    if (overlayRoot && overlayRoot.isConnected) return;
    overlayRoot = document.createElement("div");
    overlayRoot.id = "mb-vi-overlay-root";
    document.documentElement.appendChild(overlayRoot);
    applyPeekClass();
  }

  function applyPeekClass() {
    if (!overlayRoot) return;
    overlayRoot.classList.toggle("mb-vi-peek", showOriginal || altPeeking);
  }

  function ensureToolbar() {
    if (toolbarEl && toolbarEl.isConnected) return;
    toolbarEl = document.createElement("div");
    toolbarEl.id = "mb-vi-toolbar";
    toolbarEl.innerHTML = `
      <button type="button" class="mb-vi-tb-expand" title="Mở thanh công cụ MangaFire &amp; MangaBall Dịch Nhanh">VI</button>
      <div class="mb-vi-tb-body">
        <span class="mb-vi-tb-dot" aria-hidden="true"></span>
        <span class="mb-vi-tb-count">0/0</span>
        <button type="button" class="mb-vi-tb-btn" data-act="translate-all" title="Ép tải & dịch sẵn toàn bộ các trang trong chương">Cả chương</button>
        <button type="button" class="mb-vi-tb-btn mb-vi-tb-font" data-act="font-dec" title="Giảm cỡ chữ lề 2 bên">A-</button>
        <button type="button" class="mb-vi-tb-btn mb-vi-tb-font" data-act="font-inc" title="Tăng cỡ chữ lề 2 bên">A+</button>
        <button type="button" class="mb-vi-tb-btn" data-act="peek" title="Ẩn/Hiện bản dịch (hoặc giữ phím Alt)">Ẩn chữ</button>
        <button type="button" class="mb-vi-tb-btn" data-act="retranslate" title="Dịch lại trang đang xem">↻</button>
        <button type="button" class="mb-vi-tb-btn" data-act="retranslate-pro" title="Dịch lại trang đang xem bằng gemini-flash-latest (chính xác &amp; mượt nhất)">✨</button>
        <button type="button" class="mb-vi-tb-btn" data-act="toggle" title="Tắt dịch toàn cục (bật lại trong popup icon VI)">Tắt dịch</button>
        <button type="button" class="mb-vi-tb-btn mb-vi-tb-min" data-act="collapse" title="Thu gọn">—</button>
      </div>
    `;
    toolbarEl.addEventListener("click", onToolbarClick);
    document.documentElement.appendChild(toolbarEl);
    updateToolbar();
  }

  function onToolbarClick(e) {
    const target = e.target.closest("button");
    if (!target) return;
    if (target.classList.contains("mb-vi-tb-expand")) {
      toolbarCollapsed = false;
      updateToolbar();
      return;
    }
    const act = target.dataset.act;
    if (act === "translate-all") {
      translateWholeChapter();
    } else if (act === "font-dec" || act === "font-inc") {
      const delta = act === "font-inc" ? 1 : -1;
      const nextSize = Math.min(20, Math.max(11, (Number(settings.marginFontSize) || 13.5) + delta));
      settings.marginFontSize = nextSize;
      relayoutAllPages();
      safeSendMessage({ action: "SAVE_SETTINGS", settings: { marginFontSize: nextSize } });
    } else if (act === "peek") {
      showOriginal = !showOriginal;
      applyPeekClass();
      updateToolbar();
    } else if (act === "retranslate") {
      retranslateCurrentPage();
    } else if (act === "retranslate-pro") {
      retranslateCurrentPagePro();
    } else if (act === "toggle") {
      settings.globalEnabled = false;
      deactivate();
      safeSendMessage({ action: "SAVE_SETTINGS", settings: { globalEnabled: false } });
    } else if (act === "collapse") {
      toolbarCollapsed = true;
      updateToolbar();
    }
  }

  function getCounts() {
    let total = 0;
    let done = 0;
    let loading = 0;
    let errors = 0;
    for (const entry of pages.values()) {
      if (!entry.el.isConnected) continue;
      total++;
      if (entry.status === "done") done++;
      else if (entry.status === "loading" || entry.status === "queued") loading++;
      else if (entry.status === "error") errors++;
    }
    return { total, done, loading, errors };
  }

  function updateToolbar() {
    if (!toolbarEl) return;
    toolbarEl.classList.toggle("mb-vi-collapsed", toolbarCollapsed);
    const { total, done, loading, errors } = getCounts();
    const countEl = toolbarEl.querySelector(".mb-vi-tb-count");
    const dotEl = toolbarEl.querySelector(".mb-vi-tb-dot");
    const peekBtn = toolbarEl.querySelector('[data-act="peek"]');

    if (countEl) {
      const speedSuffix = lastSpeedSec ? ` · ${lastSpeedSec}` : "";
      if (!settings.apiKey) {
        countEl.textContent = "Chưa nhập Key";
      } else if (activeCount > 0) {
        countEl.textContent = `Đang dịch ${done}/${total}${speedSuffix}`;
      } else {
        countEl.textContent = `Đã dịch ${done}/${total}${speedSuffix}`;
      }
      if (lastErrorText && errors > 0) {
        countEl.title = lastErrorText;
      } else {
        countEl.title =
          `Model: ${settings.model} | Đã dịch ${done}/${total}` +
          (loading ? `, đang chờ ${loading}` : "") +
          (lastSpeedSec ? ` (gần nhất: ${lastSpeedSec}/trang)` : "");
      }
    }

    if (dotEl) {
      dotEl.className = "mb-vi-tb-dot";
      if (!settings.apiKey || (errors > 0 && done === 0)) dotEl.classList.add("is-error");
      else if (activeCount > 0) dotEl.classList.add("is-busy");
      else if (done > 0) dotEl.classList.add("is-ready");
    }

    if (peekBtn) {
      peekBtn.classList.toggle("is-active", showOriginal);
      peekBtn.textContent = showOriginal ? "Hiện chữ" : "Ẩn chữ";
    }
  }

  // Global event listeners
  function onScrollOrResize() {
    scheduleSyncAll();
    if (!scrollPumpTimer) {
      scrollPumpTimer = setTimeout(() => {
        scrollPumpTimer = null;
        if (isActive) {
          scanDocument();
          if (pendingQueue.size > 0) pumpQueue();
        }
      }, 250);
    }
  }

  function onKeyDown(e) {
    if (e.key === "Alt" && !e.ctrlKey && !e.metaKey) {
      const t = e.target;
      const editable = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
      if (!editable) e.preventDefault();
      if (!altPeeking) {
        altPeeking = true;
        applyPeekClass();
      }
    }
  }

  function onKeyUp(e) {
    if (e.key === "Alt") {
      const t = e.target;
      const editable = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
      if (!editable) e.preventDefault();
      if (altPeeking) {
        altPeeking = false;
        applyPeekClass();
      }
    }
  }

  function onWindowBlur() {
    if (altPeeking) {
      altPeeking = false;
      applyPeekClass();
    }
  }

  function bindGlobalEvents() {
    window.addEventListener("scroll", onScrollOrResize, { passive: true, capture: true });
    window.addEventListener("resize", onScrollOrResize, { passive: true });
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onWindowBlur);
  }

  function unbindGlobalEvents() {
    window.removeEventListener("scroll", onScrollOrResize, { capture: true });
    window.removeEventListener("resize", onScrollOrResize);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", onWindowBlur);
  }

  function rebuildIntersectionObserver() {
    if (intersectionObserver) intersectionObserver.disconnect();
    const pf = Number(settings.prefetchCount);
    const rootMargin = pf > 0 ? "100% 0px 400% 0px" : "10% 0px 20% 0px";
    intersectionObserver = new IntersectionObserver(
      (entries) => {
        for (const ioEntry of entries) {
          if (!ioEntry.isIntersecting) continue;
          const entry = pages.get(ioEntry.target);
          if (!entry) continue;
          if (entry.status === "idle") enqueueEntry(entry, false);
        }
      },
      { rootMargin, threshold: 0.01 }
    );
    for (const entry of pages.values()) {
      intersectionObserver.observe(entry.el);
    }
  }

  function setupResizeObserver() {
    if (resizeObserver) resizeObserver.disconnect();
    if (typeof ResizeObserver === "undefined") return;
    resizeObserver = new ResizeObserver(() => scheduleSyncAll());
    for (const entry of pages.values()) {
      resizeObserver.observe(entry.el);
    }
  }

  function setupMutationObserver() {
    if (mutationObserver) mutationObserver.disconnect();
    mutationObserver = new MutationObserver(() => {
      if (scanTimer) clearTimeout(scanTimer);
      scanTimer = setTimeout(() => {
        scanTimer = null;
        scanDocument();
      }, 280);
    });
    mutationObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "src",
        "srcset",
        "data-src",
        "data-original",
        "data-lazy",
        "data-lazy-src",
        "loading",
        "style",
        "class",
      ],
    });
  }

  const AD_CLASS_ID_RE =
    /(?:^|[\s_-])(ad|ads|adv|adbox|adunit|adslot|adwrap|banner|sponsor|promo|affiliate|outbrain|taboola|mgid|exo|juicy|popunder)(?:$|[\s_-])/i;
  const AD_URL_NETWORK_RE =
    /(?:doubleclick|googlesyndication|googleadservices|adnxs|adsterra|exoclick|juicyads|trafficjunky|propellerads|mgid|taboola|outbrain|popads|adskeeper|adtelligent|a-ads|coinzilla|bitmedia|realsrv|tsyndicate|adserver|adservice|affiliate|casino|betting|1xbet)/i;
  const AD_URL_TOKEN_RE = /(?:\/|[._-])(ads?|banner|sponsor|promo)(?:\/|[._-]|$)/i;
  const NON_READER_HREF_RE = /^\/(?:title-detail|manga|comic|search|genre|genres|browse|latest|popular|filter|newest|updated|added|type|az-list|home)(?:\/|$|\?)/i;

  function isAdOrNonMangaElement(el) {
    if (el.closest("#mb-vi-overlay-root, #mb-vi-toolbar")) return true;

    // 1. Clickable ad / promo / related-title links
    const anchor = el.closest("a[href]");
    if (anchor) {
      if (anchor.target === "_blank") return true;
      if (/sponsored|nofollow|ugc/i.test(anchor.rel || "")) return true;
      try {
        const hrefUrl = new URL(anchor.href, location.href);
        if (hrefUrl.hostname !== location.hostname) return true;
        if (NON_READER_HREF_RE.test(hrefUrl.pathname || "")) return true;
      } catch (_) {}
    }

    // 2. Non-reader / ad container ancestors
    if (
      el.closest(
        'header, nav, footer, aside, ins, [role="complementary"], [data-ad], [data-ads], [data-ad-slot], [class*="comment"], [id*="comment"], [class*="disqus"], [class*="related"], [class*="recommend"], [class*="sidebar"], [class*="widget"], [class*="modal"], [class*="popup"], [class*="advert"], [id*="advert"], [class*="adsense"], [id*="adsense"]'
      )
    ) {
      return true;
    }

    // 3. Walk up to 4 ancestors checking ad class/id tokens & fixed-position floating ads
    let node = el;
    for (let depth = 0; depth <= 4 && node && node !== document.body && node !== document.documentElement; depth++) {
      const idStr = typeof node.id === "string" ? node.id : "";
      const clsStr = typeof node.className === "string" ? node.className : "";
      if ((idStr && AD_CLASS_ID_RE.test(idStr)) || (clsStr && AD_CLASS_ID_RE.test(clsStr))) {
        return true;
      }
      if (window.getComputedStyle(node).position === "fixed") {
        return true;
      }
      node = node.parentElement;
    }

    // 4. GIFs & ad-network URLs
    const url = el instanceof HTMLImageElement ? getLazyImgUrl(el) || el.currentSrc || el.src || "" : "";
    if (url) {
      if (/\.gif(?:$|[?#])/i.test(url)) return true;
      if (AD_URL_NETWORK_RE.test(url)) return true;
      if (AD_URL_TOKEN_RE.test(url)) return true;
    }

    return false;
  }

  // Manga page detection (supports lazy-loaded chapter images ahead of scroll)
  function isCandidateElement(el) {
    if (!(el instanceof HTMLImageElement || el instanceof HTMLCanvasElement)) return false;
    if (isAdOrNonMangaElement(el)) return false;

    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
      return false;
    }

    const rect = el.getBoundingClientRect();
    if (rect.width < 340 || rect.height < 340) return false;
    // Skip wide horizontal banner ads (even Japanese double-page spreads are <= ~1.55)
    if (rect.width / rect.height > 1.85) return false;

    if (el instanceof HTMLImageElement) {
      if (!el.complete || el.naturalWidth < 420 || el.naturalHeight < 420) return false;
      if (!(el.currentSrc || el.src)) return false;
    } else if (el instanceof HTMLCanvasElement) {
      if (el.width < 340 || el.height < 340) return false;
    }
    return true;
  }

  function isPlaceholderUrl(url) {
    if (!url) return true;
    const s = url.trim().toLowerCase();
    if (s.startsWith("data:image/svg") || s.startsWith("data:image/gif")) return true;
    return /(?:^|\/)(?:blank|spacer|placeholder|loading|spinner|1x1)\.(?:gif|png|jpg|webp|svg)/i.test(s);
  }

  function getFirstSrcsetUrl(raw) {
    if (!raw || typeof raw !== "string") return "";
    const first = raw.split(",")[0];
    if (!first) return "";
    return first.trim().split(/\s+/)[0] || "";
  }

  function getLazyImgUrl(img) {
    if (!(img instanceof HTMLImageElement)) return "";
    const candidates = [
      img.dataset?.src,
      img.dataset?.original,
      img.dataset?.lazySrc,
      img.dataset?.lazy,
      img.dataset?.url,
      img.dataset?.image,
      img.dataset?.img,
      img.dataset?.fullSrc,
      img.getAttribute("data-src"),
      img.getAttribute("data-original"),
      img.getAttribute("data-lazy"),
      img.getAttribute("data-echo"),
      getFirstSrcsetUrl(img.getAttribute("data-srcset") || img.getAttribute("srcset")),
      img.parentElement?.getAttribute?.("data-src"),
      img.currentSrc,
      img.src,
    ];
    for (const c of candidates) {
      if (c && !isPlaceholderUrl(c)) {
        try {
          return new URL(c, location.href).href;
        } catch (_) {
          return c;
        }
      }
    }
    return "";
  }

  function getUrlDirPrefix(url) {
    if (!url || !/^https?:/i.test(url)) return "";
    try {
      const u = new URL(url, location.href);
      const path = u.pathname || "";
      const lastSlash = path.lastIndexOf("/");
      if (lastSlash <= 0) return "";
      const dir = path.slice(0, lastSlash + 1);
      const segments = dir.split("/").filter(Boolean);
      if (segments.length < 2) return "";
      return u.origin + dir;
    } catch (_) {
      return "";
    }
  }

  function forceLoadImageElement(img, realUrl) {
    if (!(img instanceof HTMLImageElement)) return;
    if (img.getAttribute("loading") === "lazy" || img.loading === "lazy") {
      img.loading = "eager";
      img.removeAttribute("loading");
    }
    if (realUrl && /^https?:/i.test(realUrl)) {
      const cur = img.getAttribute("src") || "";
      if (!cur || isPlaceholderUrl(cur)) {
        img.src = realUrl;
      }
    }
  }

  function isLikelyChapterImg(el, knownParents, knownDirPrefixes) {
    if (!(el instanceof HTMLImageElement)) return false;
    if (isAdOrNonMangaElement(el)) return false;
    const url = getLazyImgUrl(el);
    if (!url || !/^https?:/i.test(url)) return false;

    const hint = `${el.className || ""} ${el.alt || ""} ${url}`;
    if (/\b(avatar|logo|icon|thumb|thumbnail|cover|banner|badge|emoji|favicon)\b/i.test(hint)) {
      return false;
    }

    const prefix = getUrlDirPrefix(url);
    if (prefix && knownDirPrefixes && knownDirPrefixes.has(prefix)) return true;

    let node = el.parentElement;
    for (let depth = 0; depth < 4 && node && node !== document.body && node !== document.documentElement; depth++) {
      if (knownParents.has(node)) return true;
      node = node.parentElement;
    }

    return Boolean(
      el.closest(
        '[class*="reader"], [class*="chapter"], [class*="page"], [class*="viewer"], [id*="reader"], [id*="chapter"], [id*="page"], [id*="viewer"]'
      )
    );
  }

  function getElementSrc(el) {
    if (el instanceof HTMLImageElement) {
      return getLazyImgUrl(el) || el.currentSrc || el.src || "";
    }
    return "canvas:" + (el.dataset.mbViId || "");
  }

  function getOrderedPages() {
    const arr = Array.from(pages.values()).filter((e) => e.el.isConnected);
    arr.sort((a, b) => {
      if (a.el === b.el) return 0;
      const pos = a.el.compareDocumentPosition(b.el);
      return pos & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });
    return arr;
  }

  function schedulePrefetchAroundCurrent() {
    if (!isActive) return;
    const ordered = getOrderedPages();
    if (ordered.length === 0) return;

    const pf = Number(settings.prefetchCount);
    const maxAhead = Number.isFinite(pf) ? pf : 4;

    const visible = findMostVisibleEntry();
    let currentIdx = visible ? ordered.indexOf(visible) : -1;
    if (currentIdx === -1) {
      currentIdx = ordered.findIndex((e) => e.el.getBoundingClientRect().bottom >= 0);
      if (currentIdx === -1) currentIdx = 0;
    }

    const startIdx = Math.max(0, currentIdx - (maxAhead > 0 ? 1 : 0));
    const endIdx =
      maxAhead >= 999 ? ordered.length - 1 : Math.min(ordered.length - 1, currentIdx + maxAhead);

    for (let i = startIdx; i <= endIdx; i++) {
      const entry = ordered[i];
      if (!entry || !entry.el.isConnected) continue;
      forceLoadImageElement(entry.el, entry.src);
      if (entry.status === "idle") {
        enqueueEntry(entry, false);
      }
    }
  }

  function translateWholeChapter() {
    scanDocument();
    for (const entry of getOrderedPages()) {
      forceLoadImageElement(entry.el, entry.src);
      if (entry.status === "idle" || entry.status === "error") {
        enqueueEntry(entry, false);
      }
    }
    pumpQueue();
    updateToolbar();
  }

  function scanDocument() {
    if (!isActive) return;
    const nodes = document.querySelectorAll("img, canvas");
    const knownParents = new Set();
    const knownDirPrefixes = new Set();
    let changed = false;

    for (const el of nodes) {
      if (isCandidateElement(el)) {
        let node = el.parentElement;
        for (let depth = 0; depth < 4 && node && node !== document.body && node !== document.documentElement; depth++) {
          knownParents.add(node);
          node = node.parentElement;
        }
        if (el instanceof HTMLImageElement) {
          const prefix = getUrlDirPrefix(getElementSrc(el));
          if (prefix) knownDirPrefixes.add(prefix);
        }
      }
    }

    for (const el of nodes) {
      if (el instanceof HTMLImageElement && !el.complete && !el.dataset.mbViLoadBound) {
        el.dataset.mbViLoadBound = "1";
        el.addEventListener(
          "load",
          () => {
            if (!isActive) return;
            const loadedEntry = pages.get(el);
            if (loadedEntry && loadedEntry.status === "done") {
              renderHybridPage(loadedEntry);
            }
            scanDocument();
          },
          { once: true }
        );
      }

      const loaded = isCandidateElement(el);
      const lazyChapter = !loaded && isLikelyChapterImg(el, knownParents, knownDirPrefixes);
      if (!loaded && !lazyChapter) continue;

      const currentSrc = getElementSrc(el);
      if (!currentSrc) continue;
      const existing = pages.get(el);
      if (existing) {
        if (el instanceof HTMLImageElement && existing.src !== currentSrc && !isPlaceholderUrl(currentSrc)) {
          resetEntry(existing, currentSrc);
          changed = true;
        }
        continue;
      }

      if (el instanceof HTMLCanvasElement && !el.dataset.mbViId) {
        el.dataset.mbViId = String(Math.random()).slice(2, 10);
      }

      const entry = createPageEntry(el, getElementSrc(el));
      pages.set(el, entry);
      if (intersectionObserver) intersectionObserver.observe(el);
      if (resizeObserver) resizeObserver.observe(el);
      changed = true;
    }

    schedulePrefetchAroundCurrent();
    if (changed) {
      scheduleSyncAll();
      updateToolbar();
    }
  }

  function createPageEntry(el, src) {
    ensureOverlayRoot();
    const container = document.createElement("div");
    container.className = "mb-vi-page";
    overlayRoot.appendChild(container);
    return {
      el,
      src,
      container,
      items: [],
      status: "idle", // "idle" | "queued" | "loading" | "done" | "error"
      error: "",
      lastWidth: 0,
      lastHeight: 0,
      lastRectLeft: 0,
      lastVw: 0,
      forceRefresh: false,
      forceManual: false,
      overrideModel: "",
      startedAt: 0,
      badgeEl: null,
    };
  }

  function resetEntry(entry, newSrc) {
    entry.src = newSrc;
    entry.items = [];
    entry.status = "idle";
    entry.error = "";
    entry.lastWidth = 0;
    entry.lastHeight = 0;
    entry.lastRectLeft = 0;
    entry.lastVw = 0;
    entry.forceRefresh = false;
    entry.forceManual = false;
    entry.overrideModel = "";
    entry.startedAt = 0;
    entry.container.className = "mb-vi-page";
    entry.container.innerHTML = "";
    entry.badgeEl = null;
    pendingQueue.delete(entry);
  }

  function pruneRemovedElements() {
    let removed = false;
    for (const [el, entry] of pages.entries()) {
      if (!el.isConnected) {
        if (intersectionObserver) intersectionObserver.unobserve(el);
        if (resizeObserver) resizeObserver.unobserve(el);
        entry.container.remove();
        pendingQueue.delete(entry);
        pages.delete(el);
        removed = true;
      }
    }
    if (removed) updateToolbar();
  }

  function enqueueEntry(entry, forceRefresh, forceManual = false, overrideModel = "") {
    if (!isActive || !entry.el.isConnected) return;
    if (!forceRefresh && (entry.status === "loading" || entry.status === "queued" || entry.status === "done")) {
      return;
    }
    entry.forceRefresh = Boolean(forceRefresh);
    entry.forceManual = Boolean(forceManual);
    entry.overrideModel = overrideModel ? String(overrideModel).trim() : "";
    if (entry.status !== "loading") {
      entry.status = "queued";
      pendingQueue.add(entry);
      showEntryBadge(entry, "Đang chờ dịch...", "loading");
    }
    pumpQueue();
    updateToolbar();
  }

  function getDistanceFromViewportCenter(el) {
    const rect = el.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    const center = vh / 2;
    if (rect.top <= vh && rect.bottom >= 0) {
      return Math.abs((rect.top + rect.bottom) / 2 - center) * 0.2;
    }
    if (rect.top > vh) return (rect.top - center) * 1.0;
    return (center - rect.bottom) * 1.5;
  }

  function pumpQueue() {
    if (!isActive) return;
    while (activeCount < settings.concurrency && pendingQueue.size > 0) {
      let bestEntry = null;
      let bestDist = Infinity;
      for (const entry of pendingQueue) {
        if (!entry.el.isConnected) {
          pendingQueue.delete(entry);
          continue;
        }
        const dist = getDistanceFromViewportCenter(entry.el);
        if (dist < bestDist) {
          bestDist = dist;
          bestEntry = entry;
        }
      }
      if (!bestEntry) break;
      pendingQueue.delete(bestEntry);
      translateEntry(bestEntry);
    }
  }

  function extractDataUrlFromElement(el) {
    try {
      const maxDim = settings.maxImageSize || 896;
      const w = el instanceof HTMLCanvasElement ? el.width : el.naturalWidth;
      const h = el instanceof HTMLCanvasElement ? el.height : el.naturalHeight;
      if (!w || !h) return "";
      const scale = Math.min(1, maxDim / w, (maxDim * 2.3) / h);
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(w * scale));
      c.height = Math.max(1, Math.round(h * scale));
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(el, 0, 0, c.width, c.height);
      return c.toDataURL("image/jpeg", 0.82);
    } catch (_) {
      return "";
    }
  }

  function ensureElapsedTimer() {
    if (elapsedTimer) return;
    elapsedTimer = window.setInterval(() => {
      if (!isActive || activeCount <= 0) {
        clearInterval(elapsedTimer);
        elapsedTimer = null;
        return;
      }
      const now = Date.now();
      for (const entry of pages.values()) {
        if (entry.status === "loading" && entry.badgeEl && entry.startedAt) {
          const sec = Math.max(1, Math.floor((now - entry.startedAt) / 1000));
          entry.badgeEl.textContent = `Đang dịch... ${sec}s`;
        }
      }
    }, 1000);
  }

  function getChapterTitleHint() {
    let t = String(document.title || "").trim();
    t = t
      .replace(/\s*[-|–]\s*(?:mangafire|mangaball|read\s+online|read\s+manga).*$/i, "")
      .replace(/\bread\s+(?:manga\s+)?online\s+free\b/i, "")
      .trim();
    return t.slice(0, 140);
  }

  function getPrevPageContext(entry) {
    const ordered = getOrderedPages();
    const idx = ordered.indexOf(entry);
    if (idx <= 0) return [];
    const lines = [];
    const start = Math.max(0, idx - 5);
    for (let i = start; i < idx; i++) {
      const prev = ordered[i];
      if (prev.status === "done" && Array.isArray(prev.items) && prev.items.length > 0) {
        for (const it of prev.items) {
          const vi = String(it.vi || "").trim();
          if (!vi) continue;
          const src = String(it.src || "").trim().replace(/\s+/g, " ");
          lines.push(src ? `${src} => ${vi}` : vi);
        }
      }
    }
    return lines.slice(-12);
  }

  async function translateEntry(entry) {
    const startSrc = entry.src;
    entry.status = "loading";
    entry.startedAt = Date.now();
    activeCount++;
    ensureElapsedTimer();
    showEntryBadge(entry, "Đang dịch...", "loading");
    updateToolbar();

    try {
      let imageUrl = "";
      let dataUrl = "";

      if (entry.el instanceof HTMLCanvasElement) {
        dataUrl = extractDataUrlFromElement(entry.el);
        if (!dataUrl) throw new Error("Không đọc được dữ liệu canvas (bị chặn CORS).");
      } else {
        const src = getLazyImgUrl(entry.el) || entry.el.currentSrc || entry.el.src || "";
        if (src.startsWith("blob:") || src.startsWith("data:")) {
          dataUrl = src.startsWith("data:") ? src : extractDataUrlFromElement(entry.el);
          if (!dataUrl) throw new Error("Không đọc được ảnh cục bộ (blob).");
        } else {
          imageUrl = src;
        }
      }

      const prevContext = getPrevPageContext(entry);
      const chapterTitle = getChapterTitleHint();
      const res = await safeSendMessage({
        action: "TRANSLATE_IMAGE",
        imageUrl,
        dataUrl,
        pageUrl: location.href,
        forceRefresh: entry.forceRefresh,
        forceManual: entry.forceManual,
        overrideModel: entry.overrideModel || "",
        prevContext,
        chapterTitle,
      });

      if (!entry.el.isConnected || entry.src !== startSrc) return;
      if (!res.ok) throw new Error(res.error || "Dịch thất bại");

      if (!res.cached && typeof res.elapsedMs === "number" && res.elapsedMs > 0) {
        lastSpeedSec = `${(res.elapsedMs / 1000).toFixed(1)}s`;
      }

      entry.items = Array.isArray(res.items) ? res.items : [];
      entry.status = "done";
      entry.error = "";
      entry.startedAt = 0;
      entry.forceRefresh = false;
      entry.overrideModel = "";

      const rect = entry.el.getBoundingClientRect();
      if (rect.width >= 10 && rect.height >= 10) {
        renderHybridPage(entry);
      } else {
        removeEntryBadge(entry);
      }
    } catch (err) {
      if (!entry.el.isConnected || entry.src !== startSrc) return;
      entry.status = "error";
      entry.startedAt = 0;
      entry.overrideModel = "";
      entry.error = err?.message || "Lỗi dịch ảnh";
      lastErrorText = entry.error;
      showEntryBadge(entry, `${entry.error} (bấm để thử lại)`, "error", () => {
        enqueueEntry(entry, true);
      });
    } finally {
      activeCount = Math.max(0, activeCount - 1);
      if (activeCount <= 0 && elapsedTimer) {
        clearInterval(elapsedTimer);
        elapsedTimer = null;
      }
      updateToolbar();
      schedulePrefetchAroundCurrent();
      pumpQueue();
    }
  }

  function showEntryBadge(entry, text, kind, onClick) {
    removeEntryBadge(entry);
    const badge = document.createElement("div");
    badge.className = `mb-vi-status-badge is-${kind}`;
    badge.textContent = text;
    if (onClick) {
      badge.classList.add("is-clickable");
      badge.addEventListener("click", (e) => {
        e.stopPropagation();
        onClick();
      });
    }
    entry.badgeEl = badge;
    entry.container.appendChild(badge);
    syncEntryRect(entry);
  }

  function removeEntryBadge(entry) {
    if (entry.badgeEl) {
      entry.badgeEl.remove();
      entry.badgeEl = null;
    }
  }

  function relayoutAllPages() {
    for (const entry of pages.values()) {
      if (entry.el.isConnected && entry.status === "done") {
        renderHybridPage(entry);
      }
    }
  }

  function getRenderedImageRect(el) {
    const r = el.getBoundingClientRect();
    const cs = window.getComputedStyle(el);
    const bl = parseFloat(cs.borderLeftWidth) || 0;
    const br = parseFloat(cs.borderRightWidth) || 0;
    const bt = parseFloat(cs.borderTopWidth) || 0;
    const bb = parseFloat(cs.borderBottomWidth) || 0;
    const pl = parseFloat(cs.paddingLeft) || 0;
    const pr = parseFloat(cs.paddingRight) || 0;
    const pt = parseFloat(cs.paddingTop) || 0;
    const pb = parseFloat(cs.paddingBottom) || 0;

    let left = r.left + bl + pl;
    let top = r.top + bt + pt;
    let width = Math.max(0, r.width - bl - br - pl - pr);
    let height = Math.max(0, r.height - bt - bb - pt - pb);

    const natW = el instanceof HTMLCanvasElement ? el.width : el.naturalWidth;
    const natH = el instanceof HTMLCanvasElement ? el.height : el.naturalHeight;
    if (natW > 0 && natH > 0 && width > 0 && height > 0) {
      const fit = cs.objectFit;
      if (fit === "contain" || fit === "scale-down") {
        const natRatio = natW / natH;
        const elRatio = width / height;
        let rw = width;
        let rh = height;
        if (natRatio > elRatio) {
          rh = width / natRatio;
        } else {
          rw = height * natRatio;
        }
        left += (width - rw) / 2;
        top += (height - rh) / 2;
        width = rw;
        height = rh;
      }
    }
    return { left, top, right: left + width, bottom: top + height, width, height };
  }

  function autoFitInlineText(boxEl, textEl, minPx, maxPx) {
    const bw = boxEl.clientWidth;
    const bh = boxEl.clientHeight;
    if (bw < 14 || bh < 12) return false;

    let lo = minPx;
    let hi = maxPx;
    let best = minPx;
    let foundFit = false;

    while (hi - lo > 0.5) {
      const mid = (lo + hi) / 2;
      textEl.style.fontSize = `${mid}px`;
      if (textEl.scrollHeight <= bh - 2 && textEl.scrollWidth <= bw - 2) {
        best = mid;
        lo = mid;
        foundFit = true;
      } else {
        hi = mid;
      }
    }

    textEl.style.fontSize = `${best}px`;
    if (foundFit) return true;
    // Keep tight fit without letting edge letters get clipped by overflow:hidden
    return textEl.scrollWidth <= bw * 1.01 && textEl.scrollHeight <= bh * 1.06;
  }

  function renderHybridPage(entry) {
    entry.container.className = "mb-vi-page mb-vi-hybrid-page mb-vi-margin-page";
    entry.container.innerHTML = "";
    entry.badgeEl = null;

    const rect = getRenderedImageRect(entry.el);
    const vw = document.documentElement.clientWidth || window.innerWidth || 1280;
    if (rect.width < 10 || rect.height < 10) {
      entry.container.style.display = "none";
      return;
    }

    entry.lastRectLeft = rect.left;
    entry.lastWidth = rect.width;
    entry.lastHeight = rect.height;
    entry.lastVw = vw;

    entry.container.style.display = "block";
    entry.container.style.width = `${vw}px`;
    entry.container.style.height = `${rect.height}px`;
    entry.container.style.transform = `translate3d(0, ${rect.top}px, 0)`;

    const items = Array.isArray(entry.items) ? entry.items : [];
    if (items.length === 0) return;

    const fontSizePx = Math.min(20, Math.max(11, Number(settings.marginFontSize) || 13.5));
    const inlineMinPx = Math.max(7.5, 8.2 + (fontSizePx - 13.5) * 0.35);
    const inlineMaxPx = Math.min(24, Math.max(inlineMinPx + 1, 18 + (fontSizePx - 13.5) * 0.6));

    const marginItems = [];
    const inlineDrafts = [];

    // Pass 1a: Collect candidate inline boxes
    for (const item of items) {
      if (!Array.isArray(item.box_2d) || item.box_2d.length !== 4) {
        marginItems.push(item);
        continue;
      }

      const hasPoly = Array.isArray(item.poly) && item.poly.length >= 6;
      const layoutBox =
        hasPoly && Array.isArray(item.text_box) && item.text_box.length === 4
          ? item.text_box
          : item.box_2d;

      const [ymin, xmin, ymax, xmax] = layoutBox.map(Number);
      const rawBx = rect.left + (xmin / 1000) * rect.width;
      const rawBy = (ymin / 1000) * rect.height;
      const rawBw = ((xmax - xmin) / 1000) * rect.width;
      const rawBh = ((ymax - ymin) / 1000) * rect.height;

      const isInlineCandidate =
        !item.outside && item.type !== "sfx" && rawBw >= 26 && rawBh >= 18;

      if (!isInlineCandidate) {
        marginItems.push(item);
        continue;
      }

      const pad = hasPoly ? 0 : 1;
      const x1 = Math.max(rect.left, rawBx - pad);
      const y1 = Math.max(0, rawBy - pad);
      const x2 = Math.min(rect.right, rawBx + rawBw + pad);
      const y2 = Math.min(rect.height, rawBy + rawBh + pad);
      inlineDrafts.push({
        item,
        hasPoly,
        x1,
        y1,
        x2,
        y2,
        origX1: x1,
        origY1: y1,
        origX2: x2,
        origY2: y2,
      });
    }

    // Pass 1b: Resolve pairwise overlaps so adjacent bubbles NEVER cover each other's text
    const resolveInlineOverlaps = (drafts) => {
      for (let iter = 0; iter < 2; iter++) {
        for (let i = 0; i < drafts.length; i++) {
          for (let j = i + 1; j < drafts.length; j++) {
            const a = drafts[i];
            const b = drafts[j];
            const ix1 = Math.max(a.x1, b.x1);
            const ix2 = Math.min(a.x2, b.x2);
            const iy1 = Math.max(a.y1, b.y1);
            const iy2 = Math.min(a.y2, b.y2);
            if (ix2 <= ix1 || iy2 <= iy1) continue;

            const ovW = ix2 - ix1;
            const ovH = iy2 - iy1;
            if (ovW <= ovH) {
              const midX = (ix1 + ix2) / 2;
              const acx = (a.x1 + a.x2) / 2;
              const bcx = (b.x1 + b.x2) / 2;
              if (acx <= bcx) {
                a.x2 = Math.max(a.x1 + 16, midX - 1);
                b.x1 = Math.min(b.x2 - 16, midX + 1);
              } else {
                b.x2 = Math.max(b.x1 + 16, midX - 1);
                a.x1 = Math.min(a.x2 - 16, midX + 1);
              }
            } else {
              const midY = (iy1 + iy2) / 2;
              const acy = (a.y1 + a.y2) / 2;
              const bcy = (b.y1 + b.y2) / 2;
              if (acy <= bcy) {
                a.y2 = Math.max(a.y1 + 14, midY - 1);
                b.y1 = Math.min(b.y2 - 14, midY + 1);
              } else {
                b.y2 = Math.max(b.y1 + 14, midY - 1);
                a.y1 = Math.min(a.y2 - 14, midY + 1);
              }
            }
          }
        }
      }
    };

    resolveInlineOverlaps(inlineDrafts);

    // Pass 1c: Render resolved non-overlapping inline layers (exact polygon mask + text wrap, or oval box fallback)
    for (const draft of inlineDrafts) {
      const { item, hasPoly } = draft;
      const bw = draft.x2 - draft.x1;
      const bh = draft.y2 - draft.y1;
      if (bw < 24 || bh < 16) {
        marginItems.push(item);
        continue;
      }

      const bgColor = item.bgColor || (item.dark ? "#0a0a0c" : "#ffffff");
      const textColor = item.textColor || (item.dark ? "#f8fafc" : "#111111");

      if (hasPoly) {
        let pts = item.poly.map(([px, py]) => [
          rect.left + (Number(px) / 1000) * rect.width,
          (Number(py) / 1000) * rect.height,
        ]);
        const wasTrimmed =
          draft.x1 > draft.origX1 + 1 ||
          draft.x2 < draft.origX2 - 1 ||
          draft.y1 > draft.origY1 + 1 ||
          draft.y2 < draft.origY2 - 1;
        if (wasTrimmed) {
          const cx1 = draft.x1 - 3;
          const cx2 = draft.x2 + 3;
          const cy1 = draft.y1 - 3;
          const cy2 = draft.y2 + 3;
          pts = pts.map(([x, y]) => [
            Math.max(cx1, Math.min(cx2, x)),
            Math.max(cy1, Math.min(cy2, y)),
          ]);
        }
        let pMinX = Infinity;
        let pMinY = Infinity;
        let pMaxX = -Infinity;
        let pMaxY = -Infinity;
        for (const [x, y] of pts) {
          if (x < pMinX) pMinX = x;
          if (x > pMaxX) pMaxX = x;
          if (y < pMinY) pMinY = y;
          if (y > pMaxY) pMaxY = y;
        }
        const pmw = pMaxX - pMinX;
        const pmh = pMaxY - pMinY;
        if (pmw >= 16 && pmh >= 12) {
          const polyStr = pts
            .map(([x, y]) => {
              const rx = Math.max(0, Math.min(100, ((x - pMinX) / pmw) * 100));
              const ry = Math.max(0, Math.min(100, ((y - pMinY) / pmh) * 100));
              return `${rx.toFixed(1)}% ${ry.toFixed(1)}%`;
            })
            .join(", ");

          const mask = document.createElement("div");
          mask.className = "mb-vi-inline-mask";
          mask.style.left = `${pMinX.toFixed(1)}px`;
          mask.style.top = `${pMinY.toFixed(1)}px`;
          mask.style.width = `${pmw.toFixed(1)}px`;
          mask.style.height = `${pmh.toFixed(1)}px`;
          mask.style.backgroundColor = bgColor;
          mask.style.clipPath = `polygon(${polyStr})`;

          const textWrap = document.createElement("div");
          textWrap.className = `mb-vi-inline-text-wrap mb-vi-inline-${item.type || "speech"}`;
          textWrap.style.left = `${draft.x1.toFixed(1)}px`;
          textWrap.style.top = `${draft.y1.toFixed(1)}px`;
          textWrap.style.width = `${bw.toFixed(1)}px`;
          textWrap.style.height = `${bh.toFixed(1)}px`;
          textWrap.style.backgroundColor = bgColor;
          textWrap.style.color = textColor;

          const span = document.createElement("span");
          span.className = "mb-vi-inline-text";
          span.textContent = item.vi;
          textWrap.appendChild(span);

          entry.container.appendChild(mask);
          entry.container.appendChild(textWrap);

          const fits = autoFitInlineText(textWrap, span, inlineMinPx, inlineMaxPx);
          if (!fits) {
            mask.remove();
            textWrap.remove();
            marginItems.push(item);
          }
          continue;
        }
      }

      const box = document.createElement("div");
      box.className = `mb-vi-inline-box mb-vi-inline-${item.type || "speech"}`;
      box.style.left = `${draft.x1.toFixed(1)}px`;
      box.style.top = `${draft.y1.toFixed(1)}px`;
      box.style.width = `${bw.toFixed(1)}px`;
      box.style.height = `${bh.toFixed(1)}px`;
      box.style.backgroundColor = bgColor;
      box.style.color = textColor;
      box.style.boxShadow = `0 0 1.5px 0.5px ${bgColor}`;

      const span = document.createElement("span");
      span.className = "mb-vi-inline-text";
      span.textContent = item.vi;
      box.appendChild(span);
      entry.container.appendChild(box);

      const fits = autoFitInlineText(box, span, inlineMinPx, inlineMaxPx);
      if (!fits) {
        // Bubble too cramped after overlap separation -> fall back cleanly to side margin + arrow
        box.remove();
        marginItems.push(item);
      }
    }

    // Pass 2: Place over-art / SFX / cramped items in empty margins with SVG Bezier arrows
    if (marginItems.length === 0) return;

    const leftSpace = rect.left;
    const rightSpace = vw - rect.right;
    const canLeft = leftSpace >= 150;
    const canRight = rightSpace >= 150;
    const narrowFallback = !canLeft && !canRight;

    const leftW = canLeft ? Math.min(280, Math.max(128, Math.floor(leftSpace - 22))) : 0;
    const rightW = canRight
      ? Math.min(280, Math.max(128, Math.floor(rightSpace - 22)))
      : narrowFallback
        ? Math.min(230, Math.max(150, Math.floor(vw * 0.28)))
        : 0;

    const leftX = canLeft ? Math.max(8, Math.floor(rect.left - leftW - 16)) : 0;
    const rightX = canRight
      ? Math.min(vw - rightW - 8, Math.floor(rect.right + 16))
      : narrowFallback
        ? Math.max(8, Math.floor(vw - rightW - 8))
        : 0;

    const leftGroup = [];
    const rightGroup = [];

    for (const item of marginItems) {
      let y = 500;
      let x = 500;
      if (Array.isArray(item.box_2d) && item.box_2d.length === 4) {
        y = (Number(item.box_2d[0]) + Number(item.box_2d[2])) / 2;
        x = (Number(item.box_2d[1]) + Number(item.box_2d[3])) / 2;
      } else if (Array.isArray(item.p) && item.p.length === 2) {
        y = Number(item.p[0]);
        x = Number(item.p[1]);
      }
      if (!Number.isFinite(y) || !Number.isFinite(x)) continue;

      const ax = rect.left + (x / 1000) * rect.width;
      const ay = (y / 1000) * rect.height;
      const rec = { item, x, y, ax, ay };

      if (canLeft && canRight) {
        if (x < 500) leftGroup.push(rec);
        else rightGroup.push(rec);
      } else if (canLeft) {
        leftGroup.push(rec);
      } else {
        rightGroup.push(rec);
      }
    }

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "mb-vi-svg");
    svg.setAttribute("width", String(vw));
    svg.setAttribute("height", String(Math.ceil(rect.height)));
    svg.setAttribute("viewBox", `0 0 ${vw} ${Math.ceil(rect.height)}`);
    entry.container.appendChild(svg);

    const layoutSide = (group, side, cardLeft, cardW) => {
      if (!group.length || cardW <= 0) return;
      group.sort((a, b) => a.ay - b.ay);

      const placed = group.map((rec) => {
        const card = document.createElement("div");
        const kind = rec.item.type || "speech";
        card.className = `mb-vi-margin-card mb-vi-kind-${kind}` + (narrowFallback ? " is-narrow" : "");
        card.style.left = `${cardLeft}px`;
        card.style.width = `${cardW}px`;
        card.style.fontSize = `${fontSizePx}px`;
        card.textContent = rec.item.vi;
        if (rec.item.src) {
          card.title = `Gốc: ${rec.item.src}`;
        }
        entry.container.appendChild(card);
        const h = card.offsetHeight || 28;
        return { ...rec, card, kind, h, top: rec.ay - h / 2 };
      });

      const GAP = 8;
      let prevBottom = 4 - GAP;
      for (const node of placed) {
        let top = Math.max(4, node.top);
        if (top < prevBottom + GAP) top = prevBottom + GAP;
        node.top = top;
        prevBottom = top + node.h;
      }

      const maxBottom = Math.max(60, rect.height - 4);
      if (placed.length > 0 && prevBottom > maxBottom) {
        placed[placed.length - 1].top -= prevBottom - maxBottom;
        for (let i = placed.length - 2; i >= 0; i--) {
          const cur = placed[i];
          const nxt = placed[i + 1];
          const maxTop = nxt.top - GAP - cur.h;
          if (cur.top > maxTop) cur.top = maxTop;
        }
        if (placed[0].top < 4) {
          const shiftDown = 4 - placed[0].top;
          for (const node of placed) node.top += shiftDown;
        }
      }

      for (const node of placed) {
        node.card.style.top = `${Math.round(node.top)}px`;

        const cy = node.top + node.h / 2;
        const cx = side === "left" ? cardLeft + cardW : cardLeft;
        const ax = node.ax;
        const ay = node.ay;
        const dx = Math.max(24, Math.abs(ax - cx) * 0.45);
        const c1x = side === "left" ? cx + dx : cx - dx;
        const c2x = side === "left" ? ax - dx : ax + dx;
        const d = `M ${cx.toFixed(1)} ${cy.toFixed(1)} C ${c1x.toFixed(1)} ${cy.toFixed(1)}, ${c2x.toFixed(1)} ${ay.toFixed(1)}, ${ax.toFixed(1)} ${ay.toFixed(1)}`;

        const g = document.createElementNS(SVG_NS, "g");
        g.setAttribute("class", `mb-vi-conn mb-vi-kind-${node.kind}`);

        const halo = document.createElementNS(SVG_NS, "path");
        halo.setAttribute("class", "mb-vi-line-halo");
        halo.setAttribute("d", d);

        const line = document.createElementNS(SVG_NS, "path");
        line.setAttribute("class", "mb-vi-line");
        line.setAttribute("d", d);

        const ring = document.createElementNS(SVG_NS, "circle");
        ring.setAttribute("class", "mb-vi-dot-ring");
        ring.setAttribute("cx", ax.toFixed(1));
        ring.setAttribute("cy", ay.toFixed(1));
        ring.setAttribute("r", "7.5");

        const dot = document.createElementNS(SVG_NS, "circle");
        dot.setAttribute("class", "mb-vi-dot");
        dot.setAttribute("cx", ax.toFixed(1));
        dot.setAttribute("cy", ay.toFixed(1));
        dot.setAttribute("r", "4.2");

        g.appendChild(halo);
        g.appendChild(line);
        g.appendChild(ring);
        g.appendChild(dot);
        svg.appendChild(g);

        node.card.addEventListener("mouseenter", () => {
          entry.container.classList.add("has-hover");
          node.card.classList.add("is-hover");
          g.classList.add("is-hover");
        });
        node.card.addEventListener("mouseleave", () => {
          entry.container.classList.remove("has-hover");
          node.card.classList.remove("is-hover");
          g.classList.remove("is-hover");
        });
      }
    };

    layoutSide(leftGroup, "left", leftX, leftW);
    layoutSide(rightGroup, "right", rightX, rightW);
  }

  function syncEntryRect(entry) {
    const rect = getRenderedImageRect(entry.el);
    if (rect.width < 10 || rect.height < 10) {
      entry.container.style.display = "none";
      return;
    }
    entry.container.style.display = "block";

    if (entry.status === "done") {
      const vw = document.documentElement.clientWidth || window.innerWidth || 1280;
      const needsRelayout =
        Math.abs(rect.left - entry.lastRectLeft) > 8 ||
        Math.abs(rect.width - entry.lastWidth) > 12 ||
        Math.abs(rect.height - entry.lastHeight) > 12 ||
        Math.abs(vw - entry.lastVw) > 12;
      if (needsRelayout) {
        renderHybridPage(entry);
        return;
      }
      entry.container.style.width = `${vw}px`;
      entry.container.style.height = `${rect.height}px`;
      entry.container.style.transform = `translate3d(0, ${rect.top}px, 0)`;
      return;
    }

    entry.container.style.width = `${rect.width}px`;
    entry.container.style.height = `${rect.height}px`;
    entry.container.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
  }

  function scheduleSyncAll() {
    if (syncRaf) return;
    syncRaf = requestAnimationFrame(() => {
      syncRaf = 0;
      for (const entry of pages.values()) {
        if (!entry.el.isConnected) continue;
        syncEntryRect(entry);
      }
    });
  }

  function findMostVisibleEntry() {
    const vh = window.innerHeight || 800;
    let best = null;
    let bestOverlap = 0;
    for (const entry of pages.values()) {
      if (!entry.el.isConnected) continue;
      const rect = entry.el.getBoundingClientRect();
      const overlap = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        best = entry;
      }
    }
    return best;
  }

  function retranslateCurrentPage() {
    const entry = findMostVisibleEntry();
    if (!entry) {
      scanDocument();
      return;
    }
    enqueueEntry(entry, true);
  }

  function retranslateCurrentPagePro() {
    const entry = findMostVisibleEntry();
    if (!entry) {
      scanDocument();
      return;
    }
    enqueueEntry(entry, true, false, "gemini-flash-latest");
  }

  function forceTranslateBySrc(srcUrl) {
    scanDocument();
    if (!srcUrl) {
      retranslateCurrentPage();
      return;
    }
    for (const entry of pages.values()) {
      if (entry.src === srcUrl || (entry.el instanceof HTMLImageElement && entry.el.src === srcUrl)) {
        enqueueEntry(entry, true, true);
        return;
      }
    }
    for (const img of document.querySelectorAll("img")) {
      if (img.currentSrc === srcUrl || img.src === srcUrl) {
        const entry = createPageEntry(img, srcUrl);
        pages.set(img, entry);
        if (resizeObserver) resizeObserver.observe(img);
        enqueueEntry(entry, true, true);
        return;
      }
    }
  }

  init();
})();
