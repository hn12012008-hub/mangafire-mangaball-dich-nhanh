# MangaFire & MangaBall Dịch Nhanh (v3.4.0)

Extension dịch truyện tranh **Anh / Nhật → Tiếng Việt** trực tiếp trên trình duyệt **Brave / Chrome / Edge / Cốc Cốc** bằng **Gemini API miễn phí** — **không cần card đồ họa rời (GPU)**, nhẹ máy, tự nhận diện khung thoại thông minh.

---

## ⭐ Khuyến nghị: Đọc trên MangaFire (`https://mangafire.to/`) + Bật `Long Strip`

Mình **khuyến nghị ưu tiên đọc trên [MangaFire](https://mangafire.to/)** thay vì các web tải ảnh chậm khác vì:
- Ảnh truyện sắc nét, đa dạng ngôn ngữ (tiếng Anh & tiếng Nhật Raw).
- Trình đọc ổn định, ít quảng cáo hơn, extension đã tối ưu tự kích hoạt đúng trên các trang đọc chương (`/read/...` và `/title/.../chapter/...`) và tự bỏ qua trang chủ / trang giới thiệu.
- Tương thích song song với **[MangaBall](https://mangaball.net/)** và có thể bật thêm trên **mọi web truyện khác** chỉ bằng 1 nút trong popup.

### Cách bật `Long Strip` trên MangaFire để tiết kiệm lượt nhất
1. Mở một chương truyện trên **`https://mangafire.to/`**.
2. Bấm vào **giữa màn hình** hoặc biểu tượng **Cài đặt (`⚙`) / Menu** của trình đọc web.
3. Ở mục kiểu hiển thị trang (**Page Display / Reading Style**), chọn **`Long Strip` (Cuộn dọc)**.

### Tại sao `Long Strip` giúp tiết kiệm lượt & đọc mượt hơn?
- **1 trang dọc = đúng 1 lượt API:** tránh tình trạng web tự gộp 2 trang ngang hoặc người đọc lật qua lại làm AI khó khoanh khung/phải bấm dịch lại.
- **Kết hợp với `Dịch trước 4 trang`:** khi bạn đang đọc trang hiện tại thì 4 trang ngay bên dưới đã dịch ngầm xong → cuộn xuống hiện chữ **tức thì (0 giây chờ)**, mà nếu dừng đọc giữa chương cũng **không tốn lượt thừa** cho các trang cuối chưa xem.
- **Cấu hình tối ưu đi kèm:**
  - Tắt **Dịch hiệu ứng âm thanh (SFX)** → trả kết quả nhanh hơn và khung tranh thoáng hơn.
  - **Manga tiếng Anh:** để độ nét ảnh gửi AI ở **`896px`** (nhẹ, nhanh, rõ chữ).
  - **Manga tiếng Nhật (Kanji/Furigana nhỏ):** để **`1024px`** (chữ sắc nét, đọc chuẩn).
  - Trang đã dịch tự lưu vào **Cache (tối đa 300 trang trên máy)** — mở lại tốn **0 lượt API**.

---

## ✨ Tính năng chính

- **Mới ở v3.4.0 — Mã Set-of-Mark 2 chữ số không tuần tự (`17, 42, 83…`) + Ép thứ tự `src → vi → box_2d → id`:** triệt tiêu hẳn lỗi AI tự đếm nhầm `1→2→3` khi có khuôn mặt nhân vật nằm xen giữa, nâng ngưỡng mật độ nét chữ (loại mặt đỏ/mắt nhân vật khỏi nhãn đỏ) và siết đối chiếu chéo tọa độ.
- **Hiển thị thông minh (Hybrid):**
  - Thoại nằm trong bong bóng / hộp nền đặc → tự che chữ gốc và ghi tiếng Việt **ngay trong ô** (khớp màu nền trắng/đen, tự co gọn sát nét chữ).
  - Chữ nổi trực tiếp lên tranh vẽ, SFX, hoặc ô quá nhỏ → tự đưa ra **lề 2 bên kèm mũi tên cong** chỉ đúng chỗ để không che tranh. Di chuột vào ô chữ để làm sáng mũi tên.
- **Chính xác & bám sát ngữ cảnh:** dịch 2 bước (`src → vi`), suy luận `LOW`, `temperature: 0.1`, tách `systemInstruction`, giữ ngữ cảnh từ trang trước, không xóa nhầm 2 bong bóng gần nhau khi nhân vật nhắc lại lời nhau.
- **Nút `✨` trên thanh nổi:** khi gặp trang thoại khó/chơi chữ/hài ẩn ý, bấm `✨` để dịch lại **riêng 1 trang đó** bằng **`Gemini 3.8 Flash`** (tiết kiệm tối đa 20 lượt/ngày Free).
- **Giữ phím `Alt` để ẩn/hiện ảnh gốc** tức thì (đã chặn lỗi mất tiêu điểm menu trên Windows/Brave).
- **Công tắc BẬT / TẮT toàn cục (`OFF` badge)** & bộ lọc **bỏ qua quảng cáo** nghiêm ngặt.
- **Tự gắn `Referer` (DNR)** chống lỗi HTTP 403 khi tải ảnh CDN.
- **Hỗ trợ đa model + tự giãn nhịp RPM/TPM gói Free** (tối ưu riêng cho trần 16K TPM của Gemma 4).

---

## 🚀 Hướng dẫn cài đặt (từ GitHub)

### Bước 1: Tải mã nguồn về máy
1. Bấm nút xanh **`Code`** ở đầu trang GitHub này → chọn **`Download ZIP`**.
2. Giải nén file ZIP vào **một thư mục cố định** (ví dụ: `D:\dich-truyen-extension`) — *không xóa hoặc di chuyển thư mục này sau khi cài vì trình duyệt đọc trực tiếp từ đây*.

### Bước 2: Cài vào trình duyệt
1. Mở trang quản lý tiện ích:
   - **Brave:** `brave://extensions/`
   - **Chrome:** `chrome://extensions/`
   - **Edge:** `edge://extensions/`
   - **Cốc Cốc:** `coccoc://extensions/`
2. Bật **`Developer mode` (Chế độ nhà phát triển)** ở góc trên bên phải.
3. Bấm **`Load unpacked` (Tải tiện ích đã giải nén)** → chọn đúng thư mục vừa giải nén (nơi chứa file `manifest.json`).
4. Ghim biểu tượng **`VI`** màu tím lên thanh công cụ trình duyệt.

### Bước 3: Lấy Gemini API Key miễn phí
1. Truy cập [Google AI Studio — API Keys](https://aistudio.google.com/apikey) và đăng nhập tài khoản Google.
2. Bấm **`Create API key`** → copy mã key (bắt đầu bằng `AIza...`).
3. Bấm icon **`VI`** trên trình duyệt → dán key vào ô **Gemini API Key** → bấm **Lưu cài đặt** (hoặc **Kiểm tra Key & Tải tất cả Model**).

> **Khi cập nhật bản mới:** Tải bản mới ghi đè vào cùng thư mục cũ → mở `brave://extensions/` → bấm nút **`↻` (Reload)** → quay lại tab truyện bấm **F5**.

---

## 🧠 Bảng chọn Model (Ưu tiên từ trên xuống)

| Thứ tự | Tên trên Google AI Studio | Hạn mức Free | Khi nào nên chọn |
| :---: | :--- | :--- | :--- |
| 1 | **Gemini 3.5 Flash Lite** | ~500 lượt/ngày · 15/phút · 250K TPM | **Dùng chính hằng ngày** — nhanh, chuẩn vị trí ô thoại |
| 2 | **Gemini 3.1 Flash Lite** | +500 lượt/ngày riêng · 15/phút | Dùng ngay khi bản 3.5 hết lượt (tổng ~**1.000 lượt/ngày**) |
| 3 | **Gemma 4 31B** | 14.4K lượt/ngày · tự giãn ~6/phút | **Cày xuyên đêm** (v3.0.0 Set-of-Mark đặt chữ chuẩn vào trong ô!) |
| 4 | **Gemma 4 26B** | 14.4K lượt/ngày · tự giãn ~6/phút | Bản Gemma 4 MoE nhẹ và phản hồi nhanh hơn 31B |
| 5 | **Gemini 3.8 Flash** | ~20 lượt/ngày · 5/phút | **Mượt nhất** — khuyên dùng lẻ qua nút **`✨`** cho trang khó |
| 6 | **Gemini 3 Flash** *(và 3.6 Flash / 4 Hydrogen / Helium)* | ~20 lượt/ngày mỗi con | Dự phòng thoại khó khi 3.8 Flash hết lượt |

- *Lượt theo phút (**RPM / TPM**) tự reset sau **60 giây**; lượt theo ngày (**RPD**) tự reset khoảng **14h–15h chiều giờ Việt Nam**.*
- *Kiểm tra hạn mức thực tế:* [aistudio.google.com/rate-limit](https://aistudio.google.com/rate-limit) (đổi **Time Range** sang **1 Day**).

---

## 🎛 Phím tắt & Thanh nổi góc dưới bên phải

- **`Cả chương`:** ép tải và dịch sẵn toàn bộ các trang trong chương.
- **`A-` / `A+`:** giảm / tăng cỡ chữ ở lề 2 bên.
- **`Ẩn chữ` / giữ phím `Alt`:** xem tạm ảnh gốc.
- **`↻`:** dịch lại trang đang xem bằng model hiện tại.
- **`✨`:** dịch lại riêng trang đang xem bằng **`Gemini 3.8 Flash`**.
- **`Tắt dịch`:** tắt dịch toàn cục ngay lập tức (icon `VI` hiện chữ đỏ **`OFF`**).
- **Chuột phải vào ảnh bất kỳ:** chọn *"Dịch ảnh này sang Tiếng Việt"*.

---

## 🔒 Bảo mật & Quyền riêng tư

- Mã nguồn **không chứa bất kỳ API Key hay dữ liệu cá nhân nào**.
- API Key của bạn chỉ được lưu trên trình duyệt của bạn (`chrome.storage.sync`) và gửi trực tiếp đến API chính thức của Google (`generativelanguage.googleapis.com`).
- Không chia sẻ công khai API Key cá nhân của bạn lên mạng hoặc chụp ảnh để lộ key.

---

## 📄 Giấy phép

Phát hành theo giấy phép [MIT License](LICENSE).
