// MangaFire & MangaBall Dịch Nhanh v3.4.0 - Non-Sequential 2-Digit SoM + src->box_2d->id Ordering
"use strict";

const DEFAULT_SETTINGS = {
  settingsVersion: 5,
  globalEnabled: true,
  apiKey: "",
  model: "gemini-flash-lite-latest",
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
};

const CACHE_INDEX_KEY = "mb_cache_index";
const CACHE_PREFIX = "mb_c23_";
const LEGACY_CACHE_PREFIXES = ["mb_c22_", "mb_c21_", "mb_c20_", "mb_c19_", "mb_c18_", "mb_c17_", "mb_c16_", "mb_c15_", "mb_c14_", "mb_c13_", "mb_c12_", "mb_c11_", "mb_c10_", "mb_c9_", "mb_c8_", "mb_c7_", "mb_c6_", "mb_c5_", "mb_c4_", "mb_c3_", "mb_c2_", "mb_cache_"];
const SOM_BADGE_CODES = [
  17, 42, 83, 29, 64, 91, 38, 75, 52, 19, 86, 47,
  63, 24, 95, 31, 78, 56, 14, 89, 45, 72, 26, 68,
];
const MAX_CACHE_ENTRIES = 300;
const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
const FETCH_TIMEOUT_MS = 28000;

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
      vi: {
        type: "STRING",
        description: "Complete, natural Vietnamese translation covering 100% of src without skipping any clause.",
      },
      box_2d: {
        type: "ARRAY",
        items: { type: "INTEGER" },
        description: "[ymin, xmin, ymax, xmax] normalized 0-1000 locating the exact real text position of src in the image (generated BEFORE id).",
      },
      id: {
        type: "INTEGER",
        description: "Exact non-sequential 2-digit red badge code (e.g. 17, 42, 83) printed next to the marked box containing src, or 0 if src is not inside any red box.",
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
    required: ["src", "vi", "box_2d", "id", "k", "d", "o"],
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
  merged.autoMangafire = merged.autoMangafire !== false;
  merged.marginFontSize = Math.min(20, Math.max(11, Number(merged.marginFontSize) || 13.5));
  merged.enabledHosts = Array.isArray(merged.enabledHosts) ? merged.enabledHosts : [];
  merged.maxImageSize = Number(merged.maxImageSize) || 896;
  merged.concurrency = Math.min(4, Math.max(1, Number(merged.concurrency) || 2));
  merged.prefetchCount = Number.isFinite(Number(merged.prefetchCount))
    ? Number(merged.prefetchCount)
    : 4;
  merged.freeTierSafe = merged.freeTierSafe !== false;
  updateActionBadge(merged.globalEnabled);
  return merged;
}

async function saveSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...partial, settingsVersion: 5 };
  next.globalEnabled = next.globalEnabled !== false;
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

function makeCacheKey(sourceKey, sourceLang, includeSfx) {
  return CACHE_PREFIX + hashString(`${sourceKey}|${sourceLang}|${includeSfx ? 1 : 0}`);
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

function buildContextSection(prevContext, chapterTitle) {
  const parts = [];
  const title = String(chapterTitle || "").trim().slice(0, 140);
  if (title) {
    parts.push(`Tên truyện / chương hiện tại (tham khảo mối quan hệ nhân vật): ${title}`);
  }
  const lines = Array.isArray(prevContext)
    ? prevContext
        .map((s) => String(s || "").trim().slice(0, 160))
        .filter(Boolean)
        .slice(-12)
    : [];
  if (lines.length > 0) {
    parts.push(
      `Ngữ cảnh thoại các trang ngay trước (BẮT BUỘC giữ đồng nhất tên nhân vật, xưng hô và mạch câu nối tiếp):\n- ${lines.join("\n- ")}`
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
    ? `- CHẾ ĐỘ ĐÁNH SỐ SET-OF-MARK MÃ 2 CHỮ SỐ (QUAN TRỌNG NHẤT): Ảnh đã được vẽ sẵn ${markedCodes.length} khung nét đứt màu đỏ kèm MÃ 2 CHỮ SỐ KHÔNG TUẦN TỰ [${markedCodes.join(", ")}] quanh các bong bóng thoại nền sáng. Với MỖI câu thoại, BẮT BUỘC làm đúng thứ tự 4 bước: (1) chép nguyên văn src → (2) dịch vi → (3) tự xác định box_2d đúng vị trí thật của src trong ảnh → (4) SAU ĐÓ MỚI nhìn đúng mã 2 chữ số màu đỏ gắn ngay cạnh ô chứa src đó để ghi vào "id". TUYỆT ĐỐI KHÔNG tự đếm tuần tự 1,2,3, KHÔNG đoán mã, và TUYỆT ĐỐI KHÔNG gán mã đỏ nếu khung đỏ đó chỉ chứa mặt/mắt/tóc nhân vật, khoảng trắng hoặc SFX khi đang tắt SFX (bỏ qua mã rác đó!). Nếu src không nằm trong khung đỏ nào (ô nền đen, chữ đè trực tiếp lên tranh, ô bị cắt ở mép hoặc chữ phản ứng viết tay nhỏ như 'CLOSE!'), đặt "id": 0 và tự ghi box_2d chính xác.`
    : '- Ảnh này không có khung đỏ đánh số sẵn -> luôn đặt "id": 0 và ghi box_2d chính xác.';

  return [
    `Bạn là biên tập viên dịch thuật truyện tranh Việt Nam chuyên nghiệp, dịch từ ${lang} sang tiếng Việt.`,
    "Đọc toàn bộ khung tranh để hiểu rõ ngữ cảnh, cảm xúc, quan hệ giữa các nhân vật rồi dịch theo đúng thứ tự đọc.",
    "Trả về mảng JSON các phần tử theo đúng thứ tự trường: {src, vi, box_2d:[ymin,xmin,ymax,xmax], id, k, d, o}.",
    "Quy tắc bắt buộc:",
    somLine,
    "- QUÉT KỸ TOÀN BỘ ẢNH (mọi khung tranh, cả góc trên, góc dưới, vùng nền đen tối, trong lẫn ngoài khung đỏ): KHÔNG ĐƯỢC BỎ SÓT bất kỳ cụm chữ thoại nào, kể cả câu ngắn 2–3 từ chữ trắng viết trực tiếp trên nền đen không có viền bong bóng (đặt d=true, o=true nếu không có khung nền rõ), các câu nhắc lại lời nhân vật khác (như 'Blanked out, huh...'), và cả các chữ bình luận/phản ứng viết tay nhỏ bên cạnh nhân vật (như 'CLOSE!', 'Huh?' — đặt o=true nếu nằm đè lên tranh). Khi tắt SFX, chỉ bỏ qua tiếng động thuần túy (như 'BWOOM', 'ドクン').",
    "- Bước 1 (src): Chép ĐẦY ĐỦ 100% toàn bộ chữ gốc trong bong bóng vào trường src, KHÔNG bỏ sót bất kỳ chữ hay dòng nào.",
    "- Bước 2 (vi): Dịch TRUNG THÀNH 100% đúng ý nghĩa của src sang tiếng Việt tự nhiên. TUYỆT ĐỐI KHÔNG tự bịa câu chung chung không có trong gốc (như 'Cái gì thế này!'), KHÔNG tự né tránh hay kiểm duyệt lời thoại hài hước/ẩn ý/tiếng lóng trong truyện, và KHÔNG cắt bớt vế sau.",
    "- Với từ viết tắt, nói lắp hoặc bị ngắt giữa chừng (như 'AH--', 'O-UCH!', 'MY DI-DI-!'): phải nhìn kỹ toàn bộ khung tranh và phản ứng nhân vật để hiểu ý nghĩa gốc trong tình huống đó rồi dịch tự nhiên bằng tiếng Việt — TUYỆT ĐỐI KHÔNG phiên âm vô nghĩa hay thay bằng câu cảm thán khác.",
    "- TUYỆT ĐỐI KHÔNG dịch word-by-word (từng chữ) hay dịch cứng kiểu Google Translate; phải dịch THOÁT Ý, tự nhiên, giàu cảm xúc đúng khẩu ngữ truyện tranh Việt Nam.",
    "- GIỮ CHẶT NGỮ CẢNH & XƯNG HÔ XUYÊN SUỐT: Xác định rõ ai đang nói với ai (dựa vào đuôi bong bóng, biểu cảm, tên truyện và thoại các trang trước). BẮT BUỘC giữ nhất quán tên nhân vật và cặp xưng hô đã thiết lập (chị/em, mẹ/con, tôi/chị, cậu/tớ, tao/mày, ngươi/ta...), không tự ý đổi xưng hô giữa chừng.",
    "- Nếu một câu bị tách sang 2 bong bóng riêng biệt, dịch liền mạch theo mạch câu.",
    "- QUAN TRỌNG: Mỗi bong bóng thoại chỉ tạo ĐÚNG 1 phần tử duy nhất (TUYỆT ĐỐI KHÔNG tách 1 bong bóng thành 2 box).",
    "- Ngoại lệ với bong bóng ghép hình số 8 (2 thùy bong bóng dính cổ vào nhau, ví dụ 1 ô to nối với 1 ô phụ nhỏ như 'GOT THAT?'): hãy tách thành 2 phần tử riêng theo từng thùy (nếu có 2 nhãn đỏ riêng thì dùng đúng 2 id đó).",
    "- box_2d=[ymin,xmin,ymax,xmax] (thang 0-1000) phải ÔM SÁT ĐÚNG cụm chữ gốc bên trong bong bóng từ dòng đầu đến dòng cuối (kể cả chữ bị ngắt dòng bằng dấu gạch nối). TUYỆT ĐỐI KHÔNG vẽ khung vuông quá to tràn ra nền trời/tóc/cây cối hay lấn sang bong bóng bên cạnh. Với trang đôi nằm ngang hoặc các bong bóng xếp chồng gần nhau, kiểm tra kỹ từng box_2d và id khớp ĐÚNG với trường src của chính nó. Với chữ dọc tiếng Nhật hẹp, mở rộng chiều ngang vừa đủ phần nền sạch bên trong bong bóng nhưng không tràn qua viền.",
    "- Lưu ý khi 1 câu chia làm 2 bong bóng nối tiếp: bong bóng thứ hai thường nằm lệch hẳn sang trái/phải hoặc xuống dưới so với bong bóng đầu — TUYỆT ĐỐI KHÔNG sao chép lại id hoặc tọa độ X của bong bóng trước.",
    "- vi: chỉ chứa bản dịch tiếng Việt tự nhiên, không kèm chữ gốc.",
    '- k: "s"=thoại thường, "t"=suy nghĩ, "n"=hộp dẫn chuyện, "x"=sfx.',
    "- d: true nếu nền ngay sau chữ là màu tối/đen; false nếu nền trắng/sáng.",
    "- o: false nếu chữ nằm gọn trong bong bóng thoại hoặc hộp thoại nền đặc (trắng/đen/màu đều tính là false để thay chữ trực tiếp vào ô). CHỈ đặt o=true nếu chữ nổi trực tiếp lên nét vẽ/nhân vật không có khung nền (che vào sẽ mất tranh), là SFX, HOẶC khi KHÔNG CHẮC CHẮN chữ có nằm gọn trong ô nền đặc không (ưu tiên đưa ra lề 2 bên thay vì đè nhầm lên tranh).",
    sfxLine,
    "- Nếu ảnh không có chữ cần dịch, trả về [].",
  ].join("\n");
}

function buildUserPrompt(prevContext, forceJsonTextHint, chapterTitle, markedCodes = []) {
  const hasCodes = Array.isArray(markedCodes) && markedCodes.length > 0;
  const somNote = hasCodes
    ? `\nẢnh đã đánh mã đỏ 2 chữ số không tuần tự: [${markedCodes.join(", ")}]. Với từng câu thoại: hãy ghi src -> vi -> box_2d thật trước, RỒI MỚI đọc đúng mã id gắn sát ô đó (bỏ qua mã nằm trên mặt/khoảng trắng; không nằm trong khung đỏ nào thì đặt id=0).`
    : "";
  const jsonHint = forceJsonTextHint
    ? '\nChỉ trả về duy nhất 1 mảng JSON hợp lệ [{"src":"...","vi":"...","box_2d":[y1,x1,y2,x2],"id":17,"k":"s","d":false,"o":false}], không kèm giải thích.'
    : "";
  return (
    "Hãy chép nguyên văn (src) đầy đủ từng dòng rồi dịch chính xác, đúng ngữ cảnh khung tranh sang tiếng Việt tự nhiên (vi) cho TẤT CẢ các ô thoại trong ảnh theo đúng quy tắc hệ thống." +
    somNote +
    buildContextSection(prevContext, chapterTitle) +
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
    const userPrompt = buildUserPrompt(prevContext, !useJsonSchema, chapterTitle, markedCodes);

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
      const candidate = data?.candidates?.[0];
      if (!candidate) {
        if (data?.promptFeedback?.blockReason) return [];
        throw new Error("AI không trả về kết quả");
      }
      const text = (candidate?.content?.parts || [])
        .map((p) => p.text || "")
        .join("")
        .trim();
      if (!text) return [];
      return parseHybridItems(text);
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

function parseHybridItems(rawText) {
  let cleaned = rawText.trim();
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
      const dark = Boolean(item.d);
      const outside = Boolean(item.o) || type === "sfx";
      return { id, box_2d: [ymin, xmin, ymax, xmax], hasRealBox, src, vi, type, dark, outside };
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
    const lenA = normalizeText(a.src).length || normalizeText(a.vi).length;
    const lenB = normalizeText(b.src).length || normalizeText(b.vi).length;
    if (lenB !== lenA) return lenB - lenA;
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
      // Only union genuinely overlapping duplicate boxes (never merge separate bubbles across a gap)
      const ovIou = computeIoU(matched.box_2d, item.box_2d);
      const ovMin = overlapMinRatio(matched.box_2d, item.box_2d);
      if (ovIou > 0.20 || ovMin > 0.45) {
        const uy1 = Math.min(matched.box_2d[0], item.box_2d[0]);
        const ux1 = Math.min(matched.box_2d[1], item.box_2d[1]);
        const uy2 = Math.max(matched.box_2d[2], item.box_2d[2]);
        const ux2 = Math.max(matched.box_2d[3], item.box_2d[3]);
        if (ux2 - ux1 <= 380 && uy2 - uy1 <= 550) {
          matched.box_2d = [uy1, ux1, uy2, ux2];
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
          if (lum > 175) bgCount++;
          else if (lum < 130) inkCount++;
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
          : (lum > 175 ? 1 : lum < 130 ? 2 : 0);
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
  const minBgRatio = isDark ? 0.58 : 0.62;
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
          if (sampleEdgeBg(true, fy1) < 0.65) artEdges++;
          if (sampleEdgeBg(true, fy2) < 0.65) artEdges++;
          if (sampleEdgeBg(false, fx1) < 0.65) artEdges++;
          if (sampleEdgeBg(false, fx2) < 0.65) artEdges++;
          if (areaRatio > 0.075 || artEdges >= 2) {
            return { box_2d: resultBox, outside: true };
          }
        }

        return { box_2d: resultBox, outside: false };
      }
    }
  }

  // Fallback for halftone/textured bubbles: safe wrong-bg trim ONLY (never sweep outward!)
  let y1 = by1;
  let x1 = bx1;
  let y2 = by2;
  let x2 = bx2;
  const classify = (px, py) => {
    const cx = Math.max(0, Math.min(width - 1, px));
    const cy = Math.max(0, Math.min(height - 1, py));
    const idx = (cy * width + cx) * 4;
    const lum =
      0.2126 * fullData[idx] +
      0.7152 * fullData[idx + 1] +
      0.0722 * fullData[idx + 2];
    if (isDark) return lum < 88 ? 1 : 0;
    return lum > 178 ? 1 : 0;
  };
  const edgeBgRatioH = (px) => {
    const s1 = Math.min(y2, y1 + Math.floor((y2 - y1) * 0.12));
    const s2 = Math.max(s1, y2 - Math.floor((y2 - y1) * 0.12));
    const step = Math.max(1, Math.floor((s2 - s1) / 14));
    let tot = 0;
    let bg = 0;
    for (let y = s1; y <= s2; y += step) {
      tot++;
      if (classify(px, y) === 1) bg++;
    }
    return tot ? bg / tot : 1;
  };
  const edgeBgRatioV = (py) => {
    const s1 = Math.min(x2, x1 + Math.floor((x2 - x1) * 0.12));
    const s2 = Math.max(s1, x2 - Math.floor((x2 - x1) * 0.12));
    const step = Math.max(1, Math.floor((s2 - s1) / 14));
    let tot = 0;
    let bg = 0;
    for (let x = s1; x <= s2; x += step) {
      tot++;
      if (classify(x, py) === 1) bg++;
    }
    return tot ? bg / tot : 1;
  };
  const maxTrimX = Math.floor((x2 - x1) * 0.32);
  const maxTrimY = Math.floor((y2 - y1) * 0.32);
  let t = 0;
  while (x2 - x1 > 24 && t < maxTrimX && edgeBgRatioH(x1) < 0.22) {
    x1 += 2;
    t += 2;
    if (edgeBgRatioH(x1) >= 0.35) break;
  }
  t = 0;
  while (x2 - x1 > 24 && t < maxTrimX && edgeBgRatioH(x2) < 0.22) {
    x2 -= 2;
    t += 2;
    if (edgeBgRatioH(x2) >= 0.35) break;
  }
  t = 0;
  while (y2 - y1 > 18 && t < maxTrimY && edgeBgRatioV(y1) < 0.22) {
    y1 += 2;
    t += 2;
    if (edgeBgRatioV(y1) >= 0.35) break;
  }
  t = 0;
  while (y2 - y1 > 18 && t < maxTrimY && edgeBgRatioV(y2) < 0.22) {
    y2 -= 2;
    t += 2;
    if (edgeBgRatioV(y2) >= 0.35) break;
  }

  return {
    box_2d: [
      Math.max(0, Math.min(1000, Math.round((y1 / height) * 1000))),
      Math.max(0, Math.min(1000, Math.round((x1 / width) * 1000))),
      Math.max(0, Math.min(1000, Math.round((y2 / height) * 1000))),
      Math.max(0, Math.min(1000, Math.round((x2 / width) * 1000))),
    ],
    outside: false,
  };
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
  const queue = new Int32Array(total);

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
    const isSpeedLine =
      (cw > ch * 4.5 && ch <= 3 && cw >= 10) ||
      (ch > cw * 5.0 && cw <= 3 && ch >= 14);
    if (isLargeWall || isSpeedLine) {
      for (let k = 0; k < qt; k++) isWall[queue[k]] = 1;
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
      (ch > cw * 4.0 && cw <= 3 && ch >= 10);
    if (!isLarge && !isLine && area >= 3 && ch >= 2) {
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

    if (
      area >= 120 &&
      area <= total * 0.25 &&
      rw >= 12 &&
      rh >= 10 &&
      rw <= gw * 0.75 &&
      rh <= gh * 0.85 &&
      brightRatio >= 0.58 &&
      fillRatio >= 0.42 &&
      inkRatio >= 0.045 &&
      !(sides !== 0 && (area > total * 0.08 || sidesCount >= 2))
    ) {
      coreMeta.set(cid, {
        cid,
        bx1: Math.max(0, bx1 - rad),
        by1: Math.max(0, by1 - rad),
        bx2: Math.min(gw - 1, bx2 + rad),
        by2: Math.min(gh - 1, by2 + rad),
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

    if (inkTot < 28) continue;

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

      if (inkCells < 26 || tMxX - tMnX < 6 || tMxY - tMnY < 5) continue;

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

      if (actRows < 2 || transTot < 22) continue;
      if (!(transTot / actRows >= 4.6 || (actRows <= 6 && transTot >= 22))) continue;

      passingBlobs.push({
        inkCells,
        transTot,
        actRows,
        tMnX: bx1 + tMnX,
        tMnY: by1 + tMnY,
        tMxX: bx1 + tMxX,
        tMxY: by1 + tMxY,
      });
    }

    if (passingBlobs.length === 0) continue;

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
            if (oCx < bCx) clipX1 = Math.max(clipX1, Math.floor((o.tMxX + b.tMnX) / 2));
            else clipX2 = Math.min(clipX2, Math.ceil((b.tMxX + o.tMnX) / 2));
            if (oCy < bCy) polyY1 = Math.max(polyY1, Math.floor((o.tMxY + b.tMnY) / 2));
            else polyY2 = Math.min(polyY2, Math.ceil((b.tMxY + o.tMnY) / 2));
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
        polyY1 = Math.min(polyY1, b.tMnY - 1);
        polyY2 = Math.max(polyY2, b.tMxY + 1);
      }

      // Clamp polygon tightly around the actual text blob so blank white slabs are never painted far from text
      const textW = Math.max(8, b.tMxX - b.tMnX + 1);
      const textH = Math.max(8, b.tMxY - b.tMnY + 1);
      const maxPadY = Math.max(12, Math.round(textH * 0.45));
      const maxPadX = Math.max(10, Math.round(textW * 0.40));
      polyY1 = Math.max(polyY1, b.tMnY - maxPadY);
      polyY2 = Math.min(polyY2, b.tMxY + maxPadY);
      clipX1 = Math.max(clipX1, b.tMnX - maxPadX);
      clipX2 = Math.min(clipX2, b.tMxX + maxPadX);

      // Inset 1 grid cell (~2px) inside artist's black border so outline stays 100% crisp
      polyY1 = Math.max(by1 + 1, Math.min(gh - 2, polyY1 + 1));
      polyY2 = Math.min(by2 - 1, Math.max(polyY1 + 4, polyY2 - 1));

      // Seed-outward contour scan across 7 rows prevents bridging concave L-shapes or grey gaps
      const sampleFracs = [0.06, 0.20, 0.35, 0.50, 0.65, 0.80, 0.94];
      const seedX = Math.max(clipX1, Math.min(clipX2, Math.round((b.tMnX + b.tMxX) / 2)));
      const leftPts = [];
      const rightPts = [];
      let pMinX = gw;
      let pMaxX = 0;

      for (let si = 0; si < sampleFracs.length; si++) {
        const gy = Math.max(by1, Math.min(by2, Math.round(polyY1 + (polyY2 - polyY1) * sampleFracs[si])));
        const gRow = gy * gw;
        const lRow = (gy - by1) * lw;
        const isInsideCell = (gx) => Boolean(regId[gRow + gx] === rCid || ink[lRow + (gx - bx1)]);

        let cx0 = -1;
        if (isInsideCell(seedX)) {
          cx0 = seedX;
        } else {
          const sLo = Math.max(clipX1, b.tMnX - 2);
          const sHi = Math.min(clipX2, b.tMxX + 2);
          for (let d = 1; d <= sHi - sLo; d++) {
            if (seedX - d >= sLo && isInsideCell(seedX - d)) { cx0 = seedX - d; break; }
            if (seedX + d <= sHi && isInsideCell(seedX + d)) { cx0 = seedX + d; break; }
          }
        }

        let sl = -1;
        let sr = -1;
        if (cx0 !== -1) {
          sl = cx0;
          while (sl > clipX1 && isInsideCell(sl - 1)) sl--;
          sr = cx0;
          while (sr < clipX2 && isInsideCell(sr + 1)) sr++;
        }

        if (sl === -1 || sr - sl < 4) {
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

      // Generous safe inner text_box inside tall bubbles/narration boxes so Vietnamese never feels cramped
      const padT = 2;
      let tx1 = Math.max(pMinX + 1, b.tMnX - padT);
      let tx2 = Math.min(pMaxX - 1, b.tMxX + padT);
      let ty1 = Math.max(polyY1 + 1, b.tMnY - padT);
      let ty2 = Math.min(polyY2 - 1, b.tMxY + padT);
      const midRowSpan = rightPts[3][0] - leftPts[3][0];

      let safeTopIdx = 3;
      let safeBotIdx = 3;
      const minSafeSpan = Math.max(8, midRowSpan * 0.72);
      for (let si = 0; si < leftPts.length; si++) {
        if (rightPts[si][0] - leftPts[si][0] >= minSafeSpan) {
          safeTopIdx = si;
          break;
        }
      }
      for (let si = leftPts.length - 1; si >= 0; si--) {
        if (rightPts[si][0] - leftPts[si][0] >= minSafeSpan) {
          safeBotIdx = si;
          break;
        }
      }
      const safeY1 = Math.max(polyY1 + 1, leftPts[safeTopIdx][1]);
      const safeY2 = Math.min(polyY2 - 1, leftPts[safeBotIdx][1]);
      if (safeY2 > safeY1 + 6 && ty2 - ty1 < (safeY2 - safeY1) * 0.76) {
        const expY = Math.round(((safeY2 - safeY1) * 0.86 - (ty2 - ty1)) / 2);
        if (expY > 0) {
          ty1 = Math.max(safeY1, ty1 - expY);
          ty2 = Math.min(safeY2, ty2 + expY);
        }
      }

      let safeL = -1;
      let safeR = Infinity;
      for (let si = 0; si < leftPts.length; si++) {
        const ry = leftPts[si][1];
        if (ry >= ty1 && ry <= ty2) {
          if (leftPts[si][0] + 1 > safeL) safeL = leftPts[si][0] + 1;
          if (rightPts[si][0] - 1 < safeR) safeR = rightPts[si][0] - 1;
        }
      }
      if (safeL === -1 || safeR <= safeL + 6) {
        safeL = leftPts[3][0] + 1;
        safeR = rightPts[3][0] - 1;
      }
      if (safeR > safeL + 6) {
        if (tx2 - tx1 < (safeR - safeL) * 0.82) {
          const expX = Math.round(((safeR - safeL) * 0.9 - (tx2 - tx1)) / 2);
          if (expX > 0) {
            tx1 = Math.max(safeL, tx1 - expX);
            tx2 = Math.min(safeR, tx2 + expX);
          }
        }
        tx1 = Math.max(safeL, tx1);
        tx2 = Math.min(safeR, tx2);
      }
      if (tx2 <= tx1 + 4) { tx1 = pMinX + 1; tx2 = pMaxX - 1; }
      if (ty2 <= ty1 + 4) { ty1 = polyY1 + 1; ty2 = polyY2 - 1; }

      const text_box = [
        Math.max(0, Math.min(1000, Math.round(((ty1 * 2) / height) * 1000))),
        Math.max(0, Math.min(1000, Math.round(((tx1 * 2) / width) * 1000))),
        Math.max(0, Math.min(1000, Math.round((((ty2 + 1) * 2) / height) * 1000))),
        Math.max(0, Math.min(1000, Math.round((((tx2 + 1) * 2) / width) * 1000))),
      ];

      candidates.push({ box_2d, text_box, poly, transTot: b.transTot });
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

    if (ic < 60 || gSet.size < 5 || tMxX - tMnX < 12 || tMxY - tMnY < 8) continue;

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
    if (ar < 5 || tt < 36 || tt / ar < 3.5) continue;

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
    if (hTot === 0 || hW / hTot < 0.72) continue;

    const py1 = Math.max(0, tMnY - 3);
    const py2 = Math.min(gh - 1, tMxY + 3);
    const cx1 = Math.max(0, tMnX - 4);
    const cx2 = Math.min(gw - 1, tMxX + 4);
    const seedX = Math.max(cx1, Math.min(cx2, Math.round((tMnX + tMxX) / 2)));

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
        sl = Math.max(cx1, tMnX - 1);
        sr = Math.min(cx2, tMxX + 1);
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

    const tx1 = Math.max(pMinX + 1, tMnX - 2);
    const tx2 = Math.min(pMaxX - 1, tMxX + 2);
    const ty1 = Math.max(py1 + 1, tMnY - 2);
    const ty2 = Math.min(py2 - 1, tMxY + 2);
    const text_box = [
      Math.max(0, Math.min(1000, Math.round(((ty1 * 2) / height) * 1000))),
      Math.max(0, Math.min(1000, Math.round(((tx1 * 2) / width) * 1000))),
      Math.max(0, Math.min(1000, Math.round((((ty2 + 1) * 2) / height) * 1000))),
      Math.max(0, Math.min(1000, Math.round((((tx2 + 1) * 2) / width) * 1000))),
    ];

    candidates.push({ box_2d, text_box, poly, transTot: tt });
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

  return kept.map((item, idx) => ({
    id: SOM_BADGE_CODES[idx] ?? (idx + 101),
    box_2d: item.box_2d,
    text_box: item.text_box,
    poly: item.poly,
  }));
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
    const [ymin, xmin, ymax] = b.box_2d;
    const bx1 = Math.floor((xmin / 1000) * width) - 2;
    const by1 = Math.floor((ymin / 1000) * height) - 2;
    const by2 = Math.ceil((ymax / 1000) * height) + 2;

    const px = Math.max(2, Math.min(width - pillW - 2, bx1));
    let py = by1 - pillH - 2;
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
  if (!settings.apiKey || !settings.apiKey.trim()) {
    throw new Error("Chưa nhập API Key. Bấm icon VI trên thanh công cụ để cài đặt.");
  }

  const imageUrl = msg.imageUrl || "";
  const dataUrl = msg.dataUrl || "";
  const overrideModel = msg.overrideModel ? String(msg.overrideModel).trim() : "";
  const forceRefresh = Boolean(msg.forceRefresh) || Boolean(overrideModel);
  const dataUrlFingerprint = dataUrl
    ? `${dataUrl.length}:${dataUrl.slice(0, 400)}:${dataUrl.slice(Math.floor(dataUrl.length * 0.4), Math.floor(dataUrl.length * 0.4) + 400)}:${dataUrl.slice(-400)}`
    : "";
  const cacheSourceKey =
    imageUrl && !imageUrl.startsWith("data:") ? imageUrl : dataUrlFingerprint;
  const canCache = Boolean(cacheSourceKey && !imageUrl.startsWith("blob:"));
  const cacheKey = canCache
    ? makeCacheKey(cacheSourceKey, settings.sourceLang, settings.includeSfx)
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

    // Slightly taller slices save RPD quota on long Manhwa strips while keeping text sharp
    const slices = [];
    if (origH > origW * 2.0) {
      const chunkH = Math.round(origW * 1.85);
      const overlap = Math.round(origW * 0.12);
      let y = 0;
      while (y < origH) {
        const h = Math.min(chunkH, origH - y);
        slices.push({ sy: y, sh: h });
        if (y + h >= origH) break;
        y += Math.max(1, chunkH - overlap);
      }
    } else {
      slices.push({ sy: 0, sh: origH });
    }

    const prevContext = Array.isArray(msg.prevContext) ? msg.prevContext : [];
    const chapterTitle = typeof msg.chapterTitle === "string" ? msg.chapterTitle.trim().slice(0, 140) : "";
    const maxDim = settings.maxImageSize;
    const apiKeyTrimmed = settings.apiKey.trim();
    const modelName = overrideModel || settings.model || "gemini-flash-lite-latest";
    const isGemmaModel = /gemma/i.test(modelName);
    const effectiveMaxDim = origW > origH * 1.15 ? Math.max(maxDim, 1280) : maxDim;
    const sliceConcurrency = settings.freeTierSafe ? 2 : 3;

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
      const bubbleById = new Map(detectedBubbles.map((b) => [b.id, b]));
      const uploadCanvas =
        detectedBubbles.length > 0 ? drawSetOfMarkOverlay(canvas, tw, th, detectedBubbles) : canvas;

      const jpegBlob = await uploadCanvas.convertToBlob({ type: "image/jpeg", quality: 0.82 });
      const arrayBuf = await jpegBlob.arrayBuffer();
      const base64Image = bytesToBase64(new Uint8Array(arrayBuf));

      const sliceItems = await callGeminiMargin({
        apiKey: apiKeyTrimmed,
        model: modelName,
        sourceLang: settings.sourceLang,
        includeSfx: settings.includeSfx,
        prevContext,
        chapterTitle,
        base64Image,
        mimeType: "image/jpeg",
        freeTierSafe: settings.freeTierSafe,
        markedCodes: detectedBubbles.map((b) => b.id),
      });

      const usedIds = new Set();
      const mapY = (yNorm) =>
        Math.max(0, Math.min(1000, Math.round(((slice.sy + (yNorm / 1000) * slice.sh) / origH) * 1000)));
      const mapX = (xNorm) => Math.max(0, Math.min(1000, Math.round(xNorm)));

      const isSpatiallyConsistent = (aiBox, bBox) => {
        if (computeIoU(aiBox, bBox) > 0.05 || overlapMinRatio(aiBox, bBox) > 0.15) {
          return true;
        }
        const aiCx = (aiBox[1] + aiBox[3]) / 2;
        const aiCy = (aiBox[0] + aiBox[2]) / 2;
        const bCx = (bBox[1] + bBox[3]) / 2;
        const bCy = (bBox[0] + bBox[2]) / 2;
        const bW = Math.max(1, bBox[3] - bBox[1]);
        const bH = Math.max(1, bBox[2] - bBox[0]);
        return (
          Math.abs(aiCx - bCx) <= Math.max(85, bW * 0.70) &&
          Math.abs(aiCy - bCy) <= Math.max(85, bH * 0.70)
        );
      };

      return sliceItems.map((item) => {
        let cand =
          item.id > 0 && !usedIds.has(item.id) && bubbleById.has(item.id)
            ? bubbleById.get(item.id)
            : null;

        if (!isGemmaModel && item.hasRealBox) {
          // Reject cross-panel hallucinated IDs
          if (cand && !isSpatiallyConsistent(item.box_2d, cand.box_2d)) {
            cand = null;
          }
          // Auto-heal when AI returned id=0 or a wrong ID but box_2d clearly lands on a detected bubble
          if (!cand && !item.outside && item.type !== "sfx" && detectedBubbles.length > 0) {
            let bestBubble = null;
            let bestMinOv = 0;
            let bestIoU = 0;
            for (const b of detectedBubbles) {
              if (usedIds.has(b.id)) continue;
              const minOv = overlapMinRatio(item.box_2d, b.box_2d);
              const iou = computeIoU(item.box_2d, b.box_2d);
              if (minOv > bestMinOv || (minOv === bestMinOv && iou > bestIoU)) {
                bestMinOv = minOv;
                bestIoU = iou;
                bestBubble = b;
              }
            }
            if (bestBubble && (bestMinOv >= 0.38 || bestIoU >= 0.22)) {
              cand = bestBubble;
            }
          }
        }

        const matchedBubble = cand;

        let activeBox = item.box_2d;
        let textBox = null;
        let poly = null;
        let isOutside = item.outside;

        if (matchedBubble) {
          usedIds.add(matchedBubble.id);
          // SoM exact match works accurately for BOTH Gemini AND Gemma 4!
          activeBox = matchedBubble.box_2d;
          textBox = matchedBubble.text_box;
          poly = matchedBubble.poly;
          isOutside = item.type === "sfx" ? true : false;
        } else if (isGemmaModel) {
          isOutside = true;
        } else if (!isOutside && fullData) {
          const verified = validateBubbleBox(fullData, tw, th, item.box_2d, item.dark);
          activeBox = verified.box_2d;
          isOutside = verified.outside;
          if (!isOutside) {
            const fitted = expandBoxToBubble(fullData, tw, th, activeBox, item.dark);
            activeBox = fitted.box_2d;
            isOutside = fitted.outside;
          }
        }

        const sampleBox = matchedBubble ? matchedBubble.text_box : activeBox;
        const colors = isOutside
          ? {
              bgColor: item.dark ? "#0a0a0c" : "#ffffff",
              textColor: item.dark ? "#f8fafc" : "#111111",
            }
          : sampleBubbleColors(ctx, tw, th, sampleBox, item.dark);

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
          dark: item.dark,
          outside: isOutside,
          bgColor: colors.bgColor,
          textColor: colors.textColor,
        };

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

    if (cacheKey) {
      await setCache(cacheKey, finalItems);
    }

    return {
      ok: true,
      items: finalItems,
      cached: false,
      elapsedMs: Math.round(performance.now() - startedAt),
      sliceCount: slices.length,
    };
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
          const result = await handleListModels(message.apiKey);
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
        default:
          sendResponse({ ok: false, error: "Action không xác định" });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true;
});
