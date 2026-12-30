# Danh mục hành chính Việt Nam

`xa.csv` (xã/phường hiện hành) và `xa-cu-moi.csv` (quan hệ xã cũ – mới), dùng bởi `scripts/import-admin.mjs`.

- Nguồn: Địa Chỉ Việt (diachiviet.com), dữ liệu mở đơn vị hành chính, CC BY 4.0 - https://diachiviet.com/du-lieu-mo/
- Lấy từ [HuyChuong/vietnam-administrative-units](https://github.com/HuyChuong/vietnam-administrative-units/tree/17bc7dd44aa71b1aff671664c6ccb2bd21ed5e32/data), revision `17bc7dd44aa71b1aff671664c6ccb2bd21ed5e32`. Nội dung giữ nguyên bản gốc.
- Giấy phép: [CC BY 4.0](LICENSE).

Không sửa tay: script kiểm tra SHA-256. Khi nâng revision, thay cả hai file, rồi cập nhật `REVISION`, `ADMIN_DATE`, hash và số dòng trong script.
