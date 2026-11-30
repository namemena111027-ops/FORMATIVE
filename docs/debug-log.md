# 除錯紀錄

記錄開發中發現的錯誤、根本原因與修正。「測試假設錯」也列出，避免後人重蹈覆轍。

| # | 症狀 | 根本原因 | 修正 | 類型 |
|---|---|---|---|---|
| 1 | `npm install` 失敗：`Cannot read properties of null (reading 'edgesOut')` | npm 對 vitest 4 的 peer 依賴解析錯誤 | `.npmrc` 設 `legacy-peer-deps=true`；改用無安全公告的版本 | 工具鏈 |
| 2 | Bézier 邊界框錯誤 | 導數根的二次式係數傳錯 | `quadRoots(a, b, c)` 修正 | 程式 |
| 3 | 矩陣分解的 skew 錯誤 | 用了 `atan2` 而非 `atan` | 修正並加測試 | 程式 |
| 4 | evenodd 自交星形的布林結果錯誤 | 多邊形函式庫不支援自交環的 evenodd | 以扇形三角形 XOR 精確計算 | 程式 |
| 5 | 布林後曲線變成多段折線 | 細分後的弦對應錯誤（a→b 的弦屬於 b 的線段） | 修正弦索引對應 | 程式 |
| 6 | SVG 匯入遞迴 `<use>` 卡住 | 只檢查直接自我參照，未檢查祖先 | 追蹤祖先鏈 | 程式（安全） |
| 7 | `vite preview` 空白頁 | preview 模式使用 `/` base，但檔案在 `/FORMATIVE/` | config 判斷 `isPreview` | 設定 |
| 8 | E2E：直接選取點擊填色會選到所有錨點 | 這是正確行為（與業界工具一致） | 測試改為直接拖曳錨點 | 測試假設 |
| 9 | E2E E 失敗：移動 2.5 px 無效 | 25% 縮放下低於拖曳門檻 | 測試改為移動 40 單位 | 測試假設 |
| 10 | E2E F 失敗 | 測試的數學假設錯（白底上 overlay = 白；剪裁內容繼承基底 alpha） | 重新設計測試案例 | 測試假設 |
| 11 | 對話框按 Enter 直接關閉 | Modal 的 focus effect 每次 render 重跑，把焦點移到關閉鈕 | 只在 mount 時聚焦，優先內容區 | 程式（E2E 發現） |
| 12 | 在輸入框中 Ctrl+S 沒反應 | 快捷鍵在欄位中一律忽略 | 新增 `GLOBAL_IN_FIELDS` 白名單 | 程式（E2E 發現） |
| 13 | 點陣化後不透明度被套用兩次 | `nodePixels` 已烘焙不透明度，節點又保留 opacity | 新增 `bakeOpacity` 參數 | 程式 |
| 14 | PDF 匯出遺失剪裁組合內容 | 只渲染單一節點，剪裁組合需要基底 | `nodePixelsGroup` 渲染獨立文件 | 程式 |
| 15 | 圖層面板看不到 | 面板堆疊把它擠出畫面 | 固定在 dock 底部 | UI（截圖發現） |
| 16 | 手機寬度水平溢出 | grid 子元素 `min-width: auto` | `minmax(0, 1fr)` 與 `min-width: 0` | UI |
| 17 | 初次 fit 縮放錯誤 | 量測到尚未佈局的尺寸 | `requestAnimationFrame` 後再量測 | UI |
| 18 | Hybrid 範本的色調看不見 | 混合模式與不透明度組合讓效果幾乎為零 | 改為 multiply + 0.55 不透明的六角形 | 範本 |
| 19 | Node 測試 PSD／PDF：`document is not defined` | `CanvasMeasurer` 在建構時建立 canvas | 延遲建立 | 程式 |
| 20 | PSD Pascal 字串解碼錯誤 | `TextDecoder('latin1')` 實際上是 windows-1252 | 測試中改用 `Buffer.toString('latin1')` | 測試 |
| 21 | 高斯模糊 2048² 需 1.75 s | 每像素邊界檢查 | 內部區域快速路徑 + 交錯的遞迴濾波 | 效能 |
| 22 | Firefox／WebKit E2E 座標差 1 px（99.09 vs 100） | 兩者把滑鼠座標截為整數像素，測試送了小數座標 | 測試輔助函式改送整數像素；裁切測試在 50% 縮放下拖曳 | 測試假設 |
| 23 | librsvg 渲染 SVG 的剪裁組合顏色偏淡 | SVG 輸出讓剪裁內容在半透明底圖上「疊加」透明度；渲染器的模型是繼承底圖透明度 | SVG 以「底圖不透明化＋底圖 alpha 遮色片」輸出，與渲染器一致 | 程式（外部閱讀器發現） |
| 24 | Poppler（pdftoppm）渲染的 PDF 文字邊緣差半像素 | Splash 後端縮小嵌入影像時有半像素偏移；PDF 內影像位置正確 | 比對改用 Poppler 的 Cairo 後端並在 2× 比較（瀏覽器在 1×／2× 的字形 hinting 不同） | 工具差異 |
| 25 | 雜湊正確但欄位型別錯誤的 `.formative` 讓渲染器崩潰（約 60 處） | 載入時只檢查樹狀結構不變量，不檢查欄位型別 | `schema.ts` 完整型別／範圍檢查；保存前也檢查 | 程式（模糊測試發現，安全） |
| 26 | SVG 匯入產生非有限座標 | 長度與 transform 連乘溢位 | 有限值檢查、逐節點 schema 過濾 | 程式（模糊測試發現） |
| 27 | 損毀的 PSD 解析 25 秒並耗盡記憶體 | 依檔頭宣稱的圖層尺寸先配置記憶體 | 配置前檢查實際資料量（raw：w×h；PackBits：每列 ≥ 2 位元組／128 px） | 程式（模糊測試發現，安全） |
| 28 | 主機送 `Vary: Origin` 時 Service Worker 找不到自己快取的 JS／CSS | 模組腳本帶 Origin 標頭，預先快取的請求沒有 | 查詢加 `ignoreVary`；只有導航才退回 App Shell | 程式（PWA 測試發現） |
| 29 | 無障礙檢查失敗（下拉選單無名稱、對比 3.3:1、ARIA 結構） | 元件未提供可存取名稱；強調色作為白字背景過亮 | `--accent-fill`、`aria-label`、選單與分頁結構重整 | 程式（axe-core 發現） |
| 30 | 筆畫進行中手掌觸碰會取消筆畫 | 手掌觸點先被當成第二指，啟動捏合 | 筆使用中，觸控指標整段忽略 | 程式（模擬筆輸入測試發現） |
| 31 | 可變寬度筆畫、位移路徑在長直邊外凸 | Schneider 擬合只在多邊形頂點量誤差 | 長直邊保留為直線，彎曲段加密取樣 | 程式（單元測試發現） |
| 32 | 「重新命名」按 Enter 後對話框又開啟 | 同一次 Enter 觸發了關閉後重新取得焦點的按鈕 | Enter 送出時 `preventDefault` | 程式（E2E 發現） |
| 33 | 快速選取只延伸 40 px | 延伸範圍設為筆刷半徑 4 倍，太保守 | 預設至少 512 px；筆刷下已全選時跳過 | 設計調整 |
| 34 | 匯入 cairo 產生的 PDF 時文字消失（Transform contains non-finite values） | `toMat` 直接回傳運算元陣列本身；該陣列在下一個運算子前被清空，存起來的文字矩陣變成空陣列 | 回傳複本 | 程式（獨立產生器的 PDF 測試發現） |
| 35 | SVG 匯出的文字在其他程式中是一個個單字元物件 | 為了精確位置，每個字形輸出一個 `<text>` | 同樣式連續字元合併為一個 `<text>`，以逐字元 `x` 清單保留精確位置；SVG 匯入讀取清單第一個值 | 品質（§77 測試發現） |
| 36 | 液化在大圖上每次移動都很慢（4096² 約 0.9 秒） | 每次移動都重算整張位移圖 | 只重算筆刷範圍並以 `writeRect` 寫回；與整張重算逐像素相同 | 效能 |
| 37 | （設計檢查）重新定義符號後 Undo 可能顯示快取中的新內容 | 效果快取以內容鍵比對；鍵包含定義節點的 id，重新定義時一律複製出新 id，因此 Undo 後鍵不同、不會命中舊快取 | 未需修改；單元測試加入「重新定義 → Undo → Redo 後每個實體的邊界」 | 預防（無錯誤） |
| 38 | （設計檢查）即時 Blend 的中間步驟在步數改變時保留相同 id；若 revision 不變，效果快取可能沿用舊影像 | 渲染快取以 `id:rev` 比對 | 中間步驟的 revision 由群組、兩端路徑的 revision 與步數共同決定 | 預防（無錯誤） |
| 39 | 單元測試：方形↔圓形的中間步驟邊界比預期小 | 測試假設錯：錨點內插的中間形狀本來就比兩端「圓」，與展開式 Blend 相同 | 改測兩個方形的精確中點，另測方形↔圓形時中間形狀較小 | 測試假設 |
| 40 | 解散即時重複群組會讓複本消失 | `ungroup` 只移動真正存在的子物件 | 解散前先展開即時群組（`ungroupKeepingLive`），畫面不變 | 程式（設計時發現，單元測試覆蓋） |
| 41 | 編輯 → Undo → 另一種編輯後，節點得到與被復原版本相同的 revision；若兩次編輯之間沒有繪製，效果快取會顯示舊影像 | `bump` 只做 `rev + 1`，Undo 讓 revision 退回 | revision 改由全程式單調遞增的時鐘決定（`max(clock + 1, rev + 1)`） | 程式（設計 Live Paint 快取時發現；`session.test.ts` 先失敗後通過） |
| 42 | **保存狀態錯誤（可能遺失作品）**：保存 → Undo → 另一種編輯後顯示「已保存」，自動保存也跳過；關閉分頁時不會提醒 | `dirty` 比較文件 revision 與已保存的 revision，而文件 revision 在 Undo 後退回、下一次編輯又回到同一個數字 | 文件 revision 也使用單調時鐘；每次提交的變更都取得新的 revision | 程式（設計 Live Paint 時檢查 revision 用法發現；`session.test.ts` 先失敗後通過） |
| 43 | 只改文件層欄位的操作（重新命名符號、文件名稱等）不會讓文件變成「未保存」 | `commit` 不更新文件 revision，只有改到節點時才更新 | 提交時一律給新的 revision | 程式（同上，測試先失敗後通過） |
| 44 | （整合檢查）MediaPipe 1.x 的 `InteractiveSegmenter` 需要編碼器／解碼器分離的新模型，MagicTouch 不能用 | API 在 1.x 改版 | 使用同套件的 `InteractiveSegmenterLegacy`（單張影像＋點） | 函式庫差異（原型驗證） |
| 45 | 正式建置的 CSP 會阻擋 WebAssembly 編譯 | `script-src 'self'` 不含 `'wasm-unsafe-eval'` | 只加入 `'wasm-unsafe-eval'`；JS eval 仍禁止 | 設定（ML 整合時預先處理，E2E 在 CSP 下通過） |
| 46 | CI 的 Firefox：物件選取模型已載入，但選取為空，訊息不明 | headless Firefox 沒有 WebGL；MediaPipe 即使用 CPU 推論也要以 WebGL 上傳影像 | 先在測試加入瀏覽器記錄找出原因；工具在載入前檢查 WebGL，沒有就明確告知；空結果也明確回報。以停用 3D API 的 Chromium 重現並驗證 | 環境限制（CI 記錄診斷） |
| 47 | 整套 E2E 時，物件選取測試等待 Service Worker 控制頁面而逾時（單獨執行 39 次皆通過） | 測試等 `controllerchange`：若 Service Worker 在頁面導航進行中完成啟用，頁面不受控制且不會再有事件 | 新增 `swControlled`：等待啟用的 worker，未受控制就重新載入一次；PWA 測試共用 | 測試競態 |
| 48 | （測試設計）遮色片銳利化在透明背景上的物件沒有變化 | 正確行為：透明度不變、顏色以 alpha 加權模糊，物件邊緣「對著空白」沒有可銳利化的顏色差 | 濾鏡測試改用不透明圖層 | 測試假設 |
