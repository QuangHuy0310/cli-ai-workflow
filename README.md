# Agent Workflow Studio

Ứng dụng local để điều phối Codex CLI và Antigravity CLI theo pipeline `Planner → Coder → Tester`.

## Chạy

Yêu cầu Node.js 20+ và ít nhất một CLI đã đăng nhập.

```powershell
npm start
```

Mở `http://127.0.0.1:4317`.

Nhấp trực tiếp vào trường **Workspace** để mở hộp thoại chọn thư mục native của Windows. Đường dẫn được điền tự động sau khi chọn.

## Quy trình theo profile

Form tạo workflow chọn FAST, STANDARD hoặc STRICT theo mức rủi ro và chỉ hiển thị vai trò cần cấu hình. STRICT dừng để duyệt kế hoạch và hai báo cáo review. Nếu bật Browser QA, app hỏi riêng trước khi chạy Tester.

Mỗi workspace chạy một workflow hoặc phiên cải tiến tại một thời điểm. Workflow chờ duyệt vẫn giữ workspace. Browser QA cần kết quả PASS riêng và báo cáo ngắn về trình duyệt, luồng đã thử và kết quả quan sát.

App dùng bộ quy tắc [.ai](.ai/README.md) và bộ skill đi kèm tại [.ai/roles](.ai/roles). Có thể đặt `WORKFLOW_SKILLS_HOME` để dùng bản khác. CLI cần có quyền đọc thư mục này. Codex nhận sandbox theo vai trò. Với adapter khác, cần cấu hình cơ chế sandbox phù hợp của CLI nếu phải cưỡng chế quyền chỉ đọc.

## Antigravity CLI

Adapter mặc định dùng executable chính thức `agy` với chế độ headless `-p --output-format stream-json`. Nếu `agy` chưa nằm trong `PATH`, hãy cài Antigravity CLI hoặc tạo `config.json` từ `config.example.json` và dùng đường dẫn tuyệt đối tới `agy.exe`.

## Dữ liệu và retry

Tối đa 100 workflow gần nhất được lưu tại `.data/runs.json`. Nếu một bước thất bại, nút **Chạy lại bước này** chạy lại bước lỗi và các bước phía sau, đồng thời giữ kết quả các bước đã hoàn thành trước đó.

Mỗi Planner, Coder và Tester lưu session ID riêng. Trong màn hình workflow, phần **Tiếp tục hội thoại** cho phép chọn role và gửi thêm tin nhắn; Codex dùng `exec resume`, còn Antigravity dùng `--conversation`, nên agent tiếp tục với đúng ngữ cảnh trước đó.

Chat mặc định ở chế độ **Thảo luận · chỉ đọc**: agent chỉ phân tích, hỏi lại và đề xuất kế hoạch. Chế độ **Thực thi · sửa code** phải được chọn thủ công và xác nhận thêm trên giao diện trước khi gửi.

## An toàn

- Planner và Tester chạy Codex trong sandbox `read-only`.
- Coder chạy trong sandbox `workspace-write`.
- Codex dùng `--skip-git-repo-check`, nên workspace chưa `git init` vẫn dùng được.
- App chỉ lắng nghe trên `127.0.0.1`.
- Không sử dụng chế độ bỏ qua approval/sandbox.
