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
| T4 | 循環 `<use>` 造成無窮遞迴 | 追蹤祖先鏈，循環參照被跳過並報告；元素數上限 200 000，檔案上限 50 MB | `svg.test.ts` |
| T5 | ZIP 炸彈、路徑穿越 | 項目數 ≤ 20 000、單項 ≤ 1 GB、總解壓 ≤ 3 GB、`document.json` ≤ 256 MB；拒絕含 `..` 或絕對路徑的項目 | `serialization.test.ts` |
| T6 | 竄改／損毀的 `.formative` | 每個項目 SHA-256 與 manifest 比對；`validateDocument` 檢查樹狀不變量；失敗時不修改已開啟作品 | E2E「corrupted .formative」、`fixtures.test.ts`（corrupted-file） |
| T7 | 未來版本檔案被舊版覆寫而遺失資料 | `formatVersion` 較新 → 拒絕開啟 | `serialization.test.ts` |
| T8 | 超大影像造成記憶體耗盡 | 影像像素上限 16384²；PSD 寬高上限與通道大小檢查；像素圖層 ≤ 16384² | `formats.test.ts` |
| T9 | 惡意 PSD 觸發越界讀取 | 每個區段長度在讀取前檢查；RLE 解碼檢查輸出長度；不支援的模式拒絕 | `formats.test.ts` |
| T10 | 貼上的 HTML／SVG 執行 | 剪貼簿只讀 `text/plain`、影像 Blob 與 FORMATIVE 自有 JSON（再經 `validateDocument`）；SVG 文字走 T1 路徑 | E2E 複製貼上 |
| T11 | 第三方腳本（供應鏈、XSS 放大） | 正式版 CSP：`default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'`；不載入任何 CDN；依賴已 `npm audit`（0 vulnerabilities） | 建置產物檢查（CSP meta 由 `cspPlugin` 注入） |
| T12 | 作品資料外洩 | **無遙測、無分析、無遠端 API**；唯一的網路請求是同源靜態資源（程式、內建 Inter 字型）。Service Worker 只快取同源 GET | 原始碼審查（`grep fetch(`） |
| T13 | 多分頁同時寫入造成資料損毀 | Web Locks 以專案為單位；第二個分頁唯讀並提示 | E2E「two tabs」 |
| T14 | 保存中斷造成檔案半寫入 | IndexedDB 單一交易寫入新版本 + metadata + 保留上一版（`~prev`）；失敗即整體回滾 | `session.test.ts`、E2E 復原 |
| T15 | 使用者誤以為作品已上傳雲端 | UI 與 README 明示資料只存在此瀏覽器；建議匯出 `.formative` 備份 | 文件 |

## 尚未處理 / 已知風險
- 字型檔（使用者匯入的 TTF/OTF）交給瀏覽器 `FontFace` 解析，依賴瀏覽器本身的字型清理（OTS）。
- 沒有對 IndexedDB 內容加密；共用電腦上其他使用者若能存取同一瀏覽器設定檔即可讀取。
- GitHub Pages 無法設定 HTTP 標頭，CSP 以 `<meta>` 提供（不支援 `frame-ancestors`，因此無法阻止被嵌入 iframe）。
- 尚未進行第三方滲透測試或模糊測試（fuzzing）——列為後續工作。
