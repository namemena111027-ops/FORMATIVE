# DEVELOPMENT_STATUS

> 此檔是專案的「目前狀態單一來源」。每完成一個可運作階段就更新（§75）。

| 項目 | 值 |
|---|---|
| 目前版本 | 0.1.0 |
| 原生格式版本 | 10（v1～v9 檔案自動遷移） |
| 開發分支 | `claude/formative-professional-editor-o72vpm` |
| 最後可用 commit | 以 `git log -1` 為準；CI 綠燈的 commit 都可視為可用版本 |
| 部署狀態 | **已部署**（2026-11-30）：PR #1 合併到 `main`（7e04b87），CI #43 部署成功，部署後 Smoke Test 對公開網址通過 |
| 預期網址 | https://namemena111027-ops.github.io/FORMATIVE/ |
| 最後更新 | 2026-12-06 |

## 測試結果（本機 + GitHub Actions）

| 套件 | 結果 | 備註 |
|---|---|---|
| TypeScript strict（`npm run typecheck`） | 通過 | |
| ESLint | 通過（0 error） | |
| Vitest 單元 + 整合 | 433／433 通過（55 檔） | 含模糊測試（8000 個突變輸入：.formative、SVG、PSD、PDF）、外部閱讀器（Poppler、librsvg）、ag-psd 產生的 PSD、cairo 產生的 PDF |
| 變異測試 | 6／6 變異被捕捉 | `npm run test:mutation` |
| Playwright E2E — Chromium（正式建置） | 174 項：整套一次執行 174 通過（2026-12-06，本機，含新的 alignKey.spec）；修正 debug-log #97 後整套連續 3 次無失敗 | 本機與 CI；含 §77 整合文件測試 |
| Playwright E2E — Firefox（CI） | run #68（commit 74eb080）通過；run #67（commit d408a8b）166 通過、5 跳過、0 失敗 | 跳過：CDP 觸控／筆（3）、手機模擬（Firefox 不支援 isMobile）、離線 fetch 檢查（Playwright 離線模擬下 fetch 失敗） |
| Playwright E2E — WebKit（CI） | run #67（commit d408a8b）166 通過、5 跳過、0 失敗；run #68（commit 74eb080）166 通過、1 失敗（螞蟻線移動檢查，見 debug-log #98）、1 偶發（物件選取測試等待 service worker 控制頁面，重試通過；WebKit 已知的 service worker 啟動問題） | 跳過：CDP 觸控／筆（3）、離線導航兩項（Playwright WebKit 離線模擬阻擋導航）；快取內容檢查在 WebKit 執行並通過 |
| 無障礙（axe-core，WCAG 2.1 AA） | 通過 | 首頁、編輯器（深／淺色）、對話框、指令面板、選單 |
| 部署後 Smoke Test | 對公開網址通過（CI #43） | 資源載入、編輯器初始化、建立文件、保存、匯出、深層連結不 404 |
| 效能基準 | 已量測（含 1×／4×／6× CPU 節流），見 `performance.md` | 非通過／失敗門檻 |
| 真實使用者測試、真機（平板＋筆、實際輸入法）、螢幕閱讀器 | **未進行** | 見 `user-testing-plan.md` |

## 模組狀態

**完成（有自動化測試）**：填滿不透明度、群組穿透、Photoshop 混合模式 27 種、圖層樣式（內陰影、內光暈、斜角和浮雕、筆畫、顏色／漸層覆蓋、緞面；格式 v4，Beta）、物件選取（機器學習，MediaPipe MagicTouch，Beta）、Live Paint（Beta）、即時 Repeat／Blend（格式 v3，Beta）、Symbols（格式 v2，Beta）、PDF／AI（PDF 相容）匯入（Beta）、液化（Beta，只重算筆刷範圍）、面板系統（收合、寬度、拖曳排序、分頁、浮動視窗、面板選單、視窗選單切換、依工作區保存）、文件模型與不變量、完整型別檢查（schema）、交易與 Undo、幾何（矩陣、Bézier、路徑、SVG path、即時形狀、曲線擬合）、Pathfinder（含曲線重建）、物件 ▸ 變形（再次變形、個別變形、移動／旋轉／鏡射／縮放／傾斜對話框與工具）、屬性面板的參考點九宮格與傾斜欄位、隔離模式、畫板面板、平滑工具／路徑橡皮擦／美工刀（Beta）、向量效果（圓角、鋸齒化、粗糙化、收縮與膨脹，格式 v6，Beta）與擴充外觀、全域色票與色票編輯（格式 v7，Beta）、群組選取／向量魔術棒（Y）／向量套索（Q）、漸層工具的畫布控制（起點、終點、色標）、變形效果（向量）與羽化（格式 v8）、彎曲效果（15 種樣式）與變形效果的參考點（格式 v9，Beta）、字元選項（全部大寫、小型大寫、上標、下標，格式 v8）與鍵盤字體調整（字級、字距、行距、基線位移）、OpenType 面板與字符面板（連字、替代字、分數、數字、位置、風格組合；格式 v10，只對內建 Inter 與匯入的字型有效，Beta）、對齊面板的關鍵物件、指定間距與依邊緣均分、畫板選項與文件出血（格式 v5，PDF BleedBox／TrimBox）、檔案 ▸ 全部關閉與回復至上次保存、位移與外框筆畫、可變寬度筆畫、簡化／反轉／連接／複合路徑、對齊／均分、吸附、曲率工具、形狀建立程式、Blend 與 Repeat（展開式）、分塊點陣與筆刷家族、選取遮罩、快速選取（依顏色）、濾鏡、調整、混合模式、扭曲／透視、網格彎曲、點陣化、Canvas 渲染器、文字排版、字型匯入與嵌入、SVG 匯入匯出、`.formative` 格式與 fixtures、IndexedDB 保存／自動保存／復原／分頁鎖／空間不足、專案管理、PNG／JPEG／WebP 匯出、PSD 部分匯入、PDF 匯出（Beta，經 Poppler 驗證）、i18n、快捷鍵、觸控／筆（模擬）、手機版版面（模擬）、無障礙（自動檢查）、PWA。

**已整合但缺自動化測試**：無。

**未開始（SPECIFIED）**：選取主體（自動，需授權已確認的模型）、CMYK／ICC／PDF/X、Display P3。

## 這一輪由測試找到並修正的錯誤

| 發現方式 | 問題 | 修正 |
|---|---|---|
| 模糊測試 | 雜湊正確但型別錯誤的 `document.json`（約 60 個不同的崩潰位置）可通過載入 | `schema.ts` 完整型別／範圍檢查；可修復的參照自動修復並提示；保存前也檢查 |
| 模糊測試 | SVG 數值溢位產生非有限座標 | 長度與 transform 溢位防護、逐節點 schema 檢查 |
| 模糊測試 | 損毀 PSD 觸發數 GB 配置（25 秒／記憶體耗盡） | 配置前依實際資料量檢查尺寸 |
| librsvg 對照 | SVG 剪裁組合在半透明底圖上透明度錯誤 | 與渲染器相同的模型輸出 |
| Poppler 對照 | （確認 PDF 正確；Splash 後端縮小影像有半像素偏移，改用 Cairo 後端比對） | – |
| 跨瀏覽器 E2E | 測試假設次像素滑鼠精度（Firefox／WebKit 為整數像素） | 測試輔助函式改送整數座標 |
| PWA 快取測試 | 主機回應 `Vary: Origin` 時 Service Worker 找不到自己預先快取的 JS／CSS，離線啟動可能失敗 | 查詢使用 `ignoreVary`；只有導航才退回 App Shell |
| axe-core | 下拉選單無名稱、白字對比 3.3:1、選單／分頁 ARIA 結構錯誤等 | 見 commit 585b0e9 |
| 模擬筆輸入 | 筆畫時手掌觸碰被當成第二指，啟動捏合並取消筆畫 | 筆使用中整段忽略觸控 |
| 單元測試 | 曲線擬合在長直邊外凸（影響可變寬度筆畫、位移、Pathfinder） | 長邊保留為直線、彎曲段加密取樣 |
| cairo 產生的 PDF | PDF 匯入時文字矩陣與運算元陣列共用而被清空 | 複製矩陣 |
| §77 整合測試 | SVG 文字每個字元一個 `<text>`，在其他程式中不是完整的字詞 | 同樣式連續字元合併為一個 `<text>`（逐字元 x） |
| E2E | 在「重新命名」對話框按 Enter 會讓同一次按鍵觸發重新聚焦的按鈕，對話框重新開啟 | Enter 送出時 `preventDefault` |
| 單元測試（新增） | **保存 → Undo → 另一種編輯後顯示「已保存」，自動保存跳過，作品可能遺失**；只改文件層欄位（例如重新命名符號）不算未保存 | revision 改為單調時鐘，提交時一律取得新 revision |
| 單元測試（新增） | Undo 後的新編輯可能沿用被復原版本的 revision，效果快取顯示舊影像 | 同上 |

## 已知重大問題與限制

1. **效能**：濾鏡為純 JS（2048² 高斯模糊 ≈ 1 s，Worker 中執行）；非破壞性效果與調整圖層在主執行緒計算，大畫面時拖曳不夠流暢；4× CPU 節流下 1000 個物件渲染約 110 ms。尚未使用 WebGL／WASM。
2. **調整圖層語意**：只作用於同一群組內、其下方的內容；群組預設隔離，勾選「穿透」後作用到群組下方（群組需 100% 不透明、正常模式、無遮色片與效果）。
3. **布林運算**：交點以 0.02 px 精度近似；複雜的 nonzero 自我交疊為近似結果。
4. **文字**：段落樣式以物件為單位；無標點擠壓；直排為基本版。
5. **字型**：系統字型無法轉外框；PDF 匯出不嵌入字型（文字轉為影像並報告）。
6. **PSD**：只支援 8-bit RGB；文字與 Smart Object 轉為像素；只以程式產生的 PSD 測試過。
7. **扭曲、網格彎曲、快速選取、液化**：只作用於像素圖層；網格彎曲為分段線性；快速選取依顏色判斷（非 AI）。
13. **物件選取（ML）**：第一次使用下載約 21 MB（只來自本網站）；模型以 512×512 運算，大圖邊緣不是像素精確；相鄰物件可能被合併、細部可能漏掉。需要 WebGL：CI 的 headless Firefox 沒有 WebGL（CI #29 記錄顯示 WebGL 2／1 皆建立失敗），因此 Firefox 只驗證「需要 WebGL」的明確錯誤，實際選取只在 Chromium、WebKit 驗證。
10. **PDF／AI 匯入**：漸層網格、圖樣、soft mask、Type 3 字型不匯入（報告）；CMYK 無色彩管理；文字以最接近的字型顯示。
8. **Blend／Repeat**：有展開式與即時兩種。即時版本的複本不能單獨選取或覆寫；Blend 只支援兩個路徑且無沿路徑分佈；沒有鏡像 Repeat。
12. **Live Paint**：只有封閉路徑分割區域、無間隙偵測、不能為邊上色、只支援純色。
11. **Symbols**：定義不可巢狀；實體不能覆寫定義內個別物件；無 9-slice；匯出 SVG／PDF 時展開為一般物件（外部程式看不到「符號」）。
9. **Undo 記憶體**：像素 patch 預算 768 MB，超過時丟棄最舊步驟。

## 下一步（優先順序）

1. 由儲存庫擁有者合併到 `main` 並啟用 GitHub Pages（Settings → Pages → Source：GitHub Actions）→ CI 部署並執行部署後 Smoke Test。（本工作環境的權限檢查拒絕了推送到 `main`。）
2. 依 `user-testing-plan.md` 進行真實使用者測試；在真機測試平板＋筆與實際中文輸入法；以螢幕閱讀器實測。
3. 濾鏡與效果效能：WebGL2 或 WASM 路徑，並把效果計算移到 Worker。
4. 以 Illustrator／Acrobat／Photoshop 的實際檔案測試 PDF／AI／PSD 匯入。
5. Live Paint 進階：開放路徑分割、間隙偵測、邊（筆畫）上色。
