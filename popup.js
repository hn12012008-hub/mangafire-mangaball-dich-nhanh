// MangaBall Dịch Nhanh v2.0.0 - Popup Controller
"use strict";

const $ = (id) => document.getElementById(id);

const statusPill = $("statusPill");
const masterCard = $("masterCard");
const masterTitleEl = $("masterTitle");
const masterDescEl = $("masterDesc");
const globalEnabledCb = $("globalEnabled");
const apiKeyInput = $("apiKey");
const toggleKeyBtn = $("toggleKeyBtn");
const modelSelect = $("modelSelect");
const modelGuideEl = $("modelGuide");
const checkKeyBtn = $("checkKeyBtn");
const keyFeedback = $("keyFeedback");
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

const modelHints = new Map();
let currentSettings = null;
let activeTab = null;
let activeHostname = "";
let toastTimer = null;

function fallbackHint(id) {
  const m = String(id || "").toLowerCase();
  if (m === "gemini-flash-lite-latest" || m.includes("3.5-flash-lite")) {
    return "Dùng chính hằng ngày (500 lượt/ngày, 15/phút, 250K TPM) — nhanh, chuẩn vị trí ô thoại, hợp cả Manhwa lẫn Manga.";
  }
  if (m.includes("3.1-flash-lite")) {
    return "Dùng ngay khi Gemini 3.5 Flash Lite hết 500 lượt — có thêm 500 lượt/ngày riêng (15/phút, 250K TPM)!";
  }
  if (m.includes("gemma-4-31b")) {
    return "Cày nhiều chương (14.4K lượt/ngày, trần 16K TPM ~6 ảnh/phút). v3.0.0 đánh số bong bóng Set-of-Mark giúp Gemma 4 đặt chữ chuẩn thẳng vào trong ô!";
  }
  if (m.includes("gemma-4-26b")) {
    return "Bản Gemma 4 MoE nhẹ nhanh hơn 31B (14.4K lượt/ngày, ~6 ảnh/phút). v3.0.0 đánh số bong bóng Set-of-Mark giúp Gemma 4 đặt chữ chuẩn thẳng vào trong ô!";
  }
  if (m === "gemini-flash-latest" || m.includes("3.8-flash")) {
    return "Dịch mượt, hiểu ẩn ý/hài tốt nhất — gói Free chỉ 20 lượt/ngày (5/phút), nên dùng cho chương khó hoặc qua nút ✨ trên thanh nổi.";
  }
  if (m.includes("3.7-flash") || m.includes("3.6-flash") || m.includes("3.5-flash") || m.includes("3-flash")) {
    return "Model Flash dự phòng chất lượng cao — có thêm 20 lượt/ngày riêng (5/phút) khi Gemini 3.8 Flash hết lượt.";
  }
  if (m.includes("hydrogen") || m.includes("helium")) {
    return "Model suy luận mạnh (20 lượt/ngày, 5/phút) — dùng cho trang thoại cực khó/nhiều ẩn ý khi các bản Flash hết lượt.";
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
  return "Model hỗ trợ đọc ảnh — bấm 'Xem hạn mức' để kiểm tra RPM/TPM/RPD thực tế.";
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
  if (!globalEnabledCb.checked) {
    statusPill.textContent = "Đang TẮT";
    statusPill.className = "pill pill-off";
  } else if (apiKeyInput.value.trim()) {
    statusPill.textContent = "Đã có Key";
    statusPill.className = "pill pill-ok";
  } else {
    statusPill.textContent = "Cần API Key";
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
    apiKey: apiKeyInput.value.trim(),
    model: modelSelect.value,
    sourceLang: sourceLangSelect.value,
    autoMangaball: autoMangaballCb.checked,
    autoMangafire: autoMangafireCb.checked,
    enabledHosts: Array.isArray(currentSettings?.enabledHosts) ? currentSettings.enabledHosts : [],
    maxImageSize: Number(maxImageSizeSelect.value) || 896,
    concurrency: Number(concurrencySelect.value) || 2,
    prefetchCount: Number(prefetchCountSelect.value),
    freeTierSafe: freeTierSafeCb.checked,
    includeSfx: includeSfxCb.checked,
  };
}

const PRESET_DESCRIPTIONS = {
  manhwa:
    "⚡ Manhwa Free: Dùng Gemini 3.5 Flash Lite + 896px + 2 luồng + giãn nhịp Free + tắt SFX. Tối ưu đọc Manhwa màu dài, tiết kiệm tối đa 500 lượt/ngày.",
  manga:
    "🇯🇵 Manga Nhật: Dùng Gemini 3.5 Flash Lite + 1024px + 2 luồng + giãn nhịp Free + tắt SFX. Giữ chữ Kanji/Furigana nhỏ rõ nét mà vẫn nhiều lượt Free.",
  smooth:
    "✨ Dịch mượt: Dùng Gemini 3.8 Flash + 1024px + 1 luồng + giãn nhịp Free. Dịch thoát ý tự nhiên nhất cho chương khó hoặc khi đã bật Billing (gói Free ~20 lượt/ngày).",
  custom:
    "Tùy chỉnh thủ công: Di chuột vào 3 nút trên để xem tác dụng từng cấu hình nhanh.",
};

function getActivePresetKey() {
  const m = modelSelect.value;
  const sz = Number(maxImageSizeSelect.value);
  if (/flash-lite/i.test(m) && sz <= 896) return "manhwa";
  if (/flash-lite/i.test(m) && sz === 1024) return "manga";
  if (!/flash-lite|gemma/i.test(m)) return "smooth";
  return "custom";
}

function updatePresetGuide(hoverKey) {
  const key = hoverKey || getActivePresetKey();
  presetGuideEl.textContent = PRESET_DESCRIPTIONS[key] || PRESET_DESCRIPTIONS.custom;
}

function updatePresetHighlight() {
  const activeKey = getActivePresetKey();
  presetManhwaBtn.classList.toggle("is-active", activeKey === "manhwa");
  presetMangaBtn.classList.toggle("is-active", activeKey === "manga");
  presetSmoothBtn.classList.toggle("is-active", activeKey === "smooth");
  updatePresetGuide();
}

async function applyPreset(preset) {
  ensureModelOption(preset.model);
  modelSelect.value = preset.model;
  maxImageSizeSelect.value = String(preset.maxImageSize);
  concurrencySelect.value = String(preset.concurrency);
  prefetchCountSelect.value = String(preset.prefetchCount);
  freeTierSafeCb.checked = preset.freeTierSafe;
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

async function loadInitialState() {
  const res = await sendMessage({ action: "GET_SETTINGS" });
  if (res.ok && res.settings) {
    currentSettings = res.settings;
    globalEnabledCb.checked = res.settings.globalEnabled !== false;
    apiKeyInput.value = res.settings.apiKey || "";
    ensureModelOption(res.settings.model);
    modelSelect.value = res.settings.model || "gemini-flash-lite-latest";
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
  await refreshCacheStats();
}

toggleKeyBtn.addEventListener("click", () => {
  const isPass = apiKeyInput.type === "password";
  apiKeyInput.type = isPass ? "text" : "password";
  toggleKeyBtn.textContent = isPass ? "🙈" : "👁";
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
  applyPreset({
    label: "Đã chọn tối ưu Manhwa Free!",
    model: "gemini-flash-lite-latest",
    maxImageSize: 896,
    concurrency: 2,
    prefetchCount: 4,
    freeTierSafe: true,
    includeSfx: false,
  })
);
presetMangaBtn.addEventListener("click", () =>
  applyPreset({
    label: "Đã chọn tối ưu Manga Nhật!",
    model: "gemini-flash-lite-latest",
    maxImageSize: 1024,
    concurrency: 2,
    prefetchCount: 4,
    freeTierSafe: true,
    includeSfx: false,
  })
);
presetSmoothBtn.addEventListener("click", () =>
  applyPreset({
    label: "Đã chọn chế độ Dịch mượt!",
    model: "gemini-flash-latest",
    maxImageSize: 1024,
    concurrency: 1,
    prefetchCount: 4,
    freeTierSafe: true,
    includeSfx: false,
  })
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
]) {
  el.addEventListener("change", () => {
    updateModelGuide();
    updatePresetHighlight();
    saveCurrentSettings(true);
  });
}
apiKeyInput.addEventListener("input", updateStatusPill);

loadInitialState();
