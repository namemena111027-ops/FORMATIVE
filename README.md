# FORMATIVE

**Professional Vector & Raster Creative Workspace — 專業級向量繪圖、點陣影像編輯與數位視覺創作平台**

FORMATIVE 是一套在瀏覽器中執行的創作軟體：向量路徑、像素圖層、可編輯文字、遮色片、調整圖層與非破壞性效果存在**同一份文件**中，可以保存、重新開啟、繼續編輯，並匯出 PNG／JPEG／WebP／SVG／PDF。它以 Illustrator 與 Photoshop 的工作流程作為長期比較基準，但擁有獨立品牌、原創介面與自行實作的圖形引擎，不使用任何 Adobe 商標、圖示或程式碼。

- **Local-first**：不需登入；作品只存在你的裝置（IndexedDB），不會自動上傳。
- **繁體中文為主要介面語言**，並提供英文；支援中文輸入法、中英混排與禁則斷行。
- 公開網址：<https://namemena111027-ops.github.io/FORMATIVE/>（已部署，2026-12-13 PR #12；見下方〈部署〉）

## 目前狀態（誠實摘要）

| 項目 | 狀態 |
|---|---|
| 向量編輯（鋼筆、曲率、錨點、即時形狀、Pathfinder、形狀建立程式、漸層、可變寬度筆畫、Blend／Repeat） | 可用，端對端驗證 |
| 點陣編輯（分塊像素圖層、筆刷、橡皮擦、選取、快速選取（依顏色）、物件選取（機器學習）、遮色片、濾鏡、扭曲／透視、網格彎曲、液化） | 可用，端對端驗證（後四者 Beta） |
| 可編輯文字（IME、繁中排版、路徑文字、轉外框、字型匯入與嵌入、OpenType 面板與字符面板） | 可用；直排、轉外框與 OpenType 為 Beta（OpenType 只對內建 Inter 與匯入的字型有效） |
| 介面（依使用者提供的設計圖，2026-12-13）：打開連結直接進入「未命名-1」A3 文件（59.12 %）；控制列、兩欄工具列與繪圖模式、兩列狀態列、右側屬性面板與圖示列；工作區樣式的下拉清單 | 可用，端對端驗證。版面位置在設計稿 ±2 px 內；圖示與文字字形未達像素級一致（原因與分數見 `docs/design-fidelity.md`） |
| 產生向量（物件 ▸ 產生向量）：把影像描成每色一個填色路徑；本機計算，不使用 AI、不上傳 | 可用，端對端驗證（只有填色描圖） |
| 保存／重新載入／當機復原／多分頁保護／空間不足處理 | 可用，端對端驗證 |
| 匯出 PNG／JPEG／WebP／SVG | 可用，端對端驗證；SVG 經 librsvg 與瀏覽器對照 |
| 匯出 PDF、匯入 PDF／AI（PDF 相容）、匯入與匯出 PSD | 部分支援（Beta），PDF 經 Poppler 對照；限制見 `docs/format-compatibility.md` |
| Symbols（建立、置入、重新定義後所有實體更新、中斷連結；原生格式 v2） | 可用，端對端驗證（Beta） |
| 即時 Repeat（格狀／放射）與即時 Blend：修改原始物件或參數，複本即時更新（原生格式 v3） | 可用，端對端驗證（Beta） |
| Live Paint（封閉路徑交疊形成的區域以油漆桶上色，路徑移動後顏色跟著區域） | 可用，端對端驗證（Beta） |
| 物件選取（機器學習）：點按物件即選取；MediaPipe MagicTouch 模型（Apache-2.0）在瀏覽器中執行，影像不上傳，第一次使用時從本網站下載約 21 MB | 可用，端對端驗證（Beta） |
| 選取主體（自動找出主體） | **未實作**（沒有授權已確認的模型；不以假結果替代） |
| 瀏覽器 | Chromium、Firefox、WebKit 的 E2E 皆在 CI 通過（少數項目依引擎跳過，見 release-test-matrix） |
| GitHub Pages 正式部署 | 已部署：<https://namemena111027-ops.github.io/FORMATIVE/>（部署後 Smoke Test 通過） |

完整逐項狀態：[`docs/feature-matrix.md`](docs/feature-matrix.md)（181 項；VERIFIED 178、TESTED 2、SPECIFIED 1、RELEASED 0）。

## 快速開始

```bash
npm ci                # 依 package-lock 安裝（.npmrc 含 legacy-peer-deps）
npm run dev           # http://localhost:5173/
npm run build         # 產出 dist/（base path /FORMATIVE/）
npm run preview       # http://localhost:4173/FORMATIVE/
```

需求：Node.js 20+（CI 使用 22）。

## 測試

```bash
npm run typecheck                # TypeScript strict
npm run lint                     # ESLint
npm test                         # Vitest：單元 + 整合 + 模糊測試 + 外部閱讀器（187 tests）
npm run test:mutation            # 變異測試：刻意破壞 6 個核心行為，測試必須失敗
npm run build && npm run test:e2e   # Playwright（Chromium，正式建置版，75 tests）
npm run bench                    # 引擎效能基準（Node）
npm run build && npm run bench:browser  # 瀏覽器效能基準
E2E_ALL_BROWSERS=1 npm run test:e2e     # Firefox／WebKit（CI 每次 push 執行；本機需先安裝瀏覽器）
```

測試以**實際文件資料與輸出像素**判定（例如：保存→重新整理→重新開啟後，路徑錨點仍可編輯；16 種混合模式的 Canvas 輸出與 W3C 公式逐像素比對；匯出的 PDF／SVG 以 Poppler、librsvg 開啟後與 PNG 匯出逐像素比對；解析器以 8000 個突變輸入做模糊測試；axe-core 無障礙檢查）。外部閱讀器測試需要 `poppler-utils` 與 `librsvg2-bin`，未安裝時會跳過並說明。

## 部署

`.github/workflows/ci.yml`：Typecheck → Lint → Vitest → 變異測試 → Build → Playwright E2E →（僅 `main`）部署 GitHub Pages → 對公開網址執行部署後 Smoke Test（資源載入、建立向量與像素圖層、保存、匯出、重新整理、深層連結、Commit SHA 一致）。`rollback.yml` 可重新部署任一已驗證的 commit。

要讓網址上線，需要：

1. 將功能分支合併進 `main`（或允許推送到 `main`）。
2. 在 GitHub：Settings → Pages → Build and deployment → Source 選 **GitHub Actions**。

## 原生格式 `.formative`

ZIP 容器：`mimetype`、`manifest.json`（每個項目的 SHA-256 與大小）、`document.json`、`rasters/*.bin`（稀疏分塊）、`assets/<sha256>`（原始影像／字型位元組，內容定址去重）、`preview.png`。版本化、可遷移、拒絕覆寫較新版本檔案。規格：[`docs/native-format-spec.md`](docs/native-format-spec.md)。

## 匯入／匯出相容性

| 格式 | 匯入 | 匯出 |
|---|---|---|
| FORMATIVE | 完整 | 完整 |
| PNG／JPEG／WebP／GIF | 影像（嵌入或像素圖層） | PNG（含 DPI）／JPEG／WebP |
| SVG | 向量、文字、漸層、單一路徑 clip-path（清除不安全內容並報告） | 真向量；像素圖層以 PNG 嵌入；調整圖層省略並報告 |
| PDF | Beta：路徑、文字、影像、透明度、混合、剪裁 | Beta：向量路徑＋影像退回 |
| PSD | Beta：8-bit RGB 圖層／群組／遮色片 | Beta：8-bit RGB 分層（文字與向量點陣化） |
| AI | Beta：PDF 相容的 .ai（經由 PDF 內容） | 不支援 |

詳見 [`docs/format-compatibility.md`](docs/format-compatibility.md)。

## 技術架構

React 19 + TypeScript + Vite。圖形引擎與 UI 完全分離：

```
src/core/      文件模型、幾何（矩陣、Bézier、路徑、布林）、歷史、選取遮罩、序列化
src/engine/    分塊點陣、筆刷、濾鏡、調整、混合、文字排版、Canvas 渲染器、SVG 匯出、Worker
src/app/       EditorEngine、DocSession（交易）、指令登錄、快捷鍵、i18n、各類操作
src/tools/     工具登錄（選取、鋼筆、筆刷……，每個工具皆為明確狀態機）
src/components React UI（選單、工具列、面板、對話框、Viewport）
src/storage/   IndexedDB、自動保存、當機復原、分頁鎖
src/features/  濾鏡登錄、範本、PSD 匯入與匯出、PDF 匯入與匯出
```

設計決策與理由：[`docs/architecture.md`](docs/architecture.md)。

## 已知問題（節錄）

- 高斯模糊等濾鏡為純 JS：2048² 約 1 秒（在 Worker 執行，不卡 UI）；非破壞性效果在主執行緒計算（有快取）。
- 調整圖層每次重繪需讀回畫布像素，畫面很大時拖曳較不流暢。
- 系統字型無法轉外框（瀏覽器不提供字型檔），需匯入字型檔。
- 自動化測試在 Chromium、Firefox、WebKit（Playwright）執行；真實平板／手機、繪圖筆、實際中文輸入法、螢幕閱讀器、Safari／Chrome 正式版尚未測試。
- 色彩只有 sRGB 8-bit；CMYK 匯入以簡單公式轉換，無 ICC 色彩管理。

完整清單：[`docs/DEVELOPMENT_STATUS.md`](docs/DEVELOPMENT_STATUS.md)。

## 文件索引

| 文件 | 內容 |
|---|---|
| [feature-matrix.md](docs/feature-matrix.md) | 逐項功能狀態 |
| [DEVELOPMENT_STATUS.md](docs/DEVELOPMENT_STATUS.md) | 版本、最後可用 commit、測試結果、部署狀態、已知問題 |
| [CONTINUE_DEVELOPMENT.md](docs/CONTINUE_DEVELOPMENT.md) | 給下一位開發者／AI 的接手指南 |
| [architecture.md](docs/architecture.md) | 架構與工程決策（ADR） |
| [native-format-spec.md](docs/native-format-spec.md) | `.formative` 格式規格 |
| [format-compatibility.md](docs/format-compatibility.md) | PSD／SVG／PDF 等相容性層級 |
| [threat-model.md](docs/threat-model.md) | 威脅模型與安全邊界 |
| [release-test-matrix.md](docs/release-test-matrix.md) | 瀏覽器／OS／裝置／情境測試矩陣（已測與未測） |
| [performance.md](docs/performance.md) | 效能基準與測試環境 |
| [acceptance-report.md](docs/acceptance-report.md) | §92 正式驗收報告 |
| [design-case-study.md](docs/design-case-study.md) | 作品集設計個案 |
| [ai-collaboration.md](docs/ai-collaboration.md) | AI 協作範圍與分工 |
| [debug-log.md](docs/debug-log.md) | 除錯紀錄 |
| [design-fidelity.md](docs/design-fidelity.md) | 設計稿還原：量測方式、分數、元件清單、偏差與限制 |
| [final-qa.md](docs/final-qa.md) | 最終品質驗證：測試紀錄（PASS／FAIL）、修正的錯誤、效能數字、已知問題 |
| [roadmap.md](docs/roadmap.md) | 下一階段路線 |
| [user-testing-plan.md](docs/user-testing-plan.md) | 使用者測試計畫（尚未執行） |

## 版本紀錄

- **0.1.0**（2026-11-29～30）：第一個可用版本——文件核心、向量與點陣引擎、文字、遮色片、效果、保存與復原、匯入匯出、雙語 UI、CI。後續同版本內加入：Firefox／WebKit E2E、外部閱讀器驗證、模糊測試與完整 schema 檢查、無障礙修正、觸控／筆輸入修正、扭曲／透視、網格彎曲、快速選取、Blend／Repeat、PDF／AI 匯入、§77 整合測試、液化效能，以及這些測試找到的錯誤修正（見 `docs/debug-log.md`）。

## AI 協作

本專案的需求規格由專案擁有者撰寫；程式碼、測試與文件由 Anthropic 的 Claude（Claude Code）在擁有者指示下產生。詳細分工與尚待擁有者親自完成的事項見 [`docs/ai-collaboration.md`](docs/ai-collaboration.md)。

## 授權與第三方元件

原始碼目前未附開源授權（`UNLICENSED`，保留所有權利）。第三方元件：React（MIT）、polygon-clipping（MIT）、fflate（MIT）、opentype.js（MIT）、Inter 字型（SIL OFL 1.1）。圖示為本專案原創。
