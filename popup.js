// MangaFire & MangaBall Dịch Nhanh v4.2.2 - Inline-Only Default & Toggleable Margin Callouts (PC)
"use strict";

const $ = (id) => document.getElementById(id);

const statusPill = $("statusPill");
const tabMain = $("tabMain");
const tabLore = $("tabLore");
const tabAdvanced = $("tabAdvanced");
const panelMain = $("panelMain");
const panelLore = $("panelLore");
const panelAdvanced = $("panelAdvanced");
const loreTabDot = $("loreTabDot");

const masterCard = $("masterCard");
const masterTitleEl = $("masterTitle");
const masterDescEl = $("masterDesc");
const globalEnabledCb = $("globalEnabled");
const providerBtns = Array.from(document.querySelectorAll(".provider-btn"));
const geminiConfigBox = $("geminiConfigBox");
const openaiConfigBox = $("openaiConfigBox");
const presetCard = $("presetCard");
const gatewayBtns = Array.from(document.querySelectorAll(".gateway-btn"));
const apiKeyInput = $("apiKey");
const toggleKeyBtn = $("toggleKeyBtn");
const modelSelect = $("modelSelect");
const modelGuideEl = $("modelGuide");
const checkKeyBtn = $("checkKeyBtn");
const keyFeedback = $("keyFeedback");
const openaiBaseUrlInput = $("openaiBaseUrl");
const openaiApiKeyInput = $("openaiApiKey");
const toggleOpenaiKeyBtn = $("toggleOpenaiKeyBtn");
const openaiModelInput = $("openaiModel");
const openaiModelSelect = $("openaiModelSelect");
const openaiModelGuideEl = $("openaiModelGuide");
const checkOpenaiBtn = $("checkOpenaiBtn");
const openaiFeedback = $("openaiFeedback");
const dualKeyBanner = $("dualKeyBanner");
const allowCrossFallbackCb = $("allowCrossFallback");
const showMarginCardsCb = $("showMarginCards");
const sourceLangSelect = $("sourceLang");
const autoMangaballCb = $("autoMangaball");
const autoMangafireCb = $("autoMangafire");
const toggleHostBtn = $("toggleHostBtn");
const maxImageSizeSelect = $("maxImageSize");
const concurrencySelect = $("concurrency");
const prefetchCountSelect = $("prefetchCount");
const freeTierSafeCb = $("freeTierSafe");
const includeSfxCb = $("includeSfx");
const presetManhwaBtn = $("presetManhwa");
const presetMangaBtn = $("presetManga");
const presetSmoothBtn = $("presetSmooth");
const presetGuideEl = $("presetGuide");
const cacheCountEl = $("cacheCount");
const clearCacheBtn = $("clearCacheBtn");
const saveBtn = $("saveBtn");
const toastEl = $("toast");

// Lore controls
const loreCurrentBadge = $("loreCurrentBadge");
const autoFetchLoreCb = $("autoFetchLore");
const loreDeepSearchCb = $("loreDeepSearch");
const loreTitleInput = $("loreTitleInput");
const fetchLoreBtn = $("fetchLoreBtn");
const loreStatusEl = $("loreStatus");
const loreSummaryEl = $("loreSummary");
const loreCharCountEl = $("loreCharCount");
const saveLoreBtn = $("saveLoreBtn");
const deleteLoreBtn = $("deleteLoreBtn");

const modelHints = new Map();
const openaiModelHints = new Map();
let activeProvider = "gemini";
let currentSettings = null;
let activeTab = null;
let activeHostname = "";
let activeMangaKey = "";
let activeMangaTitle = "";
let activeChapterTitle = "";
let toastTimer = null;

function switchTab(name) {
  const map = {
    main: [tabMain, panelMain],
    lore: [tabLore, panelLore],
    advanced: [tabAdvanced, panelAdvanced],
  };
  for (const [key, [btn, panel]] of Object.entries(map)) {
    const active = key === name;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
    panel.classList.toggle("hidden", !active);
  }
}

function fallbackHint(id) {
  const m = String(id || "").toLowerCase();
  if (m === "gemini-flash-lite-latest" || m.includes("3.5-flash-lite")) {
    return "Dùng chính hằng ngày (500 lượt/ngày, 15/phút, 250K TPM) — nhanh, chuẩn ô thoại, hợp cả Manhwa lẫn Manga.";
  }
  if (m.includes("3.1-flash-lite")) {
    return "Dùng ngay khi Gemini 3.5 Flash Lite hết 500 lượt — có thêm 500 lượt/ngày riêng (15/phút, 250K TPM)!";
  }
  if (m.includes("gemma-4-31b")) {
    return "Cày nhiều chương (14.4K lượt/ngày, trần 16K TPM ~6 ảnh/phút). Set-of-Mark giúp Gemma 4 đặt chữ chuẩn vào trong ô!";
  }
  if (m.includes("gemma-4-26b")) {
    return "Bản Gemma 4 MoE nhẹ nhanh hơn 31B (14.4K lượt/ngày, ~6 ảnh/phút).";
  }
  if (m === "gemini-flash-latest" || m.includes("3.8-flash")) {
    return "Dịch mượt, hiểu ẩn ý/hài tốt nhất — gói Free ~20 lượt/ngày (5/phút), nên dùng cho trang khó qua nút ✨ trên thanh nổi.";
  }
  if (m.includes("3.7-flash") || m.includes("3.6-flash") || m.includes("3.5-flash") || m.includes("3-flash")) {
    return "Model Flash dự phòng chất lượng cao — có thêm 20 lượt/ngày riêng (5/phút) khi Gemini 3.8 Flash hết lượt.";
  }
  if (m.includes("hydrogen") || m.includes("helium")) {
    return "Model suy luận mạnh (20 lượt/ngày, 5/phút) — dùng cho trang thoại cực khó/nhiều ẩn ý.";
  }
  if (m.includes("2.5-flash-lite")) {
    return "Dự phòng nhẹ thế hệ cũ (20 lượt/ngày, 10/phút) khi các bản Flash Lite mới đều hết lượt.";
  }
  if (m.includes("2.5-flash")) {
    return "Dự phòng thế hệ cũ — ưu tiên Flash Lite 3.x hoặc Gemma 4 để nhanh và nhiều lượt hơn.";
  }
  if (m.includes("gemma-3-27b") || m.includes("gemma-3-12b") || m.includes("gemma-3")) {
    return "Model dự phòng đời cũ — nên ưu tiên Gemma 4 (31B / 26B) thay vì Gemma 3.";
  }
  if (m.includes("pro") || m.includes("neon") || m.includes("carbon") || m.includes("argon") || /gemini-2(\.0)?-/.test(m)) {
    return "Gói Free hiện 0/0 lượt — chỉ dùng được khi đã bật thanh toán (Billing).";
  }
  if (m.includes("flash-lite")) {
    return "Nhẹ, nhanh, nhiều lượt Free — hợp đọc liên tục hằng ngày.";
  }
  if (m.includes("flash")) {
    return "Chất lượng dịch cao, nhưng gói Free thường ít lượt/ngày hơn Flash Lite.";
  }
  return "Model hỗ trợ đọc ảnh — bấm 'Hạn mức ↗' để kiểm tra RPM/TPM/RPD thực tế.";
}

function updateModelGuide() {
  const id = modelSelect.value;
  modelGuideEl.textContent = modelHints.get(id) || fallbackHint(id);
}

function sendMessage(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        resolve(res || { ok: false, error: "Không có phản hồi" });
      }
    });
  });
}

function sendTabMessage(tabId, payload) {
  return new Promise((resolve) => {
    if (tabId == null) {
      resolve(null);
      return;
    }
    chrome.tabs.sendMessage(tabId, payload, (res) => {
      if (chrome.runtime.lastError) {
        resolve(null);
      } else {
        resolve(res || null);
      }
    });
  });
}

function showToast(text, isError = false) {
  toastEl.textContent = text;
  toastEl.style.background = isError ? "#ef4444" : "#22c55e";
  toastEl.style.color = isError ? "#ffffff" : "#052e16";
  toastEl.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.add("hidden");
  }, 1900);
}

function setKeyFeedback(text, isOk) {
  keyFeedback.textContent = text;
  keyFeedback.className = `feedback ${isOk ? "ok" : "err"}`;
}

function setOpenaiFeedback(text, isOk) {
  openaiFeedback.textContent = text;
  openaiFeedback.className = `feedback ${isOk ? "ok" : "err"}`;
}

function setProviderUi(provider) {
  activeProvider = provider === "openai" ? "openai" : "gemini";
  const isOpenAi = activeProvider === "openai";
  for (const btn of providerBtns) {
    btn.classList.toggle("is-active", btn.dataset.provider === activeProvider);
  }
  geminiConfigBox.classList.toggle("hidden", isOpenAi);
  openaiConfigBox.classList.toggle("hidden", !isOpenAi);
  if (presetManhwaBtn) {
    presetManhwaBtn.textContent = isOpenAi ? "⚡ Manhwa nhanh" : "⚡ Manhwa Free";
  }
  if (presetSmoothBtn) {
    presetSmoothBtn.textContent = isOpenAi ? "✨ Siêu nét" : "✨ Dịch mượt";
  }
  updatePresetHighlight();
  updateStatusPill();
}

function syncGatewayActive() {
  const cur = (openaiBaseUrlInput.value || "").trim().replace(/\/+$/, "").toLowerCase();
  for (const btn of gatewayBtns) {
    const target = String(btn.dataset.url || "").trim().replace(/\/+$/, "").toLowerCase();
    btn.classList.toggle("is-active", Boolean(cur && target && cur === target));
  }
}

function updateOpenaiModelGuide() {
  const id = (openaiModelInput.value || "").trim();
  const hint = openaiModelHints.get(id);
  if (hint) {
    openaiModelGuideEl.textContent = hint;
    return;
  }
  const lower = id.toLowerCase();
  if (lower.includes("deepseek-flash") || (lower.includes("deepseek") && lower.includes("v4"))) {
    openaiModelGuideEl.textContent =
      "DeepSeek V4.1 Flash — Hỗ trợ đọc ảnh (Vision), siêu nhanh & rất rẻ.";
  } else if (lower.includes("gemini") && lower.includes("flash")) {
    openaiModelGuideEl.textContent =
      "Gemini Flash qua Gateway — Nhanh, đọc chữ manga/manhwa tốt.";
  } else if (lower.includes("gpt-4o") || lower.includes("gpt-4.1") || lower.includes("gpt-5")) {
    openaiModelGuideEl.textContent =
      "GPT Vision — Dịch mượt, nhớ kiểm tra mức phí trên Gateway.";
  } else {
    openaiModelGuideEl.textContent =
      "Khuyên dùng: deepseek-v4.1-flash (trên XAI247) hoặc deepseek-flash (DeepSeek gốc) — hỗ trợ đọc ảnh, nhanh & rẻ.";
  }
}

function setLoreStatus(text, tone = "info") {
  if (!text) {
    loreStatusEl.textContent = "";
    loreStatusEl.className = "feedback hidden";
    return;
  }
  loreStatusEl.textContent = text;
  loreStatusEl.className = `feedback ${tone}`;
}

function updateLoreCharCount() {
  const txt = (loreSummaryEl.value || "").trim();
  const chars = txt.length;
  const words = txt ? txt.split(/\s+/).length : 0;
  loreCharCountEl.textContent = `${words} từ · ${chars.toLocaleString("vi-VN")} ký tự`;
}

function normalizeClientMangaKey(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/^[a-z0-9]{2,8}-(?=[a-z])/, "")
    .replace(/\b(?:chapter|chap|ch|vol|volume|episode|ep)\s*\d+.*$/i, "")
    .replace(/[^a-z0-9\u00c0-\u024f\u1e00-\u1eff\u3040-\u30ff\u4e00-\u9faf\uac00-\ud7af]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function ensureModelOption(modelId, label) {
  if (!modelId) return;
  const exists = Array.from(modelSelect.options).some((o) => o.value === modelId);
  if (!exists) {
    const opt = document.createElement("option");
    opt.value = modelId;
    opt.textContent = label || modelId;
    modelSelect.appendChild(opt);
  }
}

function updateMasterUI() {
  const on = globalEnabledCb.checked;
  masterCard.classList.toggle("is-off", !on);
  if (on) {
    masterTitleEl.textContent = "Đang BẬT dịch truyện";
    masterDescEl.textContent = "Tự dịch khi mở chương truyện. Gạt tắt nếu chỉ muốn xem ảnh gốc.";
  } else {
    masterTitleEl.textContent = "Đang TẮT dịch hoàn toàn";
    masterDescEl.textContent = "Không tự dịch & không tốn lượt API cho tới khi bạn gạt bật lại.";
  }
}

function updateStatusPill() {
  const hasGemini = Boolean(apiKeyInput.value.trim());
  const hasOpenAi = Boolean(openaiApiKeyInput.value.trim());
  const bothKeys = hasGemini && hasOpenAi;
  if (dualKeyBanner) {
    dualKeyBanner.classList.toggle("hidden", !bothKeys);
  }
  if (!globalEnabledCb.checked) {
    statusPill.textContent = "Đang TẮT";
    statusPill.className = "pill pill-off";
  } else if (bothKeys) {
    statusPill.textContent = allowCrossFallbackCb && !allowCrossFallbackCb.checked
      ? "Sẵn sàng · 1 Key"
      : "Sẵn sàng · 2 Key";
    statusPill.className = "pill pill-ok";
  } else if (activeProvider === "openai" && hasOpenAi) {
    statusPill.textContent = "Sẵn sàng · AI";
    statusPill.className = "pill pill-ok";
  } else if (hasGemini || hasOpenAi) {
    statusPill.textContent = "Sẵn sàng";
    statusPill.className = "pill pill-ok";
  } else {
    statusPill.textContent = "Cần Key";
    statusPill.className = "pill pill-warn";
  }
}

function updateHostButton() {
  if (!activeHostname) {
    toggleHostBtn.disabled = true;
    toggleHostBtn.textContent = "Không hỗ trợ trên tab hệ thống";
    toggleHostBtn.classList.remove("is-active");
    return;
  }
  toggleHostBtn.disabled = false;
  const hosts = Array.isArray(currentSettings?.enabledHosts) ? currentSettings.enabledHosts : [];
  const isMangaball = /(^|\.)mangaball\.net$/i.test(activeHostname);
  const isMangafire = /(^|\.)mangafire\.to$/i.test(activeHostname);
  const enabled =
    (isMangaball && autoMangaballCb.checked) ||
    (isMangafire && autoMangafireCb.checked) ||
    hosts.includes(activeHostname);

  toggleHostBtn.classList.toggle("is-active", enabled);
  toggleHostBtn.textContent = enabled
    ? `Đang bật trên ${activeHostname} — Bấm để tắt`
    : `Bật dịch trên ${activeHostname}`;
}

function readFormSettings() {
  return {
    globalEnabled: globalEnabledCb.checked,
    provider: activeProvider,
    apiKey: apiKeyInput.value.trim(),
    model: modelSelect.value,
    openaiBaseUrl: openaiBaseUrlInput.value.trim() || "https://xai247.xyz/v1",
    openaiApiKey: openaiApiKeyInput.value.trim(),
    openaiModel: openaiModelInput.value.trim() || "deepseek-v4.1-flash",
    allowCrossFallback: allowCrossFallbackCb ? allowCrossFallbackCb.checked : true,
    showMarginCards: Boolean(showMarginCardsCb && showMarginCardsCb.checked),
    sourceLang: sourceLangSelect.value,
    autoMangaball: autoMangaballCb.checked,
    autoMangafire: autoMangafireCb.checked,
    enabledHosts: Array.isArray(currentSettings?.enabledHosts) ? currentSettings.enabledHosts : [],
    maxImageSize: Number(maxImageSizeSelect.value) || 896,
    concurrency: Number(concurrencySelect.value) || 2,
    prefetchCount: Number(prefetchCountSelect.value),
    freeTierSafe: freeTierSafeCb.checked,
    includeSfx: includeSfxCb.checked,
    autoFetchLore: autoFetchLoreCb.checked,
    loreDeepSearch: loreDeepSearchCb.checked,
  };
}

const PRESET_DESCRIPTIONS = {
  manhwa:
    "⚡ Manhwa Free: Gemini 3.5 Flash Lite + 896px + 2 luồng + giãn nhịp Free + tắt SFX — tiết kiệm tối đa 500 lượt/ngày.",
  manga:
    "🇯🇵 Manga Nhật: Gemini 3.5 Flash Lite + 1024px + 2 luồng + giãn nhịp Free + tắt SFX — giữ Kanji/Furigana nhỏ rõ nét.",
  smooth:
    "✨ Dịch mượt: Gemini 3.8 Flash + 1024px + 1 luồng — dịch thoát ý tự nhiên nhất (gói Free ~20 lượt/ngày).",
  custom:
    "Tùy chỉnh thủ công: di chuột lên 3 nút trên để xem tác dụng từng cấu hình nhanh.",
};

const OPENAI_PRESET_DESCRIPTIONS = {
  manhwa:
    "⚡ Manhwa nhanh: Giữ nguyên model XAI247/DeepSeek đang chọn + 896px + 2 luồng + tắt SFX — đọc Manhwa nhanh & tiết kiệm token.",
  manga:
    "🇯🇵 Manga Nhật: Giữ nguyên model đang chọn + 1024px + 2 luồng + tắt SFX — giữ Kanji/Furigana nhỏ rõ nét.",
  smooth:
    "✨ Siêu nét: Giữ nguyên model đang chọn + 1280px + 2 luồng + tắt SFX — nét tối đa cho trang đôi & chữ siêu nhỏ.",
  custom:
    "Tùy chỉnh thủ công: di chuột lên 3 nút trên để xem tác dụng từng cấu hình nhanh.",
};

function getActivePresetKey() {
  const sz = Number(maxImageSizeSelect.value);
  if (activeProvider === "openai") {
    if (sz <= 896) return "manhwa";
    if (sz === 1024) return "manga";
    if (sz >= 1280) return "smooth";
    return "custom";
  }
  const m = modelSelect.value;
  if (/flash-lite/i.test(m) && sz <= 896) return "manhwa";
  if (/flash-lite/i.test(m) && sz === 1024) return "manga";
  if (!/flash-lite|gemma/i.test(m)) return "smooth";
  return "custom";
}

function updatePresetGuide(hoverKey) {
  const key = hoverKey || getActivePresetKey();
  const dict = activeProvider === "openai" ? OPENAI_PRESET_DESCRIPTIONS : PRESET_DESCRIPTIONS;
  presetGuideEl.textContent = dict[key] || dict.custom;
}

function updatePresetHighlight() {
  const activeKey = getActivePresetKey();
  presetManhwaBtn.classList.toggle("is-active", activeKey === "manhwa");
  presetMangaBtn.classList.toggle("is-active", activeKey === "manga");
  presetSmoothBtn.classList.toggle("is-active", activeKey === "smooth");
  updatePresetGuide();
}

async function applyPreset(preset) {
  if (preset.model) {
    ensureModelOption(preset.model);
    modelSelect.value = preset.model;
  }
  maxImageSizeSelect.value = String(preset.maxImageSize);
  concurrencySelect.value = String(preset.concurrency);
  prefetchCountSelect.value = String(preset.prefetchCount);
  if (typeof preset.freeTierSafe === "boolean") {
    freeTierSafeCb.checked = preset.freeTierSafe;
  }
  includeSfxCb.checked = preset.includeSfx;
  updateModelGuide();
  updatePresetHighlight();
  await saveCurrentSettings(true);
  showToast(preset.label);
}

async function saveCurrentSettings(silent = false) {
  const payload = readFormSettings();
  const res = await sendMessage({ action: "SAVE_SETTINGS", settings: payload });
  if (res.ok && res.settings) {
    currentSettings = res.settings;
    updateMasterUI();
    updateStatusPill();
    updateHostButton();
    if (!silent) showToast("Đã lưu cài đặt!");
  } else if (!silent) {
    showToast(res.error || "Lưu thất bại", true);
  }
}

async function refreshCacheStats() {
  const res = await sendMessage({ action: "GET_CACHE_STATS" });
  if (res.ok) {
    cacheCountEl.textContent = `${res.count || 0} trang`;
  }
}

async function detectActiveManga() {
  activeMangaKey = "";
  activeMangaTitle = "";
  activeChapterTitle = "";

  if (activeTab && activeTab.id != null) {
    const state = await sendTabMessage(activeTab.id, { action: "GET_TAB_STATE" });
    if (state) {
      activeMangaKey = String(state.mangaKey || "").trim();
      activeMangaTitle = String(state.mangaTitle || "").trim();
      activeChapterTitle = String(state.chapterTitle || "").trim();
    }
  }

  if (!activeMangaTitle && activeTab?.title) {
    activeMangaTitle = String(activeTab.title)
      .replace(/\s*[-|•–—]\s*(MangaFire|MangaBall|Read\s+Online|Free\s+Manga).*$/i, "")
      .replace(/\b(?:chapter|chap|ch|vol|volume|episode|ep)\s*\d+.*$/i, "")
      .replace(/^Read\s+/i, "")
      .trim();
  }

  if (!activeMangaKey && activeTab?.url) {
    try {
      const u = new URL(activeTab.url);
      const m = u.pathname.match(/\/title\/([^/]+)/i) || u.pathname.match(/\/read\/([^/]+)/i);
      if (m && m[1]) {
        activeMangaKey = normalizeClientMangaKey(decodeURIComponent(m[1]));
      }
    } catch (_) {}
  }

  if (!activeMangaKey && activeMangaTitle) {
    activeMangaKey = normalizeClientMangaKey(activeMangaTitle);
  }

  if (activeMangaTitle) {
    loreTitleInput.value = activeMangaTitle;
    loreCurrentBadge.textContent = activeMangaTitle;
    loreCurrentBadge.className = "lore-badge is-active";
  } else if (activeMangaKey) {
    loreTitleInput.value = activeMangaKey.replace(/-/g, " ");
    loreCurrentBadge.textContent = activeMangaKey;
    loreCurrentBadge.className = "lore-badge is-active";
  } else {
    loreCurrentBadge.textContent = "Chưa mở chương truyện";
    loreCurrentBadge.className = "lore-badge";
  }
}

async function loadLoreForCurrentManga() {
  if (!activeMangaKey) {
    loreTabDot.classList.add("hidden");
    updateLoreCharCount();
    return;
  }
  const res = await sendMessage({ action: "GET_LORE", mangaKey: activeMangaKey });
  const lore = res?.ok ? res.lore : null;
  if (lore && lore.status !== "miss" && lore.summary) {
    loreSummaryEl.value = lore.summary;
    if (lore.title) {
      loreTitleInput.value = lore.title;
      loreCurrentBadge.textContent = lore.title;
    }
    loreCurrentBadge.className = "lore-badge is-ready";
    loreTabDot.classList.remove("hidden");
    setLoreStatus(`Đã lưu Lore (${lore.source || "Web"}). AI sẽ tự dùng khi dịch bộ này.`, "ok");
  } else {
    loreSummaryEl.value = "";
    loreTabDot.classList.add("hidden");
    if (lore && lore.status === "miss") {
      setLoreStatus("Lần tự tra trước chưa thấy Lore — bạn có thể thử nhập tên khác rồi bấm tìm lại.", "info");
    } else {
      setLoreStatus("", "info");
    }
  }
  updateLoreCharCount();
}

async function loadInitialState() {
  const res = await sendMessage({ action: "GET_SETTINGS" });
  if (res.ok && res.settings) {
    currentSettings = res.settings;
    globalEnabledCb.checked = res.settings.globalEnabled !== false;
    apiKeyInput.value = res.settings.apiKey || "";
    ensureModelOption(res.settings.model);
    modelSelect.value = res.settings.model || "gemini-flash-lite-latest";
    openaiBaseUrlInput.value = res.settings.openaiBaseUrl || "https://xai247.xyz/v1";
    openaiApiKeyInput.value = res.settings.openaiApiKey || "";
    openaiModelInput.value = res.settings.openaiModel || "deepseek-v4.1-flash";
    if (allowCrossFallbackCb) {
      allowCrossFallbackCb.checked = res.settings.allowCrossFallback !== false;
    }
    if (showMarginCardsCb) {
      showMarginCardsCb.checked = Boolean(res.settings.showMarginCards);
    }
    setProviderUi(res.settings.provider || "gemini");
    syncGatewayActive();
    updateOpenaiModelGuide();
    sourceLangSelect.value = res.settings.sourceLang || "auto";
    autoMangaballCb.checked = res.settings.autoMangaball !== false;
    autoMangafireCb.checked = res.settings.autoMangafire !== false;
    maxImageSizeSelect.value = String(res.settings.maxImageSize || 896);
    concurrencySelect.value = String(res.settings.concurrency || 2);
    const pf = Number.isFinite(Number(res.settings.prefetchCount))
      ? Number(res.settings.prefetchCount)
      : 4;
    prefetchCountSelect.value = String(pf);
    freeTierSafeCb.checked = res.settings.freeTierSafe !== false;
    includeSfxCb.checked = Boolean(res.settings.includeSfx);
    autoFetchLoreCb.checked = res.settings.autoFetchLore !== false;
    loreDeepSearchCb.checked = res.settings.loreDeepSearch !== false;
  }

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tabs[0] || null;
    if (activeTab && activeTab.url && /^https?:/i.test(activeTab.url)) {
      activeHostname = new URL(activeTab.url).hostname;
    }
  } catch (_) {}

  updateMasterUI();
  updateStatusPill();
  updateHostButton();
  updateModelGuide();
  updatePresetHighlight();
  await Promise.all([refreshCacheStats(), detectActiveManga()]);
  await loadLoreForCurrentManga();
}

// Tab events
tabMain.addEventListener("click", () => switchTab("main"));
tabLore.addEventListener("click", () => switchTab("lore"));
tabAdvanced.addEventListener("click", () => switchTab("advanced"));

toggleKeyBtn.addEventListener("click", () => {
  const isPass = apiKeyInput.type === "password";
  apiKeyInput.type = isPass ? "text" : "password";
  toggleKeyBtn.textContent = isPass ? "🙈" : "👁";
});

toggleOpenaiKeyBtn.addEventListener("click", () => {
  const isPass = openaiApiKeyInput.type === "password";
  openaiApiKeyInput.type = isPass ? "text" : "password";
  toggleOpenaiKeyBtn.textContent = isPass ? "🙈" : "👁";
});

for (const btn of providerBtns) {
  btn.addEventListener("click", async () => {
    setProviderUi(btn.dataset.provider);
    await saveCurrentSettings(true);
  });
}

for (const btn of gatewayBtns) {
  btn.addEventListener("click", async () => {
    openaiBaseUrlInput.value = btn.dataset.url || "https://xai247.xyz/v1";
    if (btn.dataset.model) {
      openaiModelInput.value = btn.dataset.model;
    }
    syncGatewayActive();
    updateOpenaiModelGuide();
    await saveCurrentSettings(true);
  });
}

openaiBaseUrlInput.addEventListener("change", () => {
  syncGatewayActive();
  saveCurrentSettings(true);
});

openaiApiKeyInput.addEventListener("input", updateStatusPill);
openaiApiKeyInput.addEventListener("change", () => saveCurrentSettings(true));

openaiModelInput.addEventListener("change", () => {
  updateOpenaiModelGuide();
  saveCurrentSettings(true);
});

openaiModelSelect.addEventListener("change", () => {
  if (openaiModelSelect.value) {
    openaiModelInput.value = openaiModelSelect.value;
    updateOpenaiModelGuide();
    saveCurrentSettings(true);
  }
});

checkOpenaiBtn.addEventListener("click", async () => {
  const key = openaiApiKeyInput.value.trim();
  const baseUrl = openaiBaseUrlInput.value.trim() || "https://xai247.xyz/v1";
  if (!key) {
    setOpenaiFeedback("Vui lòng nhập API Key (XAI247 / DeepSeek / OpenAI) trước khi kiểm tra.", false);
    return;
  }
  checkOpenaiBtn.disabled = true;
  checkOpenaiBtn.textContent = "Đang tải danh sách model...";
  try {
    await saveCurrentSettings(true);
    const res = await sendMessage({
      action: "LIST_MODELS",
      provider: "openai",
      baseUrl,
      apiKey: key,
    });
    if (!res.ok) {
      setOpenaiFeedback(res.error || "Không kiểm tra được Key / Base URL.", false);
      return;
    }
    if (res.baseUrl) {
      openaiBaseUrlInput.value = res.baseUrl;
      syncGatewayActive();
    }
    const prevModel = openaiModelInput.value.trim() || "deepseek-v4.1-flash";
    const models = Array.isArray(res.models) ? res.models : [];
    openaiModelSelect.innerHTML = "";
    openaiModelHints.clear();

    if (models.length > 0) {
      for (const m of models) {
        const opt = document.createElement("option");
        opt.value = m.id;
        opt.textContent = m.label || m.id;
        openaiModelSelect.appendChild(opt);
        if (m.hint) openaiModelHints.set(m.id, m.hint);
      }
      if (!models.some((m) => m.id === prevModel)) {
        const customOpt = document.createElement("option");
        customOpt.value = prevModel;
        customOpt.textContent = `${prevModel} (đang dùng)`;
        openaiModelSelect.prepend(customOpt);
      }
      openaiModelSelect.value = prevModel;
      openaiModelSelect.classList.remove("hidden");
    } else {
      openaiModelSelect.classList.add("hidden");
    }
    updateOpenaiModelGuide();
    setOpenaiFeedback(
      `Kết nối OK! Tìm thấy ${models.length} model tại ${res.baseUrl || baseUrl}.`,
      true
    );
    await saveCurrentSettings(true);
  } finally {
    checkOpenaiBtn.disabled = false;
    checkOpenaiBtn.textContent = "Kiểm tra Key & Tải Model";
  }
});

checkKeyBtn.addEventListener("click", async () => {
  const key = apiKeyInput.value.trim();
  if (!key) {
    setKeyFeedback("Vui lòng nhập API Key trước khi kiểm tra.", false);
    return;
  }
  checkKeyBtn.disabled = true;
  checkKeyBtn.textContent = "Đang tải danh sách model...";
  try {
    const res = await sendMessage({ action: "LIST_MODELS", apiKey: key });
    if (!res.ok) {
      setKeyFeedback(res.error || "Không kiểm tra được Key.", false);
      return;
    }
    const prevModel = modelSelect.value;
    modelSelect.innerHTML = "";
    modelHints.clear();
    const models = res.models || [];
    if (models.length === 0) {
      ensureModelOption("gemini-flash-lite-latest", "gemini-flash-lite-latest");
    } else {
      for (const m of models) {
        const opt = document.createElement("option");
        opt.value = m.id;
        opt.textContent = m.label || m.id;
        modelSelect.appendChild(opt);
        if (m.hint) modelHints.set(m.id, m.hint);
      }
    }
    if (Array.from(modelSelect.options).some((o) => o.value === prevModel)) {
      modelSelect.value = prevModel;
    }
    updateModelGuide();
    updatePresetHighlight();
    setKeyFeedback(`Key hợp lệ! Tải được ${models.length} model Gemini / Gemma hỗ trợ đọc ảnh.`, true);
    await saveCurrentSettings(true);
  } finally {
    checkKeyBtn.disabled = false;
    checkKeyBtn.textContent = "Kiểm tra Key & Tải tất cả Model";
  }
});

toggleHostBtn.addEventListener("click", async () => {
  if (!activeHostname || !currentSettings) return;
  const hosts = new Set(Array.isArray(currentSettings.enabledHosts) ? currentSettings.enabledHosts : []);
  const isMangaball = /(^|\.)mangaball\.net$/i.test(activeHostname);
  const isMangafire = /(^|\.)mangafire\.to$/i.test(activeHostname);
  const currentlyOn =
    (isMangaball && autoMangaballCb.checked) ||
    (isMangafire && autoMangafireCb.checked) ||
    hosts.has(activeHostname);

  let nextEnabled;
  if (currentlyOn) {
    hosts.delete(activeHostname);
    if (isMangaball) autoMangaballCb.checked = false;
    if (isMangafire) autoMangafireCb.checked = false;
    nextEnabled = false;
  } else {
    globalEnabledCb.checked = true;
    if (isMangaball) autoMangaballCb.checked = true;
    else if (isMangafire) autoMangafireCb.checked = true;
    else hosts.add(activeHostname);
    nextEnabled = true;
  }

  currentSettings.enabledHosts = Array.from(hosts);
  await saveCurrentSettings(true);

  if (activeTab && activeTab.id != null) {
    chrome.tabs
      .sendMessage(activeTab.id, { action: "SET_TAB_ENABLED", enabled: nextEnabled })
      .catch(() => {});
  }
  showToast(nextEnabled ? `Đã bật trên ${activeHostname}` : `Đã tắt trên ${activeHostname}`);
});

// Lore events
fetchLoreBtn.addEventListener("click", async () => {
  const title = loreTitleInput.value.trim();
  if (!title) {
    setLoreStatus("Hãy nhập tên truyện (Anh / Nhật / Hàn / Romaji) trước khi tìm.", "err");
    return;
  }
  const isOpenAi = activeProvider === "openai";
  const key = isOpenAi ? openaiApiKeyInput.value.trim() : apiKeyInput.value.trim();
  if (!key) {
    setLoreStatus(
      isOpenAi
        ? "Cần nhập API Key (XAI247 / DeepSeek / OpenAI) ở tab Chính trước để tóm tắt Lore."
        : "Cần nhập Gemini API Key ở tab Chính trước để tóm tắt Lore.",
      "err"
    );
    return;
  }
  const targetKey = activeMangaKey || normalizeClientMangaKey(title);
  fetchLoreBtn.disabled = true;
  fetchLoreBtn.textContent = "Đang đào sâu 6 kho + Web Search...";
  setLoreStatus("Đang truy vấn 6 kho truyện & AI để lập ma trận xưng hô 2 chiều, hồ sơ nhân vật...", "info");
  try {
    const res = await sendMessage({
      action: "FETCH_MANGA_LORE",
      mangaKey: targetKey,
      title,
      altTitle: activeChapterTitle || activeMangaTitle || "",
      provider: activeProvider,
      apiKey: key,
      openaiApiKey: openaiApiKeyInput.value.trim(),
      openaiBaseUrl: openaiBaseUrlInput.value.trim() || "https://xai247.xyz/v1",
      openaiModel: openaiModelInput.value.trim() || "deepseek-v4.1-flash",
    allowCrossFallback: allowCrossFallbackCb ? allowCrossFallbackCb.checked : true,
    showMarginCards: Boolean(showMarginCardsCb && showMarginCardsCb.checked),
      deepSearch: loreDeepSearchCb.checked,
    });
    if (!res.ok) {
      setLoreStatus(res.error || "Không tìm được Lore.", "err");
      return;
    }
    activeMangaKey = res.mangaKey || targetKey;
    const lore = res.lore || {};
    loreSummaryEl.value = lore.summary || "";
    if (lore.title) {
      loreTitleInput.value = lore.title;
      loreCurrentBadge.textContent = lore.title;
    }
    loreCurrentBadge.className = "lore-badge is-ready";
    loreTabDot.classList.remove("hidden");
    updateLoreCharCount();
    setLoreStatus(`Đã tải Lore chi tiết từ: ${lore.source || "Web"}. Bấm ↻ trên thanh nổi để dịch lại trang đang xem.`, "ok");
    showToast("Đã tải Lore thành công!");
  } finally {
    fetchLoreBtn.disabled = false;
    fetchLoreBtn.textContent = "🔎 Tự tìm Lore chi tiết (6 kho + Web Search)";
  }
});

saveLoreBtn.addEventListener("click", async () => {
  const summary = loreSummaryEl.value.trim();
  const title = loreTitleInput.value.trim();
  const targetKey = activeMangaKey || normalizeClientMangaKey(title);
  if (!targetKey) {
    setLoreStatus("Chưa có tên truyện để gắn Lore.", "err");
    return;
  }
  if (!summary) {
    setLoreStatus("Nội dung Lore đang trống — hãy dán tóm tắt hoặc bấm Tự tìm.", "err");
    return;
  }
  saveLoreBtn.disabled = true;
  try {
    const res = await sendMessage({
      action: "SAVE_LORE",
      mangaKey: targetKey,
      title: title || targetKey,
      summary,
      source: "Tự chỉnh sửa",
    });
    if (res.ok) {
      activeMangaKey = targetKey;
      loreCurrentBadge.textContent = title || targetKey;
      loreCurrentBadge.className = "lore-badge is-ready";
      loreTabDot.classList.remove("hidden");
      setLoreStatus("Đã lưu Lore thủ công. Bấm ↻ trên thanh nổi để áp dụng ngay cho trang đang xem.", "ok");
      showToast("Đã lưu Lore!");
    } else {
      setLoreStatus(res.error || "Lưu Lore thất bại.", "err");
    }
  } finally {
    saveLoreBtn.disabled = false;
  }
});

deleteLoreBtn.addEventListener("click", async () => {
  const targetKey = activeMangaKey || normalizeClientMangaKey(loreTitleInput.value.trim());
  if (!targetKey) {
    loreSummaryEl.value = "";
    updateLoreCharCount();
    return;
  }
  deleteLoreBtn.disabled = true;
  try {
    const res = await sendMessage({ action: "DELETE_LORE", mangaKey: targetKey });
    if (res.ok) {
      loreSummaryEl.value = "";
      loreTabDot.classList.add("hidden");
      loreCurrentBadge.className = activeMangaTitle ? "lore-badge is-active" : "lore-badge";
      updateLoreCharCount();
      setLoreStatus("Đã xóa Lore của bộ truyện này.", "info");
      showToast("Đã xóa Lore!");
    } else {
      showToast(res.error || "Không xóa được Lore", true);
    }
  } finally {
    deleteLoreBtn.disabled = false;
  }
});

loreSummaryEl.addEventListener("input", updateLoreCharCount);

clearCacheBtn.addEventListener("click", async () => {
  clearCacheBtn.disabled = true;
  const res = await sendMessage({ action: "CLEAR_CACHE" });
  clearCacheBtn.disabled = false;
  if (res.ok) {
    await refreshCacheStats();
    showToast("Đã xóa sạch cache!");
  } else {
    showToast("Không xóa được cache", true);
  }
});

saveBtn.addEventListener("click", () => saveCurrentSettings(false));

presetManhwaBtn.addEventListener("click", () =>
  applyPreset(
    activeProvider === "openai"
      ? {
          label: "Đã chọn Manhwa nhanh (896px)!",
          maxImageSize: 896,
          concurrency: 2,
          prefetchCount: 4,
          includeSfx: false,
        }
      : {
          label: "Đã chọn tối ưu Manhwa Free!",
          model: "gemini-flash-lite-latest",
          maxImageSize: 896,
          concurrency: 2,
          prefetchCount: 4,
          freeTierSafe: true,
          includeSfx: false,
        }
  )
);
presetMangaBtn.addEventListener("click", () =>
  applyPreset(
    activeProvider === "openai"
      ? {
          label: "Đã chọn Manga Nhật (1024px)!",
          maxImageSize: 1024,
          concurrency: 2,
          prefetchCount: 4,
          includeSfx: false,
        }
      : {
          label: "Đã chọn tối ưu Manga Nhật!",
          model: "gemini-flash-lite-latest",
          maxImageSize: 1024,
          concurrency: 2,
          prefetchCount: 4,
          freeTierSafe: true,
          includeSfx: false,
        }
  )
);
presetSmoothBtn.addEventListener("click", () =>
  applyPreset(
    activeProvider === "openai"
      ? {
          label: "Đã chọn Siêu nét (1280px)!",
          maxImageSize: 1280,
          concurrency: 2,
          prefetchCount: 4,
          includeSfx: false,
        }
      : {
          label: "Đã chọn chế độ Dịch mượt!",
          model: "gemini-flash-latest",
          maxImageSize: 1024,
          concurrency: 1,
          prefetchCount: 4,
          freeTierSafe: true,
          includeSfx: false,
        }
  )
);

for (const [btn, key] of [
  [presetManhwaBtn, "manhwa"],
  [presetMangaBtn, "manga"],
  [presetSmoothBtn, "smooth"],
]) {
  btn.addEventListener("mouseenter", () => updatePresetGuide(key));
  btn.addEventListener("mouseleave", () => updatePresetGuide());
}

globalEnabledCb.addEventListener("change", async () => {
  updateMasterUI();
  updateStatusPill();
  await saveCurrentSettings(true);
  showToast(globalEnabledCb.checked ? "Đã BẬT dịch truyện!" : "Đã TẮT dịch toàn bộ!");
});

for (const el of [
  modelSelect,
  sourceLangSelect,
  autoMangaballCb,
  autoMangafireCb,
  maxImageSizeSelect,
  concurrencySelect,
  prefetchCountSelect,
  freeTierSafeCb,
  includeSfxCb,
  autoFetchLoreCb,
  loreDeepSearchCb,
  allowCrossFallbackCb,
  showMarginCardsCb,
]) {
  if (!el) continue;
  el.addEventListener("change", () => {
    updateModelGuide();
    updatePresetHighlight();
    updateStatusPill();
    saveCurrentSettings(true);
  });
}
apiKeyInput.addEventListener("input", updateStatusPill);

loadInitialState();
