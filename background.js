// MangaFire & MangaBall Dịch Nhanh v4.2.2 - Inline-Only Default & Toggleable Margin Callouts (PC)
"use strict";

const DEFAULT_SETTINGS = {
  settingsVersion: 5,
  globalEnabled: true,
  provider: "gemini", // "gemini" | "openai"
  apiKey: "",
  model: "gemini-flash-lite-latest",
  openaiBaseUrl: "https://xai247.xyz/v1",
  openaiApiKey: "",
  openaiModel: "deepseek-v4.1-flash",
  allowCrossFallback: true,
  showMarginCards: false,
  sourceLang: "auto", // "auto" | "ja" | "en"
  marginFontSize: 13.5, // 11..20
  autoMangaball: true,
  autoMangafire: true,
  enabledHosts: [],
  maxImageSize: 896, // 896 (Manhwa nhanh) | 1024 (Manga Nhật rõ nét) | 1280 (Siêu nét)
  concurrency: 2, // 1..4
  prefetchCount: 4, // 0 | 4 | 8 | 999
  freeTierSafe: true, // Auto-pace RPM to avoid 429 spikes on Free tier
  includeSfx: false,
  autoFetchLore: true, // Automatically fetch & cache web lore once per manga series
  loreDeepSearch: true, // Combine 6 structured DBs with Gemini Google Search grounding
};

const CACHE_INDEX_KEY = "mb_cache_index";
const CACHE_PREFIX = "mb_c51_";
const LEGACY_CACHE_PREFIXES = ["mb_c50_", "mb_c49_", "mb_c48_", "mb_c47_", "mb_c46_", "mb_c45_", "mb_c44_", "mb_c43_", "mb_c42_", "mb_c41_", "mb_c40_", "mb_c39_", "mb_c38_", "mb_c37_", "mb_c36_", "mb_c35_", "mb_c34_", "mb_c33_", "mb_c32_", "mb_c31_", "mb_c30_", "mb_c29_", "mb_c28_", "mb_c27_", "mb_c26_", "mb_c25_", "mb_c24_", "mb_c23_", "mb_c22_", "mb_c21_", "mb_c20_", "mb_c19_", "mb_c18_", "mb_c17_", "mb_c16_", "mb_c15_", "mb_c14_", "mb_c13_", "mb_c12_", "mb_c11_", "mb_c10_", "mb_c9_", "mb_c8_", "mb_c7_", "mb_c6_", "mb_c5_", "mb_c4_", "mb_c3_", "mb_c2_", "mb_cache_"];
const LORE_PREFIX = "mb_lore_";
const LORE_SCHEMA_VERSION = 2;
const LORE_MISS_TTL_MS = 2 * 60 * 60 * 1000;
const loreMemCache = new Map();
const loreInFlight = new Map();
const SOM_BADGE_CODES = [
  17, 42, 83, 29, 64, 91, 38, 75, 52, 19, 86, 47,
  63, 24, 95, 31, 78, 56, 14, 89, 45, 72, 26, 68,
];
const MAX_CACHE_ENTRIES = 300;
const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
const FETCH_TIMEOUT_MS = 28000;
const OPENAI_FETCH_TIMEOUT_MS = 45000;

// DNR session rule map: imageHost -> { id, referer }
const dnrRuleMap = new Map();
let nextDnrRuleId = 1001;

// Thinking strategy cache per model:
// 0: thinkingLevel "LOW"     (Gemini 3.x accurate & fast)
// 1: thinkingLevel "MINIMAL" (fallback if LOW rejected)
// 2: thinkingBudget 0        (Gemini 2.5 models)
// 3: omit thinkingConfig     (fallback)
const modelThinkingStrategy = new Map();
const noJsonSchemaModels = new Set();
const noSystemInstructionModels = new Set();

function getInitialThinkingStrategy(model) {
  if (/gemma/i.test(model || "")) return 3;
  if (/gemini-2\.5/i.test(model || "")) return 2;
  return 0;
}

// Burst-friendly Sliding-Window RPM limiter (instant burst under Free-tier cap, zero 4.2s idle delay!)
const WINDOW_MS = 61000;
const recentCallTimestamps = new Map();
let paceChain = Promise.resolve();
let lastLaunchAt = 0;

function getRateBucket(model) {
  const m = String(model || "").toLowerCase();
  if (m.includes("gemma")) {
    return { key: m, limit: 6 }; // protects 16K TPM cap on Gemma 4 / 15K TPM on Gemma 3
  }
  if (m.includes("2.5-flash-lite")) {
    return { key: m, limit: 9 }; // safely under 10 RPM Free cap
  }
  if (m.includes("flash-lite")) {
    return { key: m, limit: 13 }; // safely under 15 RPM Free cap (latest / 3.5 / 3.1)
  }
  return { key: m || "full", limit: 4 }; // safely under 5 RPM Free cap (Flash / Hydrogen / Helium / Pro)
}

function acquirePaceSlot(model, freeTierSafe) {
  if (!freeTierSafe) return Promise.resolve();
  const { key, limit } = getRateBucket(model);
  const next = paceChain
    .catch(() => {})
    .then(async () => {
      let arr = recentCallTimestamps.get(key) || [];
      let now = Date.now();
      arr = arr.filter((ts) => now - ts < WINDOW_MS);

      if (arr.length >= limit) {
        const waitMs = Math.max(150, arr[0] + WINDOW_MS - now);
        await sleep(waitMs);
        now = Date.now();
        arr = arr.filter((ts) => now - ts < WINDOW_MS);
      }

      // Tiny 250ms stagger so parallel burst launches don't collide at the exact same millisecond
      const staggerWait = Math.max(0, lastLaunchAt + 250 - Date.now());
      if (staggerWait > 0) {
        await sleep(staggerWait);
      }

      const launchedAt = Date.now();
      arr.push(launchedAt);
      recentCallTimestamps.set(key, arr);
      lastLaunchAt = launchedAt;
    });
  paceChain = next.catch(() => {});
  return next;
}

const HYBRID_RESPONSE_SCHEMA = {
  type: "ARRAY",
  items: {
    type: "OBJECT",
    properties: {
      src: {
        type: "STRING",
        description: "Exact complete original text transcribed from inside the bubble, without omitting any word.",
      },
      id: {
        type: "INTEGER",
        description:
          "Exact non-sequential 2-digit red badge code (e.g. 17, 42, 83) printed on the dashed red frame containing src (read immediately after src), or 0 if src is not inside any red frame.",
      },
      sp: {
        type: "STRING",
        description:
          "Short Vietnamese speaker->listener role & pronoun pair determined AFTER scanning ALL panels on the page (faces, age lines, home/school setting, flashback vs present, speech tails, Lore), e.g. 'mẹ->con', 'con->mẹ', 'bố->con', 'chị->em', 'em->chị', 'thầy->em', 'bạn->bạn', 'tự nhủ'.",
      },
      vi: {
        type: "STRING",
        description: "Complete, natural Vietnamese translation covering 100% of src and strictly matching the pronoun pair in sp.",
      },
      box_2d: {
        type: "ARRAY",
        items: { type: "INTEGER" },
        description: "[ymin, xmin, ymax, xmax] normalized 0-1000 locating the exact real text position of src in the image (must match the bubble of id).",
      },
      k: {
        type: "STRING",
        enum: ["s", "t", "n", "x"],
        description: "s=speech, t=thought, n=narration, x=sfx.",
      },
      d: {
        type: "BOOLEAN",
        description: "true if background behind text is dark/black, false if white/light.",
      },
      o: {
        type: "BOOLEAN",
        description: "true ONLY if text floats directly over detailed artwork without a solid bubble/box behind it, OR is SFX.",
      },
    },
    required: ["src", "id", "sp", "vi", "box_2d", "k", "d", "o"],
  },
};

const SAFETY_SETTINGS = [
  { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
  { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
  { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
  { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" },
];

const KIND_MAP = { s: "speech", t: "thought", n: "narration", x: "sfx" };

function updateActionBadge(enabled) {
  try {
    if (enabled === false) {
      chrome.action.setBadgeText({ text: "OFF" });
      chrome.action.setBadgeBackgroundColor({ color: "#dc2626" });
    } else {
      chrome.action.setBadgeText({ text: "" });
    }
  } catch (_) {}
}

// Context Menu
chrome.runtime.onInstalled.addListener(async () => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "mb-vi-translate-img",
      title: "Dịch ảnh này sang Tiếng Việt",
      contexts: ["image"],
    });
  });
  const cfg = await getSettings();
  updateActionBadge(cfg.globalEnabled);
});

chrome.runtime.onStartup.addListener(async () => {
  const cfg = await getSettings();
  updateActionBadge(cfg.globalEnabled);
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "mb-vi-translate-img" && tab && tab.id != null) {
    chrome.tabs
      .sendMessage(tab.id, {
        action: "FORCE_TRANSLATE_IMG",
        srcUrl: info.srcUrl || "",
      })
      .catch(() => {});
  }
});

// Settings helpers
async function getSettings() {
  const stored = await chrome.storage.sync.get(Object.keys(DEFAULT_SETTINGS));
  const merged = { ...DEFAULT_SETTINGS, ...stored };

  // One-time auto migration to v5 defaults (margin-only + Flash Lite + free-tier safe)
  if (stored.apiKey && (!stored.settingsVersion || Number(stored.settingsVersion) < 5)) {
    merged.model = "gemini-flash-lite-latest";
    merged.maxImageSize = 896;
    merged.concurrency = 2;
    merged.prefetchCount = 4;
    merged.freeTierSafe = true;
    merged.includeSfx = false;
    merged.settingsVersion = 5;
    await chrome.storage.sync.set({
      settingsVersion: 5,
      model: merged.model,
      maxImageSize: merged.maxImageSize,
      concurrency: merged.concurrency,
      prefetchCount: merged.prefetchCount,
      freeTierSafe: merged.freeTierSafe,
      includeSfx: merged.includeSfx,
    });
  }

  merged.globalEnabled = merged.globalEnabled !== false;
  merged.provider = merged.provider === "openai" ? "openai" : "gemini";
  merged.openaiBaseUrl = String(merged.openaiBaseUrl || "https://xai247.xyz/v1").trim();
  merged.openaiApiKey = String(merged.openaiApiKey || "").trim();
  merged.openaiModel = String(merged.openaiModel || "deepseek-v4.1-flash").trim();
  merged.allowCrossFallback = merged.allowCrossFallback !== false;
  merged.showMarginCards = Boolean(merged.showMarginCards);
  merged.autoMangafire = merged.autoMangafire !== false;
  merged.marginFontSize = Math.min(20, Math.max(11, Number(merged.marginFontSize) || 13.5));
  merged.enabledHosts = Array.isArray(merged.enabledHosts) ? merged.enabledHosts : [];
  merged.maxImageSize = Number(merged.maxImageSize) || 896;
  merged.concurrency = Math.min(4, Math.max(1, Number(merged.concurrency) || 2));
  merged.prefetchCount = Number.isFinite(Number(merged.prefetchCount))
    ? Number(merged.prefetchCount)
    : 4;
  merged.freeTierSafe = merged.freeTierSafe !== false;
  merged.autoFetchLore = merged.autoFetchLore !== false;
  merged.loreDeepSearch = merged.loreDeepSearch !== false;
  updateActionBadge(merged.globalEnabled);
  return merged;
}

async function saveSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...partial, settingsVersion: 5 };
  next.globalEnabled = next.globalEnabled !== false;
  next.provider = next.provider === "openai" ? "openai" : "gemini";
  next.openaiBaseUrl = String(next.openaiBaseUrl || "https://xai247.xyz/v1").trim();
  next.openaiApiKey = String(next.openaiApiKey || "").trim();
  next.openaiModel = String(next.openaiModel || "deepseek-v4.1-flash").trim();
  next.allowCrossFallback = next.allowCrossFallback !== false;
  next.showMarginCards = Boolean(next.showMarginCards);
  next.autoMangafire = next.autoMangafire !== false;
  next.marginFontSize = Math.min(20, Math.max(11, Number(next.marginFontSize) || 13.5));
  next.enabledHosts = Array.isArray(next.enabledHosts)
    ? Array.from(new Set(next.enabledHosts.filter(Boolean)))
    : [];
  next.maxImageSize = Number(next.maxImageSize) || 896;
  next.concurrency = Math.min(4, Math.max(1, Number(next.concurrency) || 2));
  next.prefetchCount = Number.isFinite(Number(next.prefetchCount))
    ? Number(next.prefetchCount)
    : 4;
  next.freeTierSafe = next.freeTierSafe !== false;
  next.autoFetchLore = next.autoFetchLore !== false;
  next.loreDeepSearch = next.loreDeepSearch !== false;
  await chrome.storage.sync.set(next);
  updateActionBadge(next.globalEnabled);

  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab.id != null) {
        chrome.tabs
          .sendMessage(tab.id, { action: "SETTINGS_UPDATED", settings: next })
          .catch(() => {});
      }
    }
  } catch (_) {}

  return next;
}

// Hash & Cache helpers
function hashString(str) {
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

function makeCacheKey(sourceKey, sourceLang, includeSfx, provider = "gemini") {
  return CACHE_PREFIX + hashString(`${sourceKey}|${sourceLang}|${includeSfx ? 1 : 0}|${provider}`);
}

async function getCache(cacheKey) {
  const data = await chrome.storage.local.get(cacheKey);
  if (!data[cacheKey]) return null;
  const idxData = await chrome.storage.local.get(CACHE_INDEX_KEY);
  let index = Array.isArray(idxData[CACHE_INDEX_KEY]) ? idxData[CACHE_INDEX_KEY] : [];
  index = index.filter((k) => k !== cacheKey);
  index.push(cacheKey);
  await chrome.storage.local.set({ [CACHE_INDEX_KEY]: index });
  return data[cacheKey];
}

async function setCache(cacheKey, items) {
  const idxData = await chrome.storage.local.get(CACHE_INDEX_KEY);
  let index = Array.isArray(idxData[CACHE_INDEX_KEY]) ? idxData[CACHE_INDEX_KEY] : [];
  index = index.filter((k) => k !== cacheKey);
  index.push(cacheKey);

  const toRemove = [];
  while (index.length > MAX_CACHE_ENTRIES) {
    toRemove.push(index.shift());
  }

  await chrome.storage.local.set({
    [cacheKey]: { items, ts: Date.now() },
    [CACHE_INDEX_KEY]: index,
  });
  if (toRemove.length > 0) {
    await chrome.storage.local.remove(toRemove);
  }
}

async function getCacheStats() {
  const idxData = await chrome.storage.local.get(CACHE_INDEX_KEY);
  const index = Array.isArray(idxData[CACHE_INDEX_KEY]) ? idxData[CACHE_INDEX_KEY] : [];
  return { count: index.length };
}

async function clearCache() {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter(
    (k) =>
      k.startsWith(CACHE_PREFIX) ||
      LEGACY_CACHE_PREFIXES.some((p) => k.startsWith(p)) ||
      k === CACHE_INDEX_KEY
  );
  if (keys.length > 0) {
    await chrome.storage.local.remove(keys);
  }
  return { cleared: Math.max(0, keys.length - 1) };
}

// Base64 encode Uint8Array in 8KB chunks (avoids call stack overflow)
function bytesToBase64(bytes) {
  const CHUNK_SIZE = 8192;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

function dataUrlToBlob(dataUrl) {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx === -1) throw new Error("Data URL không hợp lệ");
  const header = dataUrl.slice(0, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/data:([^;]+)/i);
  const mime = mimeMatch ? mimeMatch[1] : "image/jpeg";
  if (/;base64/i.test(header)) {
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  }
  return new Blob([decodeURIComponent(body)], { type: mime });
}

// Attach Referer header & remove Origin so anti-hotlink CDNs don't return HTTP 403
async function ensureRefererRule(imageUrl, pageUrl) {
  if (!chrome?.declarativeNetRequest?.updateSessionRules) return;
  try {
    const imgHost = new URL(imageUrl).hostname;
    if (!imgHost) return;
    let refererOrigin = "https://mangaball.net/";
    if (pageUrl) {
      try {
        refererOrigin = new URL(pageUrl).origin + "/";
      } catch (_) {}
    }

    const existing = dnrRuleMap.get(imgHost);
    if (existing && existing.referer === refererOrigin) return;

    const ruleId = existing ? existing.id : nextDnrRuleId++;
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [ruleId],
      addRules: [
        {
          id: ruleId,
          priority: 2,
          action: {
            type: "modifyHeaders",
            requestHeaders: [
              { header: "Referer", operation: "set", value: refererOrigin },
              { header: "Origin", operation: "remove" },
            ],
          },
          condition: {
            initiatorDomains: [chrome.runtime.id],
            requestDomains: [imgHost],
            resourceTypes: ["xmlhttprequest", "other", "image"],
          },
        },
      ],
    });
    dnrRuleMap.set(imgHost, { id: ruleId, referer: refererOrigin });
  } catch (_) {}
}

async function fetchImageBlob(imageUrl, dataUrl, pageUrl) {
  if (dataUrl) return dataUrlToBlob(dataUrl);
  if (!imageUrl) throw new Error("Thiếu URL hình ảnh");
  if (imageUrl.startsWith("data:")) return dataUrlToBlob(imageUrl);

  await ensureRefererRule(imageUrl, pageUrl);

  let res;
  try {
    res = await fetch(imageUrl, { cache: "force-cache", credentials: "include" });
  } catch (_) {
    res = null;
  }
  if (!res || !res.ok) {
    try {
      res = await fetch(imageUrl, { cache: "reload", credentials: "include" });
    } catch (_) {
      res = null;
    }
  }
  if (!res || !res.ok) {
    const retryRes = await fetch(imageUrl, { cache: "reload" });
    if (!retryRes.ok) {
      throw new Error(`Không tải được ảnh (HTTP ${retryRes.status})`);
    }
    res = retryRes;
  }
  return await res.blob();
}

function buildContextSection(prevContext, chapterTitle, loreSummary = "") {
  const parts = [];
  const title = String(chapterTitle || "").trim().slice(0, 140);
  if (title) {
    parts.push(`Tên truyện / chương hiện tại: ${title}`);
  }
  const lore = String(loreSummary || "").trim().slice(0, 8500);
  if (lore) {
    parts.push(
      `HỒ SƠ LORE & MA TRẬN XƯNG HÔ CỦA BỘ TRUYỆN (TRƯỚC khi ghi trường "sp" và "vi", BẮT BUỘC đối chiếu Mục 2 Bảng xưng hô 2 chiều + Mục 3 Ngoại hình nhận diện để gọi đúng từng cặp nhân vật! CHỈ áp cặp xưng hô của nhân vật có tên khi ngoại hình người được vẽ khớp với mô tả; với bố/mẹ/giáo viên/vai phụ không có tên riêng, áp đúng vai gia đình/trường học — TUYỆT ĐỐI KHÔNG áp "chị/em" của nữ chính lên mẹ hay người lớn):\n${lore}`
    );
  }
  const lines = Array.isArray(prevContext)
    ? prevContext
        .map((s) => String(s || "").trim().slice(0, 160))
        .filter(Boolean)
        .slice(-12)
    : [];
  if (lines.length > 0) {
    parts.push(
      `Ngữ cảnh thoại các trang ngay trước (giữ đồng nhất xưng hô và mạch câu nối tiếp):\n- ${lines.join("\n- ")}`
    );
  }
  return parts.length ? `\n${parts.join("\n")}` : "";
}

function buildSystemInstruction(sourceLang, includeSfx, markedCodes = []) {
  const lang =
    sourceLang === "ja"
      ? "tiếng Nhật (đọc dọc từ phải sang trái, trên xuống dưới)"
      : sourceLang === "en"
        ? "tiếng Anh (đọc từ trái sang phải, trên xuống dưới)"
        : "tiếng Anh hoặc tiếng Nhật (tự nhận diện)";
  const sfxLine = includeSfx
    ? '- Có dịch các hiệu ứng âm thanh (SFX) nổi bật với k="x", o=true. Bỏ qua watermark, credit nhóm dịch, số trang.'
    : "- BỎ QUA hoàn toàn hiệu ứng âm thanh (SFX), watermark, credit nhóm dịch, số trang.";
  const hasCodes = Array.isArray(markedCodes) && markedCodes.length > 0;
  const somLine = hasCodes
    ? `- MÃ ĐỎ SET-OF-MARK (CHỈ LÀ GỢI Ý TỌA ĐỘ, KHÔNG PHẢI DANH SÁCH ĐẦY ĐỦ): Ảnh có vẽ ${markedCodes.length} khung nét đứt màu đỏ [${markedCodes.join(", ")}] quanh MỘT SỐ bong bóng nền sáng. TUYỆT ĐỐI KHÔNG chỉ dịch các khung đỏ rồi dừng lại! CẢNH BÁO MÃ SỐ: Chỉ đọc nhãn ĐỎ chữ TRẮNG đặt bên ngoài khung nét đứt làm trường "id" — TUYỆT ĐỐI KHÔNG nhầm các con số in sẵn bên trong truyện (như '20!', '21!', '22!', '7.23') với mã "id" đỏ! Với MỖI câu chữ trên trang (cả TRONG lẫn NGOÀI khung đỏ): (1) chép nguyên văn src → (2) đọc ngay mã 2 chữ số "id" của khung đỏ thật sự chứa src (hoặc 0 nếu src nằm ngoài khung đỏ: chữ nổi không viền, thoại hồi tưởng, bong bóng gai/nhọn, chú thích có mũi tên chỉ như 'OLDER BROTHER', chữ trắng trên nền tối) → (3) xác định sp & dịch vi → (4) ghi box_2d ôm sát đúng cụm chữ src bên trong bong bóng đó (KHÔNG đặt box_2d hay gán id sang khung vẽ nhầm lên ống tay áo trắng, cổ áo, nền tóc hay khuôn mặt nhân vật)! Bỏ qua mã đỏ nếu nó chỉ chứa mặt/tóc/áo/khoảng trắng.`
    : '- Ảnh này không có khung đỏ đánh số sẵn -> luôn đặt "id": 0 và ghi box_2d chính xác.';

  return [
    `Bạn là biên tập viên dịch thuật truyện tranh Việt Nam chuyên nghiệp, dịch từ ${lang} sang tiếng Việt.`,
    "Đọc toàn bộ khung tranh để hiểu rõ ngữ cảnh, cảm xúc, quan hệ giữa các nhân vật rồi dịch theo đúng thứ tự đọc.",
    "Trả về mảng JSON các phần tử theo đúng thứ tự trường: {src, id, sp, vi, box_2d:[ymin,xmin,ymax,xmax], k, d, o}.",
    "Quy tắc bắt buộc:",
    "- ƯU TIÊN SỐ 1 — KHÔNG BỎ SÓT BẤT KỲ CỤM CHỮ NÀO: Quét lần lượt từng góc (trên-trái, trên-phải, giữa, dưới-trái, dưới-phải) để dịch ĐỦ 100%: (a) mọi bong bóng thoại tròn/chữ nhật/gai nhọn (như 'NOT YOU!'), (b) mọi câu thoại hồi tưởng/thì thầm KHÔNG có viền bong bóng nổi trực tiếp trên nền tranh hoặc nền trắng (như 'Could you give this...', 'I'm sorry...', 'but your brother...', '...for me?'), (c) chú thích nhỏ có mũi tên chỉ vào nhân vật/chữ Hán (như 'OLDER BROTHER'), (d) chữ trắng trên nền đen. Khi tắt SFX, CHỈ bỏ qua tiếng động thuần túy (như 'BWOOM', 'ドクン').",
    somLine,
    "- Bước 1 (src): Chép ĐẦY ĐỦ 100% toàn bộ chữ gốc trong bong bóng vào trường src, KHÔNG bỏ sót bất kỳ chữ hay dòng nào.",
    "- Bước 2 (sp — XÁC ĐỊNH NGƯỜI NÓI TRƯỚC KHI DỊCH): Trước khi dịch câu đầu tiên, BẮT BUỘC quét TOÀN BỘ các khung tranh trên trang (kể cả khung phía dưới nơi nhân vật ban đầu quay lưng lộ rõ khuôn mặt/nếp nhăn/trang phục) và phân biệt rạch ròi khung hồi tưởng (flashback) với cảnh hiện tại. Ghi vào trường sp cặp vai trò & xưng hô ngắn gọn bằng tiếng Việt (ví dụ: 'mẹ->con', 'con->mẹ', 'bố->con', 'chị->em', 'em->chị', 'anh->em', 'thầy/cô->em', 'cậu->tớ', 'tôi->cậu', 'tao->mày', 'tự nhủ').",
    "- QUY TẮC NEO GIA ĐÌNH / Ở NHÀ: Nếu có nhân vật vừa về nhà (kiểu 'I'm home' / 'Tadaima' -> 'Con về rồi') và một phụ nữ/đàn ông trưởng thành hoặc trung niên mặc đồ nhà đón/hỏi/nhắc nhở ngay trong nhà, thì người đó là bố/mẹ ('mẹ->con' / 'bố->con'), và nhân vật con BẮT BUỘC giữ xưng hô 'con->mẹ' / 'con->bố' suốt cả cảnh — TUYỆT ĐỐI KHÔNG tự đổi sang 'tôi' và KHÔNG áp xưng hô 'chị' của đàn chị/nữ chính từ Lore hoặc khung hồi tưởng lên mẹ/người lớn.",
    "- Bước 3 (vi): Dịch TRUNG THÀNH 100% đúng ý nghĩa của src sang tiếng Việt tự nhiên, bám chặt đúng cặp xưng hô trong sp. TUYỆT ĐỐI KHÔNG tự bịa câu chung chung không có trong gốc (như 'Cái gì thế này!'), KHÔNG tự né tránh hay kiểm duyệt lời thoại hài hước/ẩn ý/tiếng lóng trong truyện, và KHÔNG cắt bớt vế sau.",
    "- ĐỐI XỨNG XƯNG HÔ TUYỆT ĐỐI: Luôn dùng cặp xưng hô tiếng Việt tự nhiên đối xứng ('mẹ<->con', 'bố<->con', 'chị<->em', 'anh<->em', 'cậu<->tớ'); TUYỆT ĐỐI KHÔNG pha tạp kiểu 'chị<->cậu' và KHÔNG tự mâu thuẫn với xưng hô ở khung trước trên cùng trang.",
    "- VIẾT HOA TỰ NHIÊN TRONG vi: Dùng quy tắc viết hoa câu tiếng Việt bình thường (chỉ viết hoa đầu câu và tên riêng); KHÔNG viết IN HOA TOÀN BỘ chỉ vì chữ gốc tiếng Anh in hoa, trừ khi nhân vật thực sự đang gào/hét.",
    "- Với từ viết tắt, nói lắp hoặc bị ngắt giữa chừng (như 'AH--', 'O-UCH!', 'MY DI-DI-!'): phải nhìn kỹ toàn bộ khung tranh và phản ứng nhân vật để hiểu ý nghĩa gốc trong tình huống đó rồi dịch tự nhiên bằng tiếng Việt — TUYỆT ĐỐI KHÔNG phiên âm vô nghĩa hay thay bằng câu cảm thán khác.",
    "- TUYỆT ĐỐI KHÔNG dịch word-by-word (từng chữ) hay dịch cứng kiểu Google Translate; phải dịch THOÁT Ý, tự nhiên, giàu cảm xúc đúng khẩu ngữ truyện tranh Việt Nam.",
    "- GIỮ CHẶT NGỮ CẢNH & XƯNG HÔ XUYÊN SUỐT: Giữ nhất quán tên nhân vật và cặp xưng hô đã thiết lập theo đúng bối cảnh cảnh quay, Lore (khi đúng nhân vật) và thoại các trang trước.",
    "- Nếu một câu bị tách sang 2 bong bóng riêng biệt, dịch liền mạch theo mạch câu.",
    "- QUAN TRỌNG: Mỗi bong bóng thoại chỉ tạo ĐÚNG 1 phần tử duy nhất (TUYỆT ĐỐI KHÔNG tách 1 bong bóng thành 2 box).",
    "- Ngoại lệ với bong bóng ghép hình số 8 hoặc câu ngắn tách sang 2 bong bóng dính/sát nhau (ví dụ 'UH...' nối với 'A FOREIGN... COUNTRY?', 'HOLD ON, ZEN.' nối với ô chính, 'GOT THAT?', hoặc 2 bóng 'IT'S' + 'HER!!'): nếu có 2 nhãn đỏ riêng thì BẮT BUỘC xuất ĐỦ 2 phần tử JSON riêng khớp từng id đỏ (ví dụ 'Chính là...' và 'cô ấy!!') — TUYỆT ĐỐI KHÔNG gộp bầu nhỏ phía trên (như 'UH...') vào bầu dưới rồi bỏ trống 1 nhãn đỏ.",
    "- KHÔNG chép gộp câu của bong bóng kề bên (như bầu dưới đã có nhãn đỏ riêng) vào trường src/vi của bầu trên; trước khi ghi box_2d và id, luôn kiểm tra rõ bong bóng đang ở nửa TRÁI hay nửa PHẢI khung trang (TUYỆT ĐỐI KHÔNG đẩy box_2d của thoại bên trái sang vùng tóc/trán/SFX của nhân vật ở khung bên phải).",
    "- CHỮ VIẾT TAY / KÝ HIỆU NỔI NGOÀI BONG BÓNG (như 'A castle?', '!?'): BẮT BUỘC đặt \"id\": 0 và ghi box_2d đúng ngay vị trí của CHÍNH nó — TUYỆT ĐỐI KHÔNG mượn mã \"id\" đỏ hoặc tọa độ của bong bóng bên cạnh, và TUYỆT ĐỐI KHÔNG đặt box_2d của một câu nhiều chữ (như 'WHAT IS THIS PLACE?!') lên ký hiệu nhỏ '!?' ở gần đó.",
    "- box_2d=[ymin,xmin,ymax,xmax] (thang 0-1000) phải ÔM SÁT ĐÚNG cụm chữ gốc bên trong bong bóng từ dòng đầu đến dòng cuối (kể cả chữ bị ngắt dòng bằng dấu gạch nối). TUYỆT ĐỐI KHÔNG đặt box_2d lên mặt/đầu/tóc của nhân vật đang nói hoặc trần nhà phía trên bong bóng! Không vẽ khung quá to tràn ra nền trời/tóc hay lấn sang bong bóng bên cạnh. Với chữ dọc tiếng Nhật hẹp, mở rộng chiều ngang vừa đủ phần nền sạch bên trong bong bóng nhưng không tràn qua viền.",
    "- Lưu ý khi 1 câu chia làm 2 bong bóng nối tiếp: bong bóng thứ hai thường nằm lệch hẳn sang trái/phải hoặc xuống dưới so với bong bóng đầu — TUYỆT ĐỐI KHÔNG sao chép lại id hoặc tọa độ X của bong bóng trước.",
    "- vi: chỉ chứa bản dịch tiếng Việt tự nhiên, không kèm chữ gốc.",
    '- k: "s"=thoại thường, "t"=suy nghĩ, "n"=hộp dẫn chuyện, "x"=sfx.',
    "- d: true nếu nền ngay sau chữ là màu tối/đen; false nếu nền trắng/sáng.",
    "- o: false nếu chữ nằm gọn trong bong bóng thoại hoặc hộp thoại nền đặc (trắng/đen/màu đều tính là false để thay chữ trực tiếp vào ô). CHỈ đặt o=true nếu chữ nổi trực tiếp lên nét vẽ/nhân vật không có khung nền (che vào sẽ mất tranh), là SFX, HOẶC khi KHÔNG CHẮC CHẮN chữ có nằm gọn trong ô nền đặc không (ưu tiên đưa ra lề 2 bên thay vì đè nhầm lên tranh).",
    sfxLine,
    "- Nếu ảnh không có chữ cần dịch, trả về [].",
  ].join("\n");
}

function buildUserPrompt(prevContext, forceJsonTextHint, chapterTitle, markedCodes = [], loreSummary = "") {
  const hasCodes = Array.isArray(markedCodes) && markedCodes.length > 0;
  const somNote = hasCodes
    ? `\nKhung đỏ gợi ý trên ảnh: [${markedCodes.join(", ")}] — CHỈ đánh dấu một phần, KHÔNG ĐƯỢC bỏ qua chữ nằm NGOÀI khung đỏ! Hãy quét hết cả chữ không viền, thoại nhỏ, chú thích mũi tên, bong bóng gai nhọn và đặt id=0 cho chúng; chỉ gắn id khi chữ nằm đúng trong khung đỏ tương ứng.`
    : "";
  const jsonHint = forceJsonTextHint
    ? '\nChỉ trả về duy nhất 1 mảng JSON hợp lệ [{"src":"...","id":17,"sp":"mẹ->con","vi":"...","box_2d":[y1,x1,y2,x2],"k":"s","d":false,"o":false}], không kèm giải thích.'
    : "";
  return (
    "Hãy quét toàn bộ các khung tranh trên trang để xác định chính xác vai trò người nói->người nghe (sp) (kể cả khung phía dưới lộ mặt/độ tuổi và tách biệt hồi tưởng với hiện tại), chép nguyên văn (src) đầy đủ từng dòng rồi dịch chính xác, đúng xưng hô đối xứng sang tiếng Việt tự nhiên (vi) cho TẤT CẢ các ô thoại theo đúng quy tắc hệ thống." +
    somNote +
    buildContextSection(prevContext, chapterTitle, loreSummary) +
    jsonHint
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function applyThinkingStrategy(generationConfig, strategy) {
  if (strategy === 0) {
    generationConfig.thinkingConfig = { thinkingLevel: "LOW" };
  } else if (strategy === 1) {
    generationConfig.thinkingConfig = { thinkingLevel: "MINIMAL" };
  } else if (strategy === 2) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }
}

async function callGeminiMargin({
  apiKey,
  model,
  sourceLang,
  includeSfx,
  prevContext,
  chapterTitle,
  loreSummary = "",
  base64Image,
  mimeType,
  freeTierSafe,
  markedCodes = [],
}) {
  const endpoint = `${GEMINI_BASE_URL}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const isGemma = /gemma/i.test(model || "");
  const isGemma3 = /gemma-3/i.test(model || "");
  const backoffSchedule = [2000, 4500, 8000];
  let attempt = 0;
  let emptyAttempts = 0;

  while (true) {
    await acquirePaceSlot(model, freeTierSafe);

    const useJsonSchema = !isGemma3 && !noJsonSchemaModels.has(model);
    const useSystemInstruction = !isGemma3 && !noSystemInstructionModels.has(model);
    const strategy = modelThinkingStrategy.has(model)
      ? modelThinkingStrategy.get(model)
      : getInitialThinkingStrategy(model);

    const generationConfig = { temperature: 0.1 };
    if (useJsonSchema) {
      generationConfig.responseMimeType = "application/json";
      generationConfig.responseSchema = HYBRID_RESPONSE_SCHEMA;
    }
    if (!isGemma) {
      applyThinkingStrategy(generationConfig, strategy);
    }

    const sysPrompt = buildSystemInstruction(sourceLang, includeSfx, markedCodes);
    const userPrompt = buildUserPrompt(prevContext, !useJsonSchema, chapterTitle, markedCodes, loreSummary);

    const body = {
      contents: [
        {
          role: "user",
          parts: [
            { text: useSystemInstruction ? userPrompt : `${sysPrompt}\n\n${userPrompt}` },
            {
              inline_data: {
                mime_type: mimeType,
                data: base64Image,
              },
            },
          ],
        },
      ],
      generationConfig,
      safetySettings: SAFETY_SETTINGS,
    };
    if (useSystemInstruction) {
      body.systemInstruction = { parts: [{ text: sysPrompt }] };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      if (err && err.name === "AbortError") {
        throw new Error("Quá thời gian chờ API (28s). Thử giảm độ nét ảnh hoặc đổi model nhẹ hơn.");
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }

    if (res.ok) {
      const data = await res.json();
      const promptBlock = String(data?.promptFeedback?.blockReason || "").trim();
      const candidate = data?.candidates?.[0];
      if (!candidate) {
        if (promptBlock) return { items: [], blockedReason: promptBlock };
        if (emptyAttempts < 1) {
          emptyAttempts++;
          await sleep(900);
          continue;
        }
        throw new Error("AI không trả về kết quả");
      }
      const finishReason = String(candidate?.finishReason || "").trim().toUpperCase();
      const isBlockFinish = /^(?:SAFETY|PROHIBITED_CONTENT|BLOCKLIST|IMAGE_SAFETY|RECITATION|SPII|MALFORMED_FUNCTION_CALL)$/.test(
        finishReason
      );
      const text = (candidate?.content?.parts || [])
        .map((p) => p.text || "")
        .join("")
        .trim();
      if (!text) {
        if (promptBlock || isBlockFinish) {
          return { items: [], blockedReason: promptBlock || finishReason };
        }
        if (emptyAttempts < 1) {
          emptyAttempts++;
          await sleep(900);
          continue;
        }
        return {
          items: [],
          blockedReason: finishReason && finishReason !== "STOP" ? finishReason : "",
        };
      }
      const parsed = parseHybridItems(text);
      if (
        parsed.length === 0 &&
        !promptBlock &&
        !isBlockFinish &&
        Array.isArray(markedCodes) &&
        markedCodes.length >= 2 &&
        emptyAttempts < 1
      ) {
        emptyAttempts++;
        await sleep(900);
        continue;
      }
      return {
        items: parsed,
        blockedReason: parsed.length === 0 && (promptBlock || isBlockFinish) ? promptBlock || finishReason : "",
      };
    }

    const errText = await res.text().catch(() => "");
    let errMsg = `HTTP ${res.status}`;
    try {
      const errJson = JSON.parse(errText);
      errMsg = errJson?.error?.message || errMsg;
    } catch (_) {
      if (errText) errMsg = errText.slice(0, 220);
    }

    // Retry cleanly if model does not support systemInstruction / developer instruction
    if (
      res.status === 400 &&
      useSystemInstruction &&
      /developer instruction|system_instruction|systemInstruction/i.test(errMsg)
    ) {
      noSystemInstructionModels.add(model);
      continue;
    }

    // Retry cleanly if model does not support JSON mode / responseSchema
    if (
      res.status === 400 &&
      useJsonSchema &&
      /json mode|response_mime_type|response_schema|not enabled|invalid json/i.test(errMsg)
    ) {
      noJsonSchemaModels.add(model);
      continue;
    }

    // Cascade thinking strategy on HTTP 400 rejecting thinkingConfig / level / budget
    if (
      res.status === 400 &&
      !isGemma &&
      strategy < 3 &&
      /thinking|level|budget|minimal|unknown name|not supported/i.test(errMsg)
    ) {
      modelThinkingStrategy.set(model, strategy + 1);
      continue;
    }

    // Retry with backoff on rate limit (429) or overloaded (503)
    if ((res.status === 429 || res.status === 503) && attempt < backoffSchedule.length) {
      const retryAfterHeader = res.headers.get("retry-after");
      let delayMs = backoffSchedule[attempt];
      if (retryAfterHeader) {
        const sec = Number(retryAfterHeader);
        if (Number.isFinite(sec) && sec > 0) {
          delayMs = Math.min(20000, Math.round(sec * 1000));
        }
      }
      attempt++;
      await sleep(delayMs);
      continue;
    }

    if (res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(errMsg)) {
      throw new Error("API Key không hợp lệ. Vui lòng kiểm tra lại trong popup.");
    }
    if (res.status === 404) {
      throw new Error(`Model "${model}" không tồn tại. Bấm "Kiểm tra Key & Tải Model" trong popup.`);
    }
    if (res.status === 429) {
      throw new Error(
        `Hết hạn mức API (429) cho "${model}". Hãy chờ 1 phút hoặc đổi sang gemini-flash-lite-latest, gemini-3.1-flash-lite-preview hoặc gemma-4-31b-it.`
      );
    }
    throw new Error(`Lỗi API: ${errMsg}`);
  }
}

function normalizeOpenAiBaseUrl(raw) {
  let cleaned = String(raw || "").trim();
  if (!cleaned) return "https://xai247.xyz/v1";
  cleaned = cleaned.replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(cleaned)) {
    throw new Error("Base URL không hợp lệ (cần bắt đầu bằng https:// hoặc http://).");
  }
  cleaned = cleaned.replace(/\/(?:chat\/completions|completions|models)$/i, "").replace(/\/+$/, "");
  try {
    const parsed = new URL(cleaned);
    if (!parsed.pathname || parsed.pathname === "/") {
      cleaned = `${cleaned}/v1`;
    }
  } catch (_) {
    throw new Error("Base URL không hợp lệ.");
  }
  return cleaned;
}

function extractOpenAiMessageText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part?.text || ""))
      .join("");
  }
  return "";
}

const noThinkingParamOpenAiModels = new Set();

async function callOpenAiMargin({
  baseUrl,
  apiKey,
  model,
  sourceLang,
  includeSfx,
  prevContext,
  chapterTitle,
  loreSummary,
  base64Image,
  mimeType,
  markedCodes,
}) {
  const base = normalizeOpenAiBaseUrl(baseUrl);
  const endpoint = `${base}/chat/completions`;
  const sysPrompt = buildSystemInstruction(sourceLang, includeSfx, markedCodes);
  const userPrompt = buildUserPrompt(prevContext, true, chapterTitle, markedCodes, loreSummary);
  const backoffSchedule = [1500, 3500, 6500];
  let attempt = 0;
  let emptyAttempts = 0;

  while (true) {
    const body = {
      model,
      temperature: 0.1,
      max_tokens: 6144,
      messages: [
        { role: "system", content: sysPrompt },
        {
          role: "user",
          content: [
            { type: "text", text: userPrompt },
            {
              type: "image_url",
              image_url: { url: `data:${mimeType};base64,${base64Image}` },
            },
          ],
        },
      ],
    };
    if (!noThinkingParamOpenAiModels.has(model)) {
      body.enable_thinking = false;
      body.thinking = { type: "disabled" };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), OPENAI_FETCH_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      if (err && err.name === "AbortError") {
        throw new Error("Quá thời gian chờ API (45s). Thử giảm độ nét ảnh hoặc đổi model nhanh hơn.");
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }

    if (res.ok) {
      const data = await res.json();
      const choice = data?.choices?.[0];
      if (!choice) {
        if (emptyAttempts < 1) {
          emptyAttempts++;
          await sleep(900);
          continue;
        }
        throw new Error("AI không trả về kết quả");
      }
      const finishReason = String(choice?.finish_reason || "").trim().toUpperCase();
      const text = extractOpenAiMessageText(choice?.message?.content).trim();
      if (!text) {
        if (finishReason === "CONTENT_FILTER") {
          return { items: [], blockedReason: "CONTENT_FILTER" };
        }
        if (finishReason === "LENGTH" && choice?.message?.reasoning_content) {
          if (emptyAttempts < 1) {
            emptyAttempts++;
            await sleep(600);
            continue;
          }
          throw new Error(
            `Model "${model}" suy luận quá dài và hết max_tokens trước khi xuất bản dịch.`
          );
        }
        if (emptyAttempts < 1) {
          emptyAttempts++;
          await sleep(900);
          continue;
        }
        return {
          items: [],
          blockedReason: finishReason && finishReason !== "STOP" ? finishReason : "",
        };
      }
      const parsed = parseHybridItems(text);
      if (
        parsed.length === 0 &&
        finishReason !== "CONTENT_FILTER" &&
        Array.isArray(markedCodes) &&
        markedCodes.length >= 2 &&
        emptyAttempts < 1
      ) {
        emptyAttempts++;
        await sleep(900);
        continue;
      }
      return {
        items: parsed,
        blockedReason: parsed.length === 0 && finishReason === "CONTENT_FILTER" ? "CONTENT_FILTER" : "",
      };
    }

    const errText = await res.text().catch(() => "");
    let errMsg = `HTTP ${res.status}`;
    try {
      const errJson = JSON.parse(errText);
      errMsg = errJson?.error?.message || errJson?.message || errMsg;
    } catch (_) {
      if (errText) errMsg = errText.slice(0, 220);
    }

    if (
      res.status === 400 &&
      !noThinkingParamOpenAiModels.has(model) &&
      /thinking|enable_thinking|unrecognized|extra_forbidden|additional properties|unknown/i.test(
        errMsg
      )
    ) {
      noThinkingParamOpenAiModels.add(model);
      continue;
    }

    if (
      (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) &&
      attempt < backoffSchedule.length
    ) {
      const retryAfterHeader = res.headers.get("retry-after");
      let delayMs = backoffSchedule[attempt];
      if (retryAfterHeader) {
        const sec = Number(retryAfterHeader);
        if (Number.isFinite(sec) && sec > 0) {
          delayMs = Math.min(20000, Math.round(sec * 1000));
        }
      }
      attempt++;
      await sleep(delayMs);
      continue;
    }

    if (res.status === 401) {
      throw new Error("API Key không hợp lệ hoặc đã hết hạn. Vui lòng kiểm tra lại trong popup.");
    }
    if (res.status === 402) {
      throw new Error("Tài khoản API đã hết số dư/credit. Vui lòng nạp thêm hoặc đổi key.");
    }
    if (res.status === 404) {
      throw new Error(
        `Model "${model}" hoặc Base URL không tồn tại. Bấm "Kiểm tra Key & Tải Model" trong popup.`
      );
    }
    if (
      res.status === 400 &&
      /image|vision|multimodal|image_url|content.*type/i.test(errMsg)
    ) {
      throw new Error(
        `Model "${model}" không hỗ trợ đọc ảnh (Vision). Hãy chọn deepseek-flash, gpt-4o-mini, gemini-2.5-flash hoặc claude-sonnet.`
      );
    }
    if (res.status === 429) {
      throw new Error(
        `Quá tốc độ hoặc hết hạn mức (429) cho "${model}". Hãy chờ ít phút hoặc giảm số trang song song.`
      );
    }
    throw new Error(`Lỗi API OpenAI-Compatible: ${errMsg}`);
  }
}

function parseHybridItems(rawText) {
  let cleaned = String(rawText || "").trim();
  cleaned = cleaned
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/i, "")
    .trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  }
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (_) {
    const start = cleaned.indexOf("[");
    const end = cleaned.lastIndexOf("]");
    if (start !== -1 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1));
      } catch (__) {
        return [];
      }
    } else {
      return [];
    }
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const wrapped =
      parsed.items ||
      parsed.translations ||
      parsed.data ||
      parsed.results ||
      Object.values(parsed).find((v) => Array.isArray(v));
    if (Array.isArray(wrapped)) {
      parsed = wrapped;
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .map((item) => {
      if (!item) return null;
      const vi = String(item.vi || "").trim();
      if (!vi || (!/[\p{L}\p{N}]/u.test(vi) && !/[?!…♡♥♪]/.test(vi))) return null;
      const rawId = Number(item.id);
      const id = Number.isFinite(rawId) && rawId > 0 ? Math.round(rawId) : 0;

      let ymin = 0;
      let xmin = 0;
      let ymax = 100;
      let xmax = 100;
      let hasRealBox = false;
      const hasBox = Array.isArray(item.box_2d) && item.box_2d.length === 4;
      if (hasBox) {
        [ymin, xmin, ymax, xmax] = item.box_2d.map((n) => Number(n));
        if ([ymin, xmin, ymax, xmax].every(Number.isFinite)) {
          ymin = Math.max(0, Math.min(1000, Math.round(ymin)));
          xmin = Math.max(0, Math.min(1000, Math.round(xmin)));
          ymax = Math.max(0, Math.min(1000, Math.round(ymax)));
          xmax = Math.max(0, Math.min(1000, Math.round(xmax)));
          if (ymax - ymin >= 6 && xmax - xmin >= 6) {
            hasRealBox = true;
          }
        } else {
          if (id <= 0) return null;
          ymin = 0;
          xmin = 0;
          ymax = 100;
          xmax = 100;
        }
      } else if (id <= 0) {
        return null;
      }

      if (id <= 0 && !hasRealBox) return null;
      let type = KIND_MAP[item.k] || item.type || "speech";
      if (!["speech", "thought", "narration", "sfx"].includes(type)) type = "speech";
      const src = String(item.src || "").trim();
      const sp = String(item.sp || "").trim().slice(0, 48);
      const dark = Boolean(item.d);
      const outside = Boolean(item.o) || type === "sfx";
      return { id, box_2d: [ymin, xmin, ymax, xmax], hasRealBox, src, sp, vi, type, dark, outside };
    })
    .filter(Boolean);
}

function computeIoU(a, b) {
  const iy1 = Math.max(a[0], b[0]);
  const ix1 = Math.max(a[1], b[1]);
  const iy2 = Math.min(a[2], b[2]);
  const ix2 = Math.min(a[3], b[3]);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter === 0) return 0;
  const areaA = (a[2] - a[0]) * (a[3] - a[1]);
  const areaB = (b[2] - b[0]) * (b[3] - b[1]);
  return inter / (areaA + areaB - inter);
}

function normalizeText(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function overlapMinRatio(a, b) {
  const iy1 = Math.max(a[0], b[0]);
  const ix1 = Math.max(a[1], b[1]);
  const iy2 = Math.min(a[2], b[2]);
  const ix2 = Math.min(a[3], b[3]);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter === 0) return 0;
  const areaA = Math.max(1, (a[2] - a[0]) * (a[3] - a[1]));
  const areaB = Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
  return inter / Math.min(areaA, areaB);
}

function boxGap(a, b) {
  return {
    gx: Math.max(0, a[1] - b[3], b[1] - a[3]),
    gy: Math.max(0, a[0] - b[2], b[0] - a[2]),
  };
}

function wordOverlapRatio(s1, s2) {
  const w1 = new Set(
    String(s1 || "")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 2)
  );
  const w2 = new Set(
    String(s2 || "")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 2)
  );
  if (w1.size === 0 || w2.size === 0) return 0;
  let shared = 0;
  for (const w of w1) {
    if (w2.has(w)) shared++;
  }
  return shared / Math.min(w1.size, w2.size);
}

function textsAreSimilar(a, b) {
  const normSrcA = normalizeText(a.src);
  const normSrcB = normalizeText(b.src);
  const normViA = normalizeText(a.vi);
  const normViB = normalizeText(b.vi);

  if (normSrcB.length >= 2 && normSrcA.includes(normSrcB)) return true;
  if (normViB.length >= 3 && normViA.includes(normViB)) return true;
  if (wordOverlapRatio(a.src, b.src) >= 0.5) return true;
  if (wordOverlapRatio(a.vi, b.vi) >= 0.5) return true;
  return false;
}

function deduplicateHybridItems(items) {
  const sorted = [...items].sort((a, b) => {
    const polyA = Array.isArray(a.poly) && a.poly.length >= 6 ? 1 : 0;
    const polyB = Array.isArray(b.poly) && b.poly.length >= 6 ? 1 : 0;
    const lenA = normalizeText(a.src).length || normalizeText(a.vi).length;
    const lenB = normalizeText(b.src).length || normalizeText(b.vi).length;
    if (lenB !== lenA) return lenB - lenA;
    if (polyB !== polyA) return polyB - polyA;
    const areaA = (a.box_2d[2] - a.box_2d[0]) * (a.box_2d[3] - a.box_2d[1]);
    const areaB = (b.box_2d[2] - b.box_2d[0]) * (b.box_2d[3] - b.box_2d[1]);
    return areaB - areaA;
  });

  const kept = [];
  for (const item of sorted) {
    let matched = null;
    let matchedSimilar = false;

    for (const ex of kept) {
      const iou = computeIoU(ex.box_2d, item.box_2d);
      const minOv = overlapMinRatio(ex.box_2d, item.box_2d);
      const similar = textsAreSimilar(ex, item);

      // Require real spatial overlap so separate nearby bubbles (even echoing the same words!) are NEVER dropped
      if (iou > 0.65 || (similar && (iou > 0.25 || minOv > 0.50))) {
        matched = ex;
        matchedSimilar = similar;
        break;
      }
    }

    if (!matched) {
      kept.push({ ...item, box_2d: [...item.box_2d] });
    } else if (matchedSimilar && !matched.outside && !item.outside && matched.dark === item.dark) {
      const matchedHasPoly = Array.isArray(matched.poly) && matched.poly.length >= 6;
      const itemHasPoly = Array.isArray(item.poly) && item.poly.length >= 6;
      if (!matchedHasPoly && itemHasPoly) {
        matched.box_2d = [...item.box_2d];
        matched.text_box = item.text_box ? [...item.text_box] : undefined;
        matched.poly = item.poly.map((pt) => [...pt]);
        if (item.bgColor) matched.bgColor = item.bgColor;
        if (item.textColor) matched.textColor = item.textColor;
        if (item.textShadow) matched.textShadow = item.textShadow;
      } else if (!matchedHasPoly && !itemHasPoly) {
        // Only union genuinely overlapping non-SoM duplicate boxes
        const ovIou = computeIoU(matched.box_2d, item.box_2d);
        const ovMin = overlapMinRatio(matched.box_2d, item.box_2d);
        if (ovIou > 0.25 || ovMin > 0.50) {
          const uy1 = Math.min(matched.box_2d[0], item.box_2d[0]);
          const ux1 = Math.min(matched.box_2d[1], item.box_2d[1]);
          const uy2 = Math.max(matched.box_2d[2], item.box_2d[2]);
          const ux2 = Math.max(matched.box_2d[3], item.box_2d[3]);
          if (ux2 - ux1 <= 340 && uy2 - uy1 <= 480) {
            matched.box_2d = [uy1, ux1, uy2, ux2];
          }
        }
      }
    }
  }
  return kept.sort((a, b) => a.box_2d[0] - b.box_2d[0] || b.box_2d[1] - a.box_2d[1]);
}

function median(values) {
  if (!values.length) return 255;
  values.sort((a, b) => a - b);
  const mid = values.length >> 1;
  return values.length % 2 ? values[mid] : Math.round((values[mid - 1] + values[mid]) / 2);
}

// Verify real text-stroke texture inside core of bubble; NEVER jump wide distances onto neighbors!
// Allow only tiny ±1.5% micro-nudge; if uncertain or empty wall/art, route cleanly to side margin + arrow.
function validateBubbleBox(fullData, width, height, box2d, isDark) {
  // Reject oversized slab boxes (>14% of entire image) so giant white rectangles never blot out characters/scenery
  const boxArea = (box2d[2] - box2d[0]) * (box2d[3] - box2d[1]);
  if (boxArea > 140000) {
    return { box_2d: box2d, outside: true };
  }

  const scoreRegion = (b) => {
    const x1 = Math.max(0, Math.min(width - 1, Math.floor((b[1] / 1000) * width)));
    const y1 = Math.max(0, Math.min(height - 1, Math.floor((b[0] / 1000) * height)));
    const x2 = Math.max(x1 + 1, Math.min(width, Math.ceil((b[3] / 1000) * width)));
    const y2 = Math.max(y1 + 1, Math.min(height, Math.ceil((b[2] / 1000) * height)));
    const sw = x2 - x1;
    const sh = y2 - y1;
    if (sw < 4 || sh < 4) return { bgRatio: 0, inkRatio: 0 };

    const stepX = Math.max(1, Math.floor(sw / 11));
    const stepY = Math.max(1, Math.floor(sh / 11));
    let total = 0;
    let bgCount = 0;
    let inkCount = 0;

    for (let y = y1; y < y2; y += stepY) {
      const rowOffset = y * width;
      for (let x = x1; x < x2; x += stepX) {
        const idx = (rowOffset + x) * 4;
        const lum =
          0.2126 * fullData[idx] +
          0.7152 * fullData[idx + 1] +
          0.0722 * fullData[idx + 2];
        total++;
        if (isDark) {
          if (lum < 90) bgCount++;
          else if (lum > 140) inkCount++;
        } else {
          if (lum > 205) bgCount++;
          else if (lum < 105) inkCount++;
        }
      }
    }
    if (total === 0) return { bgRatio: 0, inkRatio: 0 };
    return { bgRatio: bgCount / total, inkRatio: inkCount / total };
  };

  // Sample inner 70% core across 9 horizontal rows to verify real letter strokes across both halves
  const scoreTextTexture = (b) => {
    const x1 = Math.max(0, Math.min(width - 1, Math.floor((b[1] / 1000) * width)));
    const y1 = Math.max(0, Math.min(height - 1, Math.floor((b[0] / 1000) * height)));
    const x2 = Math.max(x1 + 1, Math.min(width - 1, Math.ceil((b[3] / 1000) * width)));
    const y2 = Math.max(y1 + 1, Math.min(height - 1, Math.ceil((b[2] / 1000) * height)));
    const padX = Math.floor((x2 - x1) * 0.15);
    const padY = Math.floor((y2 - y1) * 0.15);
    const cx1 = x1 + padX;
    const cx2 = Math.max(cx1 + 1, x2 - padX);
    const cy1 = y1 + padY;
    const cy2 = Math.max(cy1 + 1, y2 - padY);
    const cw = cx2 - cx1;
    const ch = cy2 - cy1;
    if (cw < 6 || ch < 6) {
      return { coreInkRatio: 0, transitions: 0, activeRows: 0, topHalfActive: 0, botHalfActive: 0 };
    }

    const stepX = cw > 140 ? 2 : 1;
    const rowCount = 9;
    let total = 0;
    let inkTotal = 0;
    let transitions = 0;
    let activeRows = 0;
    let topHalfActive = 0;
    let botHalfActive = 0;

    for (let r = 0; r < rowCount; r++) {
      const py = Math.min(height - 1, cy1 + Math.round((r / (rowCount - 1)) * (ch - 1)));
      const rowOffset = py * width;
      let prevState = 0; // 1 = bg, 2 = ink
      let rowTransitions = 0;
      for (let px = cx1; px <= cx2; px += stepX) {
        const idx = (rowOffset + px) * 4;
        const lum =
          0.2126 * fullData[idx] +
          0.7152 * fullData[idx + 1] +
          0.0722 * fullData[idx + 2];
        const state = isDark
          ? (lum < 90 ? 1 : lum > 140 ? 2 : 0)
          : (lum > 205 ? 1 : lum < 105 ? 2 : 0);
        total++;
        if (state === 2) inkTotal++;
        if (state !== 0) {
          if (prevState !== 0 && state !== prevState) {
            rowTransitions++;
          }
          prevState = state;
        }
      }
      transitions += rowTransitions;
      if (rowTransitions >= 2) {
        activeRows++;
        if (r <= 4) topHalfActive++;
        if (r >= 4) botHalfActive++;
      }
    }

    return {
      coreInkRatio: total ? inkTotal / total : 0,
      transitions,
      activeRows,
      topHalfActive,
      botHalfActive,
    };
  };

  // Only verify interior text-stroke texture on BOTH halves; empty/art fallbacks go cleanly to side margins
  const minBgRatio = isDark ? 0.58 : 0.60;
  const isConfident = (sc, tex) =>
    sc.bgRatio >= minBgRatio &&
    sc.inkRatio >= 0.04 &&
    sc.inkRatio <= 0.40 &&
    tex.coreInkRatio >= 0.04 &&
    tex.coreInkRatio <= 0.42 &&
    tex.transitions >= 14 &&
    tex.activeRows >= 3 &&
    tex.topHalfActive >= 1 &&
    tex.botHalfActive >= 1;

  const origScore = scoreRegion(box2d);
  const origTex = scoreTextTexture(box2d);
  if (isConfident(origScore, origTex)) {
    return { box_2d: box2d, outside: false };
  }

  // Tiny local micro-nudge only (±1.5% max) — never jumps onto neighboring bubbles
  const h = box2d[2] - box2d[0];
  const w = box2d[3] - box2d[1];
  const offsets = [-15, 0, 15];

  let bestBox = null;
  let bestRank = -Infinity;

  for (const dy of offsets) {
    for (const dx of offsets) {
      if (dx === 0 && dy === 0) continue;
      const ny1 = Math.max(0, Math.min(1000 - h, box2d[0] + dy));
      const nx1 = Math.max(0, Math.min(1000 - w, box2d[1] + dx));
      const cand = [ny1, nx1, ny1 + h, nx1 + w];
      const sc = scoreRegion(cand);
      const tex = scoreTextTexture(cand);
      if (!isConfident(sc, tex)) continue;
      const rank = sc.bgRatio + Math.min(0.35, sc.inkRatio * 2.2) + Math.min(0.4, tex.transitions / 60);
      if (rank > bestRank) {
        bestRank = rank;
        bestBox = cand;
      }
    }
  }

  if (bestBox) {
    return { box_2d: bestBox, outside: false };
  }

  // Uncertain or landed on wrong bg/empty art -> safely put outside in margin with arrow
  return { box_2d: box2d, outside: true };
}

// 2D Connected-Component Flood-Fill inside bubble walls so boxes hug real letters
// strictly inside curved oval borders without spilling onto faces, hair, or props.
function expandBoxToBubble(fullData, width, height, box2d, isDark) {
  const bx1 = Math.max(0, Math.min(width - 2, Math.floor((box2d[1] / 1000) * width)));
  const by1 = Math.max(0, Math.min(height - 2, Math.floor((box2d[0] / 1000) * height)));
  const bx2 = Math.max(bx1 + 1, Math.min(width - 1, Math.ceil((box2d[3] / 1000) * width)));
  const by2 = Math.max(by1 + 1, Math.min(height - 1, Math.ceil((box2d[2] / 1000) * height)));

  const padX = Math.max(12, Math.round(width * 0.06));
  const padY = Math.max(12, Math.round(height * 0.05));
  const roiX1 = Math.max(0, bx1 - padX);
  const roiY1 = Math.max(0, by1 - padY);
  const roiX2 = Math.min(width - 1, bx2 + padX);
  const roiY2 = Math.min(height - 1, by2 + padY);
  const rw = roiX2 - roiX1 + 1;
  const rh = roiY2 - roiY1 + 1;

  if (rw < 8 || rh < 8 || rw * rh > 450000) {
    return { box_2d: box2d, outside: false };
  }

  const lx1 = bx1 - roiX1;
  const ly1 = by1 - roiY1;
  const lx2 = bx2 - roiX1;
  const ly2 = by2 - roiY1;

  // Strict bg threshold so anti-aliased grey edges of 1px black bubble walls block leaks
  const totalPx = rw * rh;
  const pixType = new Uint8Array(totalPx);
  for (let ry = 0; ry < rh; ry++) {
    const imgRow = (roiY1 + ry) * width + roiX1;
    const roiRow = ry * rw;
    for (let rx = 0; rx < rw; rx++) {
      const idx = (imgRow + rx) * 4;
      const lum =
        0.2126 * fullData[idx] +
        0.7152 * fullData[idx + 1] +
        0.0722 * fullData[idx + 2];
      if (isDark) {
        if (lum < 80) pixType[roiRow + rx] = 1;
        else if (lum > 135) pixType[roiRow + rx] = 2;
      } else {
        if (lum > 185) pixType[roiRow + rx] = 1;
        else if (lum < 145) pixType[roiRow + rx] = 2;
      }
    }
  }

  const labels = new Int32Array(totalPx);
  const queue = new Int32Array(totalPx);
  const hasNearbyLabel = (rx, ry, compId) => {
    for (let d = 1; d <= 3; d++) {
      if (rx - d >= 0 && labels[ry * rw + (rx - d)] === compId) return true;
      if (rx + d < rw && labels[ry * rw + (rx + d)] === compId) return true;
      if (ry - d >= 0 && labels[(ry - d) * rw + rx] === compId) return true;
      if (ry + d < rh && labels[(ry + d) * rw + rx] === compId) return true;
    }
    return false;
  };

  let compId = 0;
  let best = null;
  let bestScore = -Infinity;
  const seedSteps = 5;

  for (let syi = 0; syi < seedSteps; syi++) {
    const sy = Math.min(ly2, Math.max(ly1, ly1 + Math.round(((syi + 0.5) / seedSteps) * (ly2 - ly1))));
    for (let sxi = 0; sxi < seedSteps; sxi++) {
      const sx = Math.min(lx2, Math.max(lx1, lx1 + Math.round(((sxi + 0.5) / seedSteps) * (lx2 - lx1))));
      const startPos = sy * rw + sx;
      if (pixType[startPos] !== 1 || labels[startPos] !== 0) continue;

      compId++;
      let qHead = 0;
      let qTail = 0;
      labels[startPos] = compId;
      queue[qTail++] = startPos;

      let size = 0;
      let inBox = 0;
      let borderTouch = 0;
      let touchTop = false;
      let touchBottom = false;
      let touchLeft = false;
      let touchRight = false;
      const rowMinX = new Int16Array(rh);
      const rowMaxX = new Int16Array(rh);
      const colMinY = new Int16Array(rw);
      const colMaxY = new Int16Array(rw);
      rowMinX.fill(rw);
      rowMaxX.fill(-1);
      colMinY.fill(rh);
      colMaxY.fill(-1);

      while (qHead < qTail) {
        const pos = queue[qHead++];
        const ry = (pos / rw) | 0;
        const rx = pos - ry * rw;
        size++;
        if (rx >= lx1 && rx <= lx2 && ry >= ly1 && ry <= ly2) inBox++;
        if (rx === 0) { borderTouch++; touchLeft = true; }
        else if (rx === rw - 1) { borderTouch++; touchRight = true; }
        if (ry === 0) { borderTouch++; touchTop = true; }
        else if (ry === rh - 1) { borderTouch++; touchBottom = true; }
        if (rx < rowMinX[ry]) rowMinX[ry] = rx;
        if (rx > rowMaxX[ry]) rowMaxX[ry] = rx;
        if (ry < colMinY[rx]) colMinY[rx] = ry;
        if (ry > colMaxY[rx]) colMaxY[rx] = ry;

        if (rx > 0) {
          const n = pos - 1;
          if (pixType[n] === 1 && labels[n] === 0) {
            labels[n] = compId;
            queue[qTail++] = n;
          }
        }
        if (rx + 1 < rw) {
          const n = pos + 1;
          if (pixType[n] === 1 && labels[n] === 0) {
            labels[n] = compId;
            queue[qTail++] = n;
          }
        }
        if (ry > 0) {
          const n = pos - rw;
          if (pixType[n] === 1 && labels[n] === 0) {
            labels[n] = compId;
            queue[qTail++] = n;
          }
        }
        if (ry + 1 < rh) {
          const n = pos + rw;
          if (pixType[n] === 1 && labels[n] === 0) {
            labels[n] = compId;
            queue[qTail++] = n;
          }
        }
      }

      if (size < 40 || inBox < 20) continue;

      const sidesTouched =
        (touchTop ? 1 : 0) + (touchBottom ? 1 : 0) + (touchLeft ? 1 : 0) + (touchRight ? 1 : 0);
      const leaked = sidesTouched >= 2 || borderTouch > Math.round((rw + rh) * 0.45);
      const sx1 = leaked ? lx1 : 0;
      const sx2 = leaked ? lx2 : rw - 1;
      const sy1 = leaked ? ly1 : 0;
      const sy2 = leaked ? ly2 : rh - 1;

      const rowInk = new Int16Array(rh);
      const rowTrans = new Int16Array(rh);
      let letterPx = 0;
      let inBoxLetterPx = 0;

      for (let ry = sy1; ry <= sy2; ry++) {
        if (rowMinX[ry] > rowMaxX[ry]) continue;
        const innerX1 = Math.max(sx1, rowMinX[ry] + 2);
        const innerX2 = Math.min(sx2, rowMaxX[ry] - 2);
        const rowOff = ry * rw;
        let prevState = 0;
        for (let rx = innerX1; rx <= innerX2; rx++) {
          const pt = pixType[rowOff + rx];
          if (pt === 1) {
            if (prevState === 2) rowTrans[ry]++;
            prevState = 1;
            continue;
          }
          if (pt !== 2) continue;
          if (ry <= colMinY[rx] + 1 || ry >= colMaxY[rx] - 1) continue;
          if (!hasNearbyLabel(rx, ry, compId)) continue;
          if (prevState === 1) rowTrans[ry]++;
          prevState = 2;
          rowInk[ry]++;
          letterPx++;
          if (rx >= lx1 && rx <= lx2 && ry >= ly1 && ry <= ly2) inBoxLetterPx++;
        }
      }

      if (letterPx < 10) continue;
      const score = inBoxLetterPx * 2.5 + letterPx - (leaked ? 250 : 0) + Math.min(400, inBox * 0.08);
      if (score > bestScore) {
        bestScore = score;
        best = { compId, leaked, rowMinX, rowMaxX, colMinY, colMaxY, rowInk, rowTrans, sx1, sx2, sy1, sy2 };
      }
    }
  }

  if (best) {
    // Cluster genuine text rows & pick the densest contiguous text band (kills 200px empty tails!)
    const maxVGap = Math.max(18, Math.round(height * 0.02));
    const buildYClusters = (minInk, minTrans) => {
      const clusters = [];
      let cur = null;
      for (let ry = best.sy1; ry <= best.sy2; ry++) {
        if (best.rowInk[ry] >= minInk && best.rowTrans[ry] >= minTrans) {
          if (!cur || ry - cur.end > maxVGap) {
            cur = { start: ry, end: ry, energy: 0, inBoxRows: 0 };
            clusters.push(cur);
          } else {
            cur.end = ry;
          }
          cur.energy += best.rowTrans[ry] + best.rowInk[ry] * 0.1;
          if (ry >= ly1 && ry <= ly2) cur.inBoxRows++;
        }
      }
      return clusters;
    };

    let yClusters = buildYClusters(3, 4);
    const strictRows = yClusters.reduce((acc, c) => acc + (c.end - c.start + 1), 0);
    if (strictRows < 6) {
      yClusters = buildYClusters(2, 2);
    }

    let minY = -1;
    let maxY = -1;
    if (yClusters.length > 0) {
      const centerY = (ly1 + ly2) / 2;
      let bestC = yClusters[0];
      let bestCScore = -Infinity;
      for (const c of yClusters) {
        const overlapsCenter = centerY >= c.start - 10 && centerY <= c.end + 10 ? 1 : 0;
        const cScore = c.energy + c.inBoxRows * 12 + overlapsCenter * 40;
        if (cScore > bestCScore) {
          bestCScore = cScore;
          bestC = c;
        }
      }
      minY = bestC.start;
      maxY = bestC.end;
    } else {
      for (let ry = best.sy1; ry <= best.sy2; ry++) {
        if (best.rowInk[ry] >= 1) {
          if (minY === -1) minY = ry;
          maxY = ry;
        }
      }
    }

    if (minY !== -1 && maxY !== -1) {
      const colInk = new Int16Array(rw);
      for (let ry = minY; ry <= maxY; ry++) {
        if (best.rowMinX[ry] > best.rowMaxX[ry]) continue;
        const innerX1 = Math.max(best.sx1, best.rowMinX[ry] + 2);
        const innerX2 = Math.min(best.sx2, best.rowMaxX[ry] - 2);
        const rowOff = ry * rw;
        for (let rx = innerX1; rx <= innerX2; rx++) {
          if (pixType[rowOff + rx] !== 2) continue;
          if (ry <= best.colMinY[rx] + 1 || ry >= best.colMaxY[rx] - 1) continue;
          if (!hasNearbyLabel(rx, ry, best.compId)) continue;
          colInk[rx]++;
        }
      }

      // Cluster text columns (split on blank gaps > 28px) so stray hair/art lines don't widen the box
      const maxHGap = 28;
      const xClusters = [];
      let curX = null;
      for (let rx = best.sx1; rx <= best.sx2; rx++) {
        if (colInk[rx] >= 2) {
          if (!curX || rx - curX.end > maxHGap) {
            curX = { start: rx, end: rx, ink: 0, overlapsBox: false };
            xClusters.push(curX);
          } else {
            curX.end = rx;
          }
          curX.ink += colInk[rx];
          if (rx >= lx1 && rx <= lx2) curX.overlapsBox = true;
        }
      }

      let minX = -1;
      let maxX = -1;
      if (xClusters.length > 0) {
        const overlapping = xClusters.filter((c) => c.overlapsBox);
        const pool = overlapping.length > 0 ? overlapping : xClusters;
        let bestX = pool[0];
        for (const c of pool) {
          if (c.ink > bestX.ink) bestX = c;
        }
        minX = bestX.start;
        maxX = bestX.end;
      } else {
        for (let rx = best.sx1; rx <= best.sx2; rx++) {
          if (colInk[rx] >= 1) {
            if (minX === -1) minX = rx;
            maxX = rx;
          }
        }
      }

      if (minX !== -1 && maxX !== -1 && maxX - minX >= 10 && maxY - minY >= 8) {
        let fx1 = Math.max(0, minX - 5);
        let fy1 = Math.max(0, minY - 4);
        let fx2 = Math.min(rw - 1, maxX + 5);
        let fy2 = Math.min(rh - 1, maxY + 4);

        // Anti-spill wall clamp: stop padding 2px inside bubble walls without clipping real letters
        const clampY = (y) => Math.max(0, Math.min(rh - 1, y));
        const clampX = (x) => Math.max(0, Math.min(rw - 1, x));

        const sySamples = [clampY(fy1 + 2), clampY(Math.round((fy1 + fy2) / 2)), clampY(fy2 - 2)].filter(
          (r) => best.rowMinX[r] <= best.rowMaxX[r]
        );
        if (sySamples.length > 0) {
          const safeLeft = Math.max(...sySamples.map((r) => best.rowMinX[r])) + 2;
          const safeRight = Math.min(...sySamples.map((r) => best.rowMaxX[r])) - 2;
          fx1 = Math.max(0, Math.min(minX - 1, Math.max(fx1, safeLeft)));
          fx2 = Math.min(rw - 1, Math.max(maxX + 1, Math.min(fx2, safeRight)));
        }

        const sxSamples = [clampX(fx1 + 2), clampX(Math.round((fx1 + fx2) / 2)), clampX(fx2 - 2)].filter(
          (c) => best.colMinY[c] <= best.colMaxY[c]
        );
        if (sxSamples.length > 0) {
          const safeTop = Math.max(...sxSamples.map((c) => best.colMinY[c])) + 2;
          const safeBottom = Math.min(...sxSamples.map((c) => best.colMaxY[c])) - 2;
          fy1 = Math.max(0, Math.min(minY - 1, Math.max(fy1, safeTop)));
          fy2 = Math.min(rh - 1, Math.max(maxY + 1, Math.min(fy2, safeBottom)));
        }

        const resultBox = [
          Math.max(0, Math.min(1000, Math.round(((roiY1 + fy1) / height) * 1000))),
          Math.max(0, Math.min(1000, Math.round(((roiX1 + fx1) / width) * 1000))),
          Math.max(0, Math.min(1000, Math.round(((roiY1 + fy2) / height) * 1000))),
          Math.max(0, Math.min(1000, Math.round(((roiX1 + fx2) / width) * 1000))),
        ];

        // Guard against runaway expansion on unmatched boxes while allowing minor AI framing offset
        const inCx = (box2d[1] + box2d[3]) / 2;
        const inCy = (box2d[0] + box2d[2]) / 2;
        const resCx = (resultBox[1] + resultBox[3]) / 2;
        const resCy = (resultBox[0] + resultBox[2]) / 2;
        const inArea = Math.max(1, (box2d[2] - box2d[0]) * (box2d[3] - box2d[1]));
        const resArea = Math.max(1, (resultBox[2] - resultBox[0]) * (resultBox[3] - resultBox[1]));
        if (Math.abs(resCx - inCx) > 42 || Math.abs(resCy - inCy) > 42 || resArea > inArea * 2.15) {
          return { box_2d: box2d, outside: true };
        }

        // Auto-route borderless over-art boxes cleanly to side margin instead of covering faces/art
        if (best.leaked) {
          const areaRatio = ((fx2 - fx1) * (fy2 - fy1)) / (width * height);
          const sampleEdgeBg = (horiz, fixed) => {
            const a = horiz ? fx1 : fy1;
            const b = horiz ? fx2 : fy2;
            const step = Math.max(1, Math.floor((b - a) / 14));
            let tot = 0;
            let bg = 0;
            for (let v = a; v <= b; v += step) {
              const idx = (horiz ? fixed : v) * rw + (horiz ? v : fixed);
              tot++;
              if (pixType[idx] === 1) bg++;
            }
            return tot ? bg / tot : 1;
          };
          let artEdges = 0;
          if (sampleEdgeBg(true, fy1) < 0.70) artEdges++;
          if (sampleEdgeBg(true, fy2) < 0.70) artEdges++;
          if (sampleEdgeBg(false, fx1) < 0.70) artEdges++;
          if (sampleEdgeBg(false, fx2) < 0.70) artEdges++;
          if (areaRatio > 0.065 || artEdges >= 2) {
            return { box_2d: resultBox, outside: true };
          }
        }

        return { box_2d: resultBox, outside: false };
      }
    }
  }

  // No clean contiguous bubble interior found (halftone/artwork/complex texture) -> route cleanly to outside callout!
  return { box_2d: box2d, outside: true };
}

// Finds the widest, most readable horizontal inscribed rectangle strictly inside a 14-vertex bubble contour
// Eliminates skinny vertical-column squeezing when oval/shaded bubbles taper at their top or bottom tip!
function computeOptimalInscribedTextBox(
  leftPts,
  rightPts,
  polyY1,
  polyY2,
  pMinX,
  pMaxX,
  tMnX,
  tMnY,
  tMxX,
  tMxY,
  width,
  height
) {
  const n = leftPts.length;
  let bestL = -1;
  let bestR = -1;
  let bestY1 = -1;
  let bestY2 = -1;
  let bestScore = -1;

  for (let topSi = 0; topSi < n; topSi++) {
    let candL = -1;
    let candR = Infinity;
    for (let botSi = topSi; botSi < n; botSi++) {
      if (leftPts[botSi][0] + 1 > candL) candL = leftPts[botSi][0] + 1;
      if (rightPts[botSi][0] - 1 < candR) candR = rightPts[botSi][0] - 1;
      const candW = candR - candL;
      if (candW < 6) break;

      const candY1 = topSi === 0 ? Math.max(polyY1 + 1, leftPts[0][1]) : leftPts[topSi][1];
      const candY2 = botSi === n - 1 ? Math.min(polyY2 - 1, leftPts[n - 1][1]) : leftPts[botSi][1];
      const candH = candY2 - candY1;
      if (candH < 5) continue;

      // Bias toward horizontal width (candW^1.38 * candH) so Vietnamese wraps 3-5 words wide naturally
      const score = Math.pow(candW, 1.38) * candH;
      if (score > bestScore) {
        bestScore = score;
        bestL = candL;
        bestR = candR;
        bestY1 = candY1;
        bestY2 = candY2;
      }
    }
  }

  let tx1;
  let tx2;
  let ty1;
  let ty2;

  if (bestScore > 0 && bestR > bestL + 4 && bestY2 > bestY1 + 4) {
    const inscW = bestR - bestL;
    const inscH = bestY2 - bestY1;
    const targetW = Math.max(Math.min(inscW, tMxX - tMnX + 4), Math.round(inscW * 0.98));
    const targetH = Math.max(Math.min(inscH, tMxY - tMnY + 4), Math.round(inscH * 0.96));
    const midX = (bestL + bestR) / 2;
    const bestMidY = (bestY1 + bestY2) / 2;
    const rawInkMidY = (tMnY + tMxY) / 2;
    const blendedMidY = rawInkMidY * 0.4 + bestMidY * 0.6;
    const inkMidY = Math.max(bestY1 + targetH / 2, Math.min(bestY2 - targetH / 2, blendedMidY));

    tx1 = Math.max(bestL, Math.round(midX - targetW / 2));
    tx2 = Math.min(bestR, Math.round(midX + targetW / 2));
    ty1 = Math.max(bestY1, Math.round(inkMidY - targetH / 2));
    ty2 = Math.min(bestY2, Math.round(inkMidY + targetH / 2));
  } else {
    tx1 = Math.max(pMinX + 1, tMnX - 2);
    tx2 = Math.min(pMaxX - 1, tMxX + 2);
    ty1 = Math.max(polyY1 + 1, tMnY - 2);
    ty2 = Math.min(polyY2 - 1, tMxY + 2);
  }

  if (tx2 <= tx1 + 4) {
    tx1 = pMinX + 1;
    tx2 = Math.max(tx1 + 4, pMaxX - 1);
  }
  if (ty2 <= ty1 + 4) {
    ty1 = polyY1 + 1;
    ty2 = Math.max(ty1 + 4, polyY2 - 1);
  }

  return [
    Math.max(0, Math.min(1000, Math.round(((ty1 * 2) / height) * 1000))),
    Math.max(0, Math.min(1000, Math.round(((tx1 * 2) / width) * 1000))),
    Math.max(0, Math.min(1000, Math.round((((ty2 + 1) * 2) / height) * 1000))),
    Math.max(0, Math.min(1000, Math.round((((tx2 + 1) * 2) / width) * 1000))),
  ];
}

// Sutherland-Hodgman half-plane clipper for normalized 0..1000 polygons
function clipPolyHalfPlane(poly, axis, bound, keepLess) {
  if (!Array.isArray(poly) || poly.length < 3) return [];
  const inside = (pt) => (keepLess ? pt[axis] <= bound : pt[axis] >= bound);
  const intersect = (a, b) => {
    const denom = b[axis] - a[axis];
    const t = Math.abs(denom) < 1e-6 ? 0.5 : Math.max(0, Math.min(1, (bound - a[axis]) / denom));
    return [
      Math.round(a[0] + (b[0] - a[0]) * t),
      Math.round(a[1] + (b[1] - a[1]) * t),
    ];
  };
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const prev = poly[(i + poly.length - 1) % poly.length];
    const curIn = inside(cur);
    const prevIn = inside(prev);
    if (curIn) {
      if (!prevIn) out.push(intersect(prev, cur));
      out.push([Math.round(cur[0]), Math.round(cur[1])]);
    } else if (prevIn) {
      out.push(intersect(prev, cur));
    }
  }
  return out;
}

function computeNormPolyTextBox(poly) {
  if (!Array.isArray(poly) || poly.length < 4) return null;
  let pMinX = Infinity;
  let pMaxX = -Infinity;
  let pMinY = Infinity;
  let pMaxY = -Infinity;
  for (const [px, py] of poly) {
    if (px < pMinX) pMinX = px;
    if (px > pMaxX) pMaxX = px;
    if (py < pMinY) pMinY = py;
    if (py > pMaxY) pMaxY = py;
  }
  const pW = pMaxX - pMinX;
  const pH = pMaxY - pMinY;
  if (pW < 12 || pH < 12) return null;

  const fracs = [0.08, 0.22, 0.36, 0.50, 0.64, 0.78, 0.92];
  const rows = [];
  for (const f of fracs) {
    const y = pMinY + pH * f;
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const x1 = poly[j][0];
      const y1 = poly[j][1];
      const x2 = poly[i][0];
      const y2 = poly[i][1];
      if ((y1 <= y && y2 >= y) || (y2 <= y && y1 >= y)) {
        const dy = y2 - y1;
        if (Math.abs(dy) < 1e-6) {
          if (x1 < minX) minX = x1;
          if (x1 > maxX) maxX = x1;
          if (x2 < minX) minX = x2;
          if (x2 > maxX) maxX = x2;
        } else {
          const ix = x1 + ((y - y1) / dy) * (x2 - x1);
          if (ix < minX) minX = ix;
          if (ix > maxX) maxX = ix;
        }
      }
    }
    if (maxX > minX + 10) {
      rows.push({ y, l: minX + 4, r: maxX - 4 });
    }
  }

  let bestScore = -1;
  let best = null;
  for (let i = 0; i < rows.length; i++) {
    let cL = -Infinity;
    let cR = Infinity;
    for (let j = i; j < rows.length; j++) {
      if (rows[j].l > cL) cL = rows[j].l;
      if (rows[j].r < cR) cR = rows[j].r;
      const candW = cR - cL;
      if (candW < 10) break;
      const candH = rows[j].y - rows[i].y;
      if (candH < 10) continue;
      const bonus = candH >= pH * 0.38 ? 1.35 : 1.0;
      const score = Math.pow(candW, 1.32) * candH * bonus;
      if (score > bestScore) {
        bestScore = score;
        best = [rows[i].y, cL, rows[j].y, cR];
      }
    }
  }

  if (!best) {
    best = [
      pMinY + pH * 0.14,
      pMinX + pW * 0.12,
      pMaxY - pH * 0.14,
      pMaxX - pW * 0.12,
    ];
  }
  return [
    Math.max(0, Math.min(1000, Math.round(best[0]))),
    Math.max(0, Math.min(1000, Math.round(best[1]))),
    Math.max(0, Math.min(1000, Math.round(best[2]))),
    Math.max(0, Math.min(1000, Math.round(best[3]))),
  ];
}

// Splits a merged figure-8 / double bubble polygon cleanly when 2 distinct AI dialogue items share it
function splitMergedBubbleForTwoItems(bubble, aiBoxA, aiBoxB) {
  if (!bubble || !Array.isArray(bubble.poly) || bubble.poly.length < 4) return null;
  let bMinX = Infinity;
  let bMaxX = -Infinity;
  let bMinY = Infinity;
  let bMaxY = -Infinity;
  for (const [px, py] of bubble.poly) {
    if (px < bMinX) bMinX = px;
    if (px > bMaxX) bMaxX = px;
    if (py < bMinY) bMinY = py;
    if (py > bMaxY) bMaxY = py;
  }
  const bW = bMaxX - bMinX;
  const bH = bMaxY - bMinY;
  if (bW < 40 || bH < 30) return null;

  const cxA = (aiBoxA[1] + aiBoxA[3]) / 2;
  const cyA = (aiBoxA[0] + aiBoxA[2]) / 2;
  const cxB = (aiBoxB[1] + aiBoxB[3]) / 2;
  const cyB = (aiBoxB[0] + aiBoxB[2]) / 2;
  const dx = Math.abs(cxA - cxB);
  const dy = Math.abs(cyA - cyB);

  const buildHalf = (poly) => {
    if (!Array.isArray(poly) || poly.length < 4) return null;
    let mnX = Infinity;
    let mxX = -Infinity;
    let mnY = Infinity;
    let mxY = -Infinity;
    for (const [px, py] of poly) {
      if (px < mnX) mnX = px;
      if (px > mxX) mxX = px;
      if (py < mnY) mnY = py;
      if (py > mxY) mxY = py;
    }
    if (mxX - mnX < 28 || mxY - mnY < 22) return null;
    const out = {
      id: bubble.id,
      poly,
      box_2d: [
        Math.max(0, Math.min(1000, Math.round(mnY))),
        Math.max(0, Math.min(1000, Math.round(mnX))),
        Math.max(0, Math.min(1000, Math.round(mxY))),
        Math.max(0, Math.min(1000, Math.round(mxX))),
      ],
      text_box: computeNormPolyTextBox(poly),
    };
    if (bubble.isGradient) {
      out.isGradient = true;
      out.bgColor = bubble.bgColor;
      out.textColor = bubble.textColor;
      out.textShadow = bubble.textShadow || "";
    }
    return out;
  };

  if (dx >= dy) {
    const aIsLeft = cxA <= cxB;
    const leftBox = aIsLeft ? aiBoxA : aiBoxB;
    const rightBox = aIsLeft ? aiBoxB : aiBoxA;
    let splitX =
      leftBox[3] <= rightBox[1] + 12
        ? Math.round((leftBox[3] + rightBox[1]) / 2)
        : Math.round((cxA + cxB) / 2);
    splitX = Math.max(bMinX + bW * 0.25, Math.min(bMaxX - bW * 0.25, splitX));
    const bL = buildHalf(clipPolyHalfPlane(bubble.poly, 0, splitX - 2, true));
    const bR = buildHalf(clipPolyHalfPlane(bubble.poly, 0, splitX + 2, false));
    if (!bL || !bR) return null;
    return aIsLeft ? [bL, bR] : [bR, bL];
  } else {
    const aIsTop = cyA <= cyB;
    const topBox = aIsTop ? aiBoxA : aiBoxB;
    const botBox = aIsTop ? aiBoxB : aiBoxA;
    let splitY =
      topBox[2] <= botBox[0] + 12
        ? Math.round((topBox[2] + botBox[0]) / 2)
        : Math.round((cyA + cyB) / 2);
    splitY = Math.max(bMinY + bH * 0.25, Math.min(bMaxY - bH * 0.25, splitY));
    const bT = buildHalf(clipPolyHalfPlane(bubble.poly, 1, splitY - 2, true));
    const bB = buildHalf(clipPolyHalfPlane(bubble.poly, 1, splitY + 2, false));
    if (!bT || !bB) return null;
    return aIsTop ? [bT, bB] : [bB, bT];
  }
}

// Universal clean-background rescue: if text sits on a uniform solid background (narration box, caption box,
// 1-line bubble, dark box, open/edge-cut bubble...) mask tightly in-place instead of kicking it to the margin.
function countSrcAlphaNum(srcText) {
  return String(srcText || "").replace(/[^\p{L}\p{N}]/gu, "").length;
}

function countEffectiveChars(srcText) {
  const s = String(srcText || "");
  const cjk = (s.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) || []).length;
  const total = countSrcAlphaNum(s);
  return Math.round((total - cjk) + cjk * 2.5);
}

function isTextComplexityMismatch(srcText, compsCount, glyphPx) {
  const n = countSrcAlphaNum(srcText);
  if (n >= 12) return compsCount < 6 || glyphPx < 150;
  if (n >= 10) return compsCount < 5 || glyphPx < 120;
  return false;
}

function analyzeBoxTextInk(fullData, width, height, box2d) {
  if (!fullData || !Array.isArray(box2d) || box2d.length !== 4) {
    return { hasText: false, comps: 0, glyphPx: 0, darkCorePx: 0 };
  }
  const bx1 = Math.max(0, Math.floor((box2d[1] / 1000) * width));
  const by1 = Math.max(0, Math.floor((box2d[0] / 1000) * height));
  const bx2 = Math.min(width - 1, Math.ceil((box2d[3] / 1000) * width));
  const by2 = Math.min(height - 1, Math.ceil((box2d[2] / 1000) * height));
  const rx1 = Math.max(0, bx1 - 3);
  const ry1 = Math.max(0, by1 - 3);
  const rx2 = Math.min(width - 1, bx2 + 3);
  const ry2 = Math.min(height - 1, by2 + 3);
  const rw = rx2 - rx1 + 1;
  const rh = ry2 - ry1 + 1;
  const n = rw * rh;
  if (rw < 8 || rh < 8 || n > width * height * 0.25) {
    return { hasText: false, comps: 0, glyphPx: 0, darkCorePx: 0 };
  }

  const lum = new Uint8Array(n);
  const hist = new Uint32Array(256);
  for (let y = 0; y < rh; y++) {
    const rOff = (ry1 + y) * width + rx1;
    const lOff = y * rw;
    for (let x = 0; x < rw; x++) {
      const i4 = (rOff + x) * 4;
      const l = (54 * fullData[i4] + 183 * fullData[i4 + 1] + 19 * fullData[i4 + 2]) >> 8;
      lum[lOff + x] = l;
      hist[l]++;
    }
  }
  let acc = 0;
  let med = 128;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= n / 2) {
      med = v;
      break;
    }
  }
  const lightBg = med >= 128;
  const inkThr = lightBg ? Math.min(140, med - 65) : Math.max(115, med + 65);
  const coreThr = lightBg ? Math.min(100, med - 95) : Math.max(155, med + 95);

  const ink = new Uint8Array(n);
  let bgCnt = 0;
  for (let i = 0; i < n; i++) {
    const l = lum[i];
    if (lightBg ? l >= 195 : l <= 65) bgCnt++;
    if (lightBg ? l < inkThr : l > inkThr) ink[i] = 1;
  }

  const lab = new Uint8Array(n);
  const q = new Int32Array(n);
  let comps = 0;
  let glyphPx = 0;
  let darkCorePx = 0;
  let roundDots = 0;
  for (let s = 0; s < n; s++) {
    if (!ink[s] || lab[s]) continue;
    let qh = 0;
    let qt = 0;
    lab[s] = 1;
    q[qt++] = s;
    let cx1 = rw;
    let cy1 = rh;
    let cx2 = 0;
    let cy2 = 0;
    let dc = 0;
    let touch = false;
    while (qh < qt) {
      const c = q[qh++];
      const y = (c / rw) | 0;
      const x = c - y * rw;
      if (lightBg ? lum[c] < coreThr : lum[c] > coreThr) dc++;
      if (x < cx1) cx1 = x;
      if (x > cx2) cx2 = x;
      if (y < cy1) cy1 = y;
      if (y > cy2) cy2 = y;
      if (x === 0 || y === 0 || x === rw - 1 || y === rh - 1) touch = true;
      if (x > 0 && ink[c - 1] && !lab[c - 1]) { lab[c - 1] = 1; q[qt++] = c - 1; }
      if (x + 1 < rw && ink[c + 1] && !lab[c + 1]) { lab[c + 1] = 1; q[qt++] = c + 1; }
      if (y > 0 && ink[c - rw] && !lab[c - rw]) { lab[c - rw] = 1; q[qt++] = c - rw; }
      if (y + 1 < rh && ink[c + rw] && !lab[c + rw]) { lab[c + rw] = 1; q[qt++] = c + rw; }
    }
    if (touch || qt < 3) continue;
    const cw = cx2 - cx1 + 1;
    const ch = cy2 - cy1 + 1;
    const fill = qt / (cw * ch);
    if (Math.max(cw, ch) >= 42 && fill < 0.12) continue;
    if (Math.max(cw / rw, ch / rh) > 0.78 && fill < 0.16) continue;
    if (dc < 2) continue;
    if (
      (ch >= 14 && ch >= cw * 3.2 && fill < 0.48) ||
      (cw >= 14 && cw >= ch * 3.2 && fill < 0.48)
    ) {
      continue;
    }
    const asp = cw / Math.max(1, ch);
    if (asp >= 0.72 && asp <= 1.38 && fill >= 0.62) roundDots++;
    comps++;
    glyphPx += qt;
    darkCorePx += dc;
  }

  const brR = bgCnt / n;
  const isPolka = comps >= 4 && roundDots / comps >= 0.60;
  const hasText =
    !isPolka &&
    brR >= 0.56 &&
    comps >= 2 &&
    glyphPx >= 24 &&
    darkCorePx >= 16 &&
    darkCorePx / glyphPx >= 0.58;
  return { hasText, comps, glyphPx, darkCorePx };
}

// Artwork, polka-dot screentones, and tiny stray dots are rejected cleanly.
function tryUniformBackgroundMask(fullData, width, height, aiBox, strictMode = false, srcText = "") {
  const bx1 = Math.max(0, Math.floor((aiBox[1] / 1000) * width));
  const by1 = Math.max(0, Math.floor((aiBox[0] / 1000) * height));
  const bx2 = Math.min(width - 1, Math.ceil((aiBox[3] / 1000) * width));
  const by2 = Math.min(height - 1, Math.ceil((aiBox[2] / 1000) * height));
  const bw = bx2 - bx1;
  const bh = by2 - by1;
  if (bw < 10 || bh < 8 || bw * bh > width * height * 0.2) {
    return null;
  }

  const exX = Math.max(5, Math.round(bw * 0.08));
  const exY = Math.max(5, Math.round(bh * 0.08));
  const rx1 = Math.max(0, bx1 - exX);
  const ry1 = Math.max(0, by1 - exY);
  const rx2 = Math.min(width - 1, bx2 + exX);
  const ry2 = Math.min(height - 1, by2 + exY);
  const rw = rx2 - rx1 + 1;
  const rh = ry2 - ry1 + 1;
  const n = rw * rh;
  if (rw < 12 || rh < 10) return null;

  const lumAt = (x, y) => {
    const i4 = (y * width + x) * 4;
    return (54 * fullData[i4] + 183 * fullData[i4 + 1] + 19 * fullData[i4 + 2]) >> 8;
  };

  const lum = new Uint8Array(n);
  const hist = new Uint32Array(256);
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const l = lumAt(rx1 + x, ry1 + y);
      lum[y * rw + x] = l;
      hist[l]++;
    }
  }
  let acc = 0;
  let med = 128;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= n / 2) {
      med = v;
      break;
    }
  }
  const lightBg = med >= 128;
  const inkThr = lightBg ? Math.min(150, med - 60) : Math.max(110, med + 60);
  const coreThr = lightBg ? Math.min(100, med - 95) : Math.max(155, med + 95);

  const ink = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (lightBg ? lum[i] < inkThr : lum[i] > inkThr) ink[i] = 1;
  }

  // Letter components only: drop border-touching pieces AND thin curved bubble outlines
  const lab = new Uint8Array(n);
  const q = new Int32Array(n);
  const comps = [];
  for (let s = 0; s < n; s++) {
    if (!ink[s] || lab[s]) continue;
    let qh = 0;
    let qt = 0;
    lab[s] = 1;
    q[qt++] = s;
    let cx1 = rw;
    let cy1 = rh;
    let cx2 = 0;
    let cy2 = 0;
    let dCore = 0;
    let touch = false;
    while (qh < qt) {
      const c = q[qh++];
      const y = (c / rw) | 0;
      const x = c - y * rw;
      if (lightBg ? lum[c] < coreThr : lum[c] > coreThr) dCore++;
      if (x < cx1) cx1 = x;
      if (x > cx2) cx2 = x;
      if (y < cy1) cy1 = y;
      if (y > cy2) cy2 = y;
      if (x === 0 || y === 0 || x === rw - 1 || y === rh - 1) touch = true;
      if (x > 0 && ink[c - 1] && !lab[c - 1]) { lab[c - 1] = 1; q[qt++] = c - 1; }
      if (x + 1 < rw && ink[c + 1] && !lab[c + 1]) { lab[c + 1] = 1; q[qt++] = c + 1; }
      if (y > 0 && ink[c - rw] && !lab[c - rw]) { lab[c - rw] = 1; q[qt++] = c - rw; }
      if (y + 1 < rh && ink[c + rw] && !lab[c + rw]) { lab[c + rw] = 1; q[qt++] = c + rw; }
    }
    if (touch || qt < 3) continue;
    const cw = cx2 - cx1 + 1;
    const ch = cy2 - cy1 + 1;
    const fill = qt / (cw * ch);
    if (Math.max(cw, ch) >= 42 && fill < 0.11) continue;
    if (Math.max(cw / rw, ch / rh) > 0.7 && fill < 0.14) continue;
    if (ch > rh * 0.9) continue;
    if (dCore < 2) continue;
    if (
      (ch >= 14 && ch >= cw * 3.2 && fill < 0.48) ||
      (cw >= 14 && cw >= ch * 3.2 && fill < 0.48)
    ) {
      continue;
    }
    comps.push({ x1: cx1, y1: cy1, x2: cx2, y2: cy2, area: qt, w: cw, h: ch, darkCore: dCore });
  }
  if (comps.length < 2) return null;

  const isUni = (x, y, bgR, bgG, bgB) => {
    const i4 = (y * width + x) * 4;
    return (
      Math.abs(fullData[i4] - bgR) + Math.abs(fullData[i4 + 1] - bgG) + Math.abs(fullData[i4 + 2] - bgB) <= 68
    );
  };
  const isBorderOrUni = (x, y, bgR, bgG, bgB) => {
    if (isUni(x, y, bgR, bgG, bgB)) return true;
    const l = lumAt(x, y);
    return lightBg ? l < 98 : l > 158;
  };
  const lineUni = (horiz, fixed, a, b, bgR, bgG, bgB) => {
    let tot = 0;
    let ok = 0;
    for (let v = a; v <= b; v++) {
      tot++;
      if (horiz ? isUni(v, fixed, bgR, bgG, bgB) : isUni(fixed, v, bgR, bgG, bgB)) ok++;
    }
    return tot ? ok / tot : 0;
  };
  const ringUni = (ax1, ay1, ax2, ay2, bgR, bgG, bgB, allowBorder = false) => {
    let tot = 0;
    let ok = 0;
    for (let x = ax1; x <= ax2; x++) {
      tot += 2;
      if (allowBorder ? isBorderOrUni(x, ay1, bgR, bgG, bgB) : isUni(x, ay1, bgR, bgG, bgB)) ok++;
      if (allowBorder ? isBorderOrUni(x, ay2, bgR, bgG, bgB) : isUni(x, ay2, bgR, bgG, bgB)) ok++;
    }
    for (let y = ay1 + 1; y < ay2; y++) {
      tot += 2;
      if (allowBorder ? isBorderOrUni(ax1, y, bgR, bgG, bgB) : isUni(ax1, y, bgR, bgG, bgB)) ok++;
      if (allowBorder ? isBorderOrUni(ax2, y, bgR, bgG, bgB) : isUni(ax2, y, bgR, bgG, bgB)) ok++;
    }
    return tot ? ok / tot : 0;
  };

  const minR1 = strictMode ? 0.94 : 0.90;
  const minR2 = strictMode ? 0.88 : 0.80;
  const maxOtherFrac = strictMode ? 0.08 : 0.16;
  const maxRawOtherFrac = strictMode ? 0.35 : 0.50;

  const evalCompSet = (clist) => {
    if (clist.length < 2) return null;
    // Reject polka-dot screentones mistaken for text components
    if (clist.length >= 4) {
      let roundDots = 0;
      for (const cp of clist) {
        const asp = cp.w / Math.max(1, cp.h);
        const cFill = cp.area / Math.max(1, cp.w * cp.h);
        if (asp >= 0.72 && asp <= 1.38 && cFill >= 0.62) roundDots++;
      }
      if (roundDots / clist.length >= 0.60) return null;
    }
    let ix1 = rw;
    let iy1 = rh;
    let ix2 = -1;
    let iy2 = -1;
    let keptInk = 0;
    let keptDarkCore = 0;
    for (const cp of clist) {
      keptInk += cp.area;
      keptDarkCore += cp.darkCore;
      if (cp.x1 < ix1) ix1 = cp.x1;
      if (cp.y1 < iy1) iy1 = cp.y1;
      if (cp.x2 > ix2) ix2 = cp.x2;
      if (cp.y2 > iy2) iy2 = cp.y2;
    }
    if (keptInk < 30 || ix2 < ix1 + 4 || iy2 < iy1 + 3) return null;
    const minDarkCoreRatio = strictMode ? 0.54 : 0.48;
    if (keptDarkCore < 16 || keptDarkCore / keptInk < minDarkCoreRatio) return null;
    if (isTextComplexityMismatch(srcText, clist.length, keptInk)) return null;

    const gx1 = rx1 + ix1;
    const gy1 = ry1 + iy1;
    const gx2 = rx1 + ix2;
    const gy2 = ry1 + iy2;
    const icx = (gx1 + gx2) / 2;
    const icy = (gy1 + gy2) / 2;
    if (icx < bx1 - bw * 0.1 || icx > bx2 + bw * 0.1 || icy < by1 - bh * 0.1 || icy > by2 + bh * 0.1) {
      return null;
    }

    const P = 3;
    let x1 = gx1 - P;
    let y1 = gy1 - P;
    let x2 = gx2 + P;
    let y2 = gy2 + P;
    if (x1 < 0 || y1 < 0 || x2 >= width || y2 >= height) return null;

    const rs = [];
    const gs = [];
    const bs = [];
    const pushPx = (x, y) => {
      const i4 = (y * width + x) * 4;
      rs.push(fullData[i4]);
      gs.push(fullData[i4 + 1]);
      bs.push(fullData[i4 + 2]);
    };
    for (let x = x1; x <= x2; x++) {
      pushPx(x, y1);
      pushPx(x, y2);
    }
    for (let y = y1 + 1; y < y2; y++) {
      pushPx(x1, y);
      pushPx(x2, y);
    }
    const bgR = median(rs);
    const bgG = median(gs);
    const bgB = median(bs);
    const bgLum = 0.2126 * bgR + 0.7152 * bgG + 0.0722 * bgB;
    if (lightBg ? bgLum < 150 : bgLum > 105) return null;

    const r1 = ringUni(x1, y1, x2, y2, bgR, bgG, bgB, false);
    if (r1 < minR1) return null;
    if (x1 - 2 >= 0 && y1 - 2 >= 0 && x2 + 2 < width && y2 + 2 < height) {
      const r2 = ringUni(x1 - 2, y1 - 2, x2 + 2, y2 + 2, bgR, bgG, bgB, !strictMode);
      if (r2 < minR2) return null;
    }

    let inkPx = 0;
    let otherPx = 0;
    let rawOtherPx = 0;
    let areaPx = 0;
    const isInkAt = (x, y) => {
      const l = lumAt(x, y);
      return lightBg ? l < inkThr : l > inkThr;
    };
    const isLetterAA = (x, y) => {
      const i4 = (y * width + x) * 4;
      const r = fullData[i4];
      const g = fullData[i4 + 1];
      const b = fullData[i4 + 2];
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      if (mx - mn > 28) return false;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx >= 0 && nx < width && isInkAt(nx, ny)) return true;
        }
      }
      return false;
    };
    for (let y = gy1; y <= gy2; y++) {
      for (let x = gx1; x <= gx2; x++) {
        areaPx++;
        if (isInkAt(x, y)) {
          inkPx++;
        } else if (!isUni(x, y, bgR, bgG, bgB)) {
          rawOtherPx++;
          if (!isLetterAA(x, y)) otherPx++;
        }
      }
    }
    const inkFrac = inkPx / Math.max(1, areaPx);
    const otherFrac = otherPx / Math.max(1, areaPx);
    const rawOtherFrac = rawOtherPx / Math.max(1, areaPx);
    if (inkFrac < 0.02 || inkFrac > 0.62 || otherFrac > maxOtherFrac || rawOtherFrac > maxRawOtherFrac) {
      return null;
    }

    // Grow outward tightly through uniform background without ballooning across open gutters/SFX strips (e.g. BAM)
    const maxGX = Math.min(26, Math.max(8, Math.round((gx2 - gx1) * 0.25)));
    const maxGY = Math.min(26, Math.max(8, Math.round((gy2 - gy1) * 0.26)));
    for (let g = 0; g < maxGX && x1 - 1 >= 0 && lineUni(false, x1 - 1, y1, y2, bgR, bgG, bgB) >= 0.96; g++) x1--;
    for (let g = 0; g < maxGX && x2 + 1 < width && lineUni(false, x2 + 1, y1, y2, bgR, bgG, bgB) >= 0.96; g++) x2++;
    for (let g = 0; g < maxGY && y1 - 1 >= 0 && lineUni(true, y1 - 1, x1, x2, bgR, bgG, bgB) >= 0.96; g++) y1--;
    for (let g = 0; g < maxGY && y2 + 1 < height && lineUni(true, y2 + 1, x1, x2, bgR, bgG, bgB) >= 0.96; g++) y2++;

    const uniAreaPx = Math.max(1, (x2 - x1) * (y2 - y1));
    const aiAreaPx = Math.max(1, bw * bh);
    if (uniAreaPx > width * height * 0.2) return null;
    if (bh >= 45 && y2 - y1 < bh * 0.42) return null;
    if (uniAreaPx < aiAreaPx * 0.25 && (keptInk < 80 || (lightBg && bgLum < 205))) return null;

    const nx = (x) => Math.max(0, Math.min(1000, Math.round((x / width) * 1000)));
    const ny = (y) => Math.max(0, Math.min(1000, Math.round((y / height) * 1000)));
    const X1 = nx(x1);
    const Y1 = ny(y1);
    const X2 = nx(x2 + 1);
    const Y2 = ny(y2 + 1);
    const XM = Math.round((X1 + X2) / 2);
    const YM = Math.round((Y1 + Y2) / 2);

    const sat = Math.max(bgR, bgG, bgB) - Math.min(bgR, bgG, bgB);
    const bgColor = lightBg && sat < 22 && bgLum > 180 ? "#ffffff" : `rgb(${bgR}, ${bgG}, ${bgB})`;
    const textColor = bgLum >= 128 ? "#111111" : "#f8fafc";

    return {
      box_2d: [Y1, X1, Y2, X2],
      text_box: [ny(y1 + 1), nx(x1 + 1), ny(y2), nx(x2)],
      poly: [
        [X1, Y1],
        [XM, Y1],
        [X2, Y1],
        [X2, YM],
        [X2, Y2],
        [XM, Y2],
        [X1, Y2],
        [X1, YM],
      ],
      bgColor,
      textColor,
      dark: !lightBg,
    };
  };

  const direct = evalCompSet(comps);
  if (direct) return direct;

  // Attempt 2: isolate the main centered text cluster when loose aiBox caught nearby stray marks
  if (comps.length >= 3) {
    const heights = comps.map((c) => c.h).sort((a, b) => a - b);
    const medH = heights[heights.length >> 1];
    const padX = Math.max(8, Math.round(medH * 1.15));
    const padY = Math.max(12, Math.round(medH * 2.1));
    const visited = new Uint8Array(comps.length);
    const targetCx = (bx1 + bx2) / 2 - rx1;
    const targetCy = (by1 + by2) / 2 - ry1;
    let bestCluster = null;
    let bestScore = -1;

    for (let i = 0; i < comps.length; i++) {
      if (visited[i]) continue;
      const cl = [];
      const stack = [i];
      visited[i] = 1;
      while (stack.length > 0) {
        const ci = stack.pop();
        const cc = comps[ci];
        cl.push(cc);
        for (let j = 0; j < comps.length; j++) {
          if (visited[j]) continue;
          const oo = comps[j];
          if (
            oo.x1 <= cc.x2 + padX &&
            oo.x2 >= cc.x1 - padX &&
            oo.y1 <= cc.y2 + padY &&
            oo.y2 >= cc.y1 - padY
          ) {
            visited[j] = 1;
            stack.push(j);
          }
        }
      }
      if (cl.length < 2) continue;
      let sumA = 0;
      let mx1 = rw;
      let my1 = rh;
      let mx2 = 0;
      let my2 = 0;
      for (const cp of cl) {
        sumA += cp.area;
        if (cp.x1 < mx1) mx1 = cp.x1;
        if (cp.y1 < my1) my1 = cp.y1;
        if (cp.x2 > mx2) mx2 = cp.x2;
        if (cp.y2 > my2) my2 = cp.y2;
      }
      const dist = Math.hypot((mx1 + mx2) / 2 - targetCx, (my1 + my2) / 2 - targetCy);
      const score = sumA / (1 + dist * 0.02);
      if (score > bestScore) {
        bestScore = score;
        bestCluster = cl;
      }
    }
    if (bestCluster && bestCluster.length < comps.length) {
      return evalCompSet(bestCluster);
    }
  }

  return null;
}

// Measures original letter height (70th percentile glyph height / single-page width)
// so dramatic large bubbles keep bold impact (never used to shrink normal dialogue!)
function measureOrigGlyphRatio(fullData, width, height, box2d, isDark, refPageW) {
  if (!fullData || !Array.isArray(box2d) || box2d.length !== 4 || refPageW < 40) return 0;
  const x1 = Math.max(0, Math.min(width - 2, Math.floor((box2d[1] / 1000) * width)));
  const y1 = Math.max(0, Math.min(height - 2, Math.floor((box2d[0] / 1000) * height)));
  const x2 = Math.max(x1 + 1, Math.min(width - 1, Math.ceil((box2d[3] / 1000) * width)));
  const y2 = Math.max(y1 + 1, Math.min(height - 1, Math.ceil((box2d[2] / 1000) * height)));
  const rw = x2 - x1 + 1;
  const rh = y2 - y1 + 1;
  const n = rw * rh;
  if (rw < 10 || rh < 8 || n > 180000) return 0;

  const ink = new Uint8Array(n);
  for (let y = 0; y < rh; y++) {
    const rOff = (y1 + y) * width + x1;
    const lRow = y * rw;
    for (let x = 0; x < rw; x++) {
      const i4 = (rOff + x) * 4;
      const lum = (54 * fullData[i4] + 183 * fullData[i4 + 1] + 19 * fullData[i4 + 2]) >> 8;
      if (isDark ? lum > 125 : lum < 145) ink[lRow + x] = 1;
    }
  }

  const vis = new Uint8Array(n);
  const q = new Int32Array(n);
  const glyphHeights = [];

  for (let s = 0; s < n; s++) {
    if (!ink[s] || vis[s]) continue;
    let qh = 0;
    let qt = 0;
    vis[s] = 1;
    q[qt++] = s;
    let cx1 = rw;
    let cy1 = rh;
    let cx2 = 0;
    let cy2 = 0;
    let touch = false;
    while (qh < qt) {
      const c = q[qh++];
      const yy = (c / rw) | 0;
      const xx = c - yy * rw;
      if (xx < cx1) cx1 = xx;
      if (xx > cx2) cx2 = xx;
      if (yy < cy1) cy1 = yy;
      if (yy > cy2) cy2 = yy;
      if (xx === 0 || yy === 0 || xx === rw - 1 || yy === rh - 1) touch = true;
      if (xx > 0 && ink[c - 1] && !vis[c - 1]) { vis[c - 1] = 1; q[qt++] = c - 1; }
      if (xx + 1 < rw && ink[c + 1] && !vis[c + 1]) { vis[c + 1] = 1; q[qt++] = c + 1; }
      if (yy > 0 && ink[c - rw] && !vis[c - rw]) { vis[c - rw] = 1; q[qt++] = c - rw; }
      if (yy + 1 < rh && ink[c + rw] && !vis[c + rw]) { vis[c + rw] = 1; q[qt++] = c + rw; }
    }
    if (touch || qt < 6) continue;
    const cw = cx2 - cx1 + 1;
    const ch = cy2 - cy1 + 1;
    const fill = qt / Math.max(1, cw * ch);
    if (ch < 5 || cw > rw * 0.65 || ch > rh * 0.72) continue;
    if (Math.max(cw, ch) >= 40 && fill < 0.12) continue;
    glyphHeights.push(ch);
  }

  if (glyphHeights.length < 2) return 0;
  glyphHeights.sort((a, b) => a - b);
  const p70 = glyphHeights[Math.min(glyphHeights.length - 1, Math.floor(glyphHeights.length * 0.7))];
  const ratio = p70 / refPageW;
  if (!Number.isFinite(ratio) || ratio < 0.009 || ratio > 0.095) return 0;
  return Math.round(ratio * 10000) / 10000;
}

// Gutter-aware smart slicing prevents chopping speech bubbles open across long Manhwa/Webtoon boundaries
function buildSmartSlices(bitmap, origW, origH) {
  if (origH <= origW * 2.0) {
    return [{ sy: 0, sh: origH }];
  }
  const chunkH = Math.round(origW * 1.85);
  const pw = Math.min(240, origW);
  const ph = Math.max(20, Math.round(origH * (pw / origW)));
  const scaleY = origH / ph;
  let rowEnergy = null;
  let rowVar = null;

  try {
    const pCanvas = new OffscreenCanvas(pw, ph);
    const pCtx = pCanvas.getContext("2d", { willReadFrequently: true });
    pCtx.drawImage(bitmap, 0, 0, origW, origH, 0, 0, pw, ph);
    const data = pCtx.getImageData(0, 0, pw, ph).data;
    rowEnergy = new Float32Array(ph);
    rowVar = new Float32Array(ph);
    for (let y = 0; y < ph; y++) {
      let sum = 0;
      let sumSq = 0;
      let edge = 0;
      let prevL = 0;
      const rOff = y * pw * 4;
      for (let x = 0; x < pw; x++) {
        const i4 = rOff + x * 4;
        const l = 0.2126 * data[i4] + 0.7152 * data[i4 + 1] + 0.0722 * data[i4 + 2];
        sum += l;
        sumSq += l * l;
        if (x > 0) edge += Math.abs(l - prevL);
        prevL = l;
      }
      const mean = sum / pw;
      rowVar[y] = Math.max(0, sumSq / pw - mean * mean);
      rowEnergy[y] = edge / Math.max(1, pw - 1);
    }
  } catch (_) {
    rowEnergy = null;
  }

  const slices = [];
  let sy = 0;
  const searchHalf = Math.round(chunkH * 0.15);
  while (sy < origH) {
    if (sy + chunkH >= origH) {
      slices.push({ sy, sh: origH - sy });
      break;
    }
    const targetCut = sy + chunkH;
    let cutY = targetCut;
    let cleanGutter = false;

    if (rowEnergy && rowVar) {
      const pMin = Math.max(Math.floor((sy + chunkH * 0.5) / scaleY), Math.floor((targetCut - searchHalf) / scaleY));
      const pMax = Math.min(ph - 2, Math.ceil((targetCut + searchHalf) / scaleY));
      let bestScore = Infinity;
      let bestPy = -1;
      for (let py = pMin; py <= pMax; py++) {
        const distPenalty = Math.abs(py * scaleY - targetCut) / Math.max(1, searchHalf) * 4;
        const score = rowEnergy[py] * 2.5 + Math.sqrt(rowVar[py]) * 0.6 + distPenalty;
        if (score < bestScore) {
          bestScore = score;
          bestPy = py;
        }
      }
      if (bestPy !== -1) {
        cutY = Math.round(bestPy * scaleY);
        cleanGutter = rowEnergy[bestPy] < 2.2 && rowVar[bestPy] < 25;
      }
    }

    const overlap = cleanGutter ? Math.round(origW * 0.03) : Math.round(origW * 0.08);
    const sliceEnd = Math.min(origH, cutY + Math.round(overlap / 2));
    slices.push({ sy, sh: Math.max(60, sliceEnd - sy) });
    const nextSy = Math.max(sy + 60, cutY - Math.round(overlap / 2));
    if (nextSy >= origH) break;
    sy = nextSy;
  }
  return slices;
}

function detectSpeechBubbles(fullData, width, height) {
  const gw = Math.floor(width / 2);
  const gh = Math.floor(height / 2);
  if (gw < 20 || gh < 20) return [];
  const total = gw * gh;

  const minLum = new Uint8Array(total);
  const avgLum = new Uint8Array(total);
  const maxSat = new Uint8Array(total);
  const dark = new Uint8Array(total);
  const darkAvg = new Uint8Array(total);

  for (let gy = 0; gy < gh; gy++) {
    const py0 = gy * 2;
    const row0 = py0 * width * 4;
    const row1 = (py0 + 1) * width * 4;
    const gRow = gy * gw;
    for (let gx = 0; gx < gw; gx++) {
      const px4 = gx * 8;
      let mnL = 255;
      let sumL = 0;
      let mxS = 0;

      for (let dy = 0; dy < 2; dy++) {
        const baseRow = dy === 0 ? row0 : row1;
        for (let dx = 0; dx < 2; dx++) {
          const i4 = baseRow + px4 + dx * 4;
          const r = fullData[i4];
          const g = fullData[i4 + 1];
          const b = fullData[i4 + 2];
          const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
          const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
          const sat = mx - mn;
          if (lum < mnL) mnL = lum;
          sumL += lum;
          if (sat > mxS) mxS = sat;
        }
      }

      const al = Math.floor(sumL / 4);
      const gi = gRow + gx;
      minLum[gi] = mnL;
      avgLum[gi] = al;
      maxSat[gi] = mxS;
      if (mnL < 175) dark[gi] = 1;
      if (al < 165) darkAvg[gi] = 1;
    }
  }

  const maxGlyphW = Math.min(44, Math.max(34, Math.round(gw * 0.11)));
  const maxGlyphH = Math.min(34, Math.max(26, Math.round(gw * 0.08)));
  const maxGlyphArea = Math.min(620, Math.max(360, Math.floor(maxGlyphW * maxGlyphH * 0.50)));
  const maxWordW = Math.max(80, Math.round(gw * 0.28));
  const maxWordH = Math.min(20, Math.max(13, Math.round(gw * 0.036)));
  const queue = new Int32Array(total);

  // Rescue bold horizontal words whose letters touch on downscaled grids (e.g. "SOMETHING", "AMAZING!" at 1024px)
  // so they are NEVER mislabeled as isWall and chop a speech bubble in half!
  const isFloatingJoinedWord = (x1, y1, x2, y2, area, mask) => {
    const cw = x2 - x1 + 1;
    const ch = y2 - y1 + 1;
    if (ch < 3 || ch > maxWordH || cw < 10 || cw > maxWordW) return false;
    if (area / Math.max(1, cw * ch) < 0.20) return false;
    const rx1 = Math.max(0, x1 - 2);
    const ry1 = Math.max(0, y1 - 2);
    const rx2 = Math.min(gw - 1, x2 + 2);
    const ry2 = Math.min(gh - 1, y2 + 2);
    if (rx1 === x1 || ry1 === y1 || rx2 === x2 || ry2 === y2) return false;
    let pTot = 0;
    let pW = 0;
    for (let gx = rx1; gx <= rx2; gx++) {
      pTot += 2;
      const t = ry1 * gw + gx;
      const b = ry2 * gw + gx;
      if (!mask[t] && minLum[t] >= 215 && maxSat[t] <= 38) pW++;
      if (!mask[b] && minLum[b] >= 215 && maxSat[b] <= 38) pW++;
    }
    for (let gy = ry1 + 1; gy < ry2; gy++) {
      pTot += 2;
      const l = gy * gw + rx1;
      const r = gy * gw + rx2;
      if (!mask[l] && minLum[l] >= 215 && maxSat[l] <= 38) pW++;
      if (!mask[r] && minLum[r] >= 215 && maxSat[r] <= 38) pW++;
    }
    if (pTot === 0 || pW / pTot < 0.88) return false;
    let actR = 0;
    let totT = 0;
    for (let gy = y1; gy <= y2; gy++) {
      const gRow = gy * gw;
      let prev = 0;
      let rt = 0;
      for (let gx = x1; gx <= x2; gx++) {
        const d = mask[gRow + gx];
        if (d !== prev) { rt++; prev = d; }
      }
      if (prev) rt++;
      if (rt >= 2) { actR++; totT += rt; }
    }
    return actR >= 3 && totT / actR >= 5.5;
  };

  // Step 1A: Leak-proof wall vs. text-ink classification on dark (minLum < 175)
  const dVis = new Uint8Array(total);
  const isWall = new Uint8Array(total);
  const isTextInk = new Uint8Array(total);
  const glyphId = new Int32Array(total);
  const isLetterGlyph = new Uint8Array(total);
  let gid = 0;

  for (let s = 0; s < total; s++) {
    if (!dark[s] || dVis[s]) continue;
    let qh = 0;
    let qt = 0;
    dVis[s] = 1;
    queue[qt++] = s;
    let x1 = gw;
    let y1 = gh;
    let x2 = 0;
    let y2 = 0;

    while (qh < qt) {
      const c = queue[qh++];
      const cy = Math.floor(c / gw);
      const cx = c - cy * gw;
      if (cx < x1) x1 = cx;
      if (cx > x2) x2 = cx;
      if (cy < y1) y1 = cy;
      if (cy > y2) y2 = cy;
      if (cx > 0 && dark[c - 1] && !dVis[c - 1]) { dVis[c - 1] = 1; queue[qt++] = c - 1; }
      if (cx + 1 < gw && dark[c + 1] && !dVis[c + 1]) { dVis[c + 1] = 1; queue[qt++] = c + 1; }
      if (cy > 0 && dark[c - gw] && !dVis[c - gw]) { dVis[c - gw] = 1; queue[qt++] = c - gw; }
      if (cy + 1 < gh && dark[c + gw] && !dVis[c + gw]) { dVis[c + gw] = 1; queue[qt++] = c + gw; }
    }

    const cw = x2 - x1 + 1;
    const ch = y2 - y1 + 1;
    const area = qt;
    const isLargeWall = cw > maxGlyphW || ch > maxGlyphH || area > maxGlyphArea;
    const isDiagRay =
      Math.max(cw, ch) >= 12 &&
      Math.min(cw, ch) >= 4 &&
      area / Math.max(1, cw * ch) < 0.19;
    const isSpeedLine =
      (cw > ch * 4.5 && ch <= 3 && cw >= 10) ||
      (ch > cw * 5.0 && cw <= 3 && ch >= 14) ||
      isDiagRay;
    if (isLargeWall || isSpeedLine) {
      if (!isSpeedLine && isFloatingJoinedWord(x1, y1, x2, y2, area, dark)) {
        gid++;
        for (let k = 0; k < qt; k++) {
          const p = queue[k];
          isTextInk[p] = 1;
          glyphId[p] = gid;
          isLetterGlyph[p] = 1;
        }
      } else {
        for (let k = 0; k < qt; k++) isWall[queue[k]] = 1;
      }
    } else if (area >= 2 && ch >= 2) {
      gid++;
      const gFill = area / Math.max(1, cw * ch);
      const isLet = ch >= 3 && ch <= 18 && cw <= 34 && area >= 5 && gFill >= 0.28;
      for (let k = 0; k < qt; k++) {
        const p = queue[k];
        isTextInk[p] = 1;
        glyphId[p] = gid;
        if (isLet) isLetterGlyph[p] = 1;
      }
    }
  }

  // Step 1B: Secondary avgLum (< 165) glyph mask recovers tight border-grazing letters without weakening isWall
  const aVis = new Uint8Array(total);
  const isSmallAvg = new Uint8Array(total);

  for (let s = 0; s < total; s++) {
    if (!darkAvg[s] || aVis[s]) continue;
    let qh = 0;
    let qt = 0;
    aVis[s] = 1;
    queue[qt++] = s;
    let x1 = gw;
    let y1 = gh;
    let x2 = 0;
    let y2 = 0;

    while (qh < qt) {
      const c = queue[qh++];
      const cy = Math.floor(c / gw);
      const cx = c - cy * gw;
      if (cx < x1) x1 = cx;
      if (cx > x2) x2 = cx;
      if (cy < y1) y1 = cy;
      if (cy > y2) y2 = cy;
      if (cx > 0 && darkAvg[c - 1] && !aVis[c - 1]) { aVis[c - 1] = 1; queue[qt++] = c - 1; }
      if (cx + 1 < gw && darkAvg[c + 1] && !aVis[c + 1]) { aVis[c + 1] = 1; queue[qt++] = c + 1; }
      if (cy > 0 && darkAvg[c - gw] && !aVis[c - gw]) { aVis[c - gw] = 1; queue[qt++] = c - gw; }
      if (cy + 1 < gh && darkAvg[c + gw] && !aVis[c + gw]) { aVis[c + gw] = 1; queue[qt++] = c + gw; }
    }

    const cw = x2 - x1 + 1;
    const ch = y2 - y1 + 1;
    const area = qt;
    const isLarge = cw > maxGlyphW || ch > maxGlyphH || area > maxGlyphArea;
    const isLine =
      (cw > ch * 4.5 && ch <= 3 && cw >= 10) ||
      (ch > cw * 4.0 && cw <= 3 && ch >= 10) ||
      (Math.max(cw, ch) >= 12 && Math.min(cw, ch) >= 4 && area / Math.max(1, cw * ch) < 0.19);
    if ((!isLarge && !isLine && area >= 3 && ch >= 2) || (!isLine && isFloatingJoinedWord(x1, y1, x2, y2, area, darkAvg))) {
      for (let k = 0; k < qt; k++) isSmallAvg[queue[k]] = 1;
    }
  }

  // Step 2: Morphological Opening (rad = 2, 4px pinch) severs open speech tails & narrow face/hair gaps
  const pass = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (!isWall[i] && (isTextInk[i] || (minLum[i] >= 175 && maxSat[i] <= 48))) {
      pass[i] = 1;
    }
  }

  const rad = 2;
  const erX = new Uint8Array(total);
  const er = new Uint8Array(total);

  for (let gy = 0; gy < gh; gy++) {
    const gr = gy * gw;
    for (let gx = rad; gx < gw - rad; gx++) {
      let ok = 1;
      for (let d = -rad; d <= rad; d++) {
        if (!pass[gr + gx + d]) { ok = 0; break; }
      }
      erX[gr + gx] = ok;
    }
  }
  for (let gy = rad; gy < gh - rad; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      let ok = 1;
      for (let d = -rad; d <= rad; d++) {
        if (!erX[(gy + d) * gw + gx]) { ok = 0; break; }
      }
      er[gy * gw + gx] = ok;
    }
  }

  // Step 3: Core BFS on eroded mask + pure-white paper quality filter
  const coreId = new Int32Array(total);
  const coreMeta = new Map();
  let cid = 0;

  for (let s = 0; s < total; s++) {
    if (!er[s] || coreId[s] !== 0) continue;
    cid++;
    let qh = 0;
    let qt = 0;
    coreId[s] = cid;
    queue[qt++] = s;

    let bx1 = gw;
    let by1 = gh;
    let bx2 = 0;
    let by2 = 0;
    let sides = 0;
    let inkCnt = 0;
    let whiteCnt = 0;
    let brightWhite = 0;

    while (qh < qt) {
      const c = queue[qh++];
      const cy = Math.floor(c / gw);
      const cx = c - cy * gw;
      if (cx < bx1) bx1 = cx;
      if (cx > bx2) bx2 = cx;
      if (cy < by1) by1 = cy;
      if (cy > by2) by2 = cy;
      if (isTextInk[c] || isSmallAvg[c]) {
        inkCnt++;
      } else {
        whiteCnt++;
        if (minLum[c] >= 235) brightWhite++;
      }
      if (cx <= rad) sides |= 1;
      else if (cx >= gw - 1 - rad) sides |= 2;
      if (cy <= rad) sides |= 4;
      else if (cy >= gh - 1 - rad) sides |= 8;

      if (cx > 0 && er[c - 1] && coreId[c - 1] === 0) { coreId[c - 1] = cid; queue[qt++] = c - 1; }
      if (cx + 1 < gw && er[c + 1] && coreId[c + 1] === 0) { coreId[c + 1] = cid; queue[qt++] = c + 1; }
      if (cy > 0 && er[c - gw] && coreId[c - gw] === 0) { coreId[c - gw] = cid; queue[qt++] = c - gw; }
      if (cy + 1 < gh && er[c + gw] && coreId[c + gw] === 0) { coreId[c + gw] = cid; queue[qt++] = c + gw; }
    }

    const area = qt;
    const rw = bx2 - bx1 + 1;
    const rh = by2 - by1 + 1;
    const sidesCount =
      (sides & 1 ? 1 : 0) +
      (sides & 2 ? 1 : 0) +
      (sides & 4 ? 1 : 0) +
      (sides & 8 ? 1 : 0);
    const brightRatio = whiteCnt > 0 ? brightWhite / whiteCnt : 0;
    const fillRatio = area / Math.max(1, rw * rh);
    const inkRatio = inkCnt / Math.max(1, area);

    const isPureTinyBubble =
      brightRatio >= 0.94 &&
      fillRatio >= 0.52 &&
      sides === 0 &&
      inkCnt >= 18 &&
      inkRatio >= 0.012 &&
      area <= 3200;

    const isCompactCornerBubble =
      sidesCount === 2 &&
      area <= total * 0.08 &&
      brightRatio >= 0.85 &&
      inkRatio >= 0.08 &&
      fillRatio >= 0.50;

    if (
      area >= 120 &&
      area <= total * 0.25 &&
      rw >= 12 &&
      rh >= 10 &&
      rw <= gw * 0.75 &&
      rh <= gh * 0.85 &&
      brightRatio >= 0.58 &&
      fillRatio >= 0.42 &&
      (inkRatio >= 0.045 || isPureTinyBubble) &&
      (!(sides !== 0 && (area > total * 0.12 || sidesCount >= 2)) || isCompactCornerBubble)
    ) {
      coreMeta.set(cid, {
        cid,
        bx1: Math.max(0, bx1 - rad),
        by1: Math.max(0, by1 - rad),
        bx2: Math.min(gw - 1, bx2 + rad),
        by2: Math.min(gh - 1, by2 + rad),
        isPureClosedWhite: brightRatio >= 0.82 && fillRatio >= 0.50 && sides === 0,
        isFullBoxFill:
          brightRatio >= 0.86 &&
          (fillRatio >= 0.58 || (brightRatio >= 0.88 && fillRatio >= 0.50 && sides === 0)) &&
          (sides === 0 || (sidesCount === 1 && fillRatio >= 0.68 && area <= total * 0.12)),
        isTinyPureWhite: isPureTinyBubble && inkRatio < 0.045,
      });
    }
  }

  // Dilate valid cores 2 steps back inside pass using two alternating Int32Array buffers
  let regId = new Int32Array(total);
  let nextRegId = new Int32Array(total);
  for (let i = 0; i < total; i++) {
    if (coreMeta.has(coreId[i])) regId[i] = coreId[i];
  }
  for (let step = 0; step < rad; step++) {
    nextRegId.set(regId);
    for (let gy = 1; gy < gh - 1; gy++) {
      const gr = gy * gw;
      for (let gx = 1; gx < gw - 1; gx++) {
        const gi = gr + gx;
        if (regId[gi] !== 0 || !pass[gi]) continue;
        let nb = regId[gi - 1];
        if (nb === 0) nb = regId[gi + 1];
        if (nb === 0) nb = regId[gi - gw];
        if (nb === 0) nb = regId[gi + gw];
        if (nb !== 0) nextRegId[gi] = nb;
      }
    }
    const tmp = regId;
    regId = nextRegId;
    nextRegId = tmp;
  }

  // Step 4: Per-core interior text recovery + figure-8 blob split (radX=2, radY=3) + 14-vertex contour poly
  const candidates = [];

  for (const reg of coreMeta.values()) {
    const { cid: rCid, bx1, by1, bx2, by2 } = reg;
    const lw = bx2 - bx1 + 1;
    const lh = by2 - by1 + 1;
    const lTotal = lw * lh;

    const rowL = new Int32Array(lh);
    const rowR = new Int32Array(lh);
    const colT = new Int32Array(lw);
    const colB = new Int32Array(lw);
    rowL.fill(-1);
    rowR.fill(-1);
    colT.fill(-1);
    colB.fill(-1);

    for (let ly = 0; ly < lh; ly++) {
      const gr = (by1 + ly) * gw + bx1;
      for (let lx = 0; lx < lw; lx++) {
        if (regId[gr + lx] === rCid) {
          if (rowL[ly] === -1) rowL[ly] = lx;
          rowR[ly] = lx;
          if (colT[lx] === -1) colT[lx] = ly;
          colB[lx] = ly;
        }
      }
    }

    const ink = new Uint8Array(lTotal);
    let inkTot = 0;

    for (let ly = 0; ly < lh; ly++) {
      const gr = (by1 + ly) * gw + bx1;
      const lr = ly * lw;
      for (let lx = 0; lx < lw; lx++) {
        const gi = gr + lx;
        if (regId[gi] === rCid && isTextInk[gi]) {
          ink[lr + lx] = 1;
          inkTot++;
        } else if (
          isSmallAvg[gi] &&
          colT[lx] !== -1 &&
          ly >= colT[lx] &&
          ly <= colB[lx] &&
          lx >= 1 &&
          lx <= lw - 2 &&
          ((rowL[ly] !== -1 && lx >= rowL[ly] && lx <= rowR[ly]) ||
            (ly >= 2 && ly <= lh - 3 && colB[lx] - colT[lx] >= 6))
        ) {
          ink[lr + lx] = 1;
          inkTot++;
        }
      }
    }

    const minCoreInk = reg.isTinyPureWhite ? 10 : reg.isPureClosedWhite ? 16 : 28;
    if (inkTot < minCoreInk) continue;

    // Separable dilation radX=2, radY=3 splits figure-8 double bubbles cleanly into separate lobes
    const dilX = new Uint8Array(lTotal);
    const dil = new Uint8Array(lTotal);
    const radX = 2;
    const radY = 3;

    for (let ly = 0; ly < lh; ly++) {
      const lr = ly * lw;
      for (let lx = 0; lx < lw; lx++) {
        if (!ink[lr + lx]) continue;
        const xStart = Math.max(0, lx - radX);
        const xEnd = Math.min(lw - 1, lx + radX);
        for (let x = xStart; x <= xEnd; x++) dilX[lr + x] = 1;
      }
    }
    for (let ly = 0; ly < lh; ly++) {
      const lr = ly * lw;
      for (let lx = 0; lx < lw; lx++) {
        if (!dilX[lr + lx]) continue;
        const yStart = Math.max(0, ly - radY);
        const yEnd = Math.min(lh - 1, ly + radY);
        for (let y = yStart; y <= yEnd; y++) dil[y * lw + lx] = 1;
      }
    }

    const blobVisited = new Uint8Array(lTotal);
    const lQueue = new Int32Array(lTotal);
    const passingBlobs = [];

    for (let start = 0; start < lTotal; start++) {
      if (!dil[start] || blobVisited[start]) continue;
      let qh = 0;
      let qt = 0;
      blobVisited[start] = 1;
      lQueue[qt++] = start;

      let inkCells = 0;
      let darkCore = 0;
      let tMnX = lw;
      let tMnY = lh;
      let tMxX = 0;
      let tMxY = 0;

      while (qh < qt) {
        const cur = lQueue[qh++];
        const ly = Math.floor(cur / lw);
        const lx = cur - ly * lw;
        if (ink[cur]) {
          inkCells++;
          if (minLum[(by1 + ly) * gw + (bx1 + lx)] < 85) darkCore++;
          if (lx < tMnX) tMnX = lx;
          if (lx > tMxX) tMxX = lx;
          if (ly < tMnY) tMnY = ly;
          if (ly > tMxY) tMxY = ly;
        }
        if (lx > 0 && dil[cur - 1] && !blobVisited[cur - 1]) { blobVisited[cur - 1] = 1; lQueue[qt++] = cur - 1; }
        if (lx + 1 < lw && dil[cur + 1] && !blobVisited[cur + 1]) { blobVisited[cur + 1] = 1; lQueue[qt++] = cur + 1; }
        if (ly > 0 && dil[cur - lw] && !blobVisited[cur - lw]) { blobVisited[cur - lw] = 1; lQueue[qt++] = cur - lw; }
        if (ly + 1 < lh && dil[cur + lw] && !blobVisited[cur + lw]) { blobVisited[cur + lw] = 1; lQueue[qt++] = cur + lw; }
      }

      const minBlobInk = reg.isTinyPureWhite ? 8 : reg.isPureClosedWhite ? 15 : 26;
      if (inkCells < minBlobInk || tMxX - tMnX < 4 || tMxY - tMnY < 4) continue;

      let actRows = 0;
      let transTot = 0;
      for (let ly = tMnY; ly <= tMxY; ly++) {
        const lRow = ly * lw;
        let prevDark = 0;
        let rowTrans = 0;
        for (let lx = tMnX; lx <= tMxX; lx++) {
          const isD = ink[lRow + lx];
          if (isD !== prevDark) {
            rowTrans++;
            prevDark = isD;
          }
        }
        if (prevDark) rowTrans++;
        if (rowTrans >= 2) {
          actRows++;
          transTot += rowTrans;
        }
      }

      let actCols = 0;
      let vTransTot = 0;
      for (let lx = tMnX; lx <= tMxX; lx++) {
        let prevDark = 0;
        let colTrans = 0;
        for (let ly = tMnY; ly <= tMxY; ly++) {
          const isD = ink[ly * lw + lx];
          if (isD !== prevDark) {
            colTrans++;
            prevDark = isD;
          }
        }
        if (prevDark) colTrans++;
        if (colTrans >= 2) {
          actCols++;
          vTransTot += colTrans;
        }
      }

      const tbW = tMxX - tMnX + 1;
      const tbH = tMxY - tMnY + 1;
      const inkFill = inkCells / Math.max(1, tbW * tbH);
      const darkR = darkCore / Math.max(1, inkCells);
      const tr = actRows > 0 ? transTot / actRows : 0;
      const vtr = actCols > 0 ? vTransTot / actCols : 0;
      const isVertText =
        tbH >= tbW * 1.6 &&
        actCols >= 3 &&
        vTransTot >= 28 &&
        vtr >= 5.2 &&
        darkR >= 0.45;

      if (reg.isTinyPureWhite) {
        if (!isVertText && (actRows < 2 || transTot < 14 || tr < 3.0)) continue;
      } else if (reg.isPureClosedWhite) {
        if (!isVertText && (actRows < 2 || transTot < 14 || tr < 3.2)) continue;
      } else {
        if (!isVertText && (actRows < 2 || transTot < 22 || !(tr >= 4.6 || (actRows <= 6 && transTot >= 22)))) continue;
      }

      const maxDirTR = Math.max(tr, vtr);
      if (
        (actRows >= 18 && !isVertText && inkFill < 0.16 && inkCells / actRows < 6.5) ||
        (!reg.isPureClosedWhite && !isVertText && actRows >= 24 && inkFill < 0.20) ||
        (actRows >= 9 && maxDirTR < 3.9 && inkFill < 0.45) ||
        (darkR < 0.25 && inkCells < 400)
      ) {
        continue;
      }

      passingBlobs.push({
        inkCells,
        transTot: Math.max(transTot, vTransTot),
        actRows,
        inkFill,
        tMnX: bx1 + tMnX,
        tMnY: by1 + tMnY,
        tMxX: bx1 + tMxX,
        tMxY: by1 + tMxY,
      });
    }

    if (passingBlobs.length === 0) continue;

    // Drop hollow sparse radial-speedline shells whose bbox encloses a much denser real text blob
    if (passingBlobs.length >= 2) {
      const filteredBlobs = passingBlobs.filter((a, i) => {
        if (a.inkFill >= 0.20) return true;
        for (let j = 0; j < passingBlobs.length; j++) {
          if (i === j) continue;
          const o = passingBlobs[j];
          const oCx = (o.tMnX + o.tMxX) / 2;
          const oCy = (o.tMnY + o.tMxY) / 2;
          if (
            oCx >= a.tMnX &&
            oCx <= a.tMxX &&
            oCy >= a.tMnY &&
            oCy <= a.tMxY &&
            o.inkFill >= a.inkFill * 2.0
          ) {
            return false;
          }
        }
        return true;
      });
      if (filteredBlobs.length > 0 && filteredBlobs.length < passingBlobs.length) {
        passingBlobs.length = 0;
        passingBlobs.push(...filteredBlobs);
      }
    }

    // Recompute region interior row spans including recovered interior ink
    let maxRowSpan = 0;
    for (let ly = 0; ly < lh; ly++) {
      const gr = (by1 + ly) * gw + bx1;
      const lr = ly * lw;
      let l = -1;
      let r = -1;
      for (let lx = 0; lx < lw; lx++) {
        if (regId[gr + lx] === rCid || ink[lr + lx]) {
          if (l === -1) l = lx;
          r = lx;
        }
      }
      rowL[ly] = l;
      rowR[ly] = r;
      if (l !== -1 && r - l + 1 > maxRowSpan) maxRowSpan = r - l + 1;
    }
    if (maxRowSpan < 8) continue;

    // Merge stacked text lines inside the SAME unpinched bubble/rectangle; keep figure-8 double bubbles split (< 78% waist)
    if (passingBlobs.length >= 2) {
      const spanAt = (gy) => {
        const ly = gy - by1;
        if (ly < 0 || ly >= lh || rowL[ly] === -1) return 0;
        return rowR[ly] - rowL[ly] + 1;
      };
      let mergedAny = true;
      while (mergedAny && passingBlobs.length >= 2) {
        mergedAny = false;
        for (let i = 0; i < passingBlobs.length && !mergedAny; i++) {
          for (let j = i + 1; j < passingBlobs.length; j++) {
            const a = passingBlobs[i];
            const c = passingBlobs[j];
            const top = a.tMnY <= c.tMnY ? a : c;
            const bot = top === a ? c : a;
            const gapY = bot.tMnY - top.tMxY;
            const ovX = Math.min(a.tMxX, c.tMxX) - Math.max(a.tMnX, c.tMnX);
            const minW = Math.max(1, Math.min(a.tMxX - a.tMnX, c.tMxX - c.tMnX));
            if (ovX < minW * 0.25) continue;
            const refSpan = Math.min(
              spanAt(Math.round((top.tMnY + top.tMxY) / 2)),
              spanAt(Math.round((bot.tMnY + bot.tMxY) / 2))
            );
            let minGapSpan = refSpan;
            if (gapY > 1) {
              minGapSpan = Infinity;
              for (let gy = top.tMxY + 1; gy < bot.tMnY; gy++) {
                const sp = spanAt(gy);
                if (sp < minGapSpan) minGapSpan = sp;
              }
            }
            if (refSpan <= 0 || minGapSpan < refSpan * 0.78) continue;
            if (!reg.isFullBoxFill) {
              const lineH = Math.min(top.tMxY - top.tMnY, bot.tMxY - bot.tMnY) + 1;
              if (gapY > Math.max(12, Math.round(lineH * 2.8))) continue;
            }
            passingBlobs[i] = {
              inkCells: a.inkCells + c.inkCells,
              transTot: a.transTot + c.transTot,
              actRows: a.actRows + c.actRows,
              inkFill: Math.max(a.inkFill || 0, c.inkFill || 0),
              tMnX: Math.min(a.tMnX, c.tMnX),
              tMnY: Math.min(a.tMnY, c.tMnY),
              tMxX: Math.max(a.tMxX, c.tMxX),
              tMxY: Math.max(a.tMxY, c.tMxY),
            };
            passingBlobs.splice(j, 1);
            mergedAny = true;
            break;
          }
        }
      }
    }

    // Find main bubble body vertical range (skip narrow speech tails < 30% maxRowSpan)
    let bodyTop = lh;
    let bodyBot = 0;
    for (let ly = 0; ly < lh; ly++) {
      if (rowL[ly] !== -1 && rowR[ly] - rowL[ly] + 1 >= maxRowSpan * 0.30) {
        if (ly < bodyTop) bodyTop = ly;
        if (ly > bodyBot) bodyBot = ly;
      }
    }
    if (bodyBot <= bodyTop + 3) {
      bodyTop = 0;
      bodyBot = lh - 1;
    }

    for (let bi = 0; bi < passingBlobs.length; bi++) {
      const b = passingBlobs[bi];
      let clipX1 = bx1;
      let clipX2 = bx2;
      let polyY1 = Math.min(by1 + bodyTop, b.tMnY - 2);
      let polyY2 = Math.max(by1 + bodyBot, b.tMxY + 2);

      if (passingBlobs.length >= 2) {
        for (let bj = 0; bj < passingBlobs.length; bj++) {
          if (bi === bj) continue;
          const o = passingBlobs[bj];
          const bCx = (b.tMnX + b.tMxX) / 2;
          const bCy = (b.tMnY + b.tMxY) / 2;
          const oCx = (o.tMnX + o.tMxX) / 2;
          const oCy = (o.tMnY + o.tMxY) / 2;
          const dx = Math.abs(bCx - oCx);
          const dy = Math.abs(bCy - oCy);
          const sepX = o.tMxX < b.tMnX || o.tMnX > b.tMxX;
          const sepY = o.tMxY < b.tMnY || o.tMnY > b.tMxY;
          if (sepX && sepY) {
            const gapX = Math.max(0, b.tMnX - o.tMxX, o.tMnX - b.tMxX);
            const gapY = Math.max(0, b.tMnY - o.tMxY, o.tMnY - b.tMxY);
            if (gapX >= gapY) {
              if (oCx < bCx) clipX1 = Math.max(clipX1, Math.floor((o.tMxX + b.tMnX) / 2));
              else clipX2 = Math.min(clipX2, Math.ceil((b.tMxX + o.tMnX) / 2));
            } else {
              if (oCy < bCy) polyY1 = Math.max(polyY1, Math.floor((o.tMxY + b.tMnY) / 2));
              else polyY2 = Math.min(polyY2, Math.ceil((b.tMxY + o.tMnY) / 2));
            }
          } else if (dx >= dy) {
            if (oCx < bCx) clipX1 = Math.max(clipX1, Math.floor((o.tMxX + b.tMnX) / 2));
            else clipX2 = Math.min(clipX2, Math.ceil((b.tMxX + o.tMnX) / 2));
          } else {
            if (oCy < bCy) polyY1 = Math.max(polyY1, Math.floor((o.tMxY + b.tMnY) / 2));
            else polyY2 = Math.min(polyY2, Math.ceil((b.tMxY + o.tMnY) / 2));
          }
        }
        clipX1 = Math.min(clipX1, b.tMnX - 1);
        clipX2 = Math.max(clipX2, b.tMxX + 1);
        polyY1 = Math.min(polyY1, b.tMnY - 2);
        polyY2 = Math.max(polyY2, b.tMxY + 2);
      }

      // For a single closed pure-white bubble/box (no pinched neck), cover its full clean interior so wide-spaced lines stay masked
      if (!(passingBlobs.length === 1 && reg.isFullBoxFill)) {
        const textW = Math.max(8, b.tMxX - b.tMnX + 1);
        const textH = Math.max(8, b.tMxY - b.tMnY + 1);
        const maxPadY = Math.max(14, Math.round(textH * 0.55));
        const maxPadX = Math.min(58, Math.max(20, Math.round(textW * 0.78)));
        polyY1 = Math.max(polyY1, b.tMnY - maxPadY);
        polyY2 = Math.min(polyY2, b.tMxY + maxPadY);
        clipX1 = Math.max(clipX1, b.tMnX - maxPadX);
        clipX2 = Math.min(clipX2, b.tMxX + maxPadX);
      }

      // Inset 1 grid cell (~2px) inside artist's outer black border ONLY (never shave internal 2-lobe split edges)
      polyY1 = Math.max(by1 + 1, Math.min(gh - 2, polyY1 <= by1 ? by1 + 1 : polyY1));
      polyY2 = Math.min(by2 - 1, Math.max(polyY1 + 4, polyY2 >= by2 ? by2 - 1 : polyY2));

      // Symmetric outer-inward contour scan across 7 rows (never stops on internal bold letter clusters labeled isWall)
      // + single-row inward-notch interpolation safety clamp.
      const sampleFracs = [0.06, 0.20, 0.35, 0.50, 0.65, 0.80, 0.94];
      const leftPts = [];
      const rightPts = [];
      let pMinX = gw;
      let pMaxX = 0;

      for (let si = 0; si < sampleFracs.length; si++) {
        const gy = Math.max(by1, Math.min(by2, Math.round(polyY1 + (polyY2 - polyY1) * sampleFracs[si])));
        const gRow = gy * gw;
        const lRow = (gy - by1) * lw;
        const isInsideCell = (gx) => Boolean(regId[gRow + gx] === rCid || ink[lRow + (gx - bx1)]);

        let sl = -1;
        for (let gx = clipX1; gx <= clipX2; gx++) {
          if (isInsideCell(gx)) { sl = gx; break; }
        }
        let sr = -1;
        for (let gx = clipX2; gx >= clipX1; gx--) {
          if (isInsideCell(gx)) { sr = gx; break; }
        }

        if (sl === -1 || sr === -1 || sr - sl < 4) {
          sl = Math.max(clipX1, b.tMnX - 1);
          sr = Math.min(clipX2, b.tMxX + 1);
        } else {
          sl = Math.min(sr - 2, sl + 1);
          sr = Math.max(sl + 2, sr - 1);
        }
        if (sl < pMinX) pMinX = sl;
        if (sr > pMaxX) pMaxX = sr;
        leftPts.push([sl, gy]);
        rightPts.push([sr, gy]);
      }

      // Single-row inward-notch clamp (symmetric for leftPts & rightPts; leaves oval endpoints 0 and n-1 intact)
      const estSpanW = Math.max(8, pMaxX - pMinX);
      const origLeftX = leftPts.map((pt) => pt[0]);
      const origRightX = rightPts.map((pt) => pt[0]);
      for (let si = 1; si < sampleFracs.length - 1; si++) {
        const lPrev = origLeftX[si - 1];
        const lNext = origLeftX[si + 1];
        const lMaxNb = Math.max(lPrev, lNext);
        const lStraight = reg.isFullBoxFill && Math.abs(lPrev - lNext) <= 6;
        const lThresh = lStraight ? 4 : Math.max(8, Math.round(estSpanW * 0.14));
        if (leftPts[si][0] - lMaxNb >= lThresh) {
          leftPts[si][0] = Math.round((lPrev + lNext) / 2);
        }

        const rPrev = origRightX[si - 1];
        const rNext = origRightX[si + 1];
        const rMinNb = Math.min(rPrev, rNext);
        const rStraight = reg.isFullBoxFill && Math.abs(rPrev - rNext) <= 6;
        const rThresh = rStraight ? 4 : Math.max(8, Math.round(estSpanW * 0.14));
        if (rMinNb - rightPts[si][0] >= rThresh) {
          rightPts[si][0] = Math.round((rPrev + rNext) / 2);
        }
      }
      pMinX = gw;
      pMaxX = 0;
      for (let si = 0; si < sampleFracs.length; si++) {
        if (leftPts[si][0] < pMinX) pMinX = leftPts[si][0];
        if (rightPts[si][0] > pMaxX) pMaxX = rightPts[si][0];
      }

      if (pMaxX - pMinX < 8 || polyY2 - polyY1 < 6) continue;

      const poly = [];
      for (let i = 0; i < leftPts.length; i++) {
        poly.push([
          Math.max(0, Math.min(1000, Math.round(((leftPts[i][0] * 2) / width) * 1000))),
          Math.max(0, Math.min(1000, Math.round(((leftPts[i][1] * 2) / height) * 1000))),
        ]);
      }
      for (let i = rightPts.length - 1; i >= 0; i--) {
        poly.push([
          Math.max(0, Math.min(1000, Math.round(((rightPts[i][0] * 2 + 2) / width) * 1000))),
          Math.max(0, Math.min(1000, Math.round(((rightPts[i][1] * 2) / height) * 1000))),
        ]);
      }

      const box_2d = [
        Math.max(0, Math.min(1000, Math.round(((polyY1 * 2) / height) * 1000))),
        Math.max(0, Math.min(1000, Math.round(((pMinX * 2) / width) * 1000))),
        Math.max(0, Math.min(1000, Math.round((((polyY2 + 1) * 2) / height) * 1000))),
        Math.max(0, Math.min(1000, Math.round((((pMaxX + 1) * 2) / width) * 1000))),
      ];

      const text_box = computeOptimalInscribedTextBox(
        leftPts,
        rightPts,
        polyY1,
        polyY2,
        pMinX,
        pMaxX,
        b.tMnX,
        b.tMnY,
        b.tMxX,
        b.tMxY,
        width,
        height
      );

      candidates.push({
        box_2d,
        text_box,
        poly,
        transTot: b.transTot,
        isFullBoxFill: reg.isFullBoxFill,
      });
    }
  }

  // Pass 2: Strict Edge-Bleed / Open-Border Bubble Detector (uncovered by Pass 1)
  const openInk = new Uint8Array(total);
  for (let gy = 2; gy < gh - 2; gy++) {
    const gr = gy * gw;
    for (let gx = 2; gx < gw - 2; gx++) {
      const gi = gr + gx;
      if (!isLetterGlyph[gi] || regId[gi] !== 0) continue;
      let wN = 0;
      let tN = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const nr = (gy + dy) * gw + gx;
        for (let dx = -2; dx <= 2; dx++) {
          const ni = nr + dx;
          if (!isTextInk[ni]) {
            tN++;
            if (minLum[ni] >= 225 && maxSat[ni] <= 35) wN++;
          }
        }
      }
      if (tN > 0 && wN / tN >= 0.70) openInk[gi] = 1;
    }
  }

  const oDx = new Uint8Array(total);
  const oDil = new Uint8Array(total);
  for (let gy = 0; gy < gh; gy++) {
    const gr = gy * gw;
    for (let gx = 0; gx < gw; gx++) {
      if (!openInk[gr + gx]) continue;
      const xStart = Math.max(0, gx - 2);
      const xEnd = Math.min(gw - 1, gx + 2);
      for (let x = xStart; x <= xEnd; x++) oDx[gr + x] = 1;
    }
  }
  for (let gy = 0; gy < gh; gy++) {
    const gr = gy * gw;
    for (let gx = 0; gx < gw; gx++) {
      if (!oDx[gr + gx]) continue;
      const yStart = Math.max(0, gy - 3);
      const yEnd = Math.min(gh - 1, gy + 3);
      for (let y = yStart; y <= yEnd; y++) oDil[y * gw + gx] = 1;
    }
  }

  const oVis = new Uint8Array(total);
  const oFracs = [0.06, 0.20, 0.35, 0.50, 0.65, 0.80, 0.94];
  const p2Blobs = [];

  for (let s = 0; s < total; s++) {
    if (!oDil[s] || oVis[s]) continue;
    let qh = 0;
    let qt = 0;
    oVis[s] = 1;
    queue[qt++] = s;

    let ic = 0;
    let tMnX = gw;
    let tMnY = gh;
    let tMxX = 0;
    let tMxY = 0;
    const gSet = new Set();

    while (qh < qt) {
      const c = queue[qh++];
      const cy = Math.floor(c / gw);
      const cx = c - cy * gw;
      if (openInk[c]) {
        ic++;
        gSet.add(glyphId[c]);
        if (cx < tMnX) tMnX = cx;
        if (cx > tMxX) tMxX = cx;
        if (cy < tMnY) tMnY = cy;
        if (cy > tMxY) tMxY = cy;
      }
      if (cx > 0 && oDil[c - 1] && !oVis[c - 1]) { oVis[c - 1] = 1; queue[qt++] = c - 1; }
      if (cx + 1 < gw && oDil[c + 1] && !oVis[c + 1]) { oVis[c + 1] = 1; queue[qt++] = c + 1; }
      if (cy > 0 && oDil[c - gw] && !oVis[c - gw]) { oVis[c - gw] = 1; queue[qt++] = c - gw; }
      if (cy + 1 < gh && oDil[c + gw] && !oVis[c + gw]) { oVis[c + gw] = 1; queue[qt++] = c + gw; }
    }

    if (ic < 60 || !((tMxX - tMnX >= 12 && tMxY - tMnY >= 8) || (tMxY - tMnY >= 24 && tMxX - tMnX >= 5))) continue;

    let ar = 0;
    let tt = 0;
    for (let gy = tMnY; gy <= tMxY; gy++) {
      const gr = gy * gw;
      let prev = 0;
      let rt = 0;
      for (let gx = tMnX; gx <= tMxX; gx++) {
        const d = openInk[gr + gx];
        if (d !== prev) { rt++; prev = d; }
      }
      if (prev) rt++;
      if (rt >= 2) { ar++; tt += rt; }
    }
    let ac = 0;
    let vtt = 0;
    for (let gx = tMnX; gx <= tMxX; gx++) {
      let prev = 0;
      let ct = 0;
      for (let gy = tMnY; gy <= tMxY; gy++) {
        const d = openInk[gy * gw + gx];
        if (d !== prev) { ct++; prev = d; }
      }
      if (prev) ct++;
      if (ct >= 2) { ac++; vtt += ct; }
    }
    const maxTT = Math.max(tt, vtt);
    const gOk = gSet.size >= 5 || (gSet.size >= 3 && ic >= 110 && maxTT >= 90);
    if (!gOk) continue;

    const isVertOpen = tMxY - tMnY >= (tMxX - tMnX) * 1.6 && ac >= 3 && vtt >= 32 && vtt / ac >= 5.2;
    if (!isVertOpen && (ar < 5 || tt < 36 || tt / ar < 3.5)) continue;

    const hx1 = Math.max(0, tMnX - 3);
    const hx2 = Math.min(gw - 1, tMxX + 3);
    const hy1 = Math.max(0, tMnY - 3);
    const hy2 = Math.min(gh - 1, tMxY + 3);
    let hTot = 0;
    let hW = 0;
    for (let gx = hx1; gx <= hx2; gx++) {
      hTot += 2;
      if (minLum[hy1 * gw + gx] >= 220 && maxSat[hy1 * gw + gx] <= 35) hW++;
      if (minLum[hy2 * gw + gx] >= 220 && maxSat[hy2 * gw + gx] <= 35) hW++;
    }
    for (let gy = hy1 + 1; gy < hy2; gy++) {
      hTot += 2;
      if (minLum[gy * gw + hx1] >= 220 && maxSat[gy * gw + hx1] <= 35) hW++;
      if (minLum[gy * gw + hx2] >= 220 && maxSat[gy * gw + hx2] <= 35) hW++;
    }
    const minHW = ic >= 140 && maxTT >= 120 ? 0.66 : 0.72;
    if (hTot === 0 || hW / hTot < minHW) continue;

    p2Blobs.push({ ic, transTot: maxTT, tMnX, tMnY, tMxX, tMxY });
  }

  // Merge closely stacked Pass 2 starburst/open-bubble lines separated by clean white space
  if (p2Blobs.length >= 2) {
    let mergedP2 = true;
    while (mergedP2 && p2Blobs.length >= 2) {
      mergedP2 = false;
      for (let i = 0; i < p2Blobs.length && !mergedP2; i++) {
        for (let j = i + 1; j < p2Blobs.length; j++) {
          const a = p2Blobs[i];
          const b = p2Blobs[j];
          const top = a.tMnY <= b.tMnY ? a : b;
          const bot = top === a ? b : a;
          const gapY = bot.tMnY - top.tMxY;
          const ovX = Math.min(a.tMxX, b.tMxX) - Math.max(a.tMnX, b.tMnX);
          const minW = Math.max(1, Math.min(a.tMxX - a.tMnX, b.tMxX - b.tMnX));
          if (gapY < -2 || gapY > 12 || ovX < minW * 0.45) continue;
          const gx1 = Math.max(top.tMnX, bot.tMnX);
          const gx2 = Math.min(top.tMxX, bot.tMxX);
          let wCnt = 0;
          let tCnt = 0;
          for (let gy = top.tMxY + 1; gy < bot.tMnY; gy++) {
            const gr = gy * gw;
            for (let gx = gx1; gx <= gx2; gx++) {
              tCnt++;
              if (!isWall[gr + gx] && minLum[gr + gx] >= 215 && maxSat[gr + gx] <= 38) wCnt++;
            }
          }
          if (tCnt === 0 || wCnt / tCnt >= 0.85) {
            p2Blobs[i] = {
              ic: a.ic + b.ic,
              transTot: a.transTot + b.transTot,
              tMnX: Math.min(a.tMnX, b.tMnX),
              tMnY: Math.min(a.tMnY, b.tMnY),
              tMxX: Math.max(a.tMxX, b.tMxX),
              tMxY: Math.max(a.tMxY, b.tMxY),
            };
            p2Blobs.splice(j, 1);
            mergedP2 = true;
            break;
          }
        }
      }
    }
  }

  for (const pb of p2Blobs) {
    const py1 = Math.max(0, pb.tMnY - 3);
    const py2 = Math.min(gh - 1, pb.tMxY + 3);
    const cx1 = Math.max(0, pb.tMnX - 4);
    const cx2 = Math.min(gw - 1, pb.tMxX + 4);
    const seedX = Math.max(cx1, Math.min(cx2, Math.round((pb.tMnX + pb.tMxX) / 2)));

    const leftPts = [];
    const rightPts = [];
    let pMinX = gw;
    let pMaxX = 0;

    for (let si = 0; si < oFracs.length; si++) {
      const gy = Math.max(py1, Math.min(py2, Math.round(py1 + (py2 - py1) * oFracs[si])));
      const gRow = gy * gw;
      let sl = seedX;
      while (sl > cx1 && !isWall[gRow + sl - 1]) sl--;
      let sr = seedX;
      while (sr < cx2 && !isWall[gRow + sr + 1]) sr++;
      if (sr - sl < 6) {
        sl = Math.max(cx1, pb.tMnX - 1);
        sr = Math.min(cx2, pb.tMxX + 1);
      }
      if (sl < pMinX) pMinX = sl;
      if (sr > pMaxX) pMaxX = sr;
      leftPts.push([sl, gy]);
      rightPts.push([sr, gy]);
    }

    if (pMaxX - pMinX < 8 || py2 - py1 < 6) continue;

    const poly = [];
    for (let i = 0; i < leftPts.length; i++) {
      poly.push([
        Math.max(0, Math.min(1000, Math.round(((leftPts[i][0] * 2) / width) * 1000))),
        Math.max(0, Math.min(1000, Math.round(((leftPts[i][1] * 2) / height) * 1000))),
      ]);
    }
    for (let i = rightPts.length - 1; i >= 0; i--) {
      poly.push([
        Math.max(0, Math.min(1000, Math.round(((rightPts[i][0] * 2 + 2) / width) * 1000))),
        Math.max(0, Math.min(1000, Math.round(((rightPts[i][1] * 2) / height) * 1000))),
      ]);
    }

    const box_2d = [
      Math.max(0, Math.min(1000, Math.round(((py1 * 2) / height) * 1000))),
      Math.max(0, Math.min(1000, Math.round(((pMinX * 2) / width) * 1000))),
      Math.max(0, Math.min(1000, Math.round((((py2 + 1) * 2) / height) * 1000))),
      Math.max(0, Math.min(1000, Math.round((((pMaxX + 1) * 2) / width) * 1000))),
    ];

    const text_box = computeOptimalInscribedTextBox(
      leftPts,
      rightPts,
      py1,
      py2,
      pMinX,
      pMaxX,
      pb.tMnX,
      pb.tMnY,
      pb.tMxX,
      pb.tMxY,
      width,
      height
    );

    candidates.push({ box_2d, text_box, poly, transTot: pb.transTot });
  }

  // Pass 3: Closed Neutral Gradient Bubble Detector (e.g. grey-to-white shaded bubbles with solid black outline)
  const gPass = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (regId[i] !== 0 || isWall[i]) continue;
    if (isTextInk[i] || (maxSat[i] <= 28 && avgLum[i] >= 75 && avgLum[i] <= 255)) {
      gPass[i] = 1;
    }
  }
  const gErX = new Uint8Array(total);
  const gEr = new Uint8Array(total);
  for (let gy = 0; gy < gh; gy++) {
    const gr = gy * gw;
    for (let gx = rad; gx < gw - rad; gx++) {
      let ok = 1;
      for (let d = -rad; d <= rad; d++) {
        if (!gPass[gr + gx + d]) { ok = 0; break; }
      }
      gErX[gr + gx] = ok;
    }
  }
  for (let gy = rad; gy < gh - rad; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      let ok = 1;
      for (let d = -rad; d <= rad; d++) {
        if (!gErX[(gy + d) * gw + gx]) { ok = 0; break; }
      }
      gEr[gy * gw + gx] = ok;
    }
  }

  const gVis = new Int32Array(total);
  const gFracs = [0.06, 0.20, 0.35, 0.50, 0.65, 0.80, 0.94];
  let gCid = 0;

  for (let s = 0; s < total; s++) {
    if (!gEr[s] || gVis[s] !== 0) continue;
    gCid++;
    let qh = 0;
    let qt = 0;
    gVis[s] = gCid;
    queue[qt++] = s;

    let bx1 = gw;
    let by1 = gh;
    let bx2 = 0;
    let by2 = 0;
    let sides = 0;
    let inkCnt = 0;
    let smoothPairs = 0;
    let roughPairs = 0;
    let tMnX = gw;
    let tMnY = gh;
    let tMxX = 0;
    let tMxY = 0;
    const letIds = new Set();
    const gIds = new Set();

    while (qh < qt) {
      const c = queue[qh++];
      const cy = Math.floor(c / gw);
      const cx = c - cy * gw;
      if (cx < bx1) bx1 = cx;
      if (cx > bx2) bx2 = cx;
      if (cy < by1) by1 = cy;
      if (cy > by2) by2 = cy;
      if (isTextInk[c]) {
        inkCnt++;
        gIds.add(glyphId[c]);
        if (isLetterGlyph[c]) letIds.add(glyphId[c]);
        if (cx < tMnX) tMnX = cx;
        if (cx > tMxX) tMxX = cx;
        if (cy < tMnY) tMnY = cy;
        if (cy > tMxY) tMxY = cy;
      } else {
        if (cx + 1 < gw && !isTextInk[c + 1] && gEr[c + 1]) {
          smoothPairs++;
          if (Math.abs(avgLum[c] - avgLum[c + 1]) > 18) roughPairs++;
        }
        if (cy + 1 < gh && !isTextInk[c + gw] && gEr[c + gw]) {
          smoothPairs++;
          if (Math.abs(avgLum[c] - avgLum[c + gw]) > 18) roughPairs++;
        }
      }
      if (cx <= rad) sides |= 1;
      else if (cx >= gw - 1 - rad) sides |= 2;
      if (cy <= rad) sides |= 4;
      else if (cy >= gh - 1 - rad) sides |= 8;

      if (cx > 0 && gEr[c - 1] && gVis[c - 1] === 0) { gVis[c - 1] = gCid; queue[qt++] = c - 1; }
      if (cx + 1 < gw && gEr[c + 1] && gVis[c + 1] === 0) { gVis[c + 1] = gCid; queue[qt++] = c + 1; }
      if (cy > 0 && gEr[c - gw] && gVis[c - gw] === 0) { gVis[c - gw] = gCid; queue[qt++] = c - gw; }
      if (cy + 1 < gh && gEr[c + gw] && gVis[c + gw] === 0) { gVis[c + gw] = gCid; queue[qt++] = c + gw; }
    }

    const area = qt;
    const rw = bx2 - bx1 + 1;
    const rh = by2 - by1 + 1;
    const sc =
      (sides & 1 ? 1 : 0) +
      (sides & 2 ? 1 : 0) +
      (sides & 4 ? 1 : 0) +
      (sides & 8 ? 1 : 0);
    const fillRatio = area / Math.max(1, rw * rh);
    const inkRatio = inkCnt / Math.max(1, area);
    const rough = smoothPairs > 0 ? roughPairs / smoothPairs : 1;

    if (
      sc >= 2 ||
      area < 220 ||
      area > total * 0.14 ||
      rw < 18 ||
      rh < 14 ||
      fillRatio < 0.52 ||
      rough > 0.25 ||
      inkCnt < 22 ||
      inkRatio < 0.025 ||
      tMxX - tMnX < 6 ||
      tMxY - tMnY < 5
    ) {
      continue;
    }

    const yT = by1 + Math.max(1, Math.floor((by2 - by1) * 0.28));
    const yB = by2 - Math.max(1, Math.floor((by2 - by1) * 0.28));
    let topSum = 0;
    let topN = 0;
    let botSum = 0;
    let botN = 0;
    let bgSum = 0;
    let bgN = 0;
    for (let k = 0; k < qt; k++) {
      const c = queue[k];
      if (!isTextInk[c]) {
        const cy = Math.floor(c / gw);
        bgSum += avgLum[c];
        bgN++;
        if (cy <= yT) { topSum += avgLum[c]; topN++; }
        else if (cy >= yB) { botSum += avgLum[c]; botN++; }
      }
    }
    const bgMean = bgN > 0 ? bgSum / bgN : 200;
    const topAvgLum = topN > 0 ? topSum / topN : 0;
    const botAvgLum = botN > 0 ? botSum / botN : 0;
    if (Math.abs(topAvgLum - botAvgLum) < 22) continue;

    let trueBlack = 0;
    let contrastSum = 0;
    for (let k = 0; k < qt; k++) {
      const c = queue[k];
      if (isTextInk[c]) {
        if (minLum[c] < 75 && avgLum[c] < bgMean - 60) trueBlack++;
        contrastSum += Math.max(0, bgMean - avgLum[c]);
      }
    }
    const blackR = trueBlack / Math.max(1, inkCnt);
    const avgContrast = contrastSum / Math.max(1, inkCnt);
    const letR = letIds.size / Math.max(1, gIds.size);
    if (trueBlack < 18 || blackR < 0.42 || avgContrast < 68 || letIds.size < 3 || letR < 0.30) {
      continue;
    }

    let actRows = 0;
    let transTot = 0;
    for (let gy = tMnY; gy <= tMxY; gy++) {
      const gr = gy * gw;
      let prev = 0;
      let rt = 0;
      for (let gx = tMnX; gx <= tMxX; gx++) {
        const d = gVis[gr + gx] === gCid && isTextInk[gr + gx] ? 1 : 0;
        if (d !== prev) { rt++; prev = d; }
      }
      if (prev) rt++;
      if (rt >= 2) { actRows++; transTot += rt; }
    }
    let actCols = 0;
    let vTransTot = 0;
    for (let gx = tMnX; gx <= tMxX; gx++) {
      let prev = 0;
      let ct = 0;
      for (let gy = tMnY; gy <= tMxY; gy++) {
        const d = gVis[gy * gw + gx] === gCid && isTextInk[gy * gw + gx] ? 1 : 0;
        if (d !== prev) { ct++; prev = d; }
      }
      if (prev) ct++;
      if (ct >= 2) { actCols++; vTransTot += ct; }
    }
    const isVertGrad =
      (tMxY - tMnY + 1) >= (tMxX - tMnX + 1) * 1.6 &&
      actCols >= 3 &&
      vTransTot >= 28 &&
      vTransTot / actCols >= 5.2;
    if (!isVertGrad && (actRows < 3 || transTot < 18 || transTot / actRows < 3.4)) continue;

    const exX1 = Math.max(0, bx1 - rad);
    const exY1 = Math.max(0, by1 - rad);
    const exX2 = Math.min(gw - 1, bx2 + rad);
    const exY2 = Math.min(gh - 1, by2 + rad);
    const py1 = Math.max(exY1 + 1, Math.min(gh - 2, exY1 + 1));
    const py2 = Math.min(exY2 - 1, Math.max(py1 + 4, exY2 - 1));

    const leftPts = [];
    const rightPts = [];
    let pMinX = gw;
    let pMaxX = 0;

    for (let si = 0; si < gFracs.length; si++) {
      const gy = Math.max(exY1, Math.min(exY2, Math.round(py1 + (py2 - py1) * gFracs[si])));
      const gRow = gy * gw;
      let sl = -1;
      for (let gx = exX1; gx <= exX2; gx++) {
        if (gVis[gRow + gx] === gCid) { sl = Math.max(exX1, gx - rad + 1); break; }
      }
      let sr = -1;
      for (let gx = exX2; gx >= exX1; gx--) {
        if (gVis[gRow + gx] === gCid) { sr = Math.min(exX2, gx + rad - 1); break; }
      }
      if (sl === -1 || sr === -1 || sr - sl < 4) {
        sl = Math.max(exX1, tMnX - 1);
        sr = Math.min(exX2, tMxX + 1);
      }
      if (sl < pMinX) pMinX = sl;
      if (sr > pMaxX) pMaxX = sr;
      leftPts.push([sl, gy]);
      rightPts.push([sr, gy]);
    }
    if (pMaxX - pMinX < 10 || py2 - py1 < 8) continue;

    // Sample top-quarter and bottom-quarter background RGB (excluding text ink) for smooth linear-gradient fill
    const topR = [];
    const topG = [];
    const topB = [];
    const botR = [];
    const botG = [];
    const botB = [];
    const ySplitTop = by1 + Math.max(1, Math.floor((by2 - by1) * 0.28));
    const ySplitBot = by2 - Math.max(1, Math.floor((by2 - by1) * 0.28));
    const stepG = Math.max(1, Math.floor(Math.max(rw, rh) / 28));
    for (let gy = by1; gy <= by2; gy += stepG) {
      for (let gx = bx1; gx <= bx2; gx += stepG) {
        const gi = gy * gw + gx;
        if (gVis[gi] !== gCid || isTextInk[gi]) continue;
        const i4 = ((gy * 2) * width + (gx * 2)) * 4;
        if (gy <= ySplitTop) {
          topR.push(fullData[i4]);
          topG.push(fullData[i4 + 1]);
          topB.push(fullData[i4 + 2]);
        } else if (gy >= ySplitBot) {
          botR.push(fullData[i4]);
          botG.push(fullData[i4 + 1]);
          botB.push(fullData[i4 + 2]);
        }
      }
    }
    const tR = topR.length >= 4 ? median(topR) : 140;
    const tG = topG.length >= 4 ? median(topG) : 140;
    const tB = topB.length >= 4 ? median(topB) : 140;
    const bR = botR.length >= 4 ? median(botR) : 245;
    const bG = botG.length >= 4 ? median(botG) : 245;
    const bB = botB.length >= 4 ? median(botB) : 245;
    const topLum = 0.2126 * tR + 0.7152 * tG + 0.0722 * tB;
    const botLum = 0.2126 * bR + 0.7152 * bG + 0.0722 * bB;
    const midLum = (topLum + botLum) / 2;
    const bgColor =
      Math.abs(topLum - botLum) >= 24
        ? `linear-gradient(180deg, rgb(${tR}, ${tG}, ${tB}) 0%, rgb(${bR}, ${bG}, ${bB}) 100%)`
        : `rgb(${Math.round((tR + bR) / 2)}, ${Math.round((tG + bG) / 2)}, ${Math.round((tB + bB) / 2)})`;
    const textColor = midLum >= 125 ? "#111111" : "#f8fafc";
    const textShadow =
      midLum >= 125
        ? "0 0 3px rgba(255,255,255,0.96), 0 0 6px rgba(255,255,255,0.88)"
        : "0 1px 3px rgba(0,0,0,0.92)";

    const poly = [];
    for (let i = 0; i < leftPts.length; i++) {
      poly.push([
        Math.max(0, Math.min(1000, Math.round(((leftPts[i][0] * 2) / width) * 1000))),
        Math.max(0, Math.min(1000, Math.round(((leftPts[i][1] * 2) / height) * 1000))),
      ]);
    }
    for (let i = rightPts.length - 1; i >= 0; i--) {
      poly.push([
        Math.max(0, Math.min(1000, Math.round(((rightPts[i][0] * 2 + 2) / width) * 1000))),
        Math.max(0, Math.min(1000, Math.round(((rightPts[i][1] * 2) / height) * 1000))),
      ]);
    }
    const box_2d = [
      Math.max(0, Math.min(1000, Math.round(((py1 * 2) / height) * 1000))),
      Math.max(0, Math.min(1000, Math.round(((pMinX * 2) / width) * 1000))),
      Math.max(0, Math.min(1000, Math.round((((py2 + 1) * 2) / height) * 1000))),
      Math.max(0, Math.min(1000, Math.round((((pMaxX + 1) * 2) / width) * 1000))),
    ];
    const text_box = computeOptimalInscribedTextBox(
      leftPts,
      rightPts,
      py1,
      py2,
      pMinX,
      pMaxX,
      tMnX,
      tMnY,
      tMxX,
      tMxY,
      width,
      height
    );

    candidates.push({
      box_2d,
      text_box,
      poly,
      transTot: Math.max(transTot, vTransTot),
      isGradient: true,
      bgColor,
      textColor,
      textShadow,
    });
  }

  // Deduplicate overlaps by strongest text density
  candidates.sort((a, b) => b.transTot - a.transTot);
  const kept = [];
  for (const c of candidates) {
    if (kept.some((ex) => computeIoU(ex.box_2d, c.box_2d) > 0.7)) continue;
    kept.push(c);
    if (kept.length >= 24) break;
  }

  // Sort in manga reading order: top-to-bottom row bands, right-to-left within band
  kept.sort((a, b) => {
    const ay = (a.box_2d[0] + a.box_2d[2]) / 2;
    const by = (b.box_2d[0] + b.box_2d[2]) / 2;
    if (Math.abs(ay - by) > 85) return ay - by;
    return (b.box_2d[1] + b.box_2d[3]) / 2 - (a.box_2d[1] + a.box_2d[3]) / 2;
  });

  return kept.map((item, idx) => {
    const out = {
      id: SOM_BADGE_CODES[idx] ?? (idx + 101),
      box_2d: item.box_2d,
      text_box: item.text_box,
      poly: item.poly,
      transTot: item.transTot || 0,
    };
    if (item.isFullBoxFill) {
      out.isFullBoxFill = true;
    }
    if (item.isGradient) {
      out.isGradient = true;
      out.bgColor = item.bgColor;
      out.textColor = item.textColor;
      out.textShadow = item.textShadow;
    }
    return out;
  });
}

function drawSetOfMarkOverlay(srcCanvas, width, height, bubbles) {
  const marked = new OffscreenCanvas(width, height);
  const ctx = marked.getContext("2d");
  ctx.drawImage(srcCanvas, 0, 0, width, height);

  // Pass 1: Red dashed outlines 2px outside each bubble bbox
  ctx.save();
  ctx.strokeStyle = "#dc2626";
  ctx.lineWidth = Math.max(1.5, Math.round(Math.min(width, height) / 480));
  ctx.setLineDash([6, 4]);
  for (const b of bubbles) {
    const [ymin, xmin, ymax, xmax] = b.box_2d;
    const x1 = Math.max(1, Math.floor((xmin / 1000) * width) - 2);
    const y1 = Math.max(1, Math.floor((ymin / 1000) * height) - 2);
    const x2 = Math.min(width - 1, Math.ceil((xmax / 1000) * width) + 2);
    const y2 = Math.min(height - 1, Math.ceil((ymax / 1000) * height) + 2);
    ctx.strokeRect(x1, y1, Math.max(4, x2 - x1), Math.max(4, y2 - y1));
  }
  ctx.restore();

  // Pass 2: Solid red pill badges [1]..[N] outside top-left (or below if at top edge) so zero letters are covered
  const fontSize = Math.max(12, Math.min(18, Math.round(Math.min(width, height) / 48)));
  const pillH = Math.round(fontSize * 1.35);
  ctx.save();
  ctx.font = `bold ${fontSize}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (const b of bubbles) {
    const label = String(b.id);
    const pillW = Math.max(pillH, Math.round(ctx.measureText(label).width + fontSize * 0.8));
    const [ymin, xmin, ymax, xmax] = b.box_2d;
    const bx1 = Math.floor((xmin / 1000) * width) - 2;
    const bx2 = Math.ceil((xmax / 1000) * width) + 2;
    const by1 = Math.floor((ymin / 1000) * height) - 2;
    const by2 = Math.ceil((ymax / 1000) * height) + 2;

    const centeredX = Math.round((bx1 + bx2) / 2 - pillW / 2);
    const clampedInBox = Math.max(bx1, Math.min(Math.max(bx1, bx2 - pillW), centeredX));
    const px = Math.max(2, Math.min(width - pillW - 2, clampedInBox));
    let py = by1 - Math.round(pillH * 0.65);
    if (py < 2) {
      py = by2 + 2 <= height - pillH - 2 ? by2 + 2 : Math.max(2, by1 + 2);
    }

    const r = Math.min(6, pillH / 2);
    ctx.fillStyle = "#dc2626";
    ctx.beginPath();
    ctx.moveTo(px + r, py);
    ctx.lineTo(px + pillW - r, py);
    ctx.quadraticCurveTo(px + pillW, py, px + pillW, py + r);
    ctx.lineTo(px + pillW, py + pillH - r);
    ctx.quadraticCurveTo(px + pillW, py + pillH, px + pillW - r, py + pillH);
    ctx.lineTo(px + r, py + pillH);
    ctx.quadraticCurveTo(px, py + pillH, px, py + pillH - r);
    ctx.lineTo(px, py + r);
    ctx.quadraticCurveTo(px, py, px + r, py);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.fillText(label, px + pillW / 2, py + pillH / 2 + 0.5);
  }
  ctx.restore();
  return marked;
}

function sampleBubbleColors(ctx, width, height, box2d, isDark) {
  const fallbackBg = isDark ? "#0a0a0c" : "#ffffff";
  const fallbackText = isDark ? "#f8fafc" : "#111111";

  try {
    const y1 = Math.max(0, Math.min(height - 1, Math.floor((box2d[0] / 1000) * height)));
    const x1 = Math.max(0, Math.min(width - 1, Math.floor((box2d[1] / 1000) * width)));
    const y2 = Math.max(y1 + 1, Math.min(height, Math.ceil((box2d[2] / 1000) * height)));
    const x2 = Math.max(x1 + 1, Math.min(width, Math.ceil((box2d[3] / 1000) * width)));

    const pad = 2;
    const sx = Math.max(0, x1 - pad);
    const sy = Math.max(0, y1 - pad);
    const sw = Math.min(width - sx, x2 - x1 + pad * 2);
    const sh = Math.min(height - sy, y2 - y1 + pad * 2);
    if (sw < 4 || sh < 4) return { bgColor: fallbackBg, textColor: fallbackText };

    const imgData = ctx.getImageData(sx, sy, sw, sh).data;
    const rs = [];
    const gs = [];
    const bs = [];
    const stepX = Math.max(1, Math.floor(sw / 16));
    const stepY = Math.max(1, Math.floor(sh / 16));

    const pushPixel = (px, py) => {
      const idx = (py * sw + px) * 4;
      if (imgData[idx + 3] < 200) return;
      rs.push(imgData[idx]);
      gs.push(imgData[idx + 1]);
      bs.push(imgData[idx + 2]);
    };

    for (let x = 0; x < sw; x += stepX) {
      pushPixel(x, 0);
      pushPixel(x, 1);
      pushPixel(x, sh - 1);
      pushPixel(x, Math.max(0, sh - 2));
    }
    for (let y = 0; y < sh; y += stepY) {
      pushPixel(0, y);
      pushPixel(1, y);
      pushPixel(sw - 1, y);
      pushPixel(Math.max(0, sw - 2), y);
    }

    if (rs.length < 6) return { bgColor: fallbackBg, textColor: fallbackText };

    const r = median(rs);
    const g = median(gs);
    const b = median(bs);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    if (isDark) {
      // Never paint a pure-white bubble solid black just because AI saw a dark spiky outer halo and set d=true!
      if (lum > 175) {
        return {
          bgColor: sat < 22 ? "#ffffff" : `rgb(${r}, ${g}, ${b})`,
          textColor: "#111111",
        };
      }
      return {
        bgColor: lum < 75 ? `rgb(${r}, ${g}, ${b})` : "#0a0a0c",
        textColor: "#f8fafc",
      };
    }
    // Snap neutral light grey on B&W manga bubbles to crisp pure white
    if (sat < 22 && lum > 180) {
      return { bgColor: "#ffffff", textColor: "#111111" };
    }
    return {
      bgColor: lum > 185 ? `rgb(${r}, ${g}, ${b})` : "#ffffff",
      textColor: "#111111",
    };
  } catch (_) {
    return { bgColor: fallbackBg, textColor: fallbackText };
  }
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const i = nextIdx++;
      if (i >= items.length) break;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

async function handleTranslateImage(msg) {
  const startedAt = performance.now();
  const settings = await getSettings();
  if (!settings.globalEnabled && !msg.forceManual) {
    return { ok: false, error: "Đang tắt dịch." };
  }
  const geminiKeyTrimmed = (settings.apiKey || "").trim();
  const openaiKeyTrimmed = (settings.openaiApiKey || "").trim();
  const hasGeminiKey = Boolean(geminiKeyTrimmed);
  const hasOpenAiKey = Boolean(openaiKeyTrimmed);
  if (!hasGeminiKey && !hasOpenAiKey) {
    throw new Error(
      "Chưa nhập API Key (Gemini hoặc XAI247/DeepSeek). Bấm icon VI trên thanh công cụ để cài đặt."
    );
  }
  const wantOpenAi = settings.provider === "openai";
  const allowFallback = settings.allowCrossFallback !== false;
  if (wantOpenAi && !hasOpenAiKey && (!allowFallback || !hasGeminiKey)) {
    throw new Error(
      "Chưa nhập API Key cho XAI247 / DeepSeek. Dán key hoặc chuyển sang Google Gemini."
    );
  }
  if (!wantOpenAi && !hasGeminiKey && (!allowFallback || !hasOpenAiKey)) {
    throw new Error(
      "Chưa nhập Gemini API Key. Dán key hoặc chuyển sang XAI247 / DeepSeek."
    );
  }
  const effectiveOpenAi = wantOpenAi ? hasOpenAiKey : !hasGeminiKey;

  const imageUrl = msg.imageUrl || "";
  const dataUrl = msg.dataUrl || "";
  const overrideModel = msg.overrideModel ? String(msg.overrideModel).trim() : "";
  const canCrossFallback = allowFallback && hasGeminiKey && hasOpenAiKey && !overrideModel;
  const forceRefresh = Boolean(msg.forceRefresh) || Boolean(overrideModel);
  const dataUrlFingerprint = dataUrl
    ? `${dataUrl.length}:${dataUrl.slice(0, 400)}:${dataUrl.slice(Math.floor(dataUrl.length * 0.4), Math.floor(dataUrl.length * 0.4) + 400)}:${dataUrl.slice(-400)}`
    : "";
  const cacheSourceKey =
    imageUrl && !imageUrl.startsWith("data:") ? imageUrl : dataUrlFingerprint;
  const canCache = Boolean(cacheSourceKey && !imageUrl.startsWith("blob:"));
  const cacheKey = canCache
    ? makeCacheKey(
        cacheSourceKey,
        settings.sourceLang,
        settings.includeSfx,
        effectiveOpenAi ? "openai" : "gemini"
      )
    : null;

  if (!forceRefresh && cacheKey) {
    const cached = await getCache(cacheKey);
    if (cached && Array.isArray(cached.items)) {
      return {
        ok: true,
        items: cached.items,
        cached: true,
        elapsedMs: Math.round(performance.now() - startedAt),
        sliceCount: 0,
      };
    }
  }

  const blob = await fetchImageBlob(imageUrl, dataUrl, msg.pageUrl || "");
  const bitmap = await createImageBitmap(blob);

  try {
    const origW = bitmap.width;
    const origH = bitmap.height;
    if (origW < 60 || origH < 60) {
      return {
        ok: true,
        items: [],
        cached: false,
        elapsedMs: Math.round(performance.now() - startedAt),
        sliceCount: 0,
      };
    }

    // Gutter-aware smart slicing prevents chopping speech bubbles open across long Webtoon boundaries
    const slices = buildSmartSlices(bitmap, origW, origH);

    const prevContext = Array.isArray(msg.prevContext) ? msg.prevContext : [];
    const chapterTitle = typeof msg.chapterTitle === "string" ? msg.chapterTitle.trim().slice(0, 140) : "";
    const mangaTitle = typeof msg.mangaTitle === "string" ? msg.mangaTitle.trim().slice(0, 140) : chapterTitle;
    const mangaKey = normalizeLoreKey(msg.mangaKey || mangaTitle);
    const loreSummary = mangaKey
      ? await ensureAutoLore({ mangaKey, mangaTitle, altTitle: chapterTitle, settings })
      : "";
    const maxDim = settings.maxImageSize;
    const geminiModelName = settings.model || "gemini-flash-lite-latest";
    const openaiModelName = settings.openaiModel || "deepseek-v4.1-flash";
    const apiKeyTrimmed = effectiveOpenAi ? openaiKeyTrimmed : geminiKeyTrimmed;
    const modelName = overrideModel || (effectiveOpenAi ? openaiModelName : geminiModelName);
    const isGemmaModel = !effectiveOpenAi && /gemma/i.test(modelName);
    const effectiveMaxDim = origW > origH * 1.15 ? Math.max(maxDim, 1280) : maxDim;
    const sliceConcurrency = effectiveOpenAi ? 2 : settings.freeTierSafe ? 2 : 3;
    let totalDetectedBubbles = 0;
    const blockedReasons = [];

    const sliceResults = await mapWithConcurrency(slices, sliceConcurrency, async (slice) => {
      // Scale primarily by WIDTH so tall webtoon slices & wide double spreads stay crisp
      const scale = Math.min(1, effectiveMaxDim / origW, (effectiveMaxDim * 2.3) / slice.sh);
      const tw = Math.max(1, Math.round(origW * scale));
      const th = Math.max(1, Math.round(slice.sh * scale));

      const canvas = new OffscreenCanvas(tw, th);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, tw, th);
      ctx.drawImage(bitmap, 0, slice.sy, origW, slice.sh, 0, 0, tw, th);

      let fullData = null;
      try {
        fullData = ctx.getImageData(0, 0, tw, th).data;
      } catch (_) {
        fullData = null;
      }

      const detectedBubbles = fullData ? detectSpeechBubbles(fullData, tw, th) : [];
      totalDetectedBubbles += detectedBubbles.length;
      const bubbleById = new Map(detectedBubbles.map((b) => [b.id, b]));
      const uploadCanvas =
        detectedBubbles.length > 0 ? drawSetOfMarkOverlay(canvas, tw, th, detectedBubbles) : canvas;

      const jpegBlob = await uploadCanvas.convertToBlob({ type: "image/jpeg", quality: 0.82 });
      const arrayBuf = await jpegBlob.arrayBuffer();
      const base64Image = bytesToBase64(new Uint8Array(arrayBuf));
      const markedCodes = detectedBubbles.map((b) => b.id);

      const callProviderSlice = (useOpenAi) =>
        useOpenAi
          ? callOpenAiMargin({
              baseUrl: settings.openaiBaseUrl,
              apiKey: openaiKeyTrimmed,
              model: overrideModel && effectiveOpenAi ? overrideModel : openaiModelName,
              sourceLang: settings.sourceLang,
              includeSfx: settings.includeSfx,
              prevContext,
              chapterTitle,
              loreSummary,
              base64Image,
              mimeType: "image/jpeg",
              markedCodes,
            })
          : callGeminiMargin({
              apiKey: geminiKeyTrimmed,
              model: overrideModel && !effectiveOpenAi ? overrideModel : geminiModelName,
              sourceLang: settings.sourceLang,
              includeSfx: settings.includeSfx,
              prevContext,
              chapterTitle,
              loreSummary,
              base64Image,
              mimeType: "image/jpeg",
              freeTierSafe: settings.freeTierSafe,
              markedCodes,
            });

      let aiOut;
      try {
        aiOut = await callProviderSlice(effectiveOpenAi);
      } catch (primaryErr) {
        const msgText = String(primaryErr?.message || primaryErr || "");
        const isRecoverable =
          /429|402|502|503|504|quá thời gian|hết hạn mức|quá tốc độ|hết số dư|failed to fetch|network/i.test(
            msgText
          );
        if (canCrossFallback && isRecoverable) {
          try {
            aiOut = await callProviderSlice(!effectiveOpenAi);
          } catch (_) {
            throw primaryErr;
          }
        } else {
          throw primaryErr;
        }
      }

      if (
        canCrossFallback &&
        aiOut &&
        aiOut.items.length === 0 &&
        aiOut.blockedReason
      ) {
        try {
          const rescued = await callProviderSlice(!effectiveOpenAi);
          if (rescued && rescued.items.length > 0) {
            aiOut = { items: rescued.items, blockedReason: "" };
          }
        } catch (_) {}
      }

      const { items: rawSliceItems, blockedReason } = aiOut || { items: [], blockedReason: "" };
      const sliceItems = settings.includeSfx
        ? rawSliceItems
        : rawSliceItems.filter((it) => it.type !== "sfx");
      if (blockedReason) blockedReasons.push(blockedReason);
      if (!sliceItems.length) return [];

      const mapY = (yNorm) =>
        Math.max(0, Math.min(1000, Math.round(((slice.sy + (yNorm / 1000) * slice.sh) / origH) * 1000)));
      const mapX = (xNorm) => Math.max(0, Math.min(1000, Math.round(xNorm)));

      // Global 4-tier optimal 1-to-1 matching prevents greedy ID hijacking (e.g. "20!"/"22!" stealing "IT'S"/"HER!!")
      // while rescuing unique unclaimed exact-ID matches when Flash Lite hallucinates X-axis coordinates.
      const isTightSpatialMatch = (aiBox, bBox) => {
        if (computeIoU(aiBox, bBox) > 0.04 || overlapMinRatio(aiBox, bBox) > 0.14) {
          return true;
        }
        const aiCx = (aiBox[1] + aiBox[3]) / 2;
        const aiCy = (aiBox[0] + aiBox[2]) / 2;
        const bCx = (bBox[1] + bBox[3]) / 2;
        const bCy = (bBox[0] + bBox[2]) / 2;
        const bW = Math.max(1, bBox[3] - bBox[1]);
        const bH = Math.max(1, bBox[2] - bBox[0]);
        return (
          Math.abs(aiCx - bCx) <= Math.max(95, bW * 0.72) &&
          Math.abs(aiCy - bCy) <= Math.max(110, bH * 0.85)
        );
      };

      const hasStrongOtherUnclaimed = (aiBox, excludeId) => {
        for (const ub of detectedBubbles) {
          if (usedIds.has(ub.id) || ub.id === excludeId) continue;
          if (computeIoU(aiBox, ub.box_2d) >= 0.15 || overlapMinRatio(aiBox, ub.box_2d) >= 0.35) {
            return true;
          }
        }
        return false;
      };

      const boxInkCache = new Map();
      const getBoxInk = (idx) => {
        if (boxInkCache.has(idx)) return boxInkCache.get(idx);
        const it = sliceItems[idx];
        const res =
          it && it.hasRealBox && fullData
            ? analyzeBoxTextInk(fullData, tw, th, it.box_2d)
            : { hasText: false, comps: 0, glyphPx: 0, darkCorePx: 0 };
        boxInkCache.set(idx, res);
        return res;
      };

      const matchedByIndex = new Array(sliceItems.length).fill(null);
      const usedIds = new Set();
      const isDoubleSpread = origW > origH * 1.15;

      if (detectedBubbles.length > 0 && sliceItems.length > 0) {
        const idCounts = new Map();
        for (const it of sliceItems) {
          if (it.type !== "sfx" && it.id > 0) {
            idCounts.set(it.id, (idCounts.get(it.id) || 0) + 1);
          }
        }
        const tier1 = [];
        const tier2 = [];
        const tier3 = [];

        for (let idx = 0; idx < sliceItems.length; idx++) {
          const it = sliceItems[idx];
          if (it.type === "sfx") continue;
          const hasId = it.id > 0 && bubbleById.has(it.id);

          if (!it.hasRealBox) {
            if (hasId) {
              tier3.push({ idx, b: bubbleById.get(it.id), score: 0.5 });
            }
            continue;
          }

          for (const b of detectedBubbles) {
            const iou = computeIoU(it.box_2d, b.box_2d);
            const minOv = overlapMinRatio(it.box_2d, b.box_2d);
            const idMatch = hasId && b.id === it.id;

            // Tier 1: Exact ID with real overlap, OR strong pure geometric overlap (beats misread badge IDs)
            if ((idMatch && (iou >= 0.05 || minOv >= 0.15)) || iou >= 0.25 || minOv >= 0.50) {
              const idBonus = idMatch ? (idCounts.get(it.id) === 1 ? 0.85 : 0.35) : 0;
              const score = iou * 2.0 + minOv + idBonus;
              tier1.push({ idx, b, score });
            } else if (
              iou >= (isGemmaModel ? 0.20 : 0.14) ||
              minOv >= (isGemmaModel ? 0.42 : 0.30)
            ) {
              // Tier 2: Moderate pure geometric overlap (handles id=0 or conservative o=true)
              const score = iou * 2.0 + minOv + (idMatch ? 0.25 : 0);
              tier2.push({ idx, b, score });
            } else if (idMatch && isTightSpatialMatch(it.box_2d, b.box_2d)) {
              // Tier 3: Drifted AI box whose SoM ID points within same-panel proximity
              const aiCx = (it.box_2d[1] + it.box_2d[3]) / 2;
              const aiCy = (it.box_2d[0] + it.box_2d[2]) / 2;
              const bCx = (b.box_2d[1] + b.box_2d[3]) / 2;
              const bCy = (b.box_2d[0] + b.box_2d[2]) / 2;
              const dist = Math.hypot(aiCx - bCx, aiCy - bCy);
              const bi = getBoxInk(idx);
              if (
                idCounts.get(it.id) === 1 &&
                !hasStrongOtherUnclaimed(it.box_2d, b.id) &&
                (!bi.hasText || isTextComplexityMismatch(it.src, bi.comps, bi.glyphPx))
              ) {
                tier1.push({ idx, b, score: 2.6 + 1 / (1 + dist / 100) });
              } else {
                tier3.push({ idx, b, score: 1 / (1 + dist / 100) });
              }
            }
          }
        }

        const assignTier = (pairs, blockIfOtherUnclaimed = false) => {
          pairs.sort((a, b) => b.score - a.score);
          for (const p of pairs) {
            if (matchedByIndex[p.idx] || usedIds.has(p.b.id)) continue;
            if (blockIfOtherUnclaimed && sliceItems[p.idx].hasRealBox) {
              const it = sliceItems[p.idx];
              if (hasStrongOtherUnclaimed(it.box_2d, p.b.id)) continue;
              if (
                computeIoU(it.box_2d, p.b.box_2d) < 0.04 &&
                overlapMinRatio(it.box_2d, p.b.box_2d) < 0.12
              ) {
                const bi = getBoxInk(p.idx);
                if (bi.hasText && !isTextComplexityMismatch(it.src, bi.comps, bi.glyphPx)) {
                  continue;
                }
              }
            }
            matchedByIndex[p.idx] = p.b;
            usedIds.add(p.b.id);
          }
        };
        assignTier(tier1);
        assignTier(tier2);
        assignTier(tier3, true);

        // Tier 4: Unique unclaimed exact-ID rescue (fixes Flash Lite X-axis box hallucinations without stealing claimed bubbles)
        for (let idx = 0; idx < sliceItems.length; idx++) {
          if (matchedByIndex[idx]) continue;
          const it = sliceItems[idx];
          if (it.type === "sfx" || it.id <= 0 || !bubbleById.has(it.id)) continue;
          if (usedIds.has(it.id) || idCounts.get(it.id) !== 1) continue;
          const candB = bubbleById.get(it.id);
          if (it.hasRealBox) {
            if (hasStrongOtherUnclaimed(it.box_2d, candB.id)) continue;
            const aiCx = (it.box_2d[1] + it.box_2d[3]) / 2;
            const bCx = (candB.box_2d[1] + candB.box_2d[3]) / 2;
            if (isDoubleSpread && (aiCx < 500) !== (bCx < 500)) continue;
            const bi4 = getBoxInk(idx);
            const isBlankOrMismatch =
              !bi4.hasText || isTextComplexityMismatch(it.src, bi4.comps, bi4.glyphPx);
            if (
              computeIoU(it.box_2d, candB.box_2d) < 0.04 &&
              overlapMinRatio(it.box_2d, candB.box_2d) < 0.12
            ) {
              if (!isBlankOrMismatch) {
                continue;
              }
            }
            const aiCy = (it.box_2d[0] + it.box_2d[2]) / 2;
            const aiH = Math.max(1, it.box_2d[2] - it.box_2d[0]);
            const bCy = (candB.box_2d[0] + candB.box_2d[2]) / 2;
            const bH = Math.max(1, candB.box_2d[2] - candB.box_2d[0]);
            const maxDy = isBlankOrMismatch
              ? Math.max(480, Math.max(aiH, bH) * 2.5)
              : Math.max(175, Math.max(aiH, bH) * 1.15);
            if (Math.abs(aiCy - bCy) > maxDy) continue;
          }
          let overlappedByClaimed = false;
          for (let oi = 0; oi < sliceItems.length; oi++) {
            if (!matchedByIndex[oi]) continue;
            if (sliceItems[oi].hasRealBox && computeIoU(sliceItems[oi].box_2d, candB.box_2d) >= 0.15) {
              overlappedByClaimed = true;
              break;
            }
          }
          if (!overlappedByClaimed) {
            matchedByIndex[idx] = candB;
            usedIds.add(candB.id);
          }
        }

        // Domino-shift swap repair: if a short wrong-ID/id=0 item drifted onto a dense bubble while an
        // unmatched long item sits on blank gutter/art right beside that bubble and a smaller same-row
        // bubble remains unclaimed, shift both back into their proper bubbles.
        for (let idxC = 0; idxC < sliceItems.length; idxC++) {
          if (matchedByIndex[idxC]) continue;
          const itC = sliceItems[idxC];
          if (itC.type === "sfx" || !itC.hasRealBox) continue;
          const inkC = getBoxInk(idxC);
          if (inkC.hasText && !isTextComplexityMismatch(itC.src, inkC.comps, inkC.glyphPx)) continue;
          const cCx = (itC.box_2d[1] + itC.box_2d[3]) / 2;
          const cCy = (itC.box_2d[0] + itC.box_2d[2]) / 2;
          const cEff = countEffectiveChars(itC.src);

          let swapIdxA = -1;
          let swapB = null;
          let swapD = null;
          let bestSwapDist = Infinity;

          for (let idxA = 0; idxA < sliceItems.length; idxA++) {
            const b = matchedByIndex[idxA];
            if (!b) continue;
            const itA = sliceItems[idxA];
            if (itA.id === b.id) continue; // never displace an exact-ID match
            const bCx = (b.box_2d[1] + b.box_2d[3]) / 2;
            const bCy = (b.box_2d[0] + b.box_2d[2]) / 2;
            const bH = Math.max(1, b.box_2d[2] - b.box_2d[0]);
            if (isDoubleSpread && (cCx < 500) !== (bCx < 500)) continue;
            if (Math.abs(cCy - bCy) > Math.max(135, bH * 0.9)) continue;
            const distCB = Math.hypot(cCx - bCx, cCy - bCy);
            if (distCB > 185) continue;

            const aEff = countEffectiveChars(itA.src);
            const exactForC = itC.id === b.id && idCounts.get(b.id) === 1;
            const strongLenMismatch = cEff >= Math.max(18, aEff * 2.0) && (b.transTot || 0) >= 300 && aEff <= 12;
            if (!exactForC && !strongLenMismatch) continue;

            let candD = null;
            let bestD = Infinity;
            let secondD = Infinity;
            for (const ub of detectedBubbles) {
              if (usedIds.has(ub.id)) continue;
              const uCx = (ub.box_2d[1] + ub.box_2d[3]) / 2;
              const uCy = (ub.box_2d[0] + ub.box_2d[2]) / 2;
              if (isDoubleSpread && (bCx < 500) !== (uCx < 500)) continue;
              if (Math.abs(uCy - bCy) > 185) continue;
              if (ub.id === itA.id) {
                candD = ub;
                bestD = 0;
                secondD = Infinity;
                break;
              }
              if ((ub.transTot || 0) >= (b.transTot || 0) * 0.78) continue;
              const dDist = Math.hypot(uCx - bCx, uCy - bCy);
              if (dDist < bestD) {
                secondD = bestD;
                bestD = dDist;
                candD = ub;
              } else if (dDist < secondD) {
                secondD = dDist;
              }
            }
            if (candD && (bestD === 0 || secondD === Infinity || secondD > bestD * 1.35)) {
              if (distCB < bestSwapDist) {
                bestSwapDist = distCB;
                swapIdxA = idxA;
                swapB = b;
                swapD = candD;
              }
            }
          }

          if (swapIdxA !== -1 && swapB && swapD) {
            matchedByIndex[idxC] = swapB;
            matchedByIndex[swapIdxA] = swapD;
            usedIds.add(swapD.id);
          }
        }

        // Self-calibrating page-density shift repair: fixes vertical/adjacent bubble stealing
        // (e.g. a 32-char sentence stealing a 12-char bubble above it while its true 2.9x denser bubble stays unclaimed,
        // or a 20-char sentence stealing a tiny SFX bubble like "TNGL") and fills the freed bubble with any matching stranded empty-box item.
        {
          const calRatios = [];
          for (let i = 0; i < sliceItems.length; i++) {
            const b = matchedByIndex[i];
            if (!b) continue;
            const eff = countEffectiveChars(sliceItems[i].src);
            if (eff >= 6 && (b.transTot || 0) >= 40) {
              calRatios.push(b.transTot / eff);
            }
          }
          if (calRatios.length >= 3) {
            calRatios.sort((a, b) => a - b);
            const pageDensity = Math.max(8, Math.min(45, calRatios[calRatios.length >> 1]));
            for (let idxA = 0; idxA < sliceItems.length; idxA++) {
              const b = matchedByIndex[idxA];
              if (!b) continue;
              const itA = sliceItems[idxA];
              const aEff = countEffectiveChars(itA.src);
              if (aEff < 14) continue;
              const ratioA = (b.transTot || 0) / aEff;
              if (ratioA >= pageDensity * 0.52) continue;

              const bCx = (b.box_2d[1] + b.box_2d[3]) / 2;
              const bCy = (b.box_2d[0] + b.box_2d[2]) / 2;
              let bestD = null;
              let bestErr = Infinity;
              let secondErr = Infinity;
              for (const ub of detectedBubbles) {
                if (usedIds.has(ub.id)) continue;
                if ((ub.transTot || 0) < (b.transTot || 0) * 1.80) continue;
                const uCx = (ub.box_2d[1] + ub.box_2d[3]) / 2;
                const uCy = (ub.box_2d[0] + ub.box_2d[2]) / 2;
                if (isDoubleSpread && (bCx < 500) !== (uCx < 500)) continue;
                const dx = Math.abs(uCx - bCx);
                const dy = Math.abs(uCy - bCy);
                const dist = Math.hypot(dx, dy);
                if (dist > 340 || (dx > 180 && dy > 180)) continue;
                const ratioD = ub.transTot / aEff;
                if (ratioD < pageDensity * 0.68 || ratioD > pageDensity * 1.65) continue;
                const err = Math.abs(Math.log(ratioD / pageDensity)) + dist / 1200;
                if (err < bestErr) {
                  secondErr = bestErr;
                  bestErr = err;
                  bestD = ub;
                } else if (err < secondErr) {
                  secondErr = err;
                }
              }
              if (bestD && (secondErr === Infinity || secondErr > bestErr * 1.25)) {
                matchedByIndex[idxA] = bestD;
                usedIds.delete(b.id);
                usedIds.add(bestD.id);

                // Fill the newly freed bubble b with a unique matching stranded empty-box item (e.g. "WE SENIORS ARE—")
                let bestC = -1;
                let bestCErr = Infinity;
                let secondCErr = Infinity;
                for (let idxC = 0; idxC < sliceItems.length; idxC++) {
                  if (matchedByIndex[idxC]) continue;
                  const itC = sliceItems[idxC];
                  if (itC.type === "sfx" || !itC.hasRealBox) continue;
                  const inkC = getBoxInk(idxC);
                  if (inkC.hasText && !isTextComplexityMismatch(itC.src, inkC.comps, inkC.glyphPx)) continue;
                  if (hasStrongOtherUnclaimed(itC.box_2d, b.id)) continue;
                  const cCx = (itC.box_2d[1] + itC.box_2d[3]) / 2;
                  if (isDoubleSpread && (cCx < 500) !== (bCx < 500)) continue;
                  const cEff = countEffectiveChars(itC.src);
                  if (cEff < 4) continue;
                  const rC = (b.transTot || 0) / cEff;
                  if (rC < pageDensity * 0.52 || rC > pageDensity * 1.90) continue;
                  const idPref = itC.id === b.id ? 0.5 : 1.0;
                  const outPenalty = itC.outside ? 1.35 : 1.0;
                  const cErr = (Math.abs(Math.log(rC / pageDensity)) + 0.05) * idPref * outPenalty;
                  if (cErr < bestCErr) {
                    secondCErr = bestCErr;
                    bestCErr = cErr;
                    bestC = idxC;
                  } else if (cErr < secondCErr) {
                    secondCErr = cErr;
                  }
                }
                if (bestC !== -1 && (secondCErr === Infinity || secondCErr > bestCErr * 1.25)) {
                  matchedByIndex[bestC] = b;
                  usedIds.add(b.id);
                }
              }
            }
          }
        }

        // Shared-bubble auto-split: if 2 distinct dialogue items sit inside 1 merged figure-8 / double bubble
        // polygon (e.g. "HIS BRAIN..." + "MINEDERA'S..."), cleanly split the polygon into 2 spacious halves!
        const splitCount = new Map();
        for (let idxB = 0; idxB < sliceItems.length; idxB++) {
          if (matchedByIndex[idxB]) continue;
          const itB = sliceItems[idxB];
          if (itB.type === "sfx" || itB.outside || !itB.hasRealBox) continue;
          for (let idxA = 0; idxA < sliceItems.length; idxA++) {
            if (idxA === idxB || !matchedByIndex[idxA]) continue;
            const itA = sliceItems[idxA];
            const b = matchedByIndex[idxA];
            if (!itA.hasRealBox || !Array.isArray(b.poly) || b.poly.length < 4) continue;
            if ((splitCount.get(b.id) || 0) >= 2) continue;
            if (overlapMinRatio(itB.box_2d, b.box_2d) < 0.50) continue;
            if (computeIoU(itA.box_2d, itB.box_2d) >= 0.25) continue;
            const pair = splitMergedBubbleForTwoItems(b, itA.box_2d, itB.box_2d);
            if (!pair) continue;
            matchedByIndex[idxA] = pair[0];
            matchedByIndex[idxB] = pair[1];
            splitCount.set(b.id, (splitCount.get(b.id) || 0) + 1);
            break;
          }
        }
      }

      const refPageW = isDoubleSpread ? tw / 2 : tw;
      const claimedBoxes = [];
      for (let k = 0; k < matchedByIndex.length; k++) {
        if (matchedByIndex[k]) claimedBoxes.push(matchedByIndex[k].box_2d);
      }

      return sliceItems.map((item, itemIdx) => {
        const matchedBubble = matchedByIndex[itemIdx];

        let activeBox = item.box_2d;
        let textBox = null;
        let poly = null;
        let isOutside = item.outside;
        let rescuedColors = null;
        let gradientColors = null;

        const applyRescue = (uni) => {
          activeBox = uni.box_2d;
          textBox = uni.text_box;
          poly = uni.poly;
          isOutside = false;
          rescuedColors = { bgColor: uni.bgColor, textColor: uni.textColor };
        };

        const boxInk = getBoxInk(itemIdx);
        const complexityMismatch = isTextComplexityMismatch(item.src, boxInk.comps, boxInk.glyphPx);
        const collidesClaimed =
          !matchedBubble &&
          item.type !== "sfx" &&
          item.hasRealBox &&
          claimedBoxes.some((cb) => {
            const ovMin = overlapMinRatio(item.box_2d, cb);
            if (ovMin >= 0.45) return true;
            const cx = (item.box_2d[1] + item.box_2d[3]) / 2;
            const cy = (item.box_2d[0] + item.box_2d[2]) / 2;
            return cx >= cb[1] && cx <= cb[3] && cy >= cb[0] && cy <= cb[2] && ovMin >= 0.25;
          });

        if (matchedBubble) {
          usedIds.add(matchedBubble.id);
          activeBox = matchedBubble.box_2d;
          textBox = matchedBubble.text_box;
          poly = matchedBubble.poly;
          isOutside = item.type === "sfx";
          if (matchedBubble.isGradient) {
            gradientColors = {
              bgColor: matchedBubble.bgColor,
              textColor: matchedBubble.textColor,
              textShadow: matchedBubble.textShadow || "",
            };
          }
        } else if (collidesClaimed) {
          // Never paint an unmatched drifted item on top of an already-claimed speech bubble
          isOutside = true;
        } else {
          // Unmatched text on a clean solid background (caption box, 1-line bubble, dark box...) -> paint in place
          const uni =
            item.type !== "sfx" && item.hasRealBox && fullData
              ? tryUniformBackgroundMask(fullData, tw, th, item.box_2d, Boolean(item.outside), item.src)
              : null;
          if (uni) {
            applyRescue(uni);
          } else if (
            !isGemmaModel &&
            !item.outside &&
            !item.dark &&
            item.type !== "sfx" &&
            fullData &&
            boxInk.hasText &&
            !complexityMismatch
          ) {
            // Never run loose luminance fallback on dark items or blank/mismatched boxes (prevents painting blobs over walls/symbols)
            const verified = validateBubbleBox(fullData, tw, th, item.box_2d, false);
            activeBox = verified.box_2d;
            isOutside = verified.outside;
            if (!isOutside) {
              const fitted = expandBoxToBubble(fullData, tw, th, activeBox, false);
              activeBox = fitted.box_2d;
              isOutside = fitted.outside;
            }
          } else {
            isOutside = true;
          }
        }

        // Strict micro-snap ONLY when AI asserted o:false and box slightly missed a unique adjacent unclaimed bubble
        if (isOutside && !item.outside && item.type !== "sfx" && item.hasRealBox && detectedBubbles.length > 0) {
          const aiCx = (item.box_2d[1] + item.box_2d[3]) / 2;
          const aiCy = (item.box_2d[0] + item.box_2d[2]) / 2;
          let bestB = null;
          let bestDist = Infinity;
          let secondDist = Infinity;
          for (const b of detectedBubbles) {
            if (usedIds.has(b.id)) continue;
            const bCx = (b.box_2d[1] + b.box_2d[3]) / 2;
            const bCy = (b.box_2d[0] + b.box_2d[2]) / 2;
            const dy = bCy - aiCy;
            const effDy = dy >= 0 ? dy * 0.85 : Math.abs(dy) * 1.15;
            const dist = Math.hypot(bCx - aiCx, effDy);
            if (dist < bestDist) {
              secondDist = bestDist;
              bestDist = dist;
              bestB = b;
            } else if (dist < secondDist) {
              secondDist = dist;
            }
          }
          if (bestB && (secondDist === Infinity || secondDist > bestDist * 1.4)) {
            const bestIoU = computeIoU(item.box_2d, bestB.box_2d);
            const bestMinOv = overlapMinRatio(item.box_2d, bestB.box_2d);
            const bestCx = (bestB.box_2d[1] + bestB.box_2d[3]) / 2;
            const bestCy = (bestB.box_2d[0] + bestB.box_2d[2]) / 2;
            const bestBW = Math.max(1, bestB.box_2d[3] - bestB.box_2d[1]);
            const blockedByOwnText =
              !collidesClaimed &&
              bestIoU < 0.04 &&
              bestMinOv < 0.12 &&
              boxInk.hasText &&
              !complexityMismatch;
            const safeSnap =
              !blockedByOwnText &&
              (bestIoU >= 0.08 ||
                bestMinOv >= 0.18 ||
                (bestDist <= 75 && Math.abs(bestCy - aiCy) <= 75 && Math.abs(bestCx - aiCx) <= Math.max(75, bestBW * 0.65)));
            if (safeSnap) {
              usedIds.add(bestB.id);
              activeBox = bestB.box_2d;
              textBox = bestB.text_box;
              poly = bestB.poly;
              isOutside = false;
              rescuedColors = null;
              gradientColors = bestB.isGradient
                ? {
                    bgColor: bestB.bgColor,
                    textColor: bestB.textColor,
                    textShadow: bestB.textShadow || "",
                  }
                : null;
            }
          }
        }

        // Rescue multi-word items drifted onto tiny symbols/blank art into a unique nearby unclaimed big bubble
        if (
          isOutside &&
          !item.outside &&
          item.type !== "sfx" &&
          item.hasRealBox &&
          detectedBubbles.length > 0 &&
          (complexityMismatch || !boxInk.hasText) &&
          countSrcAlphaNum(item.src) >= 10
        ) {
          const aiCx = (item.box_2d[1] + item.box_2d[3]) / 2;
          const aiCy = (item.box_2d[0] + item.box_2d[2]) / 2;
          let bestBigB = null;
          let bestBigDist = Infinity;
          let secondBigDist = Infinity;
          const minBigTT = Math.max(60, Math.min(180, countEffectiveChars(item.src) * 7));
          for (const b of detectedBubbles) {
            if (usedIds.has(b.id) || (b.transTot || 0) < minBigTT) continue;
            const bCx = (b.box_2d[1] + b.box_2d[3]) / 2;
            const bCy = (b.box_2d[0] + b.box_2d[2]) / 2;
            if (isDoubleSpread && (aiCx < 500) !== (bCx < 500)) continue;
            const dist = Math.hypot(bCx - aiCx, bCy - aiCy);
            if (dist < bestBigDist) {
              secondBigDist = bestBigDist;
              bestBigDist = dist;
              bestBigB = b;
            } else if (dist < secondBigDist) {
              secondBigDist = dist;
            }
          }
          if (
            bestBigB &&
            bestBigDist <= 300 &&
            (secondBigDist === Infinity || secondBigDist > bestBigDist * 1.45)
          ) {
            usedIds.add(bestBigB.id);
            activeBox = bestBigB.box_2d;
            textBox = bestBigB.text_box;
            poly = bestBigB.poly;
            isOutside = false;
            rescuedColors = null;
            gradientColors = bestBigB.isGradient
              ? {
                  bgColor: bestBigB.bgColor,
                  textColor: bestBigB.textColor,
                  textShadow: bestBigB.textShadow || "",
                }
              : null;
          }
        }

        // Rescue short drifted items (e.g. "N-NO..." with id=0 landed on hair/blank art) into a unique nearby unclaimed bubble
        if (
          isOutside &&
          !item.outside &&
          item.type !== "sfx" &&
          item.hasRealBox &&
          detectedBubbles.length > 0 &&
          !boxInk.hasText
        ) {
          const aiCx = (item.box_2d[1] + item.box_2d[3]) / 2;
          const aiCy = (item.box_2d[0] + item.box_2d[2]) / 2;
          const aiH = Math.max(1, item.box_2d[2] - item.box_2d[0]);
          let bestEmptyB = null;
          let bestEmptyDist = Infinity;
          let secondEmptyDist = Infinity;
          for (const b of detectedBubbles) {
            if (usedIds.has(b.id) || (b.transTot || 0) < 30) continue;
            const bCx = (b.box_2d[1] + b.box_2d[3]) / 2;
            const bCy = (b.box_2d[0] + b.box_2d[2]) / 2;
            const bH = Math.max(1, b.box_2d[2] - b.box_2d[0]);
            if (isDoubleSpread && (aiCx < 500) !== (bCx < 500)) continue;
            if (Math.abs(bCy - aiCy) > Math.max(145, Math.max(aiH, bH) * 0.90)) continue;
            const dist = Math.hypot(bCx - aiCx, bCy - aiCy);
            if (dist < bestEmptyDist) {
              secondEmptyDist = bestEmptyDist;
              bestEmptyDist = dist;
              bestEmptyB = b;
            } else if (dist < secondEmptyDist) {
              secondEmptyDist = dist;
            }
          }
          if (
            bestEmptyB &&
            bestEmptyDist <= 240 &&
            (secondEmptyDist === Infinity || secondEmptyDist > bestEmptyDist * 1.50)
          ) {
            usedIds.add(bestEmptyB.id);
            activeBox = bestEmptyB.box_2d;
            textBox = bestEmptyB.text_box;
            poly = bestEmptyB.poly;
            isOutside = false;
            rescuedColors = null;
            gradientColors = bestEmptyB.isGradient
              ? {
                  bgColor: bestEmptyB.bgColor,
                  textColor: bestEmptyB.textColor,
                  textShadow: bestEmptyB.textShadow || "",
                }
              : null;
          }
        }

        // Rescue drifted items whose box collided with an already-claimed bubble into a unique same-row unclaimed bubble
        if (
          isOutside &&
          collidesClaimed &&
          item.type !== "sfx" &&
          item.hasRealBox &&
          detectedBubbles.length > 0
        ) {
          const aiCx = (item.box_2d[1] + item.box_2d[3]) / 2;
          const aiCy = (item.box_2d[0] + item.box_2d[2]) / 2;
          const aiH = Math.max(1, item.box_2d[2] - item.box_2d[0]);
          let bestColB = null;
          let bestColDist = Infinity;
          let secondColDist = Infinity;
          for (const b of detectedBubbles) {
            if (usedIds.has(b.id)) continue;
            const bCx = (b.box_2d[1] + b.box_2d[3]) / 2;
            const bCy = (b.box_2d[0] + b.box_2d[2]) / 2;
            const bH = Math.max(1, b.box_2d[2] - b.box_2d[0]);
            if (isDoubleSpread && (aiCx < 500) !== (bCx < 500)) continue;
            if (Math.abs(bCy - aiCy) > Math.max(150, Math.max(aiH, bH) * 0.90)) continue;
            const dist = Math.hypot(bCx - aiCx, bCy - aiCy);
            if (dist < bestColDist) {
              secondColDist = bestColDist;
              bestColDist = dist;
              bestColB = b;
            } else if (dist < secondColDist) {
              secondColDist = dist;
            }
          }
          if (
            bestColB &&
            bestColDist <= 420 &&
            (secondColDist === Infinity || secondColDist > bestColDist * 1.4)
          ) {
            usedIds.add(bestColB.id);
            activeBox = bestColB.box_2d;
            textBox = bestColB.text_box;
            poly = bestColB.poly;
            isOutside = false;
            rescuedColors = null;
            gradientColors = bestColB.isGradient
              ? {
                  bgColor: bestColB.bgColor,
                  textColor: bestColB.textColor,
                  textShadow: bestColB.textShadow || "",
                }
              : null;
          }
        }

        const sampleBox = !isOutside && textBox ? textBox : activeBox;
        const effectiveDark = Boolean(item.dark) && !(matchedBubble && !matchedBubble.isGradient);
        const defaultColors = {
          bgColor: effectiveDark ? "#0a0a0c" : "#ffffff",
          textColor: effectiveDark ? "#f8fafc" : "#111111",
        };
        let colors;
        if (isOutside) {
          try {
            colors = sampleBubbleColors(ctx, tw, th, activeBox, effectiveDark) || defaultColors;
          } catch (_) {
            colors = defaultColors;
          }
        } else {
          colors =
            gradientColors ||
            rescuedColors ||
            sampleBubbleColors(ctx, tw, th, sampleBox, effectiveDark);
        }

        const origFontRatio =
          !isOutside && fullData
            ? measureOrigGlyphRatio(fullData, tw, th, sampleBox, effectiveDark, refPageW)
            : 0;

        const mappedItem = {
          box_2d: [
            mapY(activeBox[0]),
            mapX(activeBox[1]),
            mapY(activeBox[2]),
            mapX(activeBox[3]),
          ],
          src: item.src || "",
          vi: item.vi,
          type: item.type,
          dark: effectiveDark,
          outside: isOutside,
          bgColor: colors.bgColor,
          textColor: colors.textColor,
        };
        if (item.sp) {
          mappedItem.sp = item.sp;
        }
        if (colors.textShadow) {
          mappedItem.textShadow = colors.textShadow;
        }
        if (origFontRatio > 0) {
          mappedItem.origFontRatio = origFontRatio;
        }

        if (!isOutside && textBox && Array.isArray(poly) && poly.length >= 6) {
          mappedItem.text_box = [
            mapY(textBox[0]),
            mapX(textBox[1]),
            mapY(textBox[2]),
            mapX(textBox[3]),
          ];
          mappedItem.poly = poly.map(([px, py]) => [mapX(px), mapY(py)]);
        }

        return mappedItem;
      });
    });

    const allItems = sliceResults.flat();
    // Always deduplicate (including single-slice manga pages) to kill phantom/duplicate bubble boxes
    const finalItems = deduplicateHybridItems(allItems);

    const uniqueBlocked = Array.from(new Set(blockedReasons.filter(Boolean)));
    if (finalItems.length === 0 && uniqueBlocked.length > 0) {
      throw new Error(
        `Trang bị bộ lọc an toàn Google AI chặn (${uniqueBlocked.join(", ")}) — thử nút ✨ hoặc đổi model trong popup`
      );
    }
    if (finalItems.length === 0 && totalDetectedBubbles >= 2) {
      throw new Error("AI trả về rỗng dù trang có thoại — bấm để thử lại");
    }

    // Never poison cache with empty/blocked results when bubbles exist on the page
    if (cacheKey && uniqueBlocked.length === 0 && (finalItems.length > 0 || totalDetectedBubbles === 0)) {
      await setCache(cacheKey, finalItems);
    }

    const resPayload = {
      ok: true,
      items: finalItems,
      cached: false,
      elapsedMs: Math.round(performance.now() - startedAt),
      sliceCount: slices.length,
    };
    if (uniqueBlocked.length > 0) {
      resPayload.warning = `Một phần trang bị bộ lọc AI chặn (${uniqueBlocked.join(", ")})`;
    }
    return resPayload;
  } finally {
    bitmap.close();
  }
}

function getModelLabel(id, displayName) {
  const m = String(id || "").toLowerCase();
  if (m === "gemini-flash-lite-latest") return "Gemini 3.5 Flash Lite [mới nhất] (Chính · 500/ngày)";
  if (m.includes("3.5-flash-lite")) return "Gemini 3.5 Flash Lite (Chính · 500/ngày)";
  if (m.includes("3.1-flash-lite")) return "Gemini 3.1 Flash Lite (Thêm 500/ngày)";
  if (m.includes("gemma-4-31b")) return "Gemma 4 31B (Cày tẹt ga · 14.4K/ngày)";
  if (m.includes("gemma-4-26b")) return "Gemma 4 26B (Nhẹ nhanh · 14.4K/ngày)";
  if (m === "gemini-flash-latest") return "Gemini 3.8 Flash [mới nhất] (Mượt nhất · 20/ngày)";
  if (m.includes("3.8-flash")) return "Gemini 3.8 Flash (Mượt nhất · 20/ngày)";
  if (m.includes("3.7-flash")) return "Gemini 3.7 Flash (Mượt dự phòng · 20/ngày)";
  if (m.includes("3.6-flash")) return "Gemini 3.6 Flash (Mượt dự phòng · 20/ngày)";
  if (m.includes("3.5-flash") && !m.includes("lite")) return "Gemini 3.5 Flash (Mượt dự phòng · 20/ngày)";
  if (m.includes("3-flash")) return "Gemini 3 Flash (Mượt dự phòng · 20/ngày)";
  if (m.includes("hydrogen")) return "Gemini 4 Hydrogen (Suy luận · 20/ngày)";
  if (m.includes("helium")) return "Gemini Helium (Suy luận · 20/ngày)";
  if (m.includes("2.5-flash-lite")) return "Gemini 2.5 Flash Lite (Dự phòng nhẹ · 20/ngày)";
  if (m.includes("2.5-flash")) return "Gemini 2.5 Flash (Dự phòng cũ)";
  if (m.includes("gemma-3-27b")) return "Gemma 3 27B (Dự phòng cũ)";
  if (m.includes("gemma-3-12b")) return "Gemma 3 12B (Dự phòng cũ nhẹ)";
  if (m.includes("gemma-3")) return `${displayName || id} (Dự phòng cũ)`;
  if (m.includes("2.5-pro")) return "Gemini 2.5 Pro (Trả phí · 0 Free)";
  if (m.includes("3.1-pro")) return "Gemini 3.1 Pro (Trả phí · 0 Free)";
  if (m === "gemini-pro-latest") return "Gemini Pro [mới nhất] (Trả phí · 0 Free)";
  if (m.includes("carbon")) return "Gemini 4 Carbon (Trả phí · 0 Free)";
  if (m.includes("neon")) return "Gemini 4 Neon (Trả phí · 0 Free)";
  if (m.includes("argon")) return "Gemini 4 Argon (Trả phí · 0 Free)";
  const cleanName = String(displayName || id || "").trim() || id;
  if (/pro|neon|carbon|argon|gemini-2(\.0)?-/i.test(m)) return `${cleanName} (Trả phí · 0 Free)`;
  return cleanName;
}

function getModelHint(id) {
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
  return "Model hỗ trợ đọc ảnh — bấm 'Xem hạn mức' để kiểm tra RPM/TPM/RPD thực tế trên AI Studio.";
}

async function handleListModels(apiKey) {
  const key = (apiKey || "").trim();
  if (!key) {
    throw new Error("Vui lòng nhập Gemini API Key trước.");
  }
  const url = `${GEMINI_BASE_URL}/models?key=${encodeURIComponent(key)}`;
  const res = await fetch(url);
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    let errMsg = `HTTP ${res.status}`;
    try {
      errMsg = JSON.parse(errText)?.error?.message || errMsg;
    } catch (_) {}
    throw new Error(`Key không hợp lệ hoặc bị chặn: ${errMsg}`);
  }
  const data = await res.json();
  const excludedRe =
    /embedding|tts|imagen|veo|aqa|robotics|lyria|transcribe|live|duplex|nano-banana|genie|decision|deep-research|computer-use|learnlm|omni|customtools|-image$|image-preview|gemma-2|gemma-3-1b|gemma-3-4b|gemma-3n/i;

  const models = (data.models || [])
    .filter((m) => {
      const name = m.name || "";
      const supportsGen =
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes("generateContent");
      const isSupportedFamily = /gemini|gemma-3|gemma-4/i.test(name);
      return supportsGen && isSupportedFamily && !excludedRe.test(name);
    })
    .map((m) => {
      const id = (m.name || "").replace(/^models\//, "");
      return {
        id,
        label: getModelLabel(id, m.displayName),
        hint: getModelHint(id),
      };
    });

  const score = (id) => {
    const lower = id.toLowerCase();
    if (lower === "gemini-flash-lite-latest") return 0;
    if (lower.includes("3.5-flash-lite")) return 1;
    if (lower.includes("3.1-flash-lite")) return 2;
    if (lower.includes("gemma-4-31b")) return 3;
    if (lower.includes("gemma-4-26b")) return 4;
    if (lower === "gemini-flash-latest") return 5;
    if (lower.includes("3.8-flash") || lower.includes("3.6-flash") || lower.includes("3-flash")) return 6;
    if (lower.includes("hydrogen") || lower.includes("helium")) return 7;
    if (lower.includes("2.5-flash-lite")) return 8;
    if (lower.includes("2.5-flash")) return 9;
    if (lower.includes("gemma-3-27b") || lower.includes("gemma-3-12b")) return 10;
    if (lower.includes("flash-lite") || lower.includes("flash") || lower.includes("gemma")) return 11;
    if (lower.includes("pro") || lower.includes("neon") || lower.includes("carbon")) return 12;
    return 13;
  };
  models.sort((a, b) => score(a.id) - score(b.id) || a.id.localeCompare(b.id));

  return { ok: true, models };
}

function getOpenAiModelHint(id) {
  const m = String(id || "").toLowerCase();
  if (m.includes("deepseek-flash") || (m.includes("deepseek") && m.includes("v4"))) {
    return "DeepSeek V4.1 Flash — Hỗ trợ đọc ảnh (Vision), siêu nhanh & rất rẻ.";
  }
  if (m.includes("gemini") && m.includes("flash")) {
    return "Gemini Flash qua Gateway — Nhanh, đọc chữ manga/manhwa tốt.";
  }
  if (m.includes("gpt-4o-mini") || m.includes("gpt-4.1-mini") || m.includes("gpt-5-mini")) {
    return "GPT Mini Vision — Cân bằng tốc độ, chi phí và độ chuẩn.";
  }
  if (m.includes("gpt-4o") || m.includes("gpt-4.1") || m.includes("gpt-5")) {
    return "GPT Vision cao cấp — Dịch mượt, hiểu ẩn ý tốt.";
  }
  if (m.includes("claude") && (m.includes("sonnet") || m.includes("haiku"))) {
    return "Claude Vision — Văn phong tiếng Việt rất tự nhiên.";
  }
  if (m.includes("qwen") && m.includes("vl")) {
    return "Qwen VL — Chuyên đọc ảnh/OCR chữ Nhật, Anh rất ổn.";
  }
  if (m.includes("grok")) {
    return "Grok — Kiểm tra xem bản này có bật Vision trên Gateway không.";
  }
  return "Đảm bảo model này hỗ trợ đọc ảnh (Vision/Multimodal) để dịch manga.";
}

async function handleListOpenAiModels(baseUrl, apiKey) {
  const key = String(apiKey || "").trim();
  if (!key) {
    throw new Error("Vui lòng nhập API Key (XAI247 / DeepSeek / OpenAI) trước.");
  }
  const base = normalizeOpenAiBaseUrl(baseUrl);
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), 15000);
  let res;
  try {
    res = await fetch(`${base}/models`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: ctrl.signal,
    });
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error("Quá thời gian tải danh sách model (15s). Kiểm tra lại Base URL.");
    }
    throw new Error(`Không kết nối được tới ${base}: ${err?.message || err}`);
  } finally {
    clearTimeout(tid);
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    let errMsg = `HTTP ${res.status}`;
    try {
      const errJson = JSON.parse(errText);
      errMsg = errJson?.error?.message || errJson?.message || errMsg;
    } catch (_) {}
    if (res.status === 401) {
      throw new Error("API Key không hợp lệ hoặc đã hết hạn.");
    }
    throw new Error(`Không tải được model từ ${base}: ${errMsg}`);
  }
  const data = await res.json();
  const rawList = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.models)
      ? data.models
      : Array.isArray(data)
        ? data
        : [];
  const excludedRe =
    /embedding|embed-|tts|whisper|dall-e|imagen|veo|moderation|rerank|babbage|davinci|audio|transcribe|realtime|sora|flux|midjourney/i;

  const seen = new Set();
  const models = [];
  for (const item of rawList) {
    const id = String(typeof item === "string" ? item : item?.id || item?.name || "").trim();
    if (!id || seen.has(id) || excludedRe.test(id)) continue;
    seen.add(id);
    models.push({
      id,
      label: id,
      hint: getOpenAiModelHint(id),
    });
  }

  const score = (id) => {
    const lower = id.toLowerCase();
    if (lower.includes("deepseek-flash") || (lower.includes("deepseek") && lower.includes("v4"))) return 0;
    if (lower.includes("gemini") && lower.includes("flash")) return 1;
    if (lower.includes("gpt-4o-mini") || lower.includes("gpt-4.1-mini") || lower.includes("gpt-5-mini")) return 2;
    if (lower.includes("gpt-4o") || lower.includes("gpt-4.1") || lower.includes("gpt-5")) return 3;
    if (lower.includes("claude") && (lower.includes("sonnet") || lower.includes("haiku"))) return 4;
    if ((lower.includes("qwen") && lower.includes("vl")) || lower.includes("grok")) return 5;
    return 6;
  };
  models.sort((a, b) => score(a.id) - score(b.id) || a.id.localeCompare(b.id));

  return { ok: true, models, baseUrl: base };
}

// ---------- Manga Lore Storage & 7-Source Parallel Web Fetch ----------
// Sources: AniList + MangaUpdates + MangaDex (all contentRating[]) + Kitsu + MyAnimeList/Jikan + Wikipedia + Gemini Search
function normalizeLoreKey(raw) {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function cleanMangaSearchQuery(raw) {
  return String(raw || "")
    .replace(/[-_]+/g, " ")
    .replace(/\b(?:chapter|chap|ch|vol|volume|episode|ep)\s*\d+(?:\.\d+)?.*$/i, "")
    .replace(/\s*[-|–:]\s*(?:mangafire|mangaball|read\s+online|read\s+manga).*$/i, "")
    .replace(/\bread\s+(?:manga\s+)?online\s+free\b/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 110);
}

async function getLoreEntry(rawKey) {
  const key = normalizeLoreKey(rawKey);
  if (!key) return null;
  if (loreMemCache.has(key)) return loreMemCache.get(key);
  const sKey = LORE_PREFIX + key;
  const data = await chrome.storage.local.get(sKey);
  const entry = data[sKey] || null;
  loreMemCache.set(key, entry);
  return entry;
}

async function saveLoreEntry(rawKey, entry) {
  const key = normalizeLoreKey(rawKey);
  if (!key) throw new Error("Không xác định được mã truyện để lưu Lore.");
  const summary = String(entry?.summary || "").trim().slice(0, 12000);
  const rec = {
    title: String(entry?.title || "").trim().slice(0, 160),
    summary,
    source: String(entry?.source || "Tự nhập").trim().slice(0, 160),
    loreVersion: Number(entry?.loreVersion) || LORE_SCHEMA_VERSION,
    updatedAt: Date.now(),
  };
  await chrome.storage.local.set({ [LORE_PREFIX + key]: rec });
  loreMemCache.set(key, rec);
  return rec;
}

async function deleteLoreEntry(rawKey) {
  const key = normalizeLoreKey(rawKey);
  if (!key) return;
  await chrome.storage.local.remove(LORE_PREFIX + key);
  loreMemCache.set(key, null);
}

function stripHtmlTags(s) {
  return String(s || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeTitleTokens(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf\uac00-\ud7af]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !["the", "of", "in", "to", "and", "or", "is", "no", "wa", "ga", "manga", "manhwa", "manhua", "webtoon"].includes(w));
}

function scoreTitleSimilarity(query, candidateTitles) {
  const qNorm = normalizeLoreKey(query);
  const qTokens = normalizeTitleTokens(query);
  let best = 0;
  for (const rawTitle of candidateTitles) {
    if (!rawTitle) continue;
    const tNorm = normalizeLoreKey(rawTitle);
    if (!tNorm) continue;
    if (tNorm === qNorm) return 1.0;

    const minLen = Math.min(qNorm.length, tNorm.length);
    const maxLen = Math.max(qNorm.length, tNorm.length);
    if (
      minLen >= 5 &&
      minLen / Math.max(1, maxLen) >= 0.60 &&
      (tNorm.includes(qNorm) || qNorm.includes(tNorm))
    ) {
      best = Math.max(best, 0.88);
      continue;
    }

    const tSet = new Set(normalizeTitleTokens(rawTitle));
    if (qTokens.length > 0 && tSet.size > 0) {
      let shared = 0;
      for (const tk of qTokens) {
        if (tSet.has(tk)) shared++;
      }
      if (shared === 0) continue;
      const minTok = Math.min(qTokens.length, tSet.size);
      const maxTok = Math.max(qTokens.length, tSet.size);
      if ((minTok >= 2 && shared < 2) || (minTok === 1 && maxTok >= 2)) {
        best = Math.max(best, Math.min(0.35, shared / maxTok));
        continue;
      }
      const f1 = (2 * shared) / Math.max(1, qTokens.length + tSet.size);
      const jaccard = shared / Math.max(1, qTokens.length + tSet.size - shared);
      let sc = f1 * 0.65 + jaccard * 0.35;
      if (shared >= 2 && shared === minTok) {
        sc = Math.max(0.62, sc);
      }
      best = Math.max(best, sc);
    }
  }
  return best;
}

function pickBestCandidate(items, query, getTitlesFn, minScore = 0.55) {
  if (!Array.isArray(items) || items.length === 0) return null;
  let bestItem = null;
  let bestScore = -1;
  for (const item of items) {
    const sc = scoreTitleSimilarity(query, getTitlesFn(item).filter(Boolean));
    if (sc > bestScore) {
      bestScore = sc;
      bestItem = item;
    }
  }
  return bestScore >= minScore ? { item: bestItem, score: bestScore } : null;
}

function buildLoreQueryVariants(primary, secondary) {
  const out = [];
  const push = (val) => {
    const cleaned = cleanMangaSearchQuery(val || "");
    if (cleaned && cleaned.length >= 2 && !out.some((x) => normalizeLoreKey(x) === normalizeLoreKey(cleaned))) {
      out.push(cleaned);
    }
  };
  push(primary);
  push(secondary);
  for (const base of [primary, secondary]) {
    if (!base) continue;
    const strippedParens = String(base).replace(/\s*[\(\[].*?[\)\]]\s*/g, " ").trim();
    push(strippedParens);
    const beforeColon = String(base).split(/\s*[:|–—]\s*/)[0];
    if (beforeColon && beforeColon !== base && beforeColon.length >= 4) push(beforeColon);
    const withoutSubtitle = String(base).replace(/\s+-\s+.+$/, "").trim();
    if (withoutSubtitle && withoutSubtitle !== base && withoutSubtitle.length >= 4) push(withoutSubtitle);
  }
  return out.slice(0, 5);
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch (_) {
    return null;
  } finally {
    clearTimeout(tid);
  }
}

async function fetchLoreFromAniList(query) {
  const gql = `query ($search: String) {
    Page(perPage: 5) {
      media(search: $search, type: MANGA) {
        countryOfOrigin
        title { romaji english native }
        synonyms
        genres
        tags { name rank }
        description(asHtml: false)
        relations {
          edges {
            relationType
            node {
              type
              title { english romaji }
            }
          }
        }
        characters(sort: [ROLE, RELEVANCE], perPage: 25) {
          edges {
            role
            node {
              name { full native alternative }
              gender
              age
              description
            }
          }
        }
      }
    }
  }`;
  const data = await fetchJsonWithTimeout("https://graphql.anilist.co", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query: gql, variables: { search: query } }),
  });
  const list = data?.data?.Page?.media;
  const picked = pickBestCandidate(list, query, (x) => [
    x?.title?.english,
    x?.title?.romaji,
    x?.title?.native,
    ...(Array.isArray(x?.synonyms) ? x.synonyms : []),
  ]);
  const m = picked?.item;
  if (!m) return null;
  const title = m.title?.english || m.title?.romaji || m.title?.native || query;
  const desc = stripHtmlTags(m.description).slice(0, 3000);
  const tagList = (m.tags || [])
    .slice()
    .sort((a, b) => (b?.rank || 0) - (a?.rank || 0))
    .map((t) => t?.name || "")
    .filter(Boolean)
    .slice(0, 18);
  const syns = (m.synonyms || []).slice(0, 8);
  const rels = (m.relations?.edges || [])
    .slice(0, 6)
    .map((e) => {
      const rt = e?.node?.title?.english || e?.node?.title?.romaji || "";
      return rt ? `${e.relationType || "REL"}: ${rt} (${e?.node?.type || ""})` : "";
    })
    .filter(Boolean);
  let charsWithDesc = 0;
  const chars = (m.characters?.edges || [])
    .map((e) => {
      const node = e?.node || {};
      const nm = node.name?.full || "";
      if (!nm) return "";
      const nat = node.name?.native || "";
      const alts = Array.isArray(node.name?.alternative)
        ? node.name.alternative.filter(Boolean).slice(0, 3)
        : [];
      const meta = [e?.role, node.gender, node.age ? `age:${node.age}` : ""].filter(Boolean).join(" | ");
      const cd = stripHtmlTags(node.description).slice(0, 550);
      if (cd.length >= 20) charsWithDesc++;
      return `${nm}${nat ? ` (${nat})` : ""}${alts.length ? ` / ${alts.join(", ")}` : ""}${meta ? ` [${meta}]` : ""}${cd ? `: ${cd}` : ""}`;
    })
    .filter(Boolean);
  if (!desc && chars.length === 0) return null;
  return {
    source: "AniList",
    resolvedTitle: title,
    hasCharDetails: charsWithDesc >= 3,
    aliases: [m.title?.english, m.title?.romaji, m.title?.native, ...syns].filter(Boolean),
    rawText: [
      `Title: ${title} | Origin: ${m.countryOfOrigin || ""} | Romaji: ${m.title?.romaji || ""} | Native: ${m.title?.native || ""}${syns.length ? ` | Synonyms: ${syns.join(", ")}` : ""}`,
      `Genres: ${(m.genres || []).join(", ")}${tagList.length ? ` | Tags: ${tagList.join(", ")}` : ""}`,
      rels.length ? `Related: ${rels.join("; ")}` : "",
      desc ? `Synopsis: ${desc}` : "",
      chars.length ? `Characters (${chars.length}):\n- ${chars.join("\n- ")}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

async function fetchLoreFromJikan(query) {
  const data = await fetchJsonWithTimeout(
    `https://api.jikan.moe/v4/manga?q=${encodeURIComponent(query)}&limit=5&sfw=false`
  );
  const picked = pickBestCandidate(data?.data, query, (x) => [
    x?.title_english,
    x?.title,
    x?.title_japanese,
    ...(Array.isArray(x?.title_synonyms) ? x.title_synonyms : []),
  ]);
  const m = picked?.item;
  if (!m) return null;
  const title = m.title_english || m.title || query;
  const desc = stripHtmlTags(m.synopsis).slice(0, 3000);
  const bg = stripHtmlTags(m.background).slice(0, 1000);
  const themes = (m.themes || []).map((t) => t?.name || "").filter(Boolean);
  const demos = (m.demographics || []).map((d) => d?.name || "").filter(Boolean);
  const charsData = await fetchJsonWithTimeout(
    `https://api.jikan.moe/v4/manga/${encodeURIComponent(m.mal_id)}/characters`
  );
  const charList = Array.isArray(charsData?.data) ? charsData.data.slice(0, 24) : [];
  const mainTargets = charList
    .filter((c) => /main/i.test(c?.role || "") && c?.character?.mal_id)
    .slice(0, 4);
  const bioMap = new Map();
  if (mainTargets.length > 0) {
    const bioRes = await Promise.allSettled(
      mainTargets.map((c) =>
        fetchJsonWithTimeout(`https://api.jikan.moe/v4/characters/${encodeURIComponent(c.character.mal_id)}`, {}, 5000)
      )
    );
    for (let i = 0; i < mainTargets.length; i++) {
      const br = bioRes[i];
      if (br.status === "fulfilled" && br.value?.data?.about) {
        const cleanedAbout = stripHtmlTags(br.value.data.about).slice(0, 450);
        if (cleanedAbout.length >= 20) bioMap.set(mainTargets[i].character.mal_id, cleanedAbout);
      }
    }
  }
  const chars = charList
    .map((c) => {
      const nm = c?.character?.name || "";
      if (!nm) return "";
      const role = c?.role || "";
      const bio = bioMap.get(c?.character?.mal_id) || "";
      return `${nm} [${role}]${bio ? `: ${bio}` : ""}`;
    })
    .filter(Boolean);
  if (!desc && chars.length === 0) return null;
  return {
    source: "MyAnimeList",
    resolvedTitle: title,
    hasCharDetails: bioMap.size >= 2,
    aliases: [m.title_english, m.title, m.title_japanese, ...(m.title_synonyms || [])].filter(Boolean),
    rawText: [
      `Title: ${title} | Native: ${m.title_japanese || ""}`,
      `Genres: ${(m.genres || []).map((g) => g.name).join(", ")}${themes.length ? ` | Themes: ${themes.join(", ")}` : ""}${demos.length ? ` | Demo: ${demos.join(", ")}` : ""}`,
      desc ? `Synopsis: ${desc}` : "",
      bg ? `Background: ${bg}` : "",
      chars.length ? `Characters:\n- ${chars.join("\n- ")}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

async function fetchLoreFromMangaDex(query) {
  const url =
    `https://api.mangadex.org/manga?title=${encodeURIComponent(query)}` +
    `&limit=6&order[relevance]=desc` +
    `&contentRating[]=safe&contentRating[]=suggestive&contentRating[]=erotica&contentRating[]=pornographic`;
  const data = await fetchJsonWithTimeout(url);
  const picked = pickBestCandidate(data?.data, query, (x) => {
    const t = x?.attributes?.title || {};
    const alts = (x?.attributes?.altTitles || []).flatMap((o) => Object.values(o || {}));
    return [...Object.values(t), ...alts];
  });
  const m = picked?.item;
  if (!m?.attributes) return null;
  const titles = m.attributes.title || {};
  const origLang = m.attributes.originalLanguage || "";
  const title = titles.en || titles["ja-ro"] || titles["ko-ro"] || Object.values(titles)[0] || query;
  const altTitles = (m.attributes.altTitles || [])
    .flatMap((o) => Object.values(o || {}))
    .slice(0, 12);
  const descs = m.attributes.description || {};
  const descParts = [];
  if (descs.vi) descParts.push(stripHtmlTags(descs.vi));
  if (descs.en && descs.en !== descs.vi) descParts.push(stripHtmlTags(descs.en));
  if (descParts.length === 0 && Object.values(descs)[0]) descParts.push(stripHtmlTags(Object.values(descs)[0]));
  const desc = descParts.join("\n").slice(0, 3000);
  const tags = (m.attributes.tags || [])
    .map((t) => t?.attributes?.name?.en || "")
    .filter(Boolean)
    .slice(0, 16);
  if (!desc) return null;
  return {
    source: "MangaDex",
    resolvedTitle: title,
    hasCharDetails: false,
    aliases: [...Object.values(titles), ...altTitles].filter(Boolean),
    rawText: [
      `Title: ${title}${origLang ? ` | OrigLang: ${origLang}` : ""}${altTitles.length ? ` | Alt: ${altTitles.join(", ")}` : ""}`,
      `Tags: ${tags.join(", ")}`,
      `Synopsis: ${desc}`,
    ].join("\n"),
  };
}

async function fetchLoreFromMangaUpdates(query) {
  const data = await fetchJsonWithTimeout("https://api.mangaupdates.com/v1/series/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ search: query, perpage: 6 }),
  });
  const results = (data?.results || []).map((r) => r?.record).filter(Boolean);
  const picked = pickBestCandidate(results, query, (x) => {
    const assoc = Array.isArray(x?.associated) ? x.associated.map((a) => a?.title || "") : [];
    return [x?.title, ...assoc];
  });
  const rec = picked?.item;
  if (!rec) return null;

  let detail = null;
  if (rec.series_id) {
    detail = await fetchJsonWithTimeout(
      `https://api.mangaupdates.com/v1/series/${encodeURIComponent(rec.series_id)}`,
      {},
      6500
    );
  }
  const srcObj = detail || rec;
  const title = srcObj.title || rec.title || query;
  const desc = stripHtmlTags(srcObj.description || rec.description || "").slice(0, 3000);
  const genres = (srcObj.genres || rec.genres || []).map((g) => g?.genre || "").filter(Boolean);
  const categories = (detail?.categories || [])
    .slice(0, 20)
    .map((c) => c?.category || "")
    .filter(Boolean);
  const associated = (detail?.associated || []).map((a) => a?.title || "").filter(Boolean).slice(0, 10);
  if (!desc && categories.length === 0) return null;
  return {
    source: "MangaUpdates",
    resolvedTitle: title,
    hasCharDetails: false,
    aliases: [title, ...associated].filter(Boolean),
    rawText: [
      `Title: ${title}${srcObj.type ? ` (${srcObj.type})` : ""}${srcObj.year ? ` [${srcObj.year}]` : ""}${associated.length ? ` | Alt: ${associated.join(", ")}` : ""}`,
      genres.length ? `Genres: ${genres.join(", ")}` : "",
      categories.length ? `Tags/Categories: ${categories.join(", ")}` : "",
      desc ? `Synopsis: ${desc}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

async function fetchLoreFromKitsu(query) {
  const data = await fetchJsonWithTimeout(
    `https://kitsu.io/api/edge/manga?filter[text]=${encodeURIComponent(query)}&page[limit]=4`,
    { headers: { Accept: "application/vnd.api+json" } }
  );
  const picked = pickBestCandidate(data?.data, query, (x) => {
    const a = x?.attributes || {};
    return [
      a.canonicalTitle,
      ...Object.values(a.titles || {}),
      ...(Array.isArray(a.abbreviatedTitles) ? a.abbreviatedTitles : []),
    ];
  });
  const a = picked?.item?.attributes;
  if (!a) return null;
  const title = a.canonicalTitle || a.titles?.en || a.titles?.en_jp || query;
  const alts = [...Object.values(a.titles || {}), ...(a.abbreviatedTitles || [])].filter(Boolean).slice(0, 8);
  const desc = stripHtmlTags(a.synopsis || a.description || "").slice(0, 3000);
  if (!desc) return null;
  return {
    source: "Kitsu",
    resolvedTitle: title,
    hasCharDetails: false,
    aliases: [title, ...alts].filter(Boolean),
    rawText: [
      `Title: ${title}${a.subtype ? ` (${a.subtype})` : ""}${alts.length ? ` | Alt: ${Array.from(new Set(alts)).join(", ")}` : ""}`,
      `Synopsis: ${desc}`,
    ].join("\n"),
  };
}

async function fetchLoreFromWikipedia(query) {
  const searchUrl =
    `https://en.wikipedia.org/w/api.php?action=query&list=search` +
    `&srsearch=${encodeURIComponent(`${query} manga manhwa webtoon`)}` +
    `&srlimit=5&format=json&origin=*`;
  const data = await fetchJsonWithTimeout(searchUrl);
  const hits = (data?.query?.search || []).filter((h) => {
    const txt = `${h?.title || ""} ${stripHtmlTags(h?.snippet || "")}`.toLowerCase();
    return /\b(manga|manhwa|manhua|webtoon|light novel|comic|series|serialized)\b/.test(txt);
  });
  const picked = pickBestCandidate(hits, query, (h) => [String(h?.title || "").replace(/\s*\([^)]*\)\s*$/, "")], 0.55);
  const h = picked?.item;
  if (!h?.pageid) return null;
  const extUrl =
    `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exchars=5500` +
    `&pageids=${encodeURIComponent(h.pageid)}&format=json&origin=*`;
  const extData = await fetchJsonWithTimeout(extUrl);
  const page = extData?.query?.pages?.[String(h.pageid)];
  const extract = String(page?.extract || "").trim().slice(0, 5500);
  if (!extract || extract.length < 120) return null;
  return {
    source: "Wikipedia",
    resolvedTitle: String(h.title || query).replace(/\s*\([^)]*\)\s*$/, "").trim(),
    hasCharDetails: /character|protagonist|plot|cast/i.test(extract),
    aliases: [],
    rawText: `Wikipedia (${h.title}):\n${extract}`,
  };
}

function buildLoreFormatSpec(query) {
  return [
    `Hãy biên soạn HỒ SƠ DỊCH THUẬT CHUYÊN SÂU bằng TIẾNG VIỆT (750–1.150 từ), đặt TRỌNG TÂM SỐ 1 vào CÁCH XƯNG HÔ để biên dịch viên AI xưng hô chuẩn xác 100% từng nhân vật. Bắt buộc chia đúng 7 mục rõ ràng sau:`,
    `1. Tên truyện, Nguồn gốc văn hóa & Khung kính ngữ gốc: (Tên Việt/Anh/Gốc/tên khác; là Manga Nhật / Manhwa Hàn / Manhua Trung; quy tắc chuyển kính ngữ gốc như -senpai, -san, -kun, -chan, -sama, -sensei hoặc oppa/hyung/noona/sunbae và đại từ tự xưng gốc nếu có).`,
    `2. BẢNG QUY TẮC XƯNG HÔ 2 CHIỀU (QUAN TRỌNG NHẤT — BẮT BUỘC TUÂN THỦ):`,
    `   (a) Liệt kê từng cặp nhân vật cụ thể theo ĐỦ 2 CHIỀU "A → B" và "B → A" (ghi rõ cả khi thân hơn / trước mặt người khác / lúc riêng tư nếu thay đổi, kèm cách nhân vật chính tự xưng trong suy nghĩ/độc thoại nội tâm).`,
    `   (b) Vai phụ chuẩn để không gán nhầm: Bố/Mẹ ↔ Con (bố/mẹ – con, KHÔNG nhầm với đàn chị/nữ chính), Giáo viên ↔ Học sinh (thầy/cô – em), Anh/Chị/Em ruột (anh/chị – em), Bạn thân vs kẻ trêu chọc (cậu–tớ vs mày–tao/ông–tôi), Người lớn lạ (chú/cô/bác – cháu).`,
    `3. Hồ sơ nhân vật CHI TIẾT & Ngoại hình nhận diện trong khung tranh: (Mỗi nhân vật ghi: Tên chuẩn + biệt danh | Giới tính & Tuổi/Năm học | Đặc điểm ngoại hình ngắn để nhận mặt trong tranh: tóc, kính, đồng phục, nét tuổi tác... | Vai trò, Tính cách & Khẩu khí đặc trưng | Năng lực nếu có).`,
    `4. Thể loại, Tông giọng đối thoại & Bối cảnh chi tiết: (Thời đại, trường lớp/địa danh, tổ chức, hệ thống sức mạnh/cấp bậc nếu có — không bịa với truyện đời thường).`,
    `5. Cốt truyện chính, Xung đột trung tâm & Các mạch truyện / Bí mật / Bước ngoặt quan trọng:`,
    `6. Bảng thuật ngữ, Kỹ năng, Địa danh & Tên riêng chuẩn hóa: (Ghi rõ từ nào giữ nguyên, từ nào dịch thống nhất).`,
    `7. Lưu ý dịch thuật đặc thù & Cạm bẫy xưng hô dễ nhầm: (Chơi chữ, ẩn ý, cảnh hồi tưởng xen hiện tại, nhân vật ngoại hình trẻ hơn tuổi thật, người nhà dễ bị nhầm...).`,
    `NGUYÊN TẮC CHỐNG SAI & BỊA: Chỉ tổng hợp thông tin ĐÚNG của bộ truyện "${query}". Nếu trong dữ liệu nguồn có đoạn nào nghi bị khớp nhầm truyện khác thì LOẠI BỎ hoàn toàn. Chi tiết nào không chắc chắn thì ghi "(chưa rõ)" chứ TUYỆT ĐỐI không tự bịa nhân vật/tình tiết.`,
  ].join("\n");
}

async function summarizeLoreWithGemini({ apiKey, model, query, rawText = "", useSearchGrounding = false }) {
  const endpoint = `${GEMINI_BASE_URL}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const formatSpec = buildLoreFormatSpec(query);

  const hasRaw = Boolean(rawText && rawText.trim().length > 0);
  const prompt = useSearchGrounding
    ? hasRaw
      ? `Hãy kết hợp Google Search (tìm thêm wiki/fandom, danh sách nhân vật, tuổi, vai vế, ngoại hình, quan hệ, kính ngữ xưng hô và cốt truyện chi tiết) cùng DỮ LIỆU NGUỒN dưới đây về đúng bộ manga/manhwa "${query}" để hoàn thiện hồ sơ đầy đủ nhất.\n\n${formatSpec}\n\nDỮ LIỆU NGUỒN ĐÃ CÓ:\n${rawText}`
      : `Hãy dùng Google Search tìm thông tin CHI TIẾT (nhân vật, tuổi, ngoại hình nhận diện, quan hệ, vai vế, cách gọi kính ngữ, bối cảnh, cốt truyện, thuật ngữ) về đúng bộ manga/manhwa "${query}".\n\n${formatSpec}`
    : `Dựa vào toàn bộ dữ liệu gốc của bộ manga/manhwa "${query}" dưới đây (và kiến thức chính xác bạn có về tác phẩm này nếu chắc chắn), hãy biên soạn hồ sơ dịch thuật chi tiết.\n\n${formatSpec}\n\nDỮ LIỆU NGUỒN:\n${rawText}`;

  const body = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.2, maxOutputTokens: 3200 },
    safetySettings: SAFETY_SETTINGS,
  };
  if (useSearchGrounding) {
    body.tools = [{ google_search: {} }];
  }
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), 38000);
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) return "";
    const data = await res.json();
    return (data?.candidates?.[0]?.content?.parts || [])
      .map((p) => p.text || "")
      .join("")
      .trim();
  } catch (_) {
    return "";
  } finally {
    clearTimeout(tid);
  }
}

async function summarizeLoreWithOpenAi({ baseUrl, apiKey, model, query, rawText = "" }) {
  let endpoint;
  try {
    endpoint = `${normalizeOpenAiBaseUrl(baseUrl)}/chat/completions`;
  } catch (_) {
    return "";
  }
  const formatSpec = buildLoreFormatSpec(query);
  const hasRaw = Boolean(rawText && rawText.trim().length > 0);
  const prompt = hasRaw
    ? `Dựa vào toàn bộ dữ liệu gốc của bộ manga/manhwa "${query}" dưới đây (và kiến thức chính xác bạn có về tác phẩm này nếu chắc chắn), hãy biên soạn hồ sơ dịch thuật chi tiết.\n\n${formatSpec}\n\nDỮ LIỆU NGUỒN:\n${rawText}`
    : `Dựa vào kiến thức chính xác của bạn về bộ manga/manhwa "${query}" (nếu biết chắc chắn, tuyệt đối không bịa), hãy biên soạn hồ sơ dịch thuật chi tiết.\n\n${formatSpec}`;

  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), 38000);
  try {
    let res = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const body = {
        model,
        temperature: 0.2,
        max_tokens: 4096,
        messages: [{ role: "user", content: prompt }],
      };
      if (!noThinkingParamOpenAiModels.has(model)) {
        body.enable_thinking = false;
        body.thinking = { type: "disabled" };
      }
      res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (res.status === 400 && !noThinkingParamOpenAiModels.has(model)) {
        const errText = await res.text().catch(() => "");
        if (/thinking|enable_thinking|unrecognized|extra_forbidden|additional properties|unknown/i.test(errText)) {
          noThinkingParamOpenAiModels.add(model);
          continue;
        }
        return "";
      }
      break;
    }
    if (!res || !res.ok) return "";
    const data = await res.json();
    const rawOut = extractOpenAiMessageText(data?.choices?.[0]?.message?.content);
    return rawOut
      .replace(/<think>[\s\S]*?<\/think>/gi, "")
      .replace(/<think>[\s\S]*$/i, "")
      .trim();
  } catch (_) {
    return "";
  } finally {
    clearTimeout(tid);
  }
}

async function ensureAutoLore({ mangaKey, mangaTitle, altTitle = "", settings }) {
  const key = normalizeLoreKey(mangaKey);
  if (!key) return "";
  const cached = await getLoreEntry(key);
  const isManual = cached?.source === "Tự nhập" || cached?.source === "Tự chỉnh sửa";
  const needsUpgrade =
    Boolean(cached?.summary) &&
    !isManual &&
    (Number(cached?.loreVersion) || 1) < LORE_SCHEMA_VERSION &&
    String(cached.summary).length < 2200;

  if (cached?.summary && !needsUpgrade) return cached.summary;
  if (
    !needsUpgrade &&
    cached?.status === "miss" &&
    Date.now() - (Number(cached.updatedAt) || 0) < LORE_MISS_TTL_MS
  ) {
    return "";
  }
  const activeKey =
    settings?.provider === "openai"
      ? (settings?.openaiApiKey || "").trim()
      : (settings?.apiKey || "").trim();
  if (!settings?.autoFetchLore || !activeKey) return cached?.summary || "";

  const query = cleanMangaSearchQuery(mangaTitle || key);
  if (!query || query.length < 3) return cached?.summary || "";

  let pending = loreInFlight.get(key);
  if (!pending) {
    pending = (async () => {
      try {
        const res = await handleFetchMangaLore({
          mangaKey: key,
          title: query,
          altTitle: cleanMangaSearchQuery(altTitle || ""),
          provider: settings.provider,
          apiKey: settings.apiKey,
          openaiBaseUrl: settings.openaiBaseUrl,
          openaiApiKey: settings.openaiApiKey,
          openaiModel: settings.openaiModel,
          deepSearch: settings.loreDeepSearch !== false,
        });
        return res?.lore?.summary || cached?.summary || "";
      } catch (_) {
        if (cached?.summary) return cached.summary;
        const missEntry = {
          title: query,
          summary: "",
          source: "",
          status: "miss",
          updatedAt: Date.now(),
        };
        await chrome.storage.local.set({ [LORE_PREFIX + key]: missEntry });
        loreMemCache.set(key, missEntry);
        return "";
      } finally {
        loreInFlight.delete(key);
      }
    })();
    loreInFlight.set(key, pending);
  }

  // Wait up to 28s while parallel 6-DB + Search grounding runs so page 1 gets the full Pronoun-First Lore
  return Promise.race([pending, sleep(28000).then(() => cached?.summary || "")]);
}

async function handleFetchMangaLore(msg) {
  const settings = await getSettings();
  const provider = (msg.provider || settings.provider) === "openai" ? "openai" : "gemini";
  const geminiKey = (
    provider === "gemini" ? msg.apiKey || settings.apiKey : settings.apiKey || ""
  ).trim();
  const openaiKey = (
    provider === "openai"
      ? msg.openaiApiKey || msg.apiKey || settings.openaiApiKey
      : msg.openaiApiKey || settings.openaiApiKey || ""
  ).trim();
  const openaiBaseUrl = (msg.openaiBaseUrl || settings.openaiBaseUrl || "https://xai247.xyz/v1").trim();
  const openaiModel = (msg.openaiModel || settings.openaiModel || "deepseek-v4.1-flash").trim();

  if (provider === "openai") {
    if (!openaiKey) {
      throw new Error("Cần nhập API Key (XAI247 / DeepSeek / OpenAI) trước để tóm tắt Lore.");
    }
  } else if (!geminiKey) {
    throw new Error("Cần nhập Gemini API Key trước để tóm tắt Lore.");
  }

  const queries = buildLoreQueryVariants(msg.title || msg.mangaKey || "", msg.altTitle || "");
  if (queries.length === 0) {
    throw new Error("Chưa nhận diện được tên truyện. Hãy nhập tên truyện tiếng Anh/Nhật/Hàn vào ô trên.");
  }
  const mangaKey = normalizeLoreKey(msg.mangaKey || queries[0]);
  const preferredModel = /gemma/i.test(settings.model || "")
    ? "gemini-flash-lite-latest"
    : settings.model || "gemini-flash-lite-latest";

  const hitSources = [];
  const rawBlocks = [];
  const seenSources = new Set();
  const discoveredAliases = new Set();
  let resolvedTitle = queries[0];
  let hasCharDetails = false;

  const absorbResult = (res) => {
    if (!res || seenSources.has(res.source)) return;
    seenSources.add(res.source);
    hitSources.push(res.source);
    rawBlocks.push(`[${res.source}]\n${res.rawText}`);
    if (res.hasCharDetails) hasCharDetails = true;
    if (res.resolvedTitle && (resolvedTitle === queries[0] || res.source === "AniList" || res.source === "MangaUpdates")) {
      resolvedTitle = res.resolvedTitle;
    }
    for (const al of res.aliases || []) {
      const cleaned = cleanMangaSearchQuery(al);
      if (cleaned && cleaned.length >= 2) discoveredAliases.add(cleaned);
    }
  };

  const runParallelSearch = async (q) => {
    const settled = await Promise.allSettled([
      fetchLoreFromAniList(q),
      fetchLoreFromMangaUpdates(q),
      fetchLoreFromMangaDex(q),
      fetchLoreFromKitsu(q),
      fetchLoreFromJikan(q),
      fetchLoreFromWikipedia(q),
    ]);
    for (const s of settled) {
      if (s.status === "fulfilled" && s.value) absorbResult(s.value);
    }
  };

  // Phase 1: Search up to 2 distinct query variants across all 6 DBs
  for (const q of queries.slice(0, 2)) {
    await runParallelSearch(q);
    if (rawBlocks.length >= 3 && hasCharDetails) break;
  }

  // Phase 2: Alias pivot if fewer than 3 sources hit OR we still lack detailed character bios
  if ((rawBlocks.length < 3 || !hasCharDetails) && discoveredAliases.size > 0) {
    const tried = new Set(queries.map((x) => normalizeLoreKey(x)));
    for (const al of Array.from(discoveredAliases).slice(0, 3)) {
      const k = normalizeLoreKey(al);
      if (!k || tried.has(k)) continue;
      tried.add(k);
      await runParallelSearch(al);
      if (rawBlocks.length >= 4 && hasCharDetails) break;
    }
  }

  const combinedRaw = rawBlocks.slice(0, 6).join("\n\n---\n\n").slice(0, 16000);
  const wantSearch =
    (msg.deepSearch ?? settings.loreDeepSearch) !== false ||
    !hasCharDetails ||
    combinedRaw.length < 2200 ||
    rawBlocks.length === 0;

  const modelCandidates = Array.from(
    new Set(["gemini-flash-latest", preferredModel, "gemini-flash-lite-latest"].filter((m) => m && !/gemma/i.test(m)))
  );

  const searchLabel =
    discoveredAliases.size > 0
      ? `${resolvedTitle} (${Array.from(discoveredAliases).slice(0, 2).join(" / ")})`
      : queries[0];

  let summary = "";
  let usedSearch = false;
  let usedOpenAiLore = false;
  const canUseGeminiSearch =
    Boolean(geminiKey) && (provider === "gemini" || settings.allowCrossFallback !== false);

  // Phase 3A: Hybrid anchored Google Search enrichment when a Gemini key is allowed
  if (wantSearch && canUseGeminiSearch) {
    for (const m of modelCandidates) {
      summary = await summarizeLoreWithGemini({
        apiKey: geminiKey,
        model: m,
        query: searchLabel,
        rawText: combinedRaw,
        useSearchGrounding: true,
      });
      if (summary) {
        usedSearch = true;
        break;
      }
    }
  }

  // Phase 3B: OpenAI-Compatible synthesis (when active provider is OpenAI-Compatible)
  if (!summary && provider === "openai" && openaiKey) {
    summary = await summarizeLoreWithOpenAi({
      baseUrl: openaiBaseUrl,
      apiKey: openaiKey,
      model: openaiModel,
      query: searchLabel,
      rawText: combinedRaw,
    });
    if (summary) usedOpenAiLore = true;
  }

  // Phase 3C: Fallback to Gemini structured DB synthesis if Search grounding failed or was disabled
  if (!summary && canUseGeminiSearch && combinedRaw.length > 0) {
    for (const m of modelCandidates) {
      summary = await summarizeLoreWithGemini({
        apiKey: geminiKey,
        model: m,
        query: resolvedTitle,
        rawText: combinedRaw,
        useSearchGrounding: false,
      });
      if (summary) break;
    }
  }

  if (!summary) {
    throw new Error(`Chưa tìm thấy Lore cho "${queries[0]}" trên 6 kho + AI. Thử nhập tên tiếng Anh đầy đủ hoặc dán tóm tắt trực tiếp.`);
  }

  const sourceParts = [...hitSources];
  if (usedSearch) sourceParts.push("Gemini Search");
  else if (usedOpenAiLore && sourceParts.length === 0) sourceParts.push("AI Lore");
  const source = sourceParts.join(" + ") || "Web";

  const saved = await saveLoreEntry(mangaKey, {
    title: resolvedTitle,
    summary,
    source,
    loreVersion: LORE_SCHEMA_VERSION,
  });
  return { ok: true, mangaKey, lore: saved };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      switch (message?.action) {
        case "GET_SETTINGS": {
          const settings = await getSettings();
          sendResponse({ ok: true, settings });
          break;
        }
        case "SAVE_SETTINGS": {
          const settings = await saveSettings(message.settings || {});
          sendResponse({ ok: true, settings });
          break;
        }
        case "TRANSLATE_IMAGE": {
          const result = await handleTranslateImage(message);
          sendResponse(result);
          break;
        }
        case "LIST_MODELS": {
          const result =
            message.provider === "openai"
              ? await handleListOpenAiModels(message.baseUrl, message.apiKey)
              : await handleListModels(message.apiKey);
          sendResponse(result);
          break;
        }
        case "GET_CACHE_STATS": {
          const stats = await getCacheStats();
          sendResponse({ ok: true, ...stats });
          break;
        }
        case "CLEAR_CACHE": {
          const result = await clearCache();
          sendResponse({ ok: true, ...result });
          break;
        }
        case "GET_LORE": {
          const lore = await getLoreEntry(message.mangaKey || "");
          sendResponse({ ok: true, lore });
          break;
        }
        case "SAVE_LORE": {
          const lore = await saveLoreEntry(message.mangaKey || "", {
            title: message.title || "",
            summary: message.summary || "",
            source: message.source || "Tự nhập",
          });
          sendResponse({ ok: true, lore });
          break;
        }
        case "DELETE_LORE": {
          await deleteLoreEntry(message.mangaKey || "");
          sendResponse({ ok: true });
          break;
        }
        case "FETCH_MANGA_LORE": {
          const result = await handleFetchMangaLore(message);
          sendResponse(result);
          break;
        }
        default:
          sendResponse({ ok: false, error: "Action không xác định" });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true;
});
