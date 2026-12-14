# 最終品質驗證（2026-12-13）

基準：PR #14 合併後的 `main`（a29dd78），已部署且部署後 smoke test 通過。
本輪修正經 PR #15 合併為 `main` f9b9a82，2026-12-14 00:39 UTC 部署到 GitHub Pages，並在正式網址重新驗證（第 7 節）。

狀態標記：**PASS** 已實際測試且通過；**FAIL** 已測試但失敗；**NOT TESTED** 未測試；**BLOCKED** 受環境限制無法測試。

## 1. 測試方式

| 層級 | 內容 | 環境 |
|---|---|---|
| 靜態 | `npm run typecheck`、`npm run lint` | Node 22 |
| 單元／整合 | `npx vitest run`（含本輪新增 `tests/unit/finalQa.test.ts`） | happy-dom |
| E2E 回歸 | `npx playwright test --project=chromium`（含本輪新增 `tests/e2e/finalQa.spec.ts`） | production build（`vite preview`，`/FORMATIVE/`），1440×900 |
| 探索式瀏覽器測試 | 以 Playwright 實際操作 production build，逐項記錄結果（腳本不進 repo，結果記在下表） | Chromium，1440×878，DSF 1 |
| CI | Chromium、Firefox、WebKit（2 分片） | GitHub Actions |
| 正式網站 | 部署後 smoke test（CI）＋手動腳本對正式網址重跑 | https://namemena111027-ops.github.io/FORMATIVE/ |

## 2. 本輪發現並修正的錯誤

| 編號 | 級別 | 模組 | 重現步驟 | 預期 | 實際（修正前） | 根本原因 | 修正 | 驗證 |
|---|---|---|---|---|---|---|---|---|
| QA-1 | P2 | 所有數值欄（`NumberField`） | 選取物件 → 屬性 W 欄清空（或只留空白）→ Enter／離開欄位 | 不變 | 寬度變成最小值 0.001 mm（物件塌成一條線）；X/Y 變 0、描邊變 0 pt 等 | `Number('') === 0`，空字串被當成 0 提交 | 空白輸入視為「不變」，恢復顯示原值 | 單元＋E2E＋探索腳本 PASS；修正前 E2E 在正式網站重現 |
| QA-2 | P2 | 屬性 W/H（`setFrame`） | W 誤打 `1e30`（被夾到 10⁹ mm）→ 再輸入 `40` | 寬度回到 40 mm | 顯示「尺寸必須大於 0」，無法改回（只能撤銷） | 以「新舊尺寸比例 < 10⁻⁶」判定為 0 尺寸，比例很小但結果是合法尺寸 | 改為檢查縮放倍率是否為有限且非 0（> 10⁻¹²） | 單元（修正前失敗）＋E2E PASS |
| QA-3 | P2 | 新文件、畫板（`artboard`） | 新文件寬高 1e9 px →「建立」→ 圖層 ▸ 新增像素圖層 | 不可建立點陣圖層無法覆蓋的畫板，或給出明確原因 | 可建立；新增像素圖層失敗，錯誤訊息為英文 `Surface exceeds the maximum supported size` | 畫板尺寸沒有上限，但點陣圖層以畫板大小建立、上限 16384×16384 | 畫板面積上限 = 點陣上限：新文件對話框顯示原因並停用「建立」；畫板欄位、畫板工具拖曳、新增畫板一致拒絕；點陣錯誤改為可翻譯訊息 | 單元（修正前失敗）＋E2E PASS |
| QA-4 | P3 | 圖層面板不透明度／填色不透明度 | 欄位全選 → Backspace → 輸入 40 | 40 % | 清空瞬間不透明度變 0（物件消失），欄位顯示 `040` | 每次按鍵都以 `Number(value)` 套用，空字串 = 0 | 編輯中保留輸入文字；空白或非數字不套用；數值夾在 0–100 | 單元＋E2E PASS；第一版修正被 E2E 抓到「清空後會跳回 100、再打 40 變 10040」，已改用編輯草稿修正 |
| QA-5 | P3 | 撤銷（數值欄） | 1.5 秒內連續在 W 輸入兩個值 | 兩個撤銷步驟 | 合併成一步，撤銷直接回到最初的寬度 | 同一屬性的連續變更在 1.5 秒內合併（為拖曳數值與方向鍵設計） | 鍵入並確認的數值各自成為一步；拖曳標籤與方向鍵仍合併 | 單元＋E2E PASS |

沒有發現 P0 或 P1 問題。

## 3. 探索式瀏覽器測試紀錄

（production build，Chromium 1440×878，DSF 1；每項均為實際操作並以文件資料驗證，不只看畫面）

| 組 | 檢查項目 | 結果 |
|---|---|---|
| 座標、視窗、數值欄、欄位內快捷鍵 | first load opens 未命名-1 with the viewport and no horizontal page overflow | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | rect corners = mouse at default 59.12 % (top-left of artboard) | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | rect corners = mouse at default zoom (centre) | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | rect corners = mouse at default zoom (bottom-right of artboard) | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | rect corners = mouse after zooming in 4 steps | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | rect corners = mouse after zooming out | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | rect corners = mouse after wheel panning | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | rect corners = mouse after Ctrl+wheel zoom | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | rect corners = mouse with the view rotated ~28.6° | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | rect corners = mouse after resizing the window to 1280×800 | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | canvas backing store follows the window (no blur after resize) | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | collapsing the dock widens the canvas and drawing stays exact | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | Properties W is visible for a selected rectangle | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | W: an empty entry leaves the width unchanged | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | W: whitespace leaves the width unchanged | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | W: non-numeric text leaves the width unchanged | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | W: "100/2" = 50 (in document units) | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | W: decimal 12.5 | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | W: zero is clamped to a positive width | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | W: negative is clamped to a positive width | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | W: 1e30 is clamped, stays finite | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | W: 1/0 (Infinity) rejected | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | W: Escape cancels a typed value | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | W: one undo step per committed value | **PASS** |
| 座標、視窗、數值欄、欄位內快捷鍵 | typing tool keys, Delete, Ctrl+A, Ctrl+Z in a field stays in the field | **PASS** |
| 超大尺寸、圖層透明度欄 | W: non-numeric text on a fresh rectangle leaves it unchanged | **PASS** |
| 超大尺寸、圖層透明度欄 | new document: width 1e9 px is refused or clamped to a workable size | **PASS** |
| 超大尺寸、圖層透明度欄 | pixel layer on that document does not hang or throw | **PASS** |
| 超大尺寸、圖層透明度欄 | Layers panel opacity: clearing the field does not make the object invisible | **PASS** |
| 情境 A（向量創作→儲存→還原）、情境 B（撤銷／重做） | A3 rectangle tool draws a rectangle (UI) | **PASS** |
| 情境 A（向量創作→儲存→還原）、情境 B（撤銷／重做） | A4 change fill through the control bar / properties swatch | **PASS** |
| 情境 A（向量創作→儲存→還原）、情境 B（撤銷／重做） | A5 change stroke weight through the control bar field | **PASS** |
| 情境 A（向量創作→儲存→還原）、情境 B（撤銷／重做） | A6 move the rectangle by dragging it with the selection tool | **PASS** |
| 情境 A（向量創作→儲存→還原）、情境 B（撤銷／重做） | A7 resize the rectangle from its bottom-right handle | **PASS** |
| 情境 A（向量創作→儲存→還原）、情境 B（撤銷／重做） | A8 pen: click, click-drag (curve), click, Enter → open path with a curved segment | **PASS** |
| 情境 A（向量創作→儲存→還原）、情境 B（撤銷／重做） | A9 direct selection moves one anchor of the pen path | **PASS** |
| 情境 A（向量創作→儲存→還原）、情境 B（撤銷／重做） | A10 type tool: click, type text, Escape → text node with that text | **PASS** |
| 情境 A（向量創作→儲存→還原）、情境 B（撤銷／重做） | A11 change the font size of the text through Properties/Character | **PASS** |
| 情境 A（向量創作→儲存→還原）、情境 B（撤銷／重做） | A12 a second layer, the text moved to it, layer order changed | **PASS** |
| 情境 A（向量創作→儲存→還原）、情境 B（撤銷／重做） | A14 save with Ctrl+S | **PASS** |
| 情境 A（向量創作→儲存→還原）、情境 B（撤銷／重做） | A15/16 reload, reopen the project from the start screen, document identical | **PASS** |
| 情境 A（向量創作→儲存→還原）、情境 B（撤銷／重做） | B undo/redo: create, move, recolour, resize, delete → 5 undos back, 5 redos forward | **PASS** |
| 情境 A（向量創作→儲存→還原）、情境 B（撤銷／重做） | B drag move = exactly one undo step | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | brush paints on the active pixel layer at the pointer | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | eraser on a second layer does not touch the first layer | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | eraser on the brushed layer erases, one undo restores | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | a hidden layer is not painted on (brush refuses or does nothing) | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | a locked object cannot be moved with the selection tool | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | tool keys switch tools (V, P, M, T, B, E, H, Z) | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | Ctrl+A selects all objects, Delete removes them, Ctrl+Z brings them back | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | arrow keys nudge the selection by 1 document unit, Shift+arrow by 10 | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | Ctrl+= / Ctrl+- zoom in and out | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | Ctrl+N opens New Document, Escape closes it with no leftover overlay | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | menus: open File, Escape closes, the canvas gets pointer events again | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | context menu opens inside the window near the bottom-right corner | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | custom dropdown: keyboard opens, arrows move, Enter picks, Escape closes | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | responsive 1440×878: no page overflow, toolbar/viewport/dock do not overlap, artboard ratio kept | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | responsive 1366×768: no page overflow, toolbar/viewport/dock do not overlap, artboard ratio kept | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | responsive 1280×800: no page overflow, toolbar/viewport/dock do not overlap, artboard ratio kept | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | responsive 1024×768: no page overflow, toolbar/viewport/dock do not overlap, artboard ratio kept | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | responsive 768×1024: no page overflow, toolbar/viewport/dock do not overlap, artboard ratio kept | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | responsive 390×844: no page overflow, toolbar/viewport/dock do not overlap, artboard ratio kept | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | stress 100 vector objects: build, render, drag, undo, save | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | stress 500 vector objects: build, render, drag, undo, save | **PASS** |
| 點陣、圖層、快捷鍵、選單、下拉清單、響應式、壓力 | stress 1000 vector objects: build, render, drag, undo, save | **PASS** |
| 情境 D（長時間操作） | D: 40 rounds of mixed work (draw, pen, panels, zoom, pan, undo/redo, menus) with no errors | **PASS** |
| 情境 D（長時間操作） | D: event listeners and DOM nodes do not grow with use | **PASS** |
| 情境 D（長時間操作） | D: heap growth stays proportional to the document (< 20 MB over 40 rounds) | **PASS** |
| 情境 D（長時間操作） | D: save after the long session works and restores | **PASS** |
| 指標邊界情況、快捷鍵提示一致性、圖層重新命名 | drag a rectangle out of the window and release there: one rectangle, tool not stuck | **PASS** |
| 指標邊界情況、快捷鍵提示一致性、圖層重新命名 | switching tool with a key in the middle of a drag leaves no half-made object or stuck state | **PASS** |
| 指標邊界情況、快捷鍵提示一致性、圖層重新命名 | window losing focus mid-drag cancels cleanly (no stuck drag) | **PASS** |
| 指標邊界情況、快捷鍵提示一致性、圖層重新命名 | every tool button whose tooltip names a single-key shortcut selects that tool when the key is pressed | **PASS** |
| 指標邊界情況、快捷鍵提示一致性、圖層重新命名 | Layers: renaming a layer and pressing Delete/Backspace/V inside the name edits the name only | **PASS** |
| 形狀工具（8 種） | shape tool rect（矩形）: one drag draws one path where the drag was, one undo step, undo removes, redo restores | **PASS** |
| 形狀工具（8 種） | shape tool roundRect（圓角矩形）: one drag draws one path where the drag was, one undo step, undo removes, redo restores | **PASS** |
| 形狀工具（8 種） | shape tool ellipse（橢圓）: one drag draws one path where the drag was, one undo step, undo removes, redo restores | **PASS** |
| 形狀工具（8 種） | shape tool polygon（多邊形）: one drag draws one path where the drag was, one undo step, undo removes, redo restores | **PASS** |
| 形狀工具（8 種） | shape tool star（星形）: one drag draws one path where the drag was, one undo step, undo removes, redo restores | **PASS** |
| 形狀工具（8 種） | shape tool line（直線）: one drag draws one path where the drag was, one undo step, undo removes, redo restores | **PASS** |
| 形狀工具（8 種） | shape tool arc（弧形）: one drag draws one path where the drag was, one undo step, undo removes, redo restores | **PASS** |
| 形狀工具（8 種） | shape tool spiral（螺旋）: one drag draws one path where the drag was, one undo step, undo removes, redo restores | **PASS** |
| 形狀工具（8 種） | rect with Shift held draws a square | **PASS** |
| 形狀工具（8 種） | line with Shift held snaps to 45° steps | **PASS** |

合計：PASS 84，FAIL 0

同一批腳本在修正前的正式網站（a29dd78）上重跑：QA-1～QA-4 全部重現（W 欄清空變 0.0028 pt、1e9 px 文件可建立且新增像素圖層出現英文 RangeError、圖層不透明度欄清空變 0 並顯示 `040`），其餘項目結果相同。

### 視覺回歸（修正前後）

正式網站（修正前）與本輪 build，在 1440 × 878、DSF 1、相同文件狀態下逐像素比對：

| 狀態 | 不同的像素 |
|---|---|
| 開啟時的預設畫面 | 0 |
| 選取矩形（屬性面板 X／Y／W／H） | 0 |
| 圖層面板（含不透明度欄） | 0 |
| 新文件對話框（一般尺寸） | 0 |

只有在新文件尺寸超過上限時才會多出一行既有樣式（`.error`）的說明文字，並停用「建立」。

## 4. 效能（實測，非推估）

以 production build、Chromium（無頭、本機 CPU）量測；每個物件都是真的文件節點。數字包含自動化本身的開銷，用來看趨勢，不代表使用者電腦上的絕對值。

| 物件數 | 完整重繪（1280×800，5 次中位數） | 全選後拖曳（30 次指標移動） | 撤銷一次 | 儲存 | 縮放 6 次 |
|---|---|---|---|---|---|
| 100 | 4.2 ms | 554 ms（約 18 ms／次） | 56 ms | 77 ms | 73 ms |
| 500 | 5.7 ms | 1102 ms（約 37 ms／次） | 81 ms | 97 ms | 121 ms |
| 1000 | 10.1 ms | 1838 ms（約 61 ms／次） | 102 ms | 136 ms | 182 ms |

長時間操作（情境 D，40 輪混合操作）：事件監聽器 339 → 339、DOM 節點 1699 → 1699（不隨使用增加）；GC 後 JS heap 7.4 → 8.8 MB（增加量與文件內容相符）；沒有錯誤、沒有凍結。

## 4.5 最終測試清單

依據欄說明證據來源：「探索」＝第 3 節的瀏覽器操作；「E2E」＝`tests/e2e` 回歸（Chromium 本機 291 項、CI 另跑 Firefox／WebKit）；「正式」＝對正式網址實際操作。

| 測試項目 | 結果 | 依據 |
|---|---|---|
| 網站載入 | PASS | 正式（f9b9a82：部署後 smoke、關於對話框的 commit、本輪全部腳本） |
| 頁面重新整理 | PASS | 正式 smoke（重新整理、深層網址不 404）；探索（情境 D 重新整理後還原） |
| UI 主要版面 | PASS | 修正前後 0 像素差異；與設計稿的差距見 design-fidelity.md |
| 圖標 | PASS | 修正前後 0 像素差異（沒有缺失或變形）；E2E uiFoundation |
| 按鈕 | PASS | 探索（工具、選單、停駐區收合、新文件）；E2E |
| 輸入框 | PASS | 探索（空值、0、負數、小數、算式、非數字、極大值、Escape）；本輪修正 QA-1／2／4／5 |
| 下拉選單 | PASS | 探索（鍵盤開啟、方向鍵、Enter、Escape、焦點返回）；E2E designFidelity |
| 工具切換 | PASS | 探索（21 個工具提示的快捷鍵逐一按下比對） |
| 選取工具 | PASS | 探索（點選、拖曳移動、控制點縮放、鎖定物件不可移動）；E2E |
| 鋼筆工具 | PASS | 探索（直線＋曲線＋開放路徑、直接選取移動錨點）；E2E penAcceptance |
| 形狀工具 | PASS | 探索（矩形、圓角矩形、橢圓、多邊形、星形、直線、弧形、螺旋：位置、單一撤銷步驟、撤銷／重做；Shift 正方形與 45° 直線）；E2E（橢圓、星形） |
| 筆刷工具 | PASS | 探索（在指標位置繪製、隱藏圖層不受影響） |
| 橡皮擦 | PASS | 探索（只擦目前圖層、撤銷復原） |
| 文字工具 | PASS | 探索（中英混合輸入不觸發快捷鍵、改字級） |
| 圖層 | PASS | 探索（新增、排序、重新命名、隱藏、鎖定）；E2E layersOrder |
| 物件變形 | PASS | 探索（拖曳移動誤差 0 px、控制點縮放、W 欄） |
| 撤銷 | PASS | 探索（5 步逐步撤銷、拖曳只算一步） |
| 重做 | PASS | 探索（5 步逐步重做、新操作後重做分支清除） |
| 快捷鍵 | PASS | 探索（工具鍵、Ctrl+A／Delete／Z／Shift+Z／S／N、方向鍵、Ctrl+±；欄位內不觸發） |
| 文件儲存 | PASS | 探索（Ctrl+S；1000 物件 136 ms） |
| 文件還原 | PASS | 探索（重新整理 → 最近的專案 → 所有節點 JSON 完全相同） |
| 匯入 | PASS | E2E（SVG、PNG、PDF、PSD 匯入；本輪未另做探索） |
| 匯出 | PASS | 正式 smoke（PNG 下載）；E2E（SVG、PDF、PSD 並以外部讀取器驗證） |
| 縮放 | PASS | 探索（選單、Ctrl+±、Ctrl+滾輪；縮放後繪製誤差 0 px） |
| 平移 | PASS | 探索（滾輪平移後繪製誤差 0 px） |
| 視窗調整 | PASS | 探索（6 種尺寸不溢出、不重疊、畫板比例不變；調整後繪製誤差 0 px） |
| 效能 | PASS（附註） | 第 4 節；1000 物件全選拖曳偏慢，列為已知問題 |
| Console | PASS | 所有探索腳本 0 個 console 錯誤與 pageerror |
| Network | PASS | 所有探索腳本 0 個 4xx／5xx 或失敗請求 |
| GitHub Pages | PASS | f9b9a82 部署與部署後 smoke 通過；第 7 節在正式網址重跑 |
| 實體行動裝置、Safari／Edge 手動操作、Mac 實機 ⌘ 鍵 | BLOCKED | 本環境沒有這些裝置與瀏覽器 |

## 5. 安全檢查

- 工作目錄與完整 Git 歷史：未發現 API 金鑰、權杖、私鑰、密碼或 `.env` 類檔案。
- 原始碼沒有寫死的外部網址（除 SVG 命名空間）；作品只存在瀏覽器 IndexedDB，不上傳。
- 本輪沒有新增依賴套件。

## 6. 已知問題與限制（未修正，誠實列出）

| 項目 | 影響 | 說明／替代做法 |
|---|---|---|
| 大量物件同時拖曳偏慢 | 一般（P3，效能） | 選取 1000 個物件拖曳，自動化量測每次指標移動約 61 ms（100 個約 18 ms，含自動化本身的開銷）；不會凍結，但不如少量物件順。沒有在本輪改動拖曳引擎（風險高於效益）。 |
| 重新整理後開啟的是新的「未命名」文件 | 設計如此 | 已儲存的作品在開始畫面「最近的專案」，未儲存的工作會提示復原；本輪以「重新整理 → 從最近的專案開啟 → 逐一比對所有物件」驗證還原一致。 |
| 由超大 SVG 開啟的文件 | 低 | 為了不擋住匯入，開啟 SVG 時仍依內容尺寸建立畫板；若超過 16384² 像素，新增像素圖層會顯示（已翻譯的）尺寸過大訊息。 |
| 圖示與文字未達設計稿像素級一致 | 視覺 | 見 `design-fidelity.md`：圖示為自繪 SVG（不可描摹商業軟體圖示）、量測環境字型與使用者電腦不同。本輪沒有改動任何視覺規格。 |
| 手機尺寸 | 限制 | 390 × 844 下版面不溢出、工具列與畫布不重疊、畫板比例正確；但完整桌面操作（多面板同時開啟、精細鍵盤操作）沒有全部針對手機調整，主要驗收仍以桌面為準。 |
| 實體裝置與其他瀏覽器 | 無法驗證 | Firefox 與 WebKit 只有 CI 的自動化測試；沒有在實體 iPad／手機、Safari、Edge 上手動操作。macOS 的 ⌘ 鍵只有程式層判斷與單元測試，沒有在 Mac 實機上驗證。 |
| 剪貼簿與真實檔案對話框 | 部分驗證 | 系統剪貼簿與作業系統的開檔對話框無法在無頭瀏覽器中由真人操作；以 E2E 的事件與檔案注入驗證。 |

## 7. 正式網站驗收（f9b9a82，2026-12-14）

網址：https://namemena111027-ops.github.io/FORMATIVE/

| 檢查 | 結果 | 說明 |
|---|---|---|
| `main` CI（run 49185287456） | PASS | Typecheck／Lint／Vitest／Build／Chromium E2E、Firefox、WebKit 1/2、WebKit 2/2、部署、部署後 smoke 全部成功 |
| 正式網站的版本 | PASS | 說明 ▸ 關於顯示 commit `f9b9a82f878d`，等於合併後的 `main` |
| 第 3 節全部探索腳本，對正式網址重跑 | PASS 84，FAIL 0 | 0 個 console 錯誤、0 個 pageerror、0 個失敗請求 |
| `finalQa.spec.ts`＋`coreAcceptance.spec.ts`，以 `E2E_BASE_URL` 對正式網址執行 | 8 項通過 | QA-1～QA-5 的修正與核心五項驗收在正式網站成立 |
| 視覺回歸：正式網站（修正後）對修正前的正式網站 | 0 像素差異 | 預設畫面、選取矩形、圖層面板、新文件對話框；1440 × 878，DSF 1 |
| 壓力測試（正式網站） | PASS | 1000 個物件：重繪 6.0 ms、30 次拖曳 1408 ms、撤銷 81 ms、儲存 118 ms |

觀察（不是錯誤）：情境 D 在正式網站延長到 80 輪量測，DOM 節點與事件監聽器在第 20～40 輪之間一次性增加（1699 → 1787、339 → 354），之後到第 80 輪保持不變，頁面上的元素也沒有增減，不隨使用增長；heap 7.4 → 9.8 MB，與文件內容增加相符。
