# DuckView

> [!NOTE]
> **Trạng thái dự án — Đang trong giai đoạn xây dựng & thử nghiệm (Preview / Active Development):**
> Extension hiện vẫn đang được tiếp tục phát triển, tối ưu giao diện và hoàn thiện tính năng. Một số chức năng (đặc biệt là chế độ chỉnh sửa trực tiếp) có thể thay đổi giữa các phiên bản hoặc còn lỗi nhỏ chưa lường trước. Hãy giữ bản sao lưu với các file quan trọng và báo lỗi / góp ý trực tiếp qua [GitHub Issues](https://github.com/Duckkiru/duckview/issues).

Extension xem, sửa và quản lý nhiều định dạng file trực tiếp trong **Antigravity IDE**, **VS Code**, **Cursor** và **Windsurf** — chạy offline hoàn toàn, không cần cài Microsoft Office.

## Tác dụng chính

- Mở và chỉnh sửa nhanh tài liệu, bảng tính, slide, PDF, database, file nén, media… ngay trong tab IDE.
- **Tìm kiếm & lọc toàn diện (`Ctrl+F`):** đồng bộ trên mọi định dạng (Excel, SQLite, SQL Dump, ERD, Word, PDF, Slide, EPUB, Email, Notebook, Text/SVG, Archive/XAPK, Hex & Font) — hỗ trợ tìm **tiếng Việt không dấu**, `|` (HOẶC), `-` (loại trừ), `"cụm từ"`, `Aa` (chính xác), `.*` (Regex an toàn), tô sáng `<mark>` và nhảy kết quả `‹ ›`.
- **Chế độ Đọc trước (`Read-First`) & Hot Exit:** mọi file luôn mở ở chế độ **👁 Xem** trước; muốn sửa bấm **✏ Sửa** (hỏi xác nhận 1 lần mỗi tab, đã hỗ trợ **Hot Exit** khôi phục bản nháp chưa lưu khi mở lại IDE).
- Hỗ trợ giao diện **Sáng / Tối / Theo IDE** và song ngữ **Tiếng Anh / Tiếng Việt (`EN | VI`)** đổi trực tiếp ngay trên thanh công cụ (đồng bộ mọi tab, tự nhận ngôn ngữ IDE khi đặt `auto`).
- Lưu an toàn (`Ctrl+S`), tự sao lưu `.bak` nguyên tử lần đầu; file đời cũ (`.xls`, `.doc`, `.ppt`) gợi ý **Save As** sang định dạng mới (`.xlsx`, `.docx`, `.pptx`) để giữ nguyên file gốc.
- Hỗ trợ **Copy Safe Markdown** (kể cả bảng DB) với khung chống Prompt Injection để gửi dữ liệu cho AI an toàn.
- Bảo mật sẵn: chặn mã độc nhúng (XSS, XXE, Zip Bomb, tracking pixel trong email) và tự chuyển chỉ đọc ở workspace chưa tin cậy.

## Các định dạng file hỗ trợ

| Nhóm file | Định dạng | Thao tác |
| :--- | :--- | :--- |
| **Excel / Bảng tính** | `.xlsx`, `.xlsm`, `.xls`, `.xlsb`, `.ods`, `.csv`, `.tsv`, `.parquet` | Định dạng ngày/số/tiền tệ/`%` từ `styles.xml`, **Merged cells**, **34 hàm Excel với AST Cache + Dependency DAG** (chỉ tính lại ô phụ thuộc <1ms), **lọc tiếng Việt bỏ dấu** + sắp xếp Schwartzian, kéo giãn cột, Wrap text, phím `↑↓←→`/`Tab`/`F2`/`Ctrl+C`, lưu `.xlsx`/`.csv`/`.tsv` |
| **Word / Văn bản** | `.docx`, `.docm`, `.doc`, `.odt`, `.rtf` | Parser `.docx` tự viết (heading, căn lề, bảng gộp ô, list, ảnh nhúng offline), soạn thảo (B/I/U, H1/H2, List, Bảng), tải lười *Layout gốc*, lưu `.docx`/`.rtf` |
| **PowerPoint / Slide** | `.pptx`, `.pptm`, `.ppt`, `.odp` | Xem/sửa tiêu đề, nội dung, ghi chú diễn giả, ảnh, thêm/nhân bản/xóa/đổi thứ tự slide, **Present Mode**, lưu `.pptx` |
| **PDF** | `.pdf` | Xem trang (hỗ trợ **nhập mật khẩu PDF** trong bộ nhớ), zoom, xoay, đổi thứ tự, xóa trang, thêm ghi chú, tách trang ra PDF mới |
| **Cơ sở dữ liệu (Workbench)** | `.sqlite`, `.sqlite3`, `.db`, `.s3db`, `.sql` (MySQL/MariaDB, SQLite & PostgreSQL dump) | Xem và sửa trực tiếp kiểu phpMyAdmin: **Overview**, **Structure** (thêm bảng/cột, sửa DDL trực tiếp), **Browse** (nhấp đúp sửa ô, thêm/xóa dòng trên cả SQLite và `.sql`), **ERD Designer** (kéo thả không giới hạn trên không gian `10×`, Fit to Screen, Minimap, nhảy bảng nhanh, **xuất `.svg`**), **SQL** (Autocomplete bảng/cột, lịch sử query, giới hạn 500 dòng + **Cancel** thật). Tự khóa chỉ đọc nếu phát hiện `-wal`/`-journal`/`-shm` hoạt động |
| **File nén** | `.zip`, `.jar`, `.war`, `.ipa`, `.whl`, `.vsix`, `.tar`, `.gz`, `.tgz` | Xem trước file bên trong (hỗ trợ **nhập mật khẩu giải mã ZIP: ZipCrypto & AES-128/192/256** ngay trong bộ nhớ), thêm/đổi tên/xóa/giải nén an toàn |
| **Gói app Android** | `.xapk`, `.apkm`, `.apks`, `.aab`, `.apk` | Hiện thẻ thông tin app (icon, tên, package, version, SDK, permissions, split APK, OBB), duyệt & xem trước file con |
| **File mã hóa** | `.gpg`, `.pgp`, `.asc`, `.age`, `.kdbx`, `.kdb`, `.enc`, `.aes`, `.vault` | Kiểm tra header mã hóa (OpenPGP, age, KeePass), thanh **Shannon Entropy** & nút mở Hex Viewer |
| **Sách & Notebook** | `.epub`, `.ipynb` | Đọc chương EPUB trong iframe cô lập, xem cell/output Jupyter Notebook |
| **Ảnh, Âm thanh & Video** | `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.avif`, `.bmp`, `.ico`, `.tiff`, `.tif`, `.mp3`, `.wav`, `.ogg`, `.flac`, `.m4a`, `.aac`, `.mp4`, `.webm`, `.mov`, `.mkv` | Zoom ảnh + đọc EXIF/XMP/GPS (**Copy GPS**), phát audio/video trực tiếp (chỉnh tốc độ `0.5×–2×`) |
| **Font chữ** | `.ttf`, `.otf`, `.woff`, `.woff2` | Gõ thử tiếng Việt đủ cỡ, bảng glyph Unicode, metadata font |
| **Email, Lịch & Danh bạ** | `.eml`, `.ics`, `.vcf` | Xem email offline (ảnh nội bộ `cid:`, chặn tracking pixel), **xem trước & lưu từng tệp đính kèm**, thẻ sự kiện & danh bạ |
| **Chứng chỉ bảo mật** | `.pem`, `.crt`, `.cer`, `.der`, `.p12`, `.pfx` | Xem Subject, Issuer, hạn dùng, SAN, fingerprint SHA-256 |
| **Vector & Văn bản** | `.svg`, `.xml`, `.json`, `.yaml`, `.yml`, `.txt`, `.log`, `.md`, `.ini`, `.toml`, `.html`, `.htm` | Tự nhận diện encoding (UTF-8, UTF-16, Windows-1252, Shift-JIS…), xem SVG cô lập an toàn, sửa trực tiếp |
| **Mọi file nhị phân lạ** | `*` (mọi đuôi file) | Chunked Hex Viewer/Editor, **tìm kiếm streaming Boyer–Moore–Horspool** (Hex & Text trên file nhiều GB), Data Inspector, trích strings, Shannon Entropy, patch byte trực tiếp |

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
