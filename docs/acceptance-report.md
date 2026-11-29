# 最終驗收報告（§92）

> 本報告只寫已發生、可重現的結果。未執行的項目明確標示「未執行」。

## 1. 版本

| 項目 | 值 |
|---|---|
| 版本 | 0.1.0 |
| 原生格式版本 | 1 |
| 分支 | `claude/formative-professional-editor-o72vpm` |
| 最後一個程式碼 commit | `04f8da6`（此後的 commit 只新增／修改文件） |
| 建置 | `npm run build` 成功（Vite 7.3.8） |

## 2. 測試結果

| 套件 | 通過 | 失敗 | 跳過 | 未執行 |
|---|---|---|---|---|
| TypeScript strict | ✓ | 0 | – | – |
| ESLint | ✓（0 error、0 warning） | 0 | – | – |
| Vitest 單元 + 整合（18 檔） | 152 | 0 | 0 | – |
| 突變測試 | 6／6 被捕捉 | 0 | – | – |
| Playwright E2E（Chromium） | 23 | 0 | 0 | – |
| Playwright E2E（Firefox、WebKit） | – | – | – | **未執行** |
| 部署後煙霧測試（公開網址） | – | – | – | **未執行**（未部署） |
| 效能基準 | 已量測（非門檻） | – | – | – |
| 真實使用者測試 | – | – | – | **未執行** |
| 螢幕閱讀器、實體數位筆、實際中文輸入法 | – | – | – | **未執行** |

GitHub Actions：功能分支的 verify job 成功；deploy 與 smoke job 依設計只在 `main` 執行，因此被跳過。

## 3. 核心驗收（§30）

| 測試 | 內容 | 結果 |
|---|---|---|
| A | 建立封閉 Bézier 路徑 → 編輯錨點 → 保存 → 重新載入 → 仍可編輯 | 通過 |
| B | 匯入照片 → 遮色片 → 筆刷隱藏區域 → 停用遮色片恢復原圖 | 通過 |
| C | 文字 + 形狀 + 群組 → 變形 → Undo／Redo 一致 | 通過 |
| D | 混合文件 → 保存 → 重新載入 → 匯出 PNG 與 SVG | 通過 |
| E | 不同縮放下座標正確 | 通過 |
| F | 透明度、混合、遮色片、剪裁的渲染結果 | 通過 |
| G | 長時間編輯後文件仍有效且可 round-trip | 通過 |

其餘 E2E：§70 三個完整流程（向量標誌、照片海報、點陣插畫）、IME、濾鏡預覽／取消／套用、當機復原、雙分頁唯讀、損毀檔、惡意 SVG、16 種混合模式公式比對、漸層與透明邊緣、轉外框、複製貼上、中英文指令搜尋、批次匯出、影像尺寸、離線 PWA——全部通過。

## 4. 功能完成度

見 [`feature-matrix.md`](feature-matrix.md)：105 項中 VERIFIED 44、TESTED 32、INTEGRATED 23、IMPLEMENTED 2、SPECIFIED 4、RELEASED 0。
「VERIFIED + TESTED」≈ 72% 只代表本矩陣列出的項目，**不是**與 Illustrator／Photoshop 的功能同等性。

## 5. 已知限制（摘要）

- 只有 sRGB 8-bit；無 CMYK、ICC、16／32-bit。
- PDF 匯出為 Beta：漸層、遮色片、效果、文字以點陣嵌入；無字型嵌入、無 PDF/X。
- PSD 匯入為 Beta：文字、Smart Object 轉為像素；調整圖層、圖層效果不讀取。
- AI／PDF 匯入、ML 選取、Warp 網格、Blend／Symbols／Live Paint 未實作。
- 液化與透視變形為實驗性／無 UI。
- 2048² 以上的濾鏡超過 1 秒；1000+ 物件接近 60 fps 預算。
- 只在 Chromium（容器）測試；其他瀏覽器、實機、觸控、壓力筆、真實輸入法未測。

完整清單：[`DEVELOPMENT_STATUS.md`](DEVELOPMENT_STATUS.md)、[`format-compatibility.md`](format-compatibility.md)、[`performance.md`](performance.md)。

## 6. 部署

**尚未部署。** 預期網址 https://namemena111027-ops.github.io/FORMATIVE/ 目前**不能**宣稱可用。

部署需要：
1. 將功能分支合併到 `main`（需要儲存庫擁有者同意；不得強制覆蓋）。
2. 儲存庫 Settings → Pages → Source 設為「GitHub Actions」。
3. `main` 上的 CI 依序執行 verify → deploy → smoke（煙霧測試會比對頁面上顯示的 commit SHA 與部署的 SHA）。

煙霧測試通過後，才可在 `DEVELOPMENT_STATUS.md` 把部署狀態改為「已部署」，並把功能矩陣中通過正式網址驗證的項目改為 RELEASED。

## 7. 下一步

依優先順序：見 [`roadmap.md`](roadmap.md)。最重要的三項：
1. 部署並在公開網址跑煙霧測試。
2. Firefox／WebKit E2E 與實機（平板 + 數位筆、中文輸入法）測試。
3. 濾鏡與大型文件的 GPU 路徑。

## 8. 交接

接手者請先讀 [`CONTINUE_DEVELOPMENT.md`](CONTINUE_DEVELOPMENT.md)（環境、指令、架構入口、每個模組的修改方式、測試慣例），再讀 [`architecture.md`](architecture.md)。
