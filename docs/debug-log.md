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
