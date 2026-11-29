# DEVELOPMENT_STATUS

> 此檔是專案的「目前狀態單一來源」。每完成一個可運作階段就更新（§75）。

| 項目 | 值 |
|---|---|
| 目前版本 | 0.1.0 |
| 原生格式版本 | 1 |
| 開發分支 | `claude/formative-professional-editor-o72vpm` |
| 最後可用 commit | 以 `git log -1` 為準；CI 綠燈的 commit 都可視為可用版本 |
| 部署狀態 | **未部署**。部署 job 只在 `main` 執行；功能分支尚未合併；GitHub Pages 來源需設定為 GitHub Actions |
| 預期網址 | https://namemena111027-ops.github.io/FORMATIVE/ |
| 最後更新 | 2026-11-29 |

## 測試結果（本機 + GitHub Actions）

| 套件 | 結果 | 備註 |
|---|---|---|
| TypeScript strict（`npm run typecheck`） | 通過 | |
| ESLint | 通過（0 error） | |
| Vitest 單元 + 整合 | 152／152 通過（18 檔） | 幾何、布林、序列化、fixtures、歷史、交易、點陣、濾鏡、混合、選取、文字、SVG、PSD、PDF、i18n、快捷鍵 |
| 變異測試 | 6／6 變異被捕捉 | `npm run test:mutation` |
| Playwright E2E（Chromium，正式建置） | 23／23 通過 | 核心驗收 A–G、§70 三個流程、IME、濾鏡預覽、復原、多分頁、損毀檔、惡意 SVG、16 種混合模式、轉外框、剪貼簿、指令搜尋、批次匯出、影像尺寸、離線 PWA |
| Firefox／WebKit E2E | **未執行** | 設定已備（`E2E_ALL_BROWSERS=1`），尚未安裝瀏覽器執行 |
| 部署後 Smoke Test | 對本機 preview 執行通過；**未對公開網址執行**（尚未部署） | |
| GitHub Actions（功能分支） | run #1–#6 全部成功（含程式碼最後 commit `04f8da6`） | deploy／smoke job 因非 `main` 而跳過 |
| 效能基準 | 已量測，見 `performance.md` | 非通過／失敗門檻 |
| 真實使用者測試 | **未進行** | 見 `user-testing-plan.md` |

## 模組狀態

**完成（有自動化測試）**：文件模型與不變量、交易與 Undo、幾何（矩陣、Bézier、路徑、SVG path、即時形狀）、Pathfinder（含曲線重建）、位移與外框筆畫、分塊點陣與筆刷家族、選取遮罩、濾鏡、調整、混合模式、Canvas 渲染器、文字排版、SVG 匯入匯出、`.formative` 格式與 fixtures、IndexedDB 保存／自動保存／復原／分頁鎖、PNG／JPEG／WebP 匯出、PSD 部分匯入、PDF 匯出（Beta）、i18n、快捷鍵、PWA。

**已整合但缺自動化測試**：曲率工具、形狀建立程式、對齊／均分、智慧參考線吸附、尺規與參考線、複合路徑／剪裁路徑指令、可變寬度筆畫、點陣化、字型匯入、儲存空間不足流程、專案重新命名／複製／刪除、觸控手勢、手機版版面。

**進行中**：無（本輪工作已收尾）。

**未開始（SPECIFIED）**：Blend／Repeat／Symbols／Live Paint、ML 選取（快速選取、選取主體）、Warp 網格、AI／PDF 匯入、CMYK／ICC／PDF/X、Display P3。

## 已知重大問題與限制

1. **效能**：濾鏡為純 JS（2048² 高斯模糊 ≈ 1 s，Worker 中執行）；非破壞性效果與調整圖層在主執行緒計算，大畫面時拖曳不夠流暢。尚未使用 WebGL／WASM。
2. **調整圖層語意**：只作用於同一群組內、其下方的內容；群組一律隔離（沒有 Photoshop 的 pass-through 群組模式）。
3. **布林運算**：交點以 0.02 px 精度近似；同一路徑內自我交疊且 winding > 1、又與其他環交錯的 nonzero 情形為近似結果。
4. **文字**：段落樣式以物件為單位（不是逐段）；無標點擠壓；直排為基本版；字距微調以「字元後加距」實作。
5. **字型**：系統字型無法轉外框；PDF 匯出不嵌入字型（文字轉為影像並報告）。
6. **PSD**：只支援 8-bit RGB；文字與 Smart Object 轉為像素；調整圖層略過（皆會報告）。
7. **瀏覽器**：只在 Chromium 自動化測試過。
8. **Undo 記憶體**：像素 patch 預算 768 MB，超過時丟棄最舊步驟。

## 下一步（優先順序）

1. 合併到 `main` 並啟用 GitHub Pages → 讓 CI 部署，確認部署後 Smoke Test 通過。
2. 在 Firefox／WebKit 執行 E2E，修正差異。
3. 濾鏡與效果效能：WebGL2 或 WASM 路徑，並把效果計算移到 Worker。
4. 為「已整合但缺測試」的項目補 E2E（吸附、對齊、形狀建立程式、曲率工具）。
5. 依 `user-testing-plan.md` 進行真實使用者測試並記錄。
