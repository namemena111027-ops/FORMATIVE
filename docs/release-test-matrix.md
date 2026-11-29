# 發布測試矩陣（§87）

只列出**實際執行過**的組合。未列出 = 未測試，不宣稱支援。

## 自動化（每次 push 於 GitHub Actions 執行）

| 項目 | 環境 | 結果（本版本） |
|---|---|---|
| TypeScript 型別檢查 | Node 22, ubuntu-latest | 通過 |
| ESLint | 同上 | 通過（0 error, 0 warning） |
| 單元 + 整合測試（Vitest） | 同上 | 152 / 152 通過（18 檔） |
| 突變測試（6 個刻意植入錯誤） | 同上 | 6 / 6 被測試抓到 |
| 正式版建置 | 同上 | 通過 |
| E2E（Playwright, 正式版建置 + `vite preview`） | Chromium（Playwright 內建） | 23 / 23 通過 |
| 部署後煙霧測試 | GitHub Pages 正式網址 | **尚未執行**（尚未部署到 main） |

## 瀏覽器

| 瀏覽器 | 版本 | 作業系統 | 結果 |
|---|---|---|---|
| Chromium（Playwright） | 158.0.8127.36 | Linux x64（容器） | E2E 23/23 通過 |
| Chrome（桌面正式版） | – | Windows / macOS | **未測試** |
| Edge | – | Windows | **未測試** |
| Firefox | – | 任一 | **未測試**（`E2E_ALL_BROWSERS=1` 可在本機執行 Firefox/WebKit 專案，但本環境未安裝這些瀏覽器） |
| Safari / WebKit | – | macOS / iPadOS | **未測試** |

## 裝置與輸入

| 項目 | 結果 |
|---|---|
| 滑鼠、鍵盤 | E2E 以 Playwright 模擬 |
| 觸控板捏合縮放 | 程式已處理（ctrl+wheel）；**未在實機測試** |
| 觸控（多點） | Pointer Events 實作；**未在實機測試** |
| 數位筆壓力 | Pointer Events `pressure` 已接到筆刷大小／不透明度；**未在實機測試** |
| 中文輸入法（注音、倉頡、拼音） | E2E 以 CDP `Input.imeSetComposition` 模擬組字；**未以實際輸入法測試** |
| 日文、韓文輸入法 | **未測試** |
| 窄螢幕（390 px） | 手動截圖檢查版面不溢出；功能**未完整測試** |
| 高 DPI | `devicePixelRatio` 處理；截圖檢查 2×；**未在實機測試** |

## 檔案

| 項目 | 結果 |
|---|---|
| `.formative` 讀寫、損毀、未來版本、舊版 fixture | 自動化測試 |
| SVG 匯出 → 本程式匯入 | 自動化測試 |
| SVG 匯出 → 其他軟體（Illustrator、Inkscape、瀏覽器） | 瀏覽器載入以 E2E 驗證；**其他軟體未測試** |
| PDF 匯出 → 其他閱讀器 | 結構以 `formats.test.ts` 驗證；**未在 Acrobat／Preview 實際開啟** |
| PSD 匯入（真實 Photoshop 檔） | 只以程式產生的 PSD 測試；**真實檔案未測試** |
| 大型檔案（4096² 多圖層） | 效能測試（見 `performance.md`）；更大檔案未測 |
