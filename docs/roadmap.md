# 路線圖

優先順序依「使用者能不能完成工作、作品會不會遺失」排序，而非功能數量。

## P0 — 發布
- [ ] 合併到 `main`，GitHub Pages 來源設為 GitHub Actions，跑通 deploy + 公開網址煙霧測試。
- [ ] 部署後把功能矩陣中已在正式網址驗證的項目升級為 RELEASED。

## P1 — 可信度
- [ ] Firefox、WebKit E2E（CI 加入矩陣）。
- [ ] 實機測試：iPad + Apple Pencil、Wacom、Windows 觸控筆、實際注音／倉頡／拼音／日文輸入法。
- [ ] 使用者任務測試（`user-testing-plan.md`），依結果修訂 UI。
- [ ] SVG、PDF 匯出在 Inkscape、Illustrator、Acrobat、Preview 的開啟測試。
- [ ] SVG／PSD／.formative 解析器的 fuzzing。
- [ ] 螢幕閱讀器（NVDA、VoiceOver）實測。

## P2 — 效能
- [ ] WebGL2 合成與濾鏡（保留 Canvas 2D 作為參考實作與退回路徑）。
- [ ] 視口裁剪的空間索引；靜態圖層快取。
- [ ] OffscreenCanvas Worker 渲染。
- [ ] tile size 掃描（128／256／512）並依數據決定。

## P3 — 功能
- [ ] PDF：字型嵌入、向量漸層（shading）、向量遮色片（soft mask）。
- [ ] PSD：圖層效果、調整圖層、文字圖層轉為可編輯文字（有限樣式）。
- [ ] 液化 UI 效能、透視變形 UI、Warp 網格。
- [ ] Symbols、Repeat、Blend。
- [ ] 16-bit 通道、ICC 描述檔（需先設計色彩管理架構，不可只標示）。
- [ ] CMYK 輸出：需實際色彩轉換與校樣，否則不提供。
