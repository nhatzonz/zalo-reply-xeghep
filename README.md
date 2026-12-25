# zalo-reply-xeghep

Đọc tin tìm xe ghép trong các nhóm Zalo, tự trả lời "@Tên OK" (trích dẫn tin gốc) khi tin đúng bộ lọc. Quản lý qua web.

## Chạy

Cần Node.js 22.13 trở lên.

```bash
npm install
npm start
```

Mở http://localhost:3100, đăng nhập bằng tài khoản `admin`, rồi:

1. Bấm **Đăng nhập bằng QR**, quét bằng Zalo của nick nhận lịch.
2. Tab **Nhóm**: tích các nhóm cần theo dõi (mặc định không nhóm nào được chọn).
3. Tab **Bộ lọc**: xem giá, giờ, địa danh, từ cấm. Dán thử vài tin thật.
4. Để **Chạy thử** một thời gian (chỉ báo, không gửi), thấy lọc đúng thì chuyển **Tự chốt**.

Mở bằng điện thoại cùng wifi: chép `.env.example` thành `.env`, đặt `HOST=0.0.0.0`, đổi mật khẩu mặc định, rồi vào `http://<IP máy>:3100`. Mật khẩu được mã hoá trước khi gửi nhưng phần còn lại của kết nối thì không, chỉ dùng trong mạng tin cậy.

## Tin thế nào thì được OK

Đủ tất cả: có số khách ghép (1k, 2k, bh...), có một địa danh đầu Hạ Long và một đầu Hà Nội, giá nằm trong khoảng đặt cho loại khách đó (1 khách, 2 khách, bao hàng ghế; chỉnh ở tab Bộ lọc, bỏ trống mức "Đến" là không giới hạn), giờ trong khung, không có từ cấm.

- Địa danh đứng trước là nơi đón, đứng sau là nơi trả ("Trả HN, đón HL" được hiểu ngược lại).
- Nhiều giá trong tin thì tính giá thấp nhất, trừ tiền free/ck/cọc.
- Không ghi giờ được coi là đi ngay.
- Tin có nhiều chặng hoặc nhiều lịch, tin trả lời người khác, tin cũ và tin đăng lại y hệt đều bị bỏ qua.

## Dữ liệu

Tin và lịch sử nằm trong SQLite `data/xeghep.db`. Lịch đã chốt giữ tới khi bạn xoá; tin chưa chốt chỉ giữ khoảng 1.000 tin mới nhất. Xoá từng mục hoặc xoá tất cả ngay trên web, không khôi phục được; tin trên Zalo không bị ảnh hưởng. Cài đặt và bộ lọc lưu riêng trong `data/*.json`.

Node có thể in dòng `ExperimentalWarning: SQLite`, đó là cảnh báo bình thường.

## Nhật ký

Lịch sử → Nhật ký ghi mọi tin trong các nhóm đang bật: kết quả lọc, thời gian gửi, ai trả lời trích dẫn cùng tin đó và lúc mất kết nối. Giữ 7 ngày, nằm trong bảng `log` của `data/xeghep.db`.

## Mật khẩu web

Đổi ở Cài đặt → Đổi mật khẩu web. Mật khẩu chỉ lưu dạng băm scrypt trong `data/account.json`. Quên mật khẩu thì tắt bot, xoá file đó rồi chạy lại: tài khoản về mật khẩu mặc định.

## Tốc độ

- **Gửi sau tin**: từ lúc tin tới máy đến lúc câu trả lời được ghi ra mạng.

## Lưu ý

- Một nick chỉ mở được ở một nơi kiểu Zalo Web. Mở Zalo Web hoặc chạy bot khác (như zalo-relay) cùng nick thì bot bị ngắt.
- zca-js là thư viện không chính thức, nick có thể bị Zalo hạn chế.
- `data/credentials.json` là phiên đăng nhập Zalo, không gửi cho ai.

## Mã nguồn

`src/filter.js` bộ lọc · `src/sender.js` gửi nhanh · `src/engine.js` nhận tin và quyết định · `src/store.js` SQLite · `src/journal.js` nhật ký · `src/zalo.js` đăng nhập, kết nối · `src/commands.js` lệnh · `src/auth.js` tài khoản web · `src/server.js` web · `defaults/boloc.json` bộ lọc gốc. Kiểm thử: `npm test`.
# zalo-reply-xeghep
