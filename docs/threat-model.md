# 威脅模型（§86）

## 資產
使用者作品（`.formative`、內嵌影像與字型）、本機 IndexedDB 內容、匯出檔案、偏好設定。

## 信任邊界
| 來源 | 信任 |
|---|---|
| 程式本身（同源、建置時打包） | 受信任 |
| 使用者開啟／拖放／貼上的檔案（.formative、SVG、PSD、影像） | **不可信** |
| 系統剪貼簿內容 | **不可信** |
| 另一個分頁（BroadcastChannel、Web Locks） | 同源，視為半信任；只交換鎖狀態與通知，不交換文件內容 |

## 威脅與緩解

| # | 威脅 | 緩解 | 驗證 |
|---|---|---|---|
| T1 | 惡意 SVG 執行腳本（`<script>`、`on*`、`javascript:`） | SVG 以 `DOMParser`（`image/svg+xml`）解析成**惰性文件**，不插入 DOM；只轉換已知幾何元素為 FORMATIVE 物件；所有腳本、事件屬性、`foreignObject`、`iframe` 被丟棄並列入報告 | E2E「malicious SVG is sanitized on import」、`svg.test.ts` |
| T2 | SVG 載入外部資源（追蹤像素、SSRF 式探測） | 只接受 `data:` 影像；任何外部 `href`／`url()` 被移除 | `svg.test.ts` |
| T3 | XML 實體擴展（billion laughs、XXE） | 含 `<!ENTITY` 的檔案整份拒絕 | `svg.test.ts` |
| T4 | 循環 `<use>` 造成無窮遞迴；數值溢位 | 追蹤祖先鏈，循環參照被跳過並報告；元素數上限 200 000，檔案上限 50 MB；長度與 transform 溢位防護；每個匯入節點須通過 schema，否則略過並報告 | `svg.test.ts`、`fuzz.test.ts`（1500 個突變 SVG） |
| T5 | ZIP 炸彈、路徑穿越 | 項目數 ≤ 20 000、單項 ≤ 1 GB、總解壓 ≤ 3 GB、`document.json` ≤ 256 MB；拒絕含 `..` 或絕對路徑的項目 | `serialization.test.ts` |
| T6 | 竄改／損毀的 `.formative`（含雜湊重新計算過的惡意 `document.json`） | 每個項目 SHA-256 與 manifest 比對；`schema.ts` 檢查每個欄位的型別、有限值與範圍；`validateDocument` 檢查樹狀不變量；可修復的懸空參照自動修復並提示；失敗時不修改已開啟作品；保存前同樣檢查，不會寫出本程式無法重新開啟的檔案 | E2E「corrupted .formative」、`fixtures.test.ts`、`fuzz.test.ts`（1000 個容器突變 + 1500 個雜湊有效的結構突變） |
| T7 | 未來版本檔案被舊版覆寫而遺失資料 | `formatVersion` 較新 → 拒絕開啟 | `serialization.test.ts` |
| T8 | 超大影像造成記憶體耗盡 | 影像像素上限 16384²；PSD 寬高上限與通道大小檢查；像素圖層 ≤ 16384² | `formats.test.ts` |
| T9 | 惡意 PSD 觸發越界讀取或耗盡記憶體 | 每個區段長度在讀取前檢查；**配置記憶體前**依實際資料量檢查圖層尺寸（raw 需 w×h 位元組、PackBits 每列至少 2 位元組／128 px）；畫布與通道數檢查；輸出必須通過 schema；不支援的模式拒絕 | `formats.test.ts`、`psd-independent.test.ts`、`fuzz.test.ts`（2000 個突變，每個 < 2 s） |
| T10 | 貼上的 HTML／SVG 執行 | 剪貼簿只讀 `text/plain`、影像 Blob 與 FORMATIVE 自有 JSON（再經 `validateDocument`）；SVG 文字走 T1 路徑 | E2E 複製貼上 |
| T11 | 第三方腳本（供應鏈、XSS 放大） | 正式版 CSP：`default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'`；不載入任何 CDN；依賴已 `npm audit`（0 vulnerabilities） | 建置產物檢查（CSP meta 由 `cspPlugin` 注入） |
| T12 | 作品資料外洩 | **無遙測、無分析、無遠端 API**；唯一的網路請求是同源靜態資源（程式、內建 Inter 字型）。Service Worker 只快取同源 GET | 原始碼審查（`grep fetch(`） |
| T13 | 多分頁同時寫入造成資料損毀 | Web Locks 以專案為單位；第二個分頁唯讀並提示 | E2E「two tabs」 |
| T14 | 保存中斷造成檔案半寫入 | IndexedDB 單一交易寫入新版本 + metadata + 保留上一版（`~prev`）；失敗即整體回滾 | `session.test.ts`、E2E 復原 |
| T15 | 使用者誤以為作品已上傳雲端 | UI 與 README 明示資料只存在此瀏覽器；建議匯出 `.formative` 備份 | 文件 |
| T16 | 惡意 PDF／AI（解壓炸彈、無限遞迴的 Form XObject、巨大影像、損毀 xref、加密） | 解壓總量上限 768 MB、運算子 500 萬、巢狀深度 24、物件 20 萬、影像像素 16384² 皆有上限；Form XObject 遞迴深度限制；xref 損毀時掃描重建；加密檔拒絕；不執行任何 PDF JavaScript、不解析表單與註解動作；輸出必須通過 schema | `pdf-import.test.ts`、`fuzz.test.ts`（2000 個突變 PDF，每個 < 2 s） |
| T18 | 物件選取的模型或執行環境被竄改，或把影像送到第三方 | 執行環境來自固定版本的 npm 套件（`@mediapipe/tasks-vision` 1.2.3），與模型一起由本網站提供，不連其他主機；模型在使用前比對 SHA-256 與大小，不符即拒絕；CSP 只多允許 `'wasm-unsafe-eval'`（編譯 WebAssembly），JS `eval` 仍禁止，`connect-src 'self'` 不變；影像只在記憶體中交給 WASM | `mlSelect.test.ts`（竄改的模型被拒絕）、`ml.spec.ts`（正式建置＋CSP，記錄所有請求，只有本網站） |
| T17 | 檔案以即時 Repeat／Blend 或符號要求大量繪製（例如巢狀的 100×100 重複）造成凍結 | schema 限制參數範圍（格狀 ≤ 2500 個、放射 ≤ 360、Blend ≤ 200 步、Live Paint 顏色 ≤ 10000 筆）；每個即時群組產生的節點上限 10 萬，超過部分不繪製並在屬性面板顯示；符號定義不可巢狀 | `live.test.ts`（schema 範圍、2500 個複本）、`symbols.test.ts` |

## 模糊測試

`tests/integration/fuzz.test.ts` 以固定種子的 PRNG 產生突變輸入（可重現）：`.formative` 2500、SVG 1500、PSD 2000、PDF 2000 個。第一次執行找到約 60 個崩潰位置、非有限座標與一個 25 秒／耗盡記憶體的 PSD，皆已修正（見 `debug-log.md` #25–#27）。`FUZZ_COLLECT=<檔案>` 可列出所有不同的失敗位置。

## 尚未處理 / 已知風險
- 字型檔（使用者匯入的 TTF/OTF）交給瀏覽器 `FontFace` 解析，依賴瀏覽器本身的字型清理（OTS）。
- 沒有對 IndexedDB 內容加密；共用電腦上其他使用者若能存取同一瀏覽器設定檔即可讀取。
- GitHub Pages 無法設定 HTTP 標頭，CSP 以 `<meta>` 提供（不支援 `frame-ancestors`，因此無法阻止被嵌入 iframe）。
- 尚未進行第三方滲透測試；模糊測試為自動化的固定種子測試，尚未做長時間覆蓋率導向的 fuzzing。
