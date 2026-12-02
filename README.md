# Kho Tài Liệu — Thư viện học tập cộng đồng

Trang web tổng hợp và chia sẻ tài liệu học tập (PDF, Slide, Đề thi, Link tham khảo) viết bằng **Node.js (Express) + SQLite + HTML/CSS/JS thuần** — gọn nhẹ, dễ hiểu cho người mới bắt đầu.

## Tính năng chính
- **Tìm kiếm & Lọc:** Tìm theo từ khóa, lọc theo Môn học / Chủ đề và Loại tài liệu.
- **Đóng góp tài liệu:** Người dùng đăng ký/đăng nhập để tải file lên (tối đa 20MB) hoặc dán link ngoài (Google Drive, Notion, Web...).
- **Kiểm duyệt (Admin):** Tài liệu người dùng gửi sẽ ở trạng thái *Chờ duyệt* cho đến khi Admin duyệt hiển thị.
- **Xem trước & Thống kê:** Xem trước file PDF và ảnh trực tiếp trên trình duyệt, đếm lượt xem và lượt tải/mở.
- **Giao diện Sáng / Tối:** Phong cách tối giản, có nút chuyển Dark Mode.

## Hướng dẫn chạy trên máy tính (Windows)

### Bước 1: Cài đặt Node.js (nếu máy chưa có)
1. Truy cập https://nodejs.org/ và tải bản **LTS** (Recommended for Most Users).
2. Cài đặt như phần mềm bình thường, sau đó mở lại Terminal / PowerShell.
3. Kiểm tra bằng lệnh:
   ```powershell
   node -v
   npm -v
   ```

### Bước 2: Cài thư viện và chạy web
Mở Terminal tại thư mục dự án `tailieu-hub` và chạy 2 lệnh sau:

```powershell
npm install
npm start
```

Sau khi thấy dòng `Kho Tai Lieu dang chay tai: http://localhost:3000`, hãy mở trình duyệt và truy cập:
**http://localhost:3000**

## Tài khoản Admin mặc định
- **Tên đăng nhập:** `admin`
- **Mật khẩu:** `admin123`

> Lưu ý: Khi đăng nhập bằng tài khoản Admin, bạn sẽ thấy nút **Quản trị** trên thanh menu để duyệt/từ chối/xóa tài liệu và thêm/xóa môn học.

## Cấu trúc thư mục
- `server.js`: Máy chủ Express và toàn bộ API (đăng nhập, upload file, duyệt bài).
- `db.js`: Khởi tạo cơ sở dữ liệu (tự dùng PostgreSQL nếu có `DATABASE_URL`, hoặc SQLite `data/tailieu.db` khi chạy local).
- `public/`: Giao diện người dùng (`index.html`, `style.css`, `app.js`).
- `uploads/`: Nơi lưu các file tài liệu khi chạy local (khi có Supabase Storage sẽ lưu thẳng lên cloud).
- `render.yaml`: Cấu hình deploy miễn phí lên Render.

## Deploy miễn phí 24/7 (Supabase + GitHub + Render)
1. **Trên Supabase:** Tạo project mới -> vào **Storage** tạo bucket tên `documents` -> vào **Project Settings -> Database** lấy `DATABASE_URL` (chọn Transaction/Session pooler URI hoặc Direct URI) và vào **API** lấy `Project URL` (`SUPABASE_URL`) + `service_role` key (`SUPABASE_SERVICE_ROLE_KEY`).
2. **Trên GitHub:** Đẩy toàn bộ thư mục `tailieu-hub` lên 1 repository mới (không đẩy `node_modules/`, `data/`, `uploads/`, `.env`).
3. **Trên Render:** Chọn **New + -> Web Service** -> nối repo GitHub -> điền các biến môi trường `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_BUCKET=documents`, `ADMIN_PASSWORD=...`, `NODE_ENV=production`, `SESSION_SECRET=...` -> bấm **Deploy**.
