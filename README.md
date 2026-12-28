# DuckView

Extension xem, sửa và quản lý nhiều định dạng file trực tiếp trong **Antigravity IDE**, **VS Code**, **Cursor** và **Windsurf** — chạy offline hoàn toàn, không cần cài Microsoft Office.

## Tác dụng chính

- Mở và chỉnh sửa nhanh tài liệu, bảng tính, slide, PDF, database, file nén, media… ngay trong tab IDE.
- **Chế độ Đọc trước (`Read-First`) & Hot Exit:** mọi file luôn mở ở chế độ **👁 Xem** trước; muốn sửa bấm **✏ Sửa** (hỏi xác nhận 1 lần mỗi tab, tính năng ghi đang gắn nhãn **Beta** và đã hỗ trợ **Hot Exit** khôi phục bản nháp chưa lưu khi mở lại IDE).
- Hỗ trợ giao diện **Sáng / Tối / Theo IDE** (đổi ngay trên thanh công cụ, đồng bộ mọi tab).
- Lưu an toàn (`Ctrl+S`), tự sao lưu `.bak` nguyên tử lần đầu; file đời cũ (`.xls`, `.doc`, `.ppt`) gợi ý **Save As** sang định dạng mới (`.xlsx`, `.docx`, `.pptx`) để giữ nguyên file gốc.
- Hỗ trợ **Copy Safe Markdown** (kể cả bảng DB) với khung chống Prompt Injection để gửi dữ liệu cho AI an toàn.
- Bảo mật sẵn: chặn mã độc nhúng (XSS, XXE, Zip Bomb, tracking pixel trong email) và tự chuyển chỉ đọc ở workspace chưa tin cậy.

## Các định dạng file hỗ trợ

| Nhóm file | Định dạng | Thao tác |
| :--- | :--- | :--- |
| **Excel / Bảng tính** | `.xlsx`, `.xlsm`, `.xls`, `.xlsb`, `.ods`, `.csv`, `.tsv`, `.parquet` | Xem đẹp như Excel, sửa ô, thêm/xóa dòng–cột–sheet, sắp xếp, tìm & thay thế, lọc nhanh, lưu `.xlsx`/`.csv`/`.tsv` |
| **Word / Văn bản** | `.docx`, `.docm`, `.doc`, `.odt`, `.rtf` | Đọc sạch, soạn thảo (B/I/U, H1/H2, List, Bảng), xem layout gốc, lưu `.docx`/`.rtf` |
| **PowerPoint / Slide** | `.pptx`, `.pptm`, `.ppt`, `.odp` | Xem/sửa tiêu đề, nội dung, ghi chú diễn giả, ảnh, thêm/nhân bản/xóa/đổi thứ tự slide, **Present Mode**, lưu `.pptx` |
| **PDF** | `.pdf` | Xem trang (hỗ trợ **nhập mật khẩu PDF** trong bộ nhớ), zoom, xoay, đổi thứ tự, xóa trang, thêm ghi chú, tách trang ra PDF mới |
| **Cơ sở dữ liệu (Workbench)** | `.sqlite`, `.sqlite3`, `.db`, `.s3db`, `.sql` (MySQL/MariaDB, SQLite & PostgreSQL dump) | Xem kiểu phpMyAdmin: **Overview** (phiên bản, encoding, page/journal, Integrity & FK Check), **Structure** (TABLE/VIEW, PK/FK/Index/Trigger, DDL, tạo/xóa bảng & cột khi sửa), **Browse** (rowid / PK, validate `+ Thêm dòng`, cảnh báo 0 dòng & trigger/tab song song, Copy Safe MD), **ERD Designer** (kéo thả, zoom/pan, tìm bảng, highlight khóa ngoại, Auto Layout cho 60+ bảng), **SQL** (giới hạn 500 dòng + nút **Cancel** thật trong worker). Tự khóa chỉ đọc nếu phát hiện `-wal`/`-journal`/`-shm` hoạt động |
| **File nén** | `.zip`, `.jar`, `.war`, `.ipa`, `.whl`, `.vsix`, `.tar`, `.gz`, `.tgz` | Xem trước file bên trong (hỗ trợ **nhập mật khẩu giải mã ZIP: ZipCrypto & AES-128/192/256** ngay trong bộ nhớ), thêm/đổi tên/xóa/giải nén an toàn |
| **Gói app Android** | `.xapk`, `.apkm`, `.apks`, `.aab`, `.apk` | Hiện thẻ thông tin app (icon, tên, package, version, SDK, permissions, split APK, OBB), duyệt & xem trước file con |
| **File mã hóa** | `.gpg`, `.pgp`, `.asc`, `.age`, `.kdbx`, `.kdb`, `.enc`, `.aes`, `.vault` | Kiểm tra header mã hóa (OpenPGP, age, KeePass), thanh **Shannon Entropy** & nút mở Hex Viewer |
| **Sách & Notebook** | `.epub`, `.ipynb` | Đọc chương EPUB trong iframe cô lập, xem cell/output Jupyter Notebook |
| **Ảnh, Âm thanh & Video** | `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.avif`, `.bmp`, `.ico`, `.tiff`, `.tif`, `.mp3`, `.wav`, `.ogg`, `.flac`, `.m4a`, `.aac`, `.mp4`, `.webm`, `.mov`, `.mkv` | Zoom ảnh + xem EXIF/GPS, phát audio/video trực tiếp (chỉnh tốc độ `0.5×–2×`) |
| **Font chữ** | `.ttf`, `.otf`, `.woff`, `.woff2` | Gõ thử tiếng Việt đủ cỡ, bảng glyph Unicode, metadata font |
| **Email, Lịch & Danh bạ** | `.eml`, `.ics`, `.vcf` | Xem email (chặn tracking pixel mặc định), danh sách đính kèm, thẻ sự kiện & danh bạ |
| **Chứng chỉ bảo mật** | `.pem`, `.crt`, `.cer`, `.der`, `.p12`, `.pfx` | Xem Subject, Issuer, hạn dùng, SAN, fingerprint SHA-256 |
| **Vector & Văn bản** | `.svg`, `.xml`, `.json`, `.yaml`, `.yml`, `.txt`, `.log`, `.md`, `.ini`, `.toml`, `.html`, `.htm` | Tự nhận diện encoding (UTF-8, UTF-16, Windows-1252, Shift-JIS…), xem SVG cô lập an toàn, sửa trực tiếp |
| **Mọi file nhị phân lạ** | `*` (mọi đuôi file) | Chunked Hex Viewer/Editor, Data Inspector, trích strings, Shannon Entropy, patch byte trực tiếp |

## Cài đặt nhanh qua Terminal trong IDE

Mở Terminal ngay trong **Antigravity IDE / VS Code / Cursor / Windsurf** rồi dán **1 dòng** (tự tìm đúng vị trí cài IDE trên mọi máy, tự tải bản mới nhất):

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/Duckkiru/duckview/main/install.ps1 | iex
```

### macOS / Linux

```bash
curl -fsSL https://raw.githubusercontent.com/Duckkiru/duckview/main/install.sh | bash
```

Cài xong nhấn `Ctrl+Shift+P` → **Developer: Reload Window**, DuckView sẽ tự hiện trong mục **Extensions**.

### Cài từ file `.vsix` trên máy

```powershell
# Windows (tự dò mọi IDE đang có)
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

```bash
# macOS / Linux
chmod +x ./scripts/install.sh && ./scripts/install.sh
```

## Build từ mã nguồn

```bash
npm ci
npm run package
```

## Tác giả & Bản quyền

- **Tác giả:** [Duckkiru](https://github.com/Duckkiru)
- **Repository:** [github.com/Duckkiru/duckview](https://github.com/Duckkiru/duckview)
- **Giấy phép:** Độc quyền — **All Rights Reserved** (xem [LICENSE](LICENSE)). Chỉ cho phép tải và sử dụng bản chính thức nguyên bản; không được sửa đổi, phân phối lại hoặc bán khi chưa có sự đồng ý bằng văn bản của tác giả. Các thư viện bên thứ ba vẫn theo giấy phép riêng tại [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).
