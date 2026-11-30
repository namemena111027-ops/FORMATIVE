# 路線圖

優先順序依「使用者能不能完成工作、作品會不會遺失」排序，而非功能數量。

## P0 — 發布（需要儲存庫擁有者）
- [ ] 合併到 `main`，GitHub Pages 來源設為 GitHub Actions，跑通 deploy + 公開網址煙霧測試。
- [ ] 部署後把功能矩陣中已在正式網址驗證的項目升級為 RELEASED。

## P1 — 可信度
- [x] Firefox、WebKit E2E（CI 每次 push 執行）。
- [x] SVG、PDF 匯出以獨立閱讀器（librsvg、Poppler、瀏覽器）驗證。
- [x] 解析器模糊測試（.formative、SVG、PSD、PDF）。
- [x] 自動化無障礙檢查（axe-core）。
- [ ] 實機測試：iPad + Apple Pencil、Wacom、Windows 觸控筆、實際注音／倉頡／拼音／日文輸入法。
- [ ] 使用者任務測試（`user-testing-plan.md`），依結果修訂 UI 與 `design-case-study.md`。
- [ ] 以 Illustrator、Inkscape、Acrobat、Photoshop 產生／開啟的實際檔案測試相容性。
- [ ] 螢幕閱讀器（NVDA、VoiceOver）實測。
- [ ] 長時間、覆蓋率導向的 fuzzing。

## P2 — 效能
- [ ] WebGL2 合成與濾鏡（保留 Canvas 2D 作為參考實作與退回路徑）。
- [ ] 視口裁剪的空間索引；靜態圖層快取（1000+ 物件）。
- [ ] OffscreenCanvas Worker 渲染；調整圖層不再讀回整個畫布。
- [ ] tile size 掃描（128／256／512）並依數據決定。
- [x] 液化只重算筆刷範圍。

## P3 — 功能
- [x] Symbols（`symbol` 節點、`symbols` 定義、格式版本 2 + v1→v2 遷移）。
- [ ] Symbols 進階：實體覆寫、9-slice、巢狀定義、雙擊進入隔離編輯。
- [x] 即時連動的 Blend／Repeat（group 上的 `live` 產生器、格式 v3 + v2→v3 遷移）。
- [ ] 即時 Repeat／Blend 進階：鏡像 Repeat、Blend 沿路徑（spine）分佈、多於兩個路徑的 Blend、單一複本覆寫。
- [x] Live Paint（封閉路徑的平面區域、油漆桶工具、顏色以點記錄並跟隨區域）。
- [ ] Live Paint 進階：開放路徑分割、間隙偵測、邊（筆畫）上色、漸層／圖樣。
- [x] 物件選取（ML）：MediaPipe MagicTouch（Apache-2.0）本機執行、SHA-256 檢查、首次使用快取。
- [ ] 選取主體（自動）：需要授權已確認、可隨網站散布的主體分割模型；不得以假結果替代。
- [ ] 物件選取：以矩形框選取、GPU（WebGL）加速、邊緣細修。
- [ ] PDF 匯出：字型嵌入、向量漸層（shading）、soft mask。
- [ ] PDF 匯入：shading、圖樣、soft mask。
- [ ] PSD：圖層效果、調整圖層、文字圖層轉為可編輯文字。
- [ ] 16-bit 通道、ICC 描述檔（需先設計色彩管理架構）；CMYK 輸出需實際色彩轉換與校樣。
