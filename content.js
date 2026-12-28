// MangaFire & MangaBall Dịch Nhanh v4.2.2 - Inline-Only Default & Toggleable Margin Callouts (PC)
"use strict";

(() => {
  if (window.__MB_VI_LOADED__) return;
  window.__MB_VI_LOADED__ = true;

  const IS_MANGABALL = /(^|\.)mangaball\.net$/i.test(location.hostname);
  const IS_MANGAFIRE = /(^|\.)mangafire\.to$/i.test(location.hostname);
  const SVG_NS = "http://www.w3.org/2000/svg";

  let settings = {
    globalEnabled: true,
    provider: "gemini",
    apiKey: "",
    openaiApiKey: "",
    openaiBaseUrl: "https://xai247.xyz/v1",
    openaiModel: "deepseek-v4.1-flash",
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
    autoFetchLore: true,
    showMarginCards: false,
  };

  let isActive = false;
  let showOriginal = false;
  let altPeeking = false;
  let toolbarCollapsed = false;

  // DOM refs
  let overlayRoot = null;
  const nestedHosts = new Map(); // Map<HTMLElement, HTMLElement> for inner scrollable readers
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
      const prevShowMarginCards = Boolean(settings.showMarginCards);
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
        if (
          prevFontSize !== settings.marginFontSize ||
          prevShowMarginCards !== Boolean(settings.showMarginCards)
        ) {
          relayoutAllPages();
          updateToolbar();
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
        mangaKey: getMangaKeyHint(),
        mangaTitle: getMangaTitleHint(),
        chapterTitle: getChapterTitleHint(),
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
    for (const host of nestedHosts.values()) {
      host.remove();
    }
    nestedHosts.clear();
    if (toolbarEl) {
      toolbarEl.remove();
      toolbarEl = null;
    }
  }

  function findScrollContainer(el) {
    let node = el ? el.parentElement : null;
    while (node && node !== document.body && node !== document.documentElement) {
      const cs = window.getComputedStyle(node);
      const oy = cs.overflowY;
      if ((oy === "auto" || oy === "scroll" || oy === "overlay") && node.scrollHeight > node.clientHeight + 20) {
        return node;
      }
      node = node.parentElement;
    }
    return null;
  }

  function getAnchorHost(scrollContainer) {
    if (!scrollContainer) {
      ensureOverlayRoot();
      return overlayRoot;
    }
    let host = nestedHosts.get(scrollContainer);
    if (host && host.isConnected) return host;
    if (window.getComputedStyle(scrollContainer).position === "static") {
      scrollContainer.style.position = "relative";
    }
    host = document.createElement("div");
    host.className = "mb-vi-nested-host";
    host.classList.toggle("mb-vi-peek", showOriginal || altPeeking);
    scrollContainer.appendChild(host);
    nestedHosts.set(scrollContainer, host);
    return host;
  }

  function getHostCoords(entry, rect) {
    const htmlEl = document.documentElement;
    const vw = htmlEl.clientWidth || window.innerWidth || 1280;
    const sc = entry.scrollContainer;
    if (sc && sc.isConnected) {
      const scRect = sc.getBoundingClientRect();
      return {
        hostLeft: rect.left - scRect.left + sc.scrollLeft,
        hostTop: rect.top - scRect.top + sc.scrollTop,
        hostW: Math.max(sc.clientWidth || vw, rect.width),
      };
    }
    const scrollX = window.scrollX || htmlEl.scrollLeft || 0;
    const scrollY = window.scrollY || htmlEl.scrollTop || 0;
    return {
      hostLeft: rect.left + scrollX,
      hostTop: rect.top + scrollY,
      hostW: vw,
    };
  }

  function ensureOverlayRoot() {
    if (overlayRoot && overlayRoot.isConnected) return;
    overlayRoot = document.createElement("div");
    overlayRoot.id = "mb-vi-overlay-root";
    document.documentElement.appendChild(overlayRoot);
    applyPeekClass();
  }

  function applyPeekClass() {
    const peek = showOriginal || altPeeking;
    if (overlayRoot) {
      overlayRoot.classList.toggle("mb-vi-peek", peek);
    }
    for (const host of nestedHosts.values()) {
      host.classList.toggle("mb-vi-peek", peek);
    }
  }

  function ensureToolbar() {
    if (toolbarEl && toolbarEl.isConnected) return;
    toolbarEl = document.createElement("div");
    toolbarEl.id = "mb-vi-toolbar";
    toolbarEl.innerHTML = `
      <button type="button" class="mb-vi-tb-expand" title="Mở thanh điều khiển dịch truyện">VI</button>
      <div class="mb-vi-tb-body">
        <div class="mb-vi-tb-status">
          <span class="mb-vi-tb-dot" aria-hidden="true"></span>
          <span class="mb-vi-tb-count">0/0</span>
        </div>
        <button type="button" class="mb-vi-tb-btn" data-act="translate-all" title="Ép tải &amp; dịch sẵn toàn bộ các trang trong chương">Cả chương</button>
        <span class="mb-vi-tb-sep" aria-hidden="true"></span>
        <div class="mb-vi-tb-seg" role="group" aria-label="Cỡ chữ">
          <button type="button" class="mb-vi-tb-btn mb-vi-tb-font" data-act="font-dec" title="Giảm cỡ chữ">A-</button>
          <button type="button" class="mb-vi-tb-btn mb-vi-tb-font" data-act="font-inc" title="Tăng cỡ chữ">A+</button>
        </div>
        <button type="button" class="mb-vi-tb-btn" data-act="peek" title="Ẩn/Hiện bản dịch để xem ảnh gốc (hoặc giữ phím Alt)">Ẩn</button>
        <button type="button" class="mb-vi-tb-btn" data-act="toggle-margin" title="Bật/Tắt thẻ chĩa ra 2 bên cho các ô dịch khó">Chĩa: Tắt</button>
        <span class="mb-vi-tb-sep" aria-hidden="true"></span>
        <button type="button" class="mb-vi-tb-btn mb-vi-tb-icon" data-act="retranslate" title="Dịch lại trang đang xem">↻</button>
        <button type="button" class="mb-vi-tb-btn mb-vi-tb-icon mb-vi-tb-pro" data-act="retranslate-pro" title="Dịch lại riêng trang này bằng Gemini 3.8 Flash (mượt &amp; chuẩn nhất)">✨</button>
        <button type="button" class="mb-vi-tb-btn mb-vi-tb-off" data-act="toggle" title="Tắt dịch toàn cục (bật lại ở icon VI)">Tắt</button>
        <button type="button" class="mb-vi-tb-btn mb-vi-tb-min" data-act="collapse" title="Thu gọn thanh công cụ">—</button>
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
    } else if (act === "toggle-margin") {
      const nextMargin = !Boolean(settings.showMarginCards);
      settings.showMarginCards = nextMargin;
      updateToolbar();
      relayoutAllPages();
      safeSendMessage({ action: "SAVE_SETTINGS", settings: { showMarginCards: nextMargin } });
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

  function hasConfiguredApiKey() {
    return Boolean(
      (settings.apiKey && settings.apiKey.trim()) ||
      (settings.openaiApiKey && settings.openaiApiKey.trim())
    );
  }

  function updateToolbar() {
    if (!toolbarEl) return;
    toolbarEl.classList.toggle("mb-vi-collapsed", toolbarCollapsed);
    const { total, done, loading, errors } = getCounts();
    const countEl = toolbarEl.querySelector(".mb-vi-tb-count");
    const dotEl = toolbarEl.querySelector(".mb-vi-tb-dot");
    const peekBtn = toolbarEl.querySelector('[data-act="peek"]');

    const activeModel =
      settings.provider === "openai"
        ? settings.openaiModel || "deepseek-v4.1-flash"
        : settings.model;

    if (countEl) {
      const speedSuffix = lastSpeedSec ? ` · ${lastSpeedSec}` : "";
      if (!hasConfiguredApiKey()) {
        countEl.textContent = "Thiếu Key";
      } else {
        countEl.textContent = `${done}/${total}${speedSuffix}`;
      }
      if (lastErrorText && errors > 0) {
        countEl.title = lastErrorText;
      } else {
        countEl.title =
          `Model: ${activeModel} | Đã dịch ${done}/${total} trang` +
          (loading ? `, đang chờ ${loading}` : "") +
          (lastSpeedSec ? ` (tốc độ: ${lastSpeedSec}/trang)` : "");
      }
    }

    if (dotEl) {
      dotEl.className = "mb-vi-tb-dot";
      if (!hasConfiguredApiKey() || (errors > 0 && done === 0)) dotEl.classList.add("is-error");
      else if (activeCount > 0) dotEl.classList.add("is-busy");
      else if (done > 0) dotEl.classList.add("is-ready");
    }

    if (peekBtn) {
      peekBtn.classList.toggle("is-active", showOriginal);
      peekBtn.textContent = showOriginal ? "Hiện" : "Ẩn";
    }

    const marginBtn = toolbarEl.querySelector('[data-act="toggle-margin"]');
    if (marginBtn) {
      const on = Boolean(settings.showMarginCards);
      marginBtn.classList.toggle("is-active", on);
      marginBtn.textContent = on ? "Chĩa: Bật" : "Chĩa: Tắt";
      marginBtn.title = on
        ? "Đang BẬT thẻ chĩa ra cho ô khó — bấm để chuyển về Chỉ chèn chữ"
        : "Đang ở chế độ Chỉ chèn chữ — bấm để BẬT thẻ chĩa ra cho ô khó";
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
    const scrollContainer = findScrollContainer(el);
    const host = getAnchorHost(scrollContainer);
    const container = document.createElement("div");
    container.className = "mb-vi-page";
    host.appendChild(container);
    return {
      el,
      src,
      scrollContainer,
      container,
      items: [],
      status: "idle", // "idle" | "queued" | "loading" | "done" | "error"
      error: "",
      lastWidth: 0,
      lastHeight: 0,
      lastDocLeft: 0,
      lastDocTop: 0,
      lastVw: 0,
      forceRefresh: false,
      forceManual: false,
      overrideModel: "",
      startedAt: 0,
      badgeEl: null,
      lastScrollX: 0,
      hasMarginCards: false,
    };
  }

  function resetEntry(entry, newSrc) {
    entry.src = newSrc;
    entry.items = [];
    entry.status = "idle";
    entry.error = "";
    entry.lastWidth = 0;
    entry.lastHeight = 0;
    entry.lastDocLeft = 0;
    entry.lastDocTop = 0;
    entry.lastVw = 0;
    entry.forceRefresh = false;
    entry.forceManual = false;
    entry.overrideModel = "";
    entry.startedAt = 0;
    entry.container.className = "mb-vi-page";
    entry.container.innerHTML = "";
    entry.badgeEl = null;
    entry.lastScrollX = 0;
    entry.hasMarginCards = false;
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
    if (removed) {
      for (const [sc, host] of nestedHosts.entries()) {
        if (!sc.isConnected || host.childElementCount === 0) {
          host.remove();
          nestedHosts.delete(sc);
        }
      }
      updateToolbar();
    }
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

  function getMangaKeyHint() {
    try {
      const p = location.pathname || "";
      let slug = "";
      const mTitle = p.match(/\/title\/([^/]+)/i);
      const mRead = p.match(/\/read\/([^/]+)/i);
      if (mTitle) {
        slug = mTitle[1].replace(/^[a-z0-9]{4,8}-/i, "");
      } else if (mRead) {
        slug = mRead[1].replace(/\.[a-z0-9]{4,8}$/i, "");
      } else {
        slug = getChapterTitleHint().replace(/\b(?:chapter|chap|ch|vol|volume|episode|ep)\s*\d+.*$/i, "");
      }
      return String(slug || "")
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 80);
    } catch (_) {
      return "";
    }
  }

  function getMangaTitleHint() {
    try {
      const domSelectors = [
        '.manga-title',
        'header h1',
        'h1.title',
        'a[href*="/title/"]',
        'a[href*="/manga/"]',
      ];
      for (const sel of domSelectors) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const txt = String(el.textContent || "")
          .replace(/\b(?:chapter|chap|ch|vol|volume|episode|ep)\s*\d+(?:\.\d+)?.*$/i, "")
          .replace(/\s+/g, " ")
          .trim();
        if (
          txt.length >= 3 &&
          txt.length <= 120 &&
          !/^(?:home|manga|titles?|chapters?|read|back|next|prev|mangafire|mangaball)$/i.test(txt)
        ) {
          return txt;
        }
      }
      const p = location.pathname || "";
      const mTitle = p.match(/\/title\/([^/]+)/i);
      const mRead = p.match(/\/read\/([^/]+)/i);
      if (mTitle) {
        const cleaned = mTitle[1].replace(/^[a-z0-9]{4,8}-/i, "").replace(/[-_]+/g, " ").trim();
        if (cleaned.length >= 3) return cleaned.slice(0, 140);
      } else if (mRead) {
        const cleaned = mRead[1].replace(/\.[a-z0-9]{4,8}$/i, "").replace(/[-_]+/g, " ").trim();
        if (cleaned.length >= 3) return cleaned.slice(0, 140);
      }
    } catch (_) {}
    return getChapterTitleHint()
      .replace(/\b(?:chapter|chap|ch|vol|volume|episode|ep)\s*\d+(?:\.\d+)?.*$/i, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 140);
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
          const sp = String(it.sp || "").trim().replace(/\s+/g, " ");
          const tag = sp ? `[${sp}] ` : "";
          lines.push(src ? `${tag}${src} => ${vi}` : `${tag}${vi}`);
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
      const mangaKey = getMangaKeyHint();
      const mangaTitle = getMangaTitleHint();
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
        mangaKey,
        mangaTitle,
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
        if (res.warning) {
          showEntryBadge(entry, `${res.warning} (bấm để dịch lại)`, "error", () => {
            enqueueEntry(entry, true);
          });
        }
        requestAnimationFrame(() => {
          if (entry.el.isConnected && entry.status === "done") {
            syncEntryRect(entry);
          }
        });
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
    if (bw < 16 || bh < 13) return { fits: false, size: minPx };

    const cs = window.getComputedStyle(boxEl);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const availW = Math.max(8, bw - padX);
    const availH = Math.max(8, bh - padY);

    let lo = minPx;
    let hi = Math.max(minPx, maxPx);
    let best = minPx;
    let foundFit = false;

    for (let step = 0; step < 12 && hi - lo > 0.35; step++) {
      const mid = (lo + hi) / 2;
      textEl.style.fontSize = `${mid.toFixed(2)}px`;
      const sw = textEl.scrollWidth;
      const sh = Math.max(textEl.offsetHeight, textEl.scrollHeight);
      if (sw <= availW + 0.5 && sh <= availH + 0.5) {
        best = mid;
        lo = mid;
        foundFit = true;
      } else {
        hi = mid;
      }
    }

    textEl.style.fontSize = `${best.toFixed(2)}px`;
    if (foundFit) return { fits: true, size: best };
    // Allow at most 1.5px/2.0px subpixel tolerance without clipping Vietnamese diacritics or edge letters
    const finalW = textEl.scrollWidth;
    const finalH = Math.max(textEl.offsetHeight, textEl.scrollHeight);
    const ok = finalW <= availW + 1.5 && finalH <= availH + 2.0;
    return { fits: ok, size: best };
  }

  function renderHybridPage(entry) {
    entry.container.className = "mb-vi-page mb-vi-hybrid-page mb-vi-margin-page";
    entry.container.innerHTML = "";
    entry.badgeEl = null;

    const rawRect = getRenderedImageRect(entry.el);
    if (rawRect.width < 10 || rawRect.height < 10) {
      entry.container.style.display = "none";
      return;
    }

    const { hostLeft, hostTop, hostW } = getHostCoords(entry, rawRect);
    const rect = {
      left: hostLeft,
      top: 0,
      right: hostLeft + rawRect.width,
      bottom: rawRect.height,
      width: rawRect.width,
      height: rawRect.height,
    };
    const vw = hostW;

    entry.lastDocLeft = hostLeft;
    entry.lastDocTop = hostTop;
    entry.lastWidth = rect.width;
    entry.lastHeight = rect.height;
    entry.lastVw = vw;
    entry.hasMarginCards = false;

    entry.container.style.display = "block";
    entry.container.style.width = `${vw}px`;
    entry.container.style.height = `${rect.height}px`;
    entry.container.style.left = "0px";
    entry.container.style.top = `${hostTop.toFixed(2)}px`;
    entry.container.style.transform = "";

    const items = Array.isArray(entry.items) ? entry.items : [];
    if (items.length === 0) return;

    // Scale font proportionally to page width; keep A-/A+ tied to margin cards
    // while preventing marginFontSize=11 from shrinking in-bubble text below readable cap-height!
    const userFontSetting = Math.min(20, Math.max(11, Number(settings.marginFontSize) || 13.5));
    const userScale = userFontSetting / 13.5;
    const inlineUserScale = Math.max(0.95, Math.min(1.45, userScale));
    const isDoubleSpread = rect.width > rect.height * 1.15;
    const normRectW = isDoubleSpread ? rect.width / 2 : rect.width;
    const baseInlinePx = Math.min(28, Math.max(14.0, normRectW * 0.0238 * inlineUserScale));
    const inlineMinPx = Math.max(10.0, Math.min(13.5, baseInlinePx * 0.68));
    const inlineMaxPx = Math.min(60, Math.max(28, normRectW * 0.074 * inlineUserScale));
    const cardFontPx = Math.min(19.0, Math.max(11.0, Math.round(userFontSetting * 10) / 10));

    const getItemFontSpec = (item, bw, bh) => {
      const trimmed = String(item.vi || "").trim();
      const charLen = trimmed.length;
      const isShout = /[!?]{2,}|!$|\?!/.test(trimmed) && charLen <= 18;
      const origRatio = Number(item.origFontRatio) || 0;
      const origTargetPx = origRatio > 0 ? origRatio * normRectW * 1.05 * inlineUserScale : 0;

      let targetPx = baseInlinePx * 1.22;
      let isDramatic = false;
      let isBold = false;

      if (origTargetPx > 0) {
        const rel = origTargetPx / baseInlinePx;
        if (rel >= 1.28) {
          targetPx = Math.min(inlineMaxPx, baseInlinePx * Math.min(2.65, rel));
          isDramatic = true;
          isBold = rel >= 1.38;
        } else if (isShout && charLen <= 10) {
          targetPx = baseInlinePx * 1.26;
        }
      } else if (isShout && charLen <= 10) {
        targetPx = baseInlinePx * 1.26;
      }

      const dimCap = Math.max(inlineMinPx, Math.min(bh * 0.54, bw * 0.46));
      const wrapTallDramatic = isDramatic && bh > bw * 1.12 && charLen <= 26;
      return {
        maxPx: Math.max(inlineMinPx, Math.min(inlineMaxPx, targetPx, dimCap)),
        isDramatic,
        isBold,
        wrapTallDramatic,
      };
    };

    const useMarginCards = Boolean(settings.showMarginCards);
    const marginItems = [];
    const inlineDrafts = [];
    const fittedInlineNodes = [];

    const clampFloatRect = (cx, cy, w, h) => {
      const minX = rect.left + 4;
      const maxX = Math.max(minX, rect.right - 4);
      const minY = 4;
      const maxY = Math.max(minY, rect.height - 4);
      const clampedW = Math.min(w, Math.max(24, maxX - minX));
      const clampedH = Math.min(h, Math.max(18, maxY - minY));
      let x1 = cx - clampedW / 2;
      let y1 = cy - clampedH / 2;
      if (x1 < minX) x1 = minX;
      if (x1 + clampedW > maxX) x1 = maxX - clampedW;
      if (y1 < minY) y1 = minY;
      if (y1 + clampedH > maxY) y1 = maxY - clampedH;
      return { x1, y1, x2: x1 + clampedW, y2: y1 + clampedH };
    };

    const buildFloatDraft = (item, rawBw, rawBh, rawCx, rawCy) => {
      const charLen = String(item.vi || "").trim().length;
      const maxFloatW = Math.min(Math.max(40, rect.width - 12), Math.max(110, normRectW * 0.44));
      const maxFloatH = Math.min(Math.max(28, rect.height - 12), Math.max(44, rect.height * 0.34));
      const targetW = Math.min(
        maxFloatW,
        Math.max(rawBw, Math.min(210, Math.max(64, Math.sqrt(Math.max(4, charLen)) * baseInlinePx * 1.48)))
      );
      const charsPerLine = Math.max(7, Math.floor((targetW - 10) / (baseInlinePx * 0.56)));
      const estLines = Math.max(1, Math.ceil(charLen / charsPerLine));
      const targetH = Math.min(maxFloatH, Math.max(rawBh, Math.ceil(estLines * baseInlinePx * 1.26) + 10));
      const r = clampFloatRect(rawCx, rawCy, targetW, targetH);
      return {
        item,
        hasPoly: false,
        isFloat: true,
        x1: r.x1,
        y1: r.y1,
        x2: r.x2,
        y2: r.y2,
        origX1: r.x1,
        origY1: r.y1,
        origX2: r.x2,
        origY2: r.y2,
      };
    };

    // Pass 1a: Collect candidate inline boxes
    for (const item of items) {
      const hasBox = Array.isArray(item.box_2d) && item.box_2d.length === 4;
      const hasPt = Array.isArray(item.p) && item.p.length === 2;
      if (!hasBox) {
        if (useMarginCards) {
          marginItems.push(item);
        } else if (hasPt) {
          const py = Number(item.p[0]);
          const px = Number(item.p[1]);
          if (Number.isFinite(py) && Number.isFinite(px)) {
            const cx = rect.left + (px / 1000) * rect.width;
            const cy = (py / 1000) * rect.height;
            inlineDrafts.push(buildFloatDraft(item, 0, 0, cx, cy));
          }
        }
        continue;
      }

      const hasPoly = Array.isArray(item.poly) && item.poly.length >= 6;
      const layoutBox =
        hasPoly && Array.isArray(item.text_box) && item.text_box.length === 4
          ? item.text_box
          : item.box_2d;

      const [ymin, xmin, ymax, xmax] = layoutBox.map(Number);
      if (![ymin, xmin, ymax, xmax].every(Number.isFinite)) {
        if (useMarginCards) marginItems.push(item);
        continue;
      }
      const rawBx = rect.left + (xmin / 1000) * rect.width;
      const rawBy = (ymin / 1000) * rect.height;
      const rawBw = ((xmax - xmin) / 1000) * rect.width;
      const rawBh = ((ymax - ymin) / 1000) * rect.height;
      const rawCx = rawBx + rawBw / 2;
      const rawCy = rawBy + rawBh / 2;

      if (useMarginCards) {
        // Strict verified-bubble gate when margin callouts are enabled:
        // difficult / unverified / over-art / SFX / tiny boxes go straight to margin cards!
        const isStrictInline =
          !item.outside && item.type !== "sfx" && hasPoly && rawBw >= 28 && rawBh >= 20;
        if (!isStrictInline) {
          marginItems.push(item);
          continue;
        }
      } else {
        // Inline-only mode: keep verified bubbles as-is; upgrade everything else into compact inline pills
        const isVerifiedInline =
          !item.outside && item.type !== "sfx" && rawBw >= (hasPoly ? 22 : 26) && rawBh >= (hasPoly ? 16 : 18);
        if (!isVerifiedInline) {
          inlineDrafts.push(buildFloatDraft(item, rawBw, rawBh, rawCx, rawCy));
          continue;
        }
      }

      const pad = hasPoly ? 0 : 1;
      const x1 = Math.max(rect.left, rawBx - pad);
      const y1 = Math.max(0, rawBy - pad);
      const x2 = Math.min(rect.right, rawBx + rawBw + pad);
      const y2 = Math.min(rect.height, rawBy + rawBh + pad);
      inlineDrafts.push({
        item,
        hasPoly,
        isFloat: false,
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
      const nudgeFloatAway = (flt, fixed) => {
        const fw = flt.x2 - flt.x1;
        const fh = flt.y2 - flt.y1;
        const gap = 3;
        const cands = [
          { dx: 0, dy: fixed.y1 - gap - flt.y2 }, // up
          { dx: 0, dy: fixed.y2 + gap - flt.y1 }, // down
          { dx: fixed.x1 - gap - flt.x2, dy: 0 }, // left
          { dx: fixed.x2 + gap - flt.x1, dy: 0 }, // right
        ];
        const minX = rect.left + 4;
        const maxX = Math.max(minX, rect.right - 4);
        const minY = 4;
        const maxY = Math.max(minY, rect.height - 4);
        let best = null;
        let bestCost = Infinity;
        for (const c of cands) {
          const nx1 = flt.x1 + c.dx;
          const ny1 = flt.y1 + c.dy;
          const nx2 = nx1 + fw;
          const ny2 = ny1 + fh;
          const outPen =
            Math.max(0, minX - nx1) +
            Math.max(0, nx2 - maxX) +
            Math.max(0, minY - ny1) +
            Math.max(0, ny2 - maxY);
          const dist = Math.hypot(c.dx, c.dy);
          const vertBonus = c.dx === 0 ? 0.92 : 1.0;
          const cost = dist * vertBonus + outPen * 4;
          if (cost < bestCost) {
            bestCost = cost;
            best = clampFloatRect(nx1 + fw / 2, ny1 + fh / 2, fw, fh);
          }
        }
        if (best) {
          flt.x1 = best.x1;
          flt.y1 = best.y1;
          flt.x2 = best.x2;
          flt.y2 = best.y2;
        }
      };

      for (let iter = 0; iter < 3; iter++) {
        for (let i = 0; i < drafts.length; i++) {
          for (let j = i + 1; j < drafts.length; j++) {
            const a = drafts[i];
            const b = drafts[j];
            const ix1 = Math.max(a.x1, b.x1);
            const ix2 = Math.min(a.x2, b.x2);
            const iy1 = Math.max(a.y1, b.y1);
            const iy2 = Math.min(a.y2, b.y2);
            if (ix2 <= ix1 || iy2 <= iy1) continue;

            // Priority: never shrink or push a verified speech bubble for a floating pill
            if (a.isFloat !== b.isFloat) {
              const flt = a.isFloat ? a : b;
              const fixed = a.isFloat ? b : a;
              nudgeFloatAway(flt, fixed);
              continue;
            }

            if (a.isFloat && b.isFloat) {
              const pushY = (iy2 - iy1) / 2 + 2;
              const acy = (a.y1 + a.y2) / 2;
              const bcy = (b.y1 + b.y2) / 2;
              const upper = acy <= bcy ? a : b;
              const lower = upper === a ? b : a;
              const upR = clampFloatRect((upper.x1 + upper.x2) / 2, (upper.y1 + upper.y2) / 2 - pushY, upper.x2 - upper.x1, upper.y2 - upper.y1);
              const loR = clampFloatRect((lower.x1 + lower.x2) / 2, (lower.y1 + lower.y2) / 2 + pushY, lower.x2 - lower.x1, lower.y2 - lower.y1);
              upper.x1 = upR.x1; upper.y1 = upR.y1; upper.x2 = upR.x2; upper.y2 = upR.y2;
              lower.x1 = loR.x1; lower.y1 = loR.y1; lower.x2 = loR.x2; lower.y2 = loR.y2;
              continue;
            }

            const ovW = ix2 - ix1;
            const ovH = iy2 - iy1;
            const ovArea = ovW * ovH;
            const areaA = Math.max(1, (a.x2 - a.x1) * (a.y2 - a.y1));
            const areaB = Math.max(1, (b.x2 - b.x1) * (b.y2 - b.y1));
            const minArea = Math.min(areaA, areaB);
            const maxArea = Math.max(areaA, areaB);

            // Containment-aware trim: when a huge box encloses a smaller lobe, trim ONLY the big box
            // to its largest non-overlapping remainder so the smaller lobe stays 100% spacious and intact!
            if (ovArea / minArea >= 0.45 && maxArea >= minArea * 1.45) {
              const big = areaA >= areaB ? a : b;
              const small = big === a ? b : a;
              const cands = [
                { x1: big.x1, y1: big.y1, x2: small.x1 - 2, y2: big.y2 },
                { x1: small.x2 + 2, y1: big.y1, x2: big.x2, y2: big.y2 },
                { x1: big.x1, y1: big.y1, x2: big.x2, y2: small.y1 - 2 },
                { x1: big.x1, y1: small.y2 + 2, x2: big.x2, y2: big.y2 },
              ];
              let bestCand = null;
              let bestCandArea = 0;
              for (const cd of cands) {
                const cw = cd.x2 - cd.x1;
                const ch = cd.y2 - cd.y1;
                if (cw >= 36 && ch >= 26 && cw * ch > bestCandArea) {
                  bestCandArea = cw * ch;
                  bestCand = cd;
                }
              }
              if (bestCand) {
                big.x1 = bestCand.x1;
                big.y1 = bestCand.y1;
                big.x2 = bestCand.x2;
                big.y2 = bestCand.y2;
                continue;
              }
            }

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

    // Pass 1c: Render resolved non-overlapping inline layers (exact polygon mask + text wrap, float pills, or oval box fallback)
    for (const draft of inlineDrafts) {
      const { item, hasPoly, isFloat } = draft;
      const bw = draft.x2 - draft.x1;
      const bh = draft.y2 - draft.y1;

      if (isFloat) {
        const bgColor = item.bgColor || (item.dark ? "#0a0a0c" : "#ffffff");
        const isDarkFloat =
          Boolean(item.dark) ||
          (typeof bgColor === "string" && /#0|#1|rgb\(\s*[0-8]?\d\s*,/i.test(bgColor));
        const box = document.createElement("div");
        box.className =
          `mb-vi-inline-box mb-vi-inline-float mb-vi-inline-${item.type || "speech"}` +
          (isDarkFloat ? " is-dark" : "");
        box.style.left = `${draft.x1.toFixed(1)}px`;
        box.style.top = `${draft.y1.toFixed(1)}px`;
        box.style.width = `${Math.max(24, bw).toFixed(1)}px`;
        box.style.height = `${Math.max(18, bh).toFixed(1)}px`;
        if (item.src) box.title = `Gốc: ${item.src}`;

        const span = document.createElement("span");
        span.className = "mb-vi-inline-text";
        span.textContent = item.vi;
        box.appendChild(span);
        entry.container.appendChild(box);

        const floatFontSpec = getItemFontSpec(item, Math.max(24, bw), Math.max(18, bh));
        const floatMaxPx = Math.min(floatFontSpec.maxPx, baseInlinePx * 1.25);
        const floatMinPx = Math.max(9.5, inlineMinPx - 0.8);
        let fitRes = autoFitInlineText(box, span, floatMinPx, Math.max(floatMinPx, floatMaxPx));

        if (!fitRes.fits) {
          const cx = draft.x1 + bw / 2;
          const cy = draft.y1 + bh / 2;
          const maxExpW = Math.min(Math.max(60, rect.width - 12), Math.max(140, normRectW * 0.50));
          const maxExpH = Math.min(Math.max(40, rect.height - 12), Math.max(64, rect.height * 0.38));
          const steps = [
            { wf: 1.22, hf: 1.22, lh: "1.10", minP: Math.max(9.2, floatMinPx - 0.4) },
            { wf: 1.45, hf: 1.45, lh: "1.08", minP: 8.8 },
          ];
          for (const st of steps) {
            const ew = Math.min(maxExpW, Math.max(bw, bw * st.wf));
            const eh = Math.min(maxExpH, Math.max(bh, bh * st.hf));
            const r = clampFloatRect(cx, cy, ew, eh);
            box.style.left = `${r.x1.toFixed(1)}px`;
            box.style.top = `${r.y1.toFixed(1)}px`;
            box.style.width = `${(r.x2 - r.x1).toFixed(1)}px`;
            box.style.height = `${(r.y2 - r.y1).toFixed(1)}px`;
            box.style.lineHeight = st.lh;
            fitRes = autoFitInlineText(box, span, st.minP, Math.max(st.minP, floatMaxPx));
            if (fitRes.fits) break;
          }
        }
        fittedInlineNodes.push({ span, size: fitRes.size, isDramatic: floatFontSpec.isDramatic });
        continue;
      }

      if (bw < (hasPoly ? 20 : 24) || bh < (hasPoly ? 14 : 16)) {
        if (useMarginCards) marginItems.push(item);
        continue;
      }

      const bgColor = item.bgColor || (item.dark ? "#0a0a0c" : "#ffffff");
      const textColor = item.textColor || (item.dark ? "#f8fafc" : "#111111");
      const isGradientBg = typeof bgColor === "string" && bgColor.includes("gradient(");
      const fontSpec = getItemFontSpec(item, bw, bh);
      const applySpanStyle = (spanEl) => {
        if (fontSpec.isBold) spanEl.style.fontWeight = "700";
        if (fontSpec.wrapTallDramatic) spanEl.style.maxWidth = "88%";
        if (item.textShadow) spanEl.style.textShadow = item.textShadow;
      };
      const fitWithWrapFallback = (wrapEl, spanEl, isVerifiedBubble = false) => {
        applySpanStyle(spanEl);
        const isNarrowVertBubble = isVerifiedBubble && bw <= 58 && bh >= bw * 2.0;
        const effMin = isNarrowVertBubble
          ? Math.max(8.5, inlineMinPx - 2.0)
          : isVerifiedBubble
            ? Math.max(9.0, inlineMinPx - 1.5)
            : inlineMinPx;
        let res = autoFitInlineText(wrapEl, spanEl, effMin, fontSpec.maxPx);
        if (!res.fits && fontSpec.wrapTallDramatic) {
          spanEl.style.maxWidth = "100%";
          res = autoFitInlineText(wrapEl, spanEl, effMin, fontSpec.maxPx);
        }
        if (!res.fits && isVerifiedBubble) {
          wrapEl.style.lineHeight = "1.06";
          res = autoFitInlineText(wrapEl, spanEl, effMin, Math.max(effMin, fontSpec.maxPx));
        }
        return res;
      };

      if (hasPoly) {
        let pts = item.poly.map(([px, py]) => [
          rect.left + (Number(px) / 1000) * rect.width,
          (Number(py) / 1000) * rect.height,
        ]);
        const trimL = draft.x1 > draft.origX1 + 1;
        const trimR = draft.x2 < draft.origX2 - 1;
        const trimT = draft.y1 > draft.origY1 + 1;
        const trimB = draft.y2 < draft.origY2 - 1;
        if (trimL || trimR || trimT || trimB) {
          pts = pts.map(([x, y]) => {
            let nx = x;
            let ny = y;
            if (trimL) nx = Math.max(draft.x1 - 3, nx);
            if (trimR) nx = Math.min(draft.x2 + 3, nx);
            if (trimT) ny = Math.max(draft.y1 - 3, ny);
            if (trimB) ny = Math.min(draft.y2 + 3, ny);
            return [nx, ny];
          });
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
          if (isGradientBg) {
            mask.style.background = bgColor;
          } else {
            mask.style.backgroundColor = bgColor;
          }
          mask.style.clipPath = `polygon(${polyStr})`;

          const textWrap = document.createElement("div");
          textWrap.className = `mb-vi-inline-text-wrap mb-vi-inline-${item.type || "speech"}`;
          textWrap.style.left = `${draft.x1.toFixed(1)}px`;
          textWrap.style.top = `${draft.y1.toFixed(1)}px`;
          textWrap.style.width = `${bw.toFixed(1)}px`;
          textWrap.style.height = `${bh.toFixed(1)}px`;
          if (isGradientBg) {
            textWrap.style.background = "transparent";
          } else {
            textWrap.style.backgroundColor = bgColor;
          }
          textWrap.style.color = textColor;

          const span = document.createElement("span");
          span.className = "mb-vi-inline-text";
          span.textContent = item.vi;
          textWrap.appendChild(span);

          entry.container.appendChild(mask);
          entry.container.appendChild(textWrap);

          let finalFit = fitWithWrapFallback(textWrap, span, true);

          // Self-healing inner-polygon retry: if text_box got squished inside a spacious bubble mask polygon,
          // safely expand strictly inside pts (verified by 8-point ray-casting + zero neighbor overlap)
          if ((!finalFit.fits || finalFit.size < baseInlinePx * 0.84 || (bh < pmh * 0.36 && pmh >= 60)) && pmw >= 42 && pmh >= 44) {
            const pointInPoly = (px, py) => {
              let inside = false;
              for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
                const xi = pts[i][0];
                const yi = pts[i][1];
                const xj = pts[j][0];
                const yj = pts[j][1];
                if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi) {
                  inside = !inside;
                }
              }
              return inside;
            };
            const polySpanAtY = (yVal) => {
              let minX = Infinity;
              let maxX = -Infinity;
              for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
                const x1 = pts[j][0];
                const y1 = pts[j][1];
                const x2 = pts[i][0];
                const y2 = pts[i][1];
                if ((y1 <= yVal && y2 >= yVal) || (y2 <= yVal && y1 >= yVal)) {
                  const dy = y2 - y1;
                  if (Math.abs(dy) < 1e-6) {
                    if (x1 < minX) minX = x1;
                    if (x1 > maxX) maxX = x1;
                    if (x2 < minX) minX = x2;
                    if (x2 > maxX) maxX = x2;
                  } else {
                    const ix = x1 + ((yVal - y1) / dy) * (x2 - x1);
                    if (ix < minX) minX = ix;
                    if (ix > maxX) maxX = ix;
                  }
                }
              }
              return maxX > minX ? [minX, maxX] : null;
            };
            const rectSafeInsidePoly = (rx1, ry1, rx2, ry2) => {
              const mx = (rx1 + rx2) / 2;
              const my = (ry1 + ry2) / 2;
              const samples = [
                [rx1, ry1], [mx, ry1], [rx2, ry1],
                [rx1, my], [rx2, my],
                [rx1, ry2], [mx, ry2], [rx2, ry2],
              ];
              return samples.every(([sx, sy]) => pointInPoly(sx, sy));
            };
            const overlapsNeighbor = (rx1, ry1, rx2, ry2) => {
              for (const other of inlineDrafts) {
                if (other === draft) continue;
                if (rx1 < other.x2 + 2 && rx2 > other.x1 - 2 && ry1 < other.y2 + 2 && ry2 > other.y1 - 2) {
                  return true;
                }
              }
              return false;
            };

            const origWrapStyle = {
              left: textWrap.style.left,
              top: textWrap.style.top,
              width: textWrap.style.width,
              height: textWrap.style.height,
              lineHeight: textWrap.style.lineHeight,
              fontSize: span.style.fontSize,
              maxWidth: span.style.maxWidth,
              fontWeight: span.style.fontWeight,
            };
            const candidateRects = [];
            const presets = [
              [0.06, 0.08],
              [0.12, 0.16],
              [0.10, 0.22],
              [0.18, 0.12],
              [0.16, 0.20],
            ];
            for (const [fx, fy] of presets) {
              candidateRects.push([
                pMinX + pmw * fx,
                pMinY + pmh * fy,
                pMaxX - pmw * fx,
                pMaxY - pmh * fy,
              ]);
            }
            const bands = [
              [0.08, 0.92],
              [0.12, 0.88],
              [0.16, 0.84],
              [0.10, 0.76],
              [0.24, 0.90],
              [0.06, 0.68],
              [0.32, 0.94],
            ];
            for (const [fTop, fBot] of bands) {
              const ay1 = pMinY + pmh * fTop;
              const ay2 = pMinY + pmh * fBot;
              const spT = polySpanAtY(ay1);
              const spM = polySpanAtY((ay1 + ay2) / 2);
              const spB = polySpanAtY(ay2);
              if (!spT || !spM || !spB) continue;
              const ax1 = Math.max(spT[0], spM[0], spB[0]) + 3;
              const ax2 = Math.min(spT[1], spM[1], spB[1]) - 3;
              if (ax2 - ax1 >= 36 && ay2 - ay1 >= 28) {
                candidateRects.push([ax1, ay1, ax2, ay2]);
              }
            }

            let bestAlt = null;
            for (const [ax1, ay1, ax2, ay2] of candidateRects) {
              const aw = ax2 - ax1;
              const ah = ay2 - ay1;
              if (aw <= bw + 6 && ah <= bh + 6) continue;
              if (aw < 36 || ah < 28) continue;
              if (!rectSafeInsidePoly(ax1 + 2, ay1 + 2, ax2 - 2, ay2 - 2)) continue;
              if (overlapsNeighbor(ax1, ay1, ax2, ay2)) continue;
              textWrap.style.left = `${ax1.toFixed(1)}px`;
              textWrap.style.top = `${ay1.toFixed(1)}px`;
              textWrap.style.width = `${aw.toFixed(1)}px`;
              textWrap.style.height = `${ah.toFixed(1)}px`;
              textWrap.style.lineHeight = "";
              span.style.maxWidth = "";
              const altSpec = getItemFontSpec(item, aw, ah);
              const effMin = Math.max(9.0, inlineMinPx - 1.5);
              const altRes = autoFitInlineText(textWrap, span, effMin, altSpec.maxPx);
              const betterThanBase = !finalFit.fits ? altRes.fits : altRes.fits && altRes.size >= finalFit.size + 1.5;
              if (betterThanBase && (!bestAlt || altRes.size >= bestAlt.res.size + 0.2)) {
                bestAlt = {
                  res: altRes,
                  spec: altSpec,
                  rect: { x1: ax1, y1: ay1, x2: ax2, y2: ay2 },
                  fontSize: span.style.fontSize,
                };
              }
            }
            if (bestAlt) {
              finalFit = bestAlt.res;
              draft.x1 = bestAlt.rect.x1;
              draft.y1 = bestAlt.rect.y1;
              draft.x2 = bestAlt.rect.x2;
              draft.y2 = bestAlt.rect.y2;
              textWrap.style.left = `${bestAlt.rect.x1.toFixed(1)}px`;
              textWrap.style.top = `${bestAlt.rect.y1.toFixed(1)}px`;
              textWrap.style.width = `${(bestAlt.rect.x2 - bestAlt.rect.x1).toFixed(1)}px`;
              textWrap.style.height = `${(bestAlt.rect.y2 - bestAlt.rect.y1).toFixed(1)}px`;
              textWrap.style.lineHeight = "";
              span.style.fontSize = bestAlt.fontSize;
              span.style.fontWeight = bestAlt.spec.isBold ? "700" : "";
              span.style.maxWidth = bestAlt.spec.wrapTallDramatic ? "88%" : "";
            } else {
              textWrap.style.left = origWrapStyle.left;
              textWrap.style.top = origWrapStyle.top;
              textWrap.style.width = origWrapStyle.width;
              textWrap.style.height = origWrapStyle.height;
              textWrap.style.lineHeight = origWrapStyle.lineHeight;
              span.style.fontSize = origWrapStyle.fontSize;
              span.style.maxWidth = origWrapStyle.maxWidth;
              span.style.fontWeight = origWrapStyle.fontWeight;
            }
          }

          if (!finalFit.fits) {
            if (useMarginCards) {
              mask.remove();
              textWrap.remove();
              marginItems.push(item);
            } else {
              textWrap.style.lineHeight = "1.05";
              textWrap.style.padding = "0 1px";
              const tightMin = Math.max(8.2, inlineMinPx - 2.3);
              finalFit = autoFitInlineText(textWrap, span, tightMin, Math.max(tightMin, fontSpec.maxPx));
              if (!finalFit.fits) {
                const cx = draft.x1 + bw / 2;
                const cy = draft.y1 + bh / 2;
                const r = clampFloatRect(cx, cy, bw * 1.24, bh * 1.20);
                textWrap.style.left = `${r.x1.toFixed(1)}px`;
                textWrap.style.top = `${r.y1.toFixed(1)}px`;
                textWrap.style.width = `${(r.x2 - r.x1).toFixed(1)}px`;
                textWrap.style.height = `${(r.y2 - r.y1).toFixed(1)}px`;
                textWrap.style.borderRadius = "9px";
                textWrap.style.boxShadow = "0 2px 8px rgba(0, 0, 0, 0.16)";
                if (isGradientBg) textWrap.style.background = bgColor;
                finalFit = autoFitInlineText(textWrap, span, 8.0, Math.max(8.0, fontSpec.maxPx));
              }
              fittedInlineNodes.push({ span, size: finalFit.size, isDramatic: fontSpec.isDramatic });
            }
          } else {
            fittedInlineNodes.push({ span, size: finalFit.size, isDramatic: fontSpec.isDramatic });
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
      if (isGradientBg) {
        box.style.background = bgColor;
      } else {
        box.style.backgroundColor = bgColor;
        box.style.boxShadow = `0 0 1.5px 0.5px ${bgColor}`;
      }
      box.style.color = textColor;

      const span = document.createElement("span");
      span.className = "mb-vi-inline-text";
      span.textContent = item.vi;
      box.appendChild(span);
      entry.container.appendChild(box);

      let fitRes = fitWithWrapFallback(box, span, false);
      if (!fitRes.fits) {
        if (useMarginCards) {
          box.remove();
          marginItems.push(item);
        } else {
          box.style.lineHeight = "1.05";
          box.style.padding = "0 1px";
          const tightMin = Math.max(8.2, inlineMinPx - 2.3);
          fitRes = autoFitInlineText(box, span, tightMin, Math.max(tightMin, fontSpec.maxPx));
          if (!fitRes.fits) {
            const cx = draft.x1 + bw / 2;
            const cy = draft.y1 + bh / 2;
            const r = clampFloatRect(cx, cy, bw * 1.24, bh * 1.20);
            box.style.left = `${r.x1.toFixed(1)}px`;
            box.style.top = `${r.y1.toFixed(1)}px`;
            box.style.width = `${(r.x2 - r.x1).toFixed(1)}px`;
            box.style.height = `${(r.y2 - r.y1).toFixed(1)}px`;
            box.style.borderRadius = "9px";
            box.style.boxShadow = "0 2px 8px rgba(0, 0, 0, 0.16)";
            fitRes = autoFitInlineText(box, span, 8.0, Math.max(8.0, fontSpec.maxPx));
          }
          fittedInlineNodes.push({ span, size: fitRes.size, isDramatic: fontSpec.isDramatic });
        }
      } else {
        fittedInlineNodes.push({ span, size: fitRes.size, isDramatic: fontSpec.isDramatic });
      }
    }

    // Pass 1d: Harmonize normal dialogue bubbles using 75th percentile so spacious ovals stay BIG & balanced
    const normalNodes = fittedInlineNodes.filter((n) => !n.isDramatic && n.size >= baseInlinePx * 0.82);
    if (normalNodes.length >= 3) {
      const sortedSizes = normalNodes.map((n) => n.size).sort((a, b) => a - b);
      const p75 = sortedSizes[Math.min(sortedSizes.length - 1, Math.floor(sortedSizes.length * 0.75))];
      const maxHarmonized = Math.max(baseInlinePx * 1.08, p75 * 1.12);
      for (const node of normalNodes) {
        if (node.size > maxHarmonized) {
          node.span.style.fontSize = `${maxHarmonized.toFixed(2)}px`;
        }
      }
    }

    // Pass 2: Place over-art / SFX / cramped items in empty margins with viewport-clamped SVG Bezier arrows
    if (!useMarginCards || marginItems.length === 0) return;

    entry.hasMarginCards = true;
    const isNested = Boolean(entry.scrollContainer && entry.scrollContainer.isConnected);
    const vpScrollX = isNested
      ? entry.scrollContainer.scrollLeft || 0
      : window.scrollX || document.documentElement.scrollLeft || 0;
    const vpW = isNested
      ? entry.scrollContainer.clientWidth || vw
      : Math.min(vw, window.innerWidth || document.documentElement.clientWidth || vw);
    entry.lastScrollX = vpScrollX;

    const vpLeft = vpScrollX + 8;
    const vpRight = vpScrollX + vpW - 8;
    const visLeftSpace = Math.max(0, rect.left - vpScrollX);
    const visRightSpace = Math.max(0, vpScrollX + vpW - rect.right);
    const canLeft = visLeftSpace >= 150;
    const canRight = visRightSpace >= 150;
    const narrowFallback = !canLeft && !canRight;

    const leftW = canLeft ? Math.min(280, Math.max(120, Math.floor(visLeftSpace - 20))) : 0;
    const rightW = canRight
      ? Math.min(280, Math.max(120, Math.floor(visRightSpace - 20)))
      : narrowFallback
        ? Math.min(230, Math.max(140, Math.floor(vpW * 0.28)))
        : 0;

    const leftX = canLeft ? Math.max(vpLeft, Math.floor(rect.left - leftW - 14)) : 0;
    const rightX = canRight
      ? Math.min(vpRight - rightW, Math.floor(rect.right + 14))
      : narrowFallback
        ? Math.max(vpLeft, Math.floor(vpRight - rightW))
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
        card.style.maxWidth = `${Math.max(80, vpRight - vpLeft)}px`;
        card.style.overflowWrap = "anywhere";
        card.style.fontSize = `${cardFontPx}px`;
        card.textContent = rec.item.vi;
        if (rec.item.src) {
          card.title = `Gốc: ${rec.item.src}`;
        }
        entry.container.appendChild(card);

        const actualW = Math.max(40, card.getBoundingClientRect().width || cardW);
        const clampedLeft = Math.max(vpLeft, Math.min(Math.max(vpLeft, vpRight - actualW), cardLeft));
        card.style.left = `${clampedLeft.toFixed(1)}px`;

        const h = card.offsetHeight || 28;
        return { ...rec, card, kind, h, top: rec.ay - h / 2, finalLeft: clampedLeft, actualW };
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
        const cx = side === "left" ? node.finalLeft + node.actualW : node.finalLeft;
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
    const rawRect = getRenderedImageRect(entry.el);
    if (rawRect.width < 10 || rawRect.height < 10) {
      entry.container.style.display = "none";
      return;
    }
    entry.container.style.display = "block";

    const { hostLeft, hostTop, hostW } = getHostCoords(entry, rawRect);

    if (entry.status === "done") {
      const curScrollX =
        entry.scrollContainer && entry.scrollContainer.isConnected
          ? entry.scrollContainer.scrollLeft || 0
          : window.scrollX || document.documentElement.scrollLeft || 0;
      const needsRelayout =
        Math.abs(hostLeft - entry.lastDocLeft) > 8 ||
        Math.abs(rawRect.width - entry.lastWidth) > 12 ||
        Math.abs(rawRect.height - entry.lastHeight) > 12 ||
        Math.abs(hostW - entry.lastVw) > 12 ||
        (entry.hasMarginCards && Math.abs(curScrollX - (entry.lastScrollX || 0)) > 16);
      if (needsRelayout) {
        renderHybridPage(entry);
        return;
      }
      // Zero DOM writes during normal scroll — browser compositor scrolls position:absolute natively!
      if (Math.abs(hostTop - entry.lastDocTop) > 1.5) {
        entry.lastDocTop = hostTop;
        entry.container.style.top = `${hostTop.toFixed(2)}px`;
      }
      return;
    }

    entry.container.style.width = `${rawRect.width}px`;
    entry.container.style.height = `${rawRect.height}px`;
    entry.container.style.left = `${hostLeft.toFixed(2)}px`;
    entry.container.style.top = `${hostTop.toFixed(2)}px`;
    entry.container.style.transform = "";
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
    if (settings.provider === "openai") {
      enqueueEntry(entry, true);
    } else {
      enqueueEntry(entry, true, false, "gemini-flash-latest");
    }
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
