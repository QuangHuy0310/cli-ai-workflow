# Workflow chung cho BA, FE, BE và QA

File này hướng dẫn điều phối công việc. Khi bắt đầu task, xác định repo đích, đọc hướng dẫn của repo và các vai trò được giao. Lấy lệnh build, lint, test và cấu hình môi trường từ repo đích.

## 1. Chọn mức xử lý

Ghi mục tiêu, phạm vi, ngoài phạm vi, tiêu chí nghiệm thu, vùng cần bảo vệ, rủi ro và cách xác minh. Ghi rõ giả định và câu hỏi còn mở. Chọn mức dưới đây dựa trên tác động thực tế. Đánh giá lại khi phạm vi hoặc rủi ro thay đổi.

| Mức | Khi dùng | Đường chạy |
|---|---|---|
| FAST | Thay đổi cục bộ, rủi ro thấp, dễ xác minh | Phân tích gọn → triển khai → kiểm tra phần thay đổi |
| STANDARD | Tính năng hoặc bản sửa có phạm vi rõ, cần bàn giao hoặc review | Phân tích/lập kế hoạch → triển khai → một review theo rủi ro → xử lý finding → xác minh |
| STRICT | Thay đổi hợp đồng dùng chung, auth, dữ liệu, refactor xuyên module hoặc rủi ro cao | Discovery → kế hoạch và duyệt khi áp dụng → triển khai → review độc lập theo các nhóm rủi ro → gom finding → sửa và audit → QA runtime khi cần |

Với công việc lớn, chia milestone có tiêu chí nghiệm thu và kiểm tra riêng. Với refactor, ghi baseline, hành vi cần giữ và các nơi phụ thuộc trước khi sửa.

## 2. Chọn vai trò và skill

Chọn CLI theo khả năng cần thiết và quyền đã cấp cho từng bước. Ghi tên CLI hoặc phiên được chọn trong trạng thái của lần chạy. Một agent có thể kiêm bước tương thích. Khi yêu cầu review độc lập, reviewer bắt đầu ở phiên riêng và chỉ review, ghi finding.

| Vai trò | Bàn giao | Hướng dẫn |
|---|---|---|
| BA | Mục tiêu, quy tắc nghiệp vụ, luồng, câu hỏi mở, tiêu chí nghiệm thu đo được | [BA](../ba/AGENTS.md) · [Requirements Analysis](../ba/.agents/skills/requirements-analysis/SKILL.md) |
| Planner | Kế hoạch kỹ thuật, vùng ảnh hưởng, cách rollback khi cần và lệnh xác minh | Quy tắc của repo đích và hướng dẫn FE/BE liên quan |
| FE | UI và tương tác theo đặc tả, trạng thái tải/rỗng/lỗi, kết quả kiểm tra | [FE](../fe/AGENTS.md) · [Frontend Design](../fe/.agents/skills/frontend-design/SKILL.md) · [Web Design Guidelines](../fe/.agents/skills/web-design-guidelines/SKILL.md) |
| BE | Logic, API, phân quyền và dữ liệu theo đặc tả, kết quả kiểm tra | [BE](../be/AGENTS.md) |
| Reviewer | Finding có vị trí, tác động và bằng chứng. Phân biệt lỗi do task, lỗi có trước và phát hiện ngoài phạm vi | Chọn review code, UI/tác động hoặc cả hai theo profile |
| QA | Ca đã chạy, môi trường, Pass/Fail/Blocked/Not Run, bằng chứng và lỗi còn lại | [QA](../test/AGENTS.md) · [Playwright](../test/.agents/skills/playwright/SKILL.md) |

FE và BE dùng Ponytail để giữ bản sửa gọn, Systematic Debugging khi có lỗi chưa rõ nguyên nhân và Verification Before Completion để xác minh sau lần sửa cuối. Đọc skill theo yêu cầu đầu phiên trong hướng dẫn của từng vai trò. Với UI hiện có, ưu tiên component, token và pattern của project.

## 3. Điều kiện chuyển bước

1. **Discovery và kế hoạch.** Chốt tiêu chí nghiệm thu có thể kiểm tra. Yêu cầu quyết định khi còn mơ hồ có thể đổi hành vi hoặc phạm vi đáng kể. Với thay đổi rủi ro cao, ghi kế hoạch và chờ duyệt khi cần trước khi thực thi.
2. **Triển khai.** Sửa trong phạm vi được giao, bảo toàn thay đổi có trước và ghi kết quả tự kiểm tra. Nếu task có bước nghiệm thu của người dùng, giữ trạng thái chờ cho đến khi nhận phản hồi rõ ràng. Phản hồi trong phạm vi được xử lý ở cùng bước rồi kiểm tra lại.
3. **Review và xử lý.** Khi có hai review, giữ report riêng và đợi đủ bằng chứng trước khi gom finding. Xác minh từng finding trước khi sửa. Ghi lỗi có trước hoặc ngoài phạm vi để theo dõi. Sau bản sửa, chạy lại các kiểm tra bị ảnh hưởng.
4. **Audit và QA.** Audit cuối khi STRICT hoặc khi còn tác động đáng kể tới phần dùng chung. Chọn QA runtime theo rủi ro: không cần, kiểm tra luồng thay đổi hoặc regression các luồng chịu ảnh hưởng. Dùng môi trường và dữ liệu test đã được phép. Nếu không có quyền hoặc công cụ cần thiết, ghi rõ bước bị chặn.
5. **Hoàn thành.** Đối chiếu từng tiêu chí nghiệm thu với kết quả quan sát được. Ghi chính xác kiểm tra đã chạy, kết quả, mục chưa xác minh và việc còn lại. Dùng lại bằng chứng còn hợp lệ nếu phạm vi và code liên quan chưa đổi.

## 4. Hồ sơ bàn giao

Lưu hồ sơ trong workspace của task, tại vị trí đã thống nhất với repo đích. Nếu repo đã có chuẩn hồ sơ tương đương, dùng chuẩn đó.

- **TASK.md** — yêu cầu gốc, phạm vi, tiêu chí nghiệm thu, profile, rủi ro và quyết định đã chốt.
- **STATUS.md** — bước hiện tại, vai trò/CLI, trạng thái, gate đang chờ, report liên quan và bước tiếp theo được phép chạy.
- **Reports** — một report cho mỗi bước hoặc nhánh review. Ghi file thay đổi, finding, lệnh đã chạy, kết quả và bằng chứng. Tài liệu người dùng cung cấp cần có đường dẫn và phiên bản khi ảnh hưởng tới quyết định.

Khi chuyển agent, gửi prompt ngắn gồm workspace, vai trò, bước được giao và đường dẫn hồ sơ. Chỉ chuyển khi điều kiện của bước kế tiếp đã thỏa. Nếu chờ quyết định, ghi câu hỏi và người có quyền quyết định vào trạng thái.

## 5. Chạy với Workflow Studio

[Workflow Studio](../../../README.md) chọn quy trình theo mức rủi ro và cho người dùng chọn CLI theo vai trò. Các điểm duyệt và báo cáo bàn giao được lưu trong lịch sử lần chạy. Dùng chức năng retry của app cho bước lỗi khi phù hợp và kiểm tra lại đầu ra bị ảnh hưởng.

Xem [quy trình tích hợp](../../README.md) để biết các bước app tự điều phối và các quyết định người dùng cần xác nhận.
