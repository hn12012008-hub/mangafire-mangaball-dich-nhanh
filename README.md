# MangaFire & MangaBall Dịch Nhanh (v4.2.2 · PC Studio)

Extension dịch truyện tranh **Anh / Nhật → Tiếng Việt** trực tiếp trên trình duyệt **Brave / Chrome / Edge / Cốc Cốc** (chuyên biệt cho **PC**) — hỗ trợ song song **Google Gemini** và **OpenAI-Compatible** (**XAI247**, **DeepSeek V4.1 Flash**, **OpenRouter** hoặc Gateway tùy chỉnh), không cần GPU rời, tự tra cứu Lore 7 nguồn và giao diện **Obsidian Glass Studio**.

---

## ✨ Tính năng nổi bật ở v4.2.2

- **Hỗ trợ 2 nhà cung cấp (Dual-Provider) & Tự dự phòng 2 Key:**
  - Lưu độc lập key **Google Gemini** và key **XAI247 / DeepSeek / OpenRouter** — chuyển qua lại không mất cấu hình.
  - Mặc định khi nhập cả 2 key, extension **tự dự phòng chéo** khi gặp `429`/hết lượt/hết credit/timeout hoặc bị Gemini chặn ảnh (`PROHIBITED_CONTENT`).
  - Có ô tích **`Dùng 2 Key tự dự phòng`** để bật/tắt bất kỳ lúc nào: bỏ tích nếu chỉ muốn dùng **duy nhất 1 API đang chọn** (kể cả khi tìm Lore).
  - Tự động tắt `thinking` (`enable_thinking: false`, `thinking: { type: "disabled" }`) cho `deepseek-v4.1-flash` để xuất JSON nhanh và đầy đủ, không bị cắt do `reasoning_content` (tự bỏ tham số nếu gặp gateway không hỗ trợ).
- **2 chế độ hiển thị chuyển tức thì (0 tốn API):**
  - **`Chĩa: Tắt` (Mặc định — Chỉ chèn chữ):** bóng thoại chuẩn dùng mặt nạ đa giác `polygon` khít khung; các ô khó / chữ trên nền / SFX tự tạo **nhãn nổi bo tròn (`.mb-vi-inline-float`)** đúng màu sáng/tối, tự né bóng thoại chuẩn và tự giãn nhẹ để không cắt chữ — không vẽ mũi tên chĩa lề.
  - **`Chĩa: Bật` (Thẻ chĩa lề cho ô dịch khó):** chỉ giữ trong tranh các bóng thoại đã khớp `polygon` rõ ràng và đủ chỗ; các ô khó / chữ trên nền / SFX được đẩy gọn ra thẻ lề 2 bên kèm mũi tên SVG.
- **Khớp ô thoại chính xác & chống rung khi cuộn:**
  - Đánh dấu Set-of-Mark **ID-First**, lọc tia vỡ starburst, tự căn mật độ chữ chống trượt ô dọc (`pageDensity`), neo `position: absolute` bám khung mượt khi cuộn, kẹp thẻ lề trong khung nhìn thực tế.
- **Tự tìm Lore 7 nguồn song song (Auto-Lore):**
  - Tự truy vấn **AniList, MangaUpdates, MangaDex, Kitsu, MyAnimeList (Jikan), Wikipedia** và **Gemini Search Grounding** (nếu được phép), tổng hợp **bảng xưng hô 2 chiều** & hồ sơ ngoại hình nhân vật, lưu vĩnh viễn 1 lần/bộ.
- **Giao diện Obsidian Glass Studio 3 tab:**
  - Gọn gàng với **Chính · Lore · Nâng cao**, kèm 3 nút cấu hình nhanh (`Manhwa` / `Manga Nhật` / `Dịch mượt` hoặc `Siêu nét`) hiển thị đầy đủ trên cả 2 nhà cung cấp.

---

## ⭐ Khuyến nghị: Đọc trên MangaFire (`https://mangafire.to/`) + Bật `Long Strip`

1. Mở chương truyện trên **`https://mangafire.to/`**.
2. Bấm vào **giữa màn hình** hoặc biểu tượng **Cài đặt (`⚙`)** → chọn kiểu hiển thị **`Long Strip` (Cuộn dọc)**.
3. Kết hợp **`Dịch trước 4 trang`** + tắt **SFX** + để **`896px`** (Anh) / **`1024px`** (Nhật) → cuộn tới đâu hiện chữ ngay (0 giây chờ), tiết kiệm lượt/token nhất.

---

## 🚀 Hướng dẫn cài đặt (PC)

1. Mở **`brave://extensions/`** (hoặc `chrome://extensions/`, `edge://extensions/`, `coccoc://extensions/`).
2. Bật **`Developer mode` (Chế độ nhà phát triển)** ở góc trên phải.
3. Bấm **`Load unpacked` (Tải tiện ích đã giải nén)** → chọn **đúng thư mục chứa file `manifest.json`**.
4. Ghim icon **`VI`** lên thanh công cụ → mở popup → chọn 1 trong 2 cách cấu hình bên dưới → bấm **Lưu cài đặt**.

> **Khi cập nhật bản mới:** vào trang quản lý tiện ích → bấm **`↻` (Reload)** → quay lại tab truyện nhấn **F5**.

### Cách A: Dùng Google Gemini (Miễn phí)
- Lấy API Key tại [aistudio.google.com/apikey](https://aistudio.google.com/apikey) (`AIza...`).
- Trong popup tab **Chính**, chọn **`✨ Google Gemini`** → dán key → bấm **Kiểm tra Key & Tải tất cả Model**.

### Cách B: Dùng XAI247 / DeepSeek V4.1 Flash (OpenAI-Compatible)
- Lấy API Key tại [xai247.xyz/dashboard/keys](https://xai247.xyz/dashboard/keys).
- Trong popup tab **Chính**, chọn **`⚡ XAI247 / DeepSeek`** → bấm nút nhanh **`XAI247`** (tự điền Base URL `https://xai247.xyz/v1` và model `deepseek-v4.1-flash`).
- Dán API Key → bấm **Kiểm tra Key & Tải Model** (có thể chọn `deepseek-v4.1-flash` hoặc `deepseek-v4.1-flash-1214` từ dropdown) → bấm **Lưu cài đặt**.
- Nếu dùng DeepSeek gốc hoặc OpenRouter, bấm nút nhanh tương ứng (**`DeepSeek`** / **`OpenRouter`**).

> **Dùng 1 API hay 2 API:** Dán cả 2 key sẽ tự hiện khung **`Dùng 2 Key tự dự phòng`**. Giữ tích (✓) để tự cứu khi 429/chặn ảnh và dùng Gemini Search tìm Lore; **bỏ tích** nếu chỉ muốn gọi đúng 1 nhà cung cấp & 1 model đang chọn.

---

## 🧠 Bảng chọn Model gợi ý

| Nhà cung cấp | Model khuyên dùng | Hạn mức / Ghi chú |
| :--- | :--- | :--- |
| **Google Gemini** | `Gemini 3.5 Flash Lite` | ~500 lượt/ngày · 15/phút — dùng chính hằng ngày |
| **Google Gemini** | `Gemini 3.1 Flash Lite` | +500 lượt/ngày riêng khi bản 3.5 hết lượt |
| **Google Gemini** | `Gemma 4 31B / 26B` | ~14.4K lượt/ngày — cày xuyên đêm (bật Giãn nhịp Free) |
| **Google Gemini** | `Gemini 3.8 Flash` | ~20 lượt/ngày — dịch lẻ trang khó qua nút **`✨`** |
| **XAI247** | `deepseek-v4.1-flash` / `deepseek-v4.1-flash-1214` | Hỗ trợ Vision đọc ảnh, nhanh, ít bị chặn ảnh nhạy cảm |
| **DeepSeek gốc** | `deepseek-flash` | Base URL `https://api.deepseek.com/v1` |

---

## 🎛 Thanh điều khiển nổi (Góc dưới phải)

- **`Cả chương`:** ép dịch sẵn toàn bộ trang trong chương.
- **`A-` / `A+`:** chỉnh cỡ chữ thẻ lề (không làm bé chữ trong bong bóng thoại).
- **`Ẩn` / giữ `Alt`:** xem tạm ảnh gốc.
- **`Chĩa: Tắt` / `Chĩa: Bật`:** chuyển tức thì giữa **Chỉ chèn chữ** và **Bật thẻ chĩa ra cho ô dịch khó** (không tốn lượt API).
- **`↻`:** dịch lại trang đang xem · **`✨`:** dịch lại riêng trang đang xem (khi dùng Gemini sẽ gọi `Gemini 3.8 Flash`).
- **`Tắt`:** tắt dịch toàn cục · **`—`:** thu gọn thành nút tròn `VI`.

---

## 🔒 Bảo mật

- Mã nguồn **không chứa bất kỳ API Key nào**.
- Key chỉ lưu cục bộ trong `chrome.storage.sync` trên trình duyệt của bạn và gửi trực tiếp tới endpoint AI bạn chọn (`generativelanguage.googleapis.com`, `xai247.xyz`, `api.deepseek.com`, `openrouter.ai`, hoặc Gateway tùy chỉnh).
- Tuyệt đối không đăng API Key cá nhân lên GitHub hoặc chia sẻ công khai.
