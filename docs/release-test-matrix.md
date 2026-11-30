# 發布測試矩陣（§87）

只列出**實際執行過**的組合。未列出 = 未測試，不宣稱支援。

## 自動化（每次 push 於 GitHub Actions 執行）

| 項目 | 環境 | 結果 |
|---|---|---|
| TypeScript 型別檢查 | Node 22, ubuntu-latest | 通過 |
| ESLint | 同上 | 通過（0 error） |
| 單元 + 整合（Vitest） | 同上 | 215 / 215 通過（28 檔） |
| 模糊測試 | 同上 | `.formative` 2500、SVG 1500、PSD 2000、PDF 2000 個突變輸入，全部「載入為可用文件」或「以自身錯誤拒絕」 |
| 外部閱讀器 | Poppler（pdftoppm／pdftocairo）、librsvg（rsvg-convert） | 參考文件逐點顏色正確；5 個範本 PDF／SVG 與 PNG 匯出逐像素比對通過 |
| 獨立 PSD 寫入器 | ag-psd 34.1.0（只作測試用） | 圖層、名稱（Unicode）、群組、混合、不透明度、剪裁、遮色片正確匯入 |
| 突變測試（6 個刻意植入錯誤） | 同上 | 6 / 6 被測試抓到 |
| 正式版建置 | 同上 | 通過 |
| E2E — Chromium（正式版建置 + `vite preview`） | Playwright Chromium | 125 通過（本機與 CI #40） |
| E2E — Firefox | Playwright Firefox（CI） | run #40（commit 5f510a0）120 通過、5 跳過（見下） |
| E2E — WebKit | Playwright WebKit（CI） | run #40（commit 5f510a0）120 通過、5 跳過（見下） |
| 無障礙（axe-core WCAG 2.1 A/AA） | 三種引擎 | 通過 |
| 部署後煙霧測試 | GitHub Pages 正式網址 | **尚未執行**（尚未部署到 main） |

### 跨瀏覽器的跳過項目（皆有原因說明於測試中）

| 測試 | Firefox | WebKit | 原因 |
|---|---|---|---|
| 觸控捏合、筆壓、手掌誤觸 | 跳過 | 跳過 | 透過 Chrome DevTools Protocol 產生事件，只有 Chromium 有 |
| CPU 節流效能 | 跳過 | 跳過 | 同上 |
| 手機版版面 | 跳過 | 執行 | Firefox 不支援 Playwright 的 `isMobile` 模擬 |
| PWA 離線啟動 | 執行 | 跳過 | Playwright 的 WebKit 離線模擬會讓所有導航失敗（內部錯誤） |
| 物件選取（ML）實際選取 | 只驗證「需要 WebGL」錯誤 | 執行 | CI 的 headless Firefox 沒有 WebGL；MediaPipe 需要 WebGL 上傳影像 |
| Service Worker 離線回應 JS／CSS | 跳過 | 跳過 | Firefox：離線模擬下 `fetch()` 失敗（未深入調查）；WebKit：同上 |
| PWA 快取內容完整 | 執行 | 執行 | – |

## 瀏覽器

| 瀏覽器 | 版本 | 作業系統 | 結果 |
|---|---|---|---|
| Chromium（Playwright） | 158.0.8127.36 | Linux x64 | E2E 通過 |
| Firefox（Playwright） | Playwright 1.63 內建 | Ubuntu（CI） | E2E 通過（含跳過項） |
| WebKit（Playwright） | WebKit 26.6 | Ubuntu（CI） | E2E 通過（含跳過項） |
| Chrome／Edge 正式版 | – | Windows／macOS | **未測試** |
| Safari 正式版 | – | macOS／iPadOS | **未測試**（Playwright WebKit 不等於 Safari） |

## 裝置與輸入

| 項目 | 結果 |
|---|---|
| 滑鼠、鍵盤 | E2E（三種引擎） |
| 觸控捏合縮放 | CDP 模擬通過；**未在實機測試** |
| 數位筆壓力、手掌誤觸 | CDP 模擬通過（壓力 0.2 vs 1.0 → 約 6 px vs 30 px）；**未在實機測試** |
| 中文輸入法（注音、倉頡、拼音） | E2E 以組字事件模擬；**未以實際輸入法測試** |
| 日文、韓文輸入法 | **未測試** |
| 手機寬度（390×844） | 模擬檢視通過（無水平溢出、可建立與繪圖）；**未在實機測試** |
| 螢幕閱讀器 | **未測試**（axe-core 只做自動檢查） |
| 高 DPI | 截圖檢查 2×；**未在實機測試** |

## 檔案

| 項目 | 結果 |
|---|---|
| `.formative` 讀寫、損毀、未來版本、舊版 fixture、模糊測試 | 自動化測試 |
| SVG 匯出 → librsvg、瀏覽器 `<img>` | 逐像素比對通過（文字與調整圖層除外，原因見 `format-compatibility.md`） |
| SVG 匯出 → Inkscape、Illustrator | **未測試** |
| PDF 匯出 → Poppler（Cairo 與 Splash 後端） | 通過 |
| PDF 匯出 → Acrobat、macOS Preview | **未測試** |
| PSD 匯入 → ag-psd 產生的檔案 | 通過 |
| PSD 匯入 → Photoshop 實際存檔 | **未測試** |
| PDF 匯入 → 本程式匯出、cairo 產生的檔案、2000 個突變 | 通過 |
| PDF／AI 匯入 → Acrobat、Illustrator 產生的實際檔案 | **未測試** |
| 大型檔案（4096² 多圖層） | 效能測試（見 `performance.md`） |
