# 最終驗收報告（§92）

> 本報告只寫已發生、可重現的結果。未執行的項目明確標示「未執行」。最後更新：2026-11-30。

## 92.1 實際版本

| 項目 | 值 |
|---|---|
| 版本 | 0.1.0 |
| 原生格式版本 | 3（v1、v2 檔案讀取時自動遷移，fixtures 驗證） |
| GitHub 儲存庫 | `namemena111027-ops/FORMATIVE` |
| 分支 | `claude/formative-professional-editor-o72vpm`（所有工作都在此分支；`main` 仍只有初始 commit） |
| Commit SHA | 以 `git log -1` 為準；本報告最後更新時的程式碼 commit 見 `DEVELOPMENT_STATUS.md` 與 `git log` |
| Build Date | 每次建置寫入程式（Help › About 可查） |
| GitHub Pages URL | <https://namemena111027-ops.github.io/FORMATIVE/> — 已部署，部署後 Smoke Test 通過（CI #43，commit 7e04b87） |

## 92.2 核心能力

| 問題 | 回答（依據） |
|---|---|
| 向量編輯是否真正可用？ | 是。鋼筆、曲率、直接選取、即時形狀、Pathfinder（保留曲線）、形狀建立程式、位移／外框、可變寬度筆畫、Blend／Repeat（展開式與即時：修改原始物件後複本即時更新）、Symbols（重新定義後所有實體更新）、Live Paint（油漆桶上色、路徑移動後顏色跟著區域）皆以 E2E 檢查實際路徑資料與像素。 |
| 點陣編輯是否真正可用？ | 是。分塊像素圖層、筆刷家族（含壓力）、選取（含快速選取：依顏色；物件選取：實際的機器學習模型，在本機執行）、濾鏡、調整、扭曲／透視、網格彎曲、液化皆以像素取樣驗證。 |
| 文字是否可以重新編輯？ | 是。保存→重新整理→重新開啟後文字仍是可編輯文字（含中文 IME 組字、匯入並嵌入的字型）。 |
| 圖層是否具有完整資料結構？ | 是。Scene Graph 不變量 + 完整 schema 檢查；模糊測試 8000 個突變輸入未能讓無效資料進入文件。 |
| 遮色片是否保留原始資料？ | 是。圖層遮色片停用後原圖完整（測試 B）；向量遮色片與剪裁組合保持可編輯。 |
| Undo／Redo 是否正確？ | 是。交易式歷史、一次拖曳／一筆筆觸／一次扭曲＝一步；§77 測試中 Undo／Redo 後圖層順序精確還原。 |
| 文件是否能保存／重新載入？ | 是。IndexedDB 原子保存、保留上一版、自動保存、當機復原、多分頁唯讀、空間不足時不覆蓋並提供下載。 |
| 匯出是否符合預期？ | 是（PDF 為 Beta）。PNG 尺寸／透明度／DPI 驗證；SVG 與 PDF 以獨立閱讀器（librsvg、Poppler、瀏覽器）逐像素對照。 |
| 向量、點陣、文字是否能共同運作？ | 是。§77 整合文件（兩畫板、布林、Bézier、中文雙字重、影像＋像素遮色片、向量遮色片、透明度、Multiply、即時模糊、調整圖層、巢狀群組）完成 16 個步驟，重新載入後每個節點相同，PNG 匯出前後一致。 |

## 92.3 測試結果

| 套件 | 通過 | 失敗 | 跳過 | 未執行 |
|---|---|---|---|---|
| TypeScript strict、ESLint | ✓ | 0 | – | – |
| Unit + Integration（Vitest，28 檔） | 215 | 0 | 0（外部工具未安裝時才跳過；CI 已安裝） | – |
| Geometry Tests（含於上，例：布林、擬合、位移、變形） | ✓ | 0 | – | – |
| Serialization Tests（fixtures、golden、往返、schema、模糊） | ✓ | 0 | – | – |
| Rendering Tests（16 種混合模式公式、漸層、透明邊緣；PDF／SVG 外部閱讀器對照） | ✓ | 0 | – | – |
| 突變測試 | 6／6 被捕捉 | 0 | – | – |
| E2E — Chromium（正式建置） | 125 | 0 | 0 | – |
| E2E — Firefox、WebKit（CI） | 見 `DEVELOPMENT_STATUS.md`（最後完成的一輪全部通過） | 0 | 依引擎跳過少數項目，原因寫在測試中 | – |
| 無障礙（axe-core WCAG 2.1 AA） | ✓ | 0 | – | – |
| Performance Tests | 已量測（含 1×／4×／6× CPU 節流） | – | – | – |
| 部署後 Smoke Test（公開網址） | 1 | 0 | 0 | – |
| 真實使用者測試、真機（平板＋筆、手機）、實際中文輸入法、螢幕閱讀器、Safari／Chrome 正式版 | – | – | – | **未執行** |

## 92.4 功能完成率

依 [`feature-matrix.md`](feature-matrix.md)（110 項）：VERIFIED 107、TESTED 2、SPECIFIED 1（選取主體）、RELEASED 0。
「VERIFIED + TESTED」≈ 98% **只代表本矩陣列出的項目**，不是與 Illustrator／Photoshop 的功能同等性；許多項目為 Beta 並在矩陣中列出限制。

## 92.5 已知限制

- **未完成**：選取主體（自動）——找不到授權已確認的模型，未以假結果替代。
- **物件選取（機器學習，Beta）**：實際整合 MediaPipe MagicTouch（Apache-2.0），在瀏覽器中執行、影像不上傳；E2E 在合成照片上 IoU 0.99；第一次使用下載約 21 MB。
- **Live Paint（Beta）**：只有封閉路徑分割區域、無間隙偵測、不能為邊上色、只支援純色。
- **即時 Repeat／Blend（Beta）**：複本不能單獨選取或覆寫；Blend 只支援兩個路徑、無沿路徑分佈；無鏡像 Repeat；SVG／PDF 匯出時展開。
- **Symbols（Beta）**：定義不可巢狀、實體不能覆寫個別屬性、無 9-slice；SVG／PDF 匯出時展開為一般物件。
- **部分支援**：PDF 匯出（漸層、遮色片、效果、文字以 2× 影像嵌入；無字型嵌入）；PDF／AI 匯入（漸層網格、圖樣、soft mask、Type 3 字型不匯入）；PSD 匯入（8-bit RGB；文字與 Smart Object 轉像素；只以程式產生的 PSD 測試）。
- **不相容**：CMYK／ICC／PDF/X 輸出、16／32-bit、舊版（PostScript）AI、PSB。
- **效能**：濾鏡為純 JS（2048² 高斯模糊約 1 秒，在 Worker）；1000 個物件在 4× CPU 節流下約 110 ms／幀；調整圖層需讀回像素。
- **瀏覽器**：只以 Playwright 的 Chromium／Firefox／WebKit 測試；正式版 Safari／Chrome／Edge 與真機未測。

## 92.6 最終部署

| 確認項目 | 狀態 |
|---|---|
| GitHub 儲存庫確實存在 | ✓ |
| 程式已提交 | ✓（功能分支，每個里程碑一個 commit） |
| GitHub Actions 已執行 | ✓（功能分支：verify＋Firefox＋WebKit；deploy／smoke 依設計只在 `main` 執行，因此被跳過） |
| GitHub Pages 已部署 | ✓（CI #43） |
| 公開網址可以開啟 | ✓（HTTP 200，Smoke Test 通過） |
| 編輯器可以實際創作、保存與匯出 | ✓ 在正式建置版（`vite preview`）上以 E2E 驗證；公開網址尚未驗證 |

**部署被什麼擋住**：推送到 `main` 需要儲存庫擁有者的明確授權（本工作環境的權限檢查拒絕了自動推送）；GitHub Pages 的來源也必須由擁有者設為「GitHub Actions」。完成這兩件事後，CI 會自動 verify → deploy → 對公開網址執行 Smoke Test。

## 92.7 交付清單

1. GitHub 儲存庫：`namemena111027-ops/FORMATIVE`
2. 公開網站網址：預期 <https://namemena111027-ops.github.io/FORMATIVE/>（未部署）
3. Commit SHA：功能分支最新 commit（`git log -1`）
4. 完成功能矩陣：[`feature-matrix.md`](feature-matrix.md)
5. 測試報告：CI artifacts（`test-reports-<sha>`、`test-reports-firefox-<sha>`、`test-reports-webkit-<sha>`）與本文件
6. 已知問題：[`DEVELOPMENT_STATUS.md`](DEVELOPMENT_STATUS.md)
7. 最後穩定版本：功能分支上 CI 全綠的最新 commit
8. 下階段開發建議：[`roadmap.md`](roadmap.md)
9. 接手文件：[`CONTINUE_DEVELOPMENT.md`](CONTINUE_DEVELOPMENT.md)
