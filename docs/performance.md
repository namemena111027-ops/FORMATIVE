# 效能紀錄

所有數字都是**實際量測**；環境不同結果會不同。測試程式：`tests/perf/benchmarks.spec.ts`（瀏覽器，`npm run bench:browser`）與 `tests/perf/engine.perf.test.ts`（Node，`npm run bench`）。

## 環境
- CPU：Intel Xeon 2.10 GHz × 4 vCPU（雲端容器），RAM 17 GB
- 瀏覽器：Chromium 158.0.8127.36（Playwright, headless），Node 22
- 建置：正式版（`vite build`），未開 DevTools

## 瀏覽器（每項取多次執行的範圍）

| 情境 | 結果 | §40 目標 | 判定 |
|---|---|---|---|
| App 載入到可互動 | 93–108 ms | — | — |
| 空白文件渲染一幀 | 2.2–2.4 ms | 60 fps（16.7 ms） | 達成 |
| 100 個向量物件渲染 | 5.2–5.5 ms | 60 fps | 達成 |
| 1 000 個向量物件渲染 | 14–18 ms | 60 fps | 邊界 |
| 10 000 錨點單一路徑渲染 | ≈ 13 ms | — | 達成 |
| 4096² 像素圖層渲染（快取） | 4–5 ms | — | 達成 |
| 4096² 文件完整渲染（無快取） | ≈ 49 ms | — | 低於 30 fps |
| 筆刷筆觸（60 個 Playwright 指標事件） | ≈ 1.1 s | — | 含 Playwright 事件派送開銷，**不代表**實際手寫延遲；實際延遲尚未以實機量測 |
| 保存 4096² 文件到 IndexedDB | 148–175 ms | — | — |
| 歷史記錄大小（測試情境） | ≈ 8 MB | — | — |
| JS heap（測試情境） | ≈ 51 MB | — | — |

## 引擎（Node）

| 運算 | 結果 |
|---|---|
| 筆刷 200 個 dab（大小 100）於 4096² 表面 | ≈ 256 ms |
| 高斯模糊 2048²，半徑 4（直接卷積） | ≈ 1.3 s |
| 高斯模糊 2048²，半徑 30（Young–van Vliet 遞迴） | ≈ 1.07 s |
| Bicubic 重新取樣 2048² → 3000² | 1.8–2.0 s |
| 布林聯集：40 角星形 ∪ 橢圓 | ≈ 29 ms |
| 保存 4096² 文件封裝（輸出 0.3 MB） | 246–361 ms |
| 讀取同一封裝 | 68–90 ms |

## CPU 節流（模擬較慢的裝置）

`tests/perf/throttled.spec.ts`，Chrome DevTools Protocol `Emulation.setCPUThrottlingRate`。節流只會讓主執行緒變慢，**不**模擬較慢的 GPU 或較少記憶體；不能取代實機量測。文件 2000×1500。

| 指標 | 1×（本機） | 4× 慢 | 6× 慢 |
|---|---|---|---|
| App 載入 | 149 ms | 441 ms | 499 ms |
| 空白文件渲染 | 2.5 ms | 11.2 ms | 20.9 ms |
| 100 個向量物件渲染 | 5.4 ms | 27.7 ms | 31.6 ms |
| 1000 個向量物件渲染 | 23.8 ms | 107.8 ms | 111.8 ms |
| 以方向鍵移動 1000 個選取物件（交易 + 重繪） | 38.3 ms | 171.4 ms | 267.3 ms |
| 保存 1000 個物件的文件 | 286 ms | 792 ms | 1381 ms |

解讀：在 4× 較慢的裝置上，1000 個物件的文件約每秒 9 幀，移動大量物件時有明顯延遲；100 個物件仍可流暢操作。

## 指標操作（滑鼠事件到畫面更新）

`tests/perf/interaction.spec.ts`（`npx playwright test --config playwright.perf.config.ts tests/perf/interaction.spec.ts`）。在頁面內送出合成的 PointerEvent，以 `performance.now()` 計時到**兩個** animation frame 之後，所以包含 React 提交與畫布重繪。兩幀的底線約 33.3 ms（無事可做時也一樣）。Headless Chromium、本機、1× CPU；每次執行的數字會有幾 ms 的浮動。

| 指標（中位數） | 1000 物件：修正前 | 1000 物件：修正後 | 3000 物件：修正前 | 3000 物件：修正後 |
|---|---|---|---|---|
| 滑鼠移動（hover）事件處理 | 1.4 ms | 1.8 ms | 5.2 ms | 6.2 ms |
| 點選一個物件（含兩幀） | 75.8 ms | 61.7 ms | 138 ms | 149 ms |
| **拖曳全部選取物件，每一步（含兩幀）** | **188.7 ms**（最慢 343 ms） | **64.7 ms**（最慢 108 ms） | **2535.8 ms** | **151.5 ms**（最慢 222 ms） |
| 放開滑鼠（提交交易） | 83 ms | 55 ms | 152 ms | 112 ms |

用 CPU profile（CDP `Profiler`）找到的原因與修正：
1. `transformWorld` 對每個物件呼叫一次 `updateNode`，而 `updateNode` 每次都複製整個節點表 → 移動 N 個物件是 O(N²)。改為 `batchUpdate`：一次複製、批次寫入（`src/core/document/tree.ts`）。3000 物件每步 2536 → 508 ms。
2. Layers 面板 1000 個縮圖在每一步都全部重畫（`getContext`／`getImageData`／`renderRegion` 佔 profile 約一半）。縮圖改為：只在內容真的改變時重畫（純平移不改變縮圖；子物件、像素版本、父層縮放／旋轉都列入比較），並且排入佇列、只畫在畫面上的列、每幀最多約 6 ms（`LayersPanel.tsx`）。順帶修正：群組縮圖原本在子物件改變時不會更新。
3. `geometryBounds` 每次都重算所有 Bézier 線段的邊界。幾何物件在文件中不可變，改為以物件為鍵快取（平移／縮放直接換算；旋轉／斜切仍重算）（`src/core/geometry/path.ts`）。

仍存在：Layers 面板沒有虛擬化（1000 物件 = DOM 中 1000 列），每一步 React 仍需重新渲染所有列（profile 中約 20 ms／步）；點選一個物件在 3000 物件時約 150 ms。

## 其他量測

| 情境 | 結果 | 來源 |
|---|---|---|
| 液化一個筆刷點（半徑 60，4096² 圖層） | 6.3 ms（改善前整張重算 878 ms） | `raster.filters.test.ts` |
| 即時 Repeat 重新計算視圖（每次文件變更後一次；之後的幀使用快取） | 10×10：0.30 ms；50×50（2500 個複本）：2.33 ms（中位數，Node、無繪製） | 本機量測腳本；`live.test.ts` 只檢查 < 500 ms |
| 物件選取（ML）：載入執行環境＋模型（本機伺服器、已含 SHA-256 檢查） | 約 0.3 s（headless Chromium，CPU／XNNPACK；實際網路下載約 21 MB 另計） | 原型量測腳本 |
| 物件選取（ML）：一次分割（512×384） | 約 0.4 s | 原型量測；`ml.spec.ts` 整個測試 2.4 s |
| 即時 Repeat 的繪製 | 與相同數量的展開物件相同（複本就是一般節點） | – |
| §77 整合文件（2 畫板、布林、Bézier、2 段中文字、影像＋遮色片、向量遮色片、Multiply、即時高斯模糊、色相／飽和度調整圖層、巢狀群組）完整渲染 | 中位數約 150 ms（Chromium，本機） | `final-integration.spec.ts` |

## 已知瓶頸與改善方向
1. **2048² 以上的濾鏡**超過 1 秒：已在 Worker 執行且可取消，但即時預覽只針對縮小的預覽區域。下一步：WebGL2 shader 或 WASM SIMD。
2. **1000+ 物件**接近一幀預算：下一步做 Layers 面板虛擬化、視口裁剪的空間索引（R-tree）與靜態圖層點陣快取。
3. **整頁無快取渲染**：調整圖層需 `getImageData` 讀回；下一步改為 GPU 合成。
4. 尚未在低階裝置（手機、平板）量測。
