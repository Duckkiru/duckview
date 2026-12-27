# DuckView

Extension xem, sửa và quản lý nhiều định dạng file trực tiếp trong **Antigravity IDE**, **VS Code**, **Cursor** và **Windsurf** — chạy offline hoàn toàn, không cần cài Microsoft Office.

## Tác dụng chính

- Mở và chỉnh sửa nhanh tài liệu, bảng tính, slide, PDF, database, file nén, media… ngay trong tab IDE.
- Hỗ trợ giao diện **Sáng / Tối / Theo IDE** (đổi ngay trên thanh công cụ, đồng bộ mọi tab).
- Lưu an toàn (`Ctrl+S`), tự sao lưu `.bak` lần đầu; file đời cũ (`.xls`, `.doc`, `.ppt`) gợi ý **Save As** sang định dạng mới (`.xlsx`, `.docx`, `.pptx`) để giữ nguyên file gốc.
- Hỗ trợ **Copy Safe Markdown** để gửi nội dung file cho AI nhanh và an toàn.
- Bảo mật sẵn: chặn mã độc nhúng (XSS, XXE, Zip Bomb, tracking pixel trong email) và tự chuyển chỉ đọc ở workspace chưa tin cậy.

## Các định dạng file hỗ trợ

| Nhóm file | Định dạng | Thao tác |
| :--- | :--- | :--- |
| **Excel / Bảng tính** | `.xlsx`, `.xlsm`, `.xls`, `.xlsb`, `.ods`, `.csv`, `.tsv`, `.parquet` | Xem đẹp như Excel, sửa ô, thêm/xóa dòng–cột–sheet, sắp xếp, tìm & thay thế, lọc nhanh, lưu `.xlsx`/`.csv`/`.tsv` |
| **Word / Văn bản** | `.docx`, `.docm`, `.doc`, `.odt`, `.rtf` | Đọc sạch, soạn thảo (B/I/U, H1/H2, List, Bảng), xem layout gốc, lưu `.docx`/`.rtf` |
| **PowerPoint / Slide** | `.pptx`, `.pptm`, `.ppt`, `.odp` | Xem/sửa tiêu đề, nội dung, ghi chú diễn giả, ảnh, thêm/nhân bản/xóa/đổi thứ tự slide, **Present Mode**, lưu `.pptx` |
| **PDF** | `.pdf` | Xem trang, zoom, xoay, đổi thứ tự, xóa trang, thêm ghi chú, tách trang ra PDF mới |
| **Cơ sở dữ liệu** | `.sqlite`, `.sqlite3`, `.db` | Duyệt bảng, chạy SQL (`Ctrl+Enter`), mặc định chỉ đọc, mở khóa sửa/xóa dòng khi cần |
| **File nén** | `.zip`, `.jar`, `.war`, `.apk`, `.ipa`, `.whl`, `.vsix`, `.tar`, `.gz`, `.tgz` | Xem trước file bên trong, thêm/đổi tên/xóa/giải nén an toàn (ZIP) |
| **Sách & Notebook** | `.epub`, `.ipynb` | Đọc chương EPUB trong iframe cô lập, xem cell/output Jupyter Notebook |
| **Ảnh, Âm thanh & Video** | `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.avif`, `.bmp`, `.ico`, `.tiff`, `.tif`, `.mp3`, `.wav`, `.ogg`, `.flac`, `.m4a`, `.aac`, `.mp4`, `.webm`, `.mov`, `.mkv` | Zoom ảnh + xem EXIF/GPS, phát audio/video trực tiếp (chỉnh tốc độ `0.5×–2×`) |
| **Font chữ** | `.ttf`, `.otf`, `.woff`, `.woff2` | Gõ thử tiếng Việt đủ cỡ, bảng glyph Unicode, metadata font |
| **Email, Lịch & Danh bạ** | `.eml`, `.ics`, `.vcf` | Xem email (chặn tracking pixel mặc định), danh sách đính kèm, thẻ sự kiện & danh bạ |
| **Chứng chỉ bảo mật** | `.pem`, `.crt`, `.cer`, `.der`, `.p12`, `.pfx` | Xem Subject, Issuer, hạn dùng, SAN, fingerprint SHA-256 |
| **Vector & Văn bản** | `.svg`, `.xml`, `.json`, `.yaml`, `.yml`, `.txt`, `.log`, `.md`, `.ini`, `.toml`, `.html`, `.htm` | Tự nhận diện encoding (UTF-8, UTF-16, Windows-1252, Shift-JIS…), xem SVG cô lập an toàn, sửa trực tiếp |
| **Mọi file nhị phân lạ** | `*` (mọi đuôi file) | Chunked Hex Viewer/Editor, Data Inspector, trích strings, Shannon Entropy, patch byte trực tiếp |

## Cài đặt nhanh qua Terminal trong IDE

Mở Terminal ngay trong **Antigravity IDE / VS Code / Cursor / Windsurf** và dán 1 dòng:

### Windows (PowerShell)

```powershell
$u = (Invoke-RestMethod "https://api.github.com/repos/Duckkiru/duckview/releases/latest").assets | Where-Object { $_.name -like "*.vsix" } | Select-Object -First 1 -ExpandProperty browser_download_url; $f = "$env:TEMP\duckview.vsix"; Invoke-WebRequest $u -OutFile $f; foreach ($c in @("$env:LOCALAPPDATA\Programs\Antigravity IDE\bin\antigravity-ide.cmd","code","cursor","windsurf")) { if ((Test-Path $c) -or (Get-Command $c -ErrorAction SilentlyContinue)) { & $c --install-extension $f --force } }; Remove-Item $f -Force
```

### macOS / Linux

```bash
URL=$(curl -fsSL "https://api.github.com/repos/Duckkiru/duckview/releases/latest" | grep -oE '"browser_download_url":\s*"[^"]+\.vsix"' | head -n1 | cut -d'"' -f4) && curl -fsSL "$URL" -o /tmp/duckview.vsix && for b in antigravity-ide code cursor windsurf; do command -v "$b" >/dev/null 2>&1 && "$b" --install-extension /tmp/duckview.vsix --force; done && rm -f /tmp/duckview.vsix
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
- **Giấy phép:** MIT License — xem chi tiết tại [LICENSE](LICENSE) và danh sách thư viện bên thứ ba tại [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).
