# CONTINUE_DEVELOPMENT — 接手指南

## 保存、鋼筆與壓感筆刷的接手檢查

先執行 `npx vitest run tests/integration/edit-save.test.ts tests/unit/raster.brush.test.ts`。前者檢查儲存不可用時的備份提示、非同步保存的實際檔案內容，以及取消鋼筆拖曳後的路徑與歷史。後者用同一條線性減壓筆觸，比對不同事件密度下的每一個筆印與最後的像素。在舊版，相同測試分別產生 14 與 15 個筆印。新的間距由上一個筆印決定，跨事件保留到下一筆印的剩餘距離。

尚待真機驗證的項目是平滑開啟時的轉折手感、快速提筆和瀏覽器是否傳遞完整的壓感事件。部署時以 main 對應 SHA 的 Actions 與公開站 smoke 結果為準。


> 寫給下一位開發者或下一次 AI 對話。不需要讀過先前的對話，只需要這個 repo。

## 1. 五分鐘上手

```bash
npm ci
npm run dev                         # 開發
npm test && npm run typecheck && npm run lint
npm run build && npm run test:e2e   # 端對端（Chromium）
```

先讀：`docs/DEVELOPMENT_STATUS.md`（現況）、`docs/feature-matrix.md`（哪些可用）、`docs/architecture.md`（為什麼這樣設計）。

## 2. 不可破壞的規則

1. **所有文件修改都經由交易**：`session.execute(label, doc => newDoc)` 或 `begin / update / commit`。不得直接修改 `session.doc`、不得只改 Canvas。像素修改透過 `TileRecorder` 產生 patch，用 `session.addEffect(patch)` 掛進交易。
2. **文件是不可變資料**：`core/document/tree.ts` 的函式都回傳新物件。歷史快照依賴這點。
3. **每次 commit 都會執行 `validateDocument`**，無效文件會被拒絕並回滾；**讀檔與保存還會執行 `core/serialization/schema.ts` 的完整型別檢查**——新增節點類型或欄位時，同步更新 schema、驗證、序列化、渲染器、SVG／PDF 匯出、fixtures 與測試（§62）。忘了更新 schema 的話，保存會被拒絕（這是刻意的：不寫出無法重新開啟的檔案）。
8. **不可信輸入的解析器**（`format.ts`、`svgImport.ts`、`psdImport.ts`、`pdfImport.ts`）修改後要跑模糊測試：`npx vitest run tests/integration/fuzz.test.ts`；`FUZZ_COLLECT=<檔案>` 會列出所有不同的失敗位置。
4. **改格式就要升版本**：修改 `FormativeDocument` 的持久化欄位時，把 `FORMAT_VERSION` +1，在 `core/serialization/migrations.ts` 新增 `migrations[舊版本]`，**保留** `tests/fixtures/*.formative`（舊版讀取測試），新增新版 fixture（在 `fixtures.test.ts` 的 `build`／`NAMES` 加一項後執行 `npx vitest run tests/integration/fixtures.test.ts`，缺少的檔案會自動產生；`UPDATE_FIXTURES=1` 只重寫目前版本的 fixture，不會覆寫舊版檔案；不可用來掩蓋讀取失敗）。實際例子：v1→v2（Symbols，`migrations[1]`、`tests/fixtures/symbols-v2.*`）與 v2→v3（即時 Repeat／Blend，`migrations[2]` 為恆等遷移、`tests/fixtures/live-v3.*`）。新增會改變繪製結果的欄位時即使舊資料不需轉換也要升版，讓舊程式拒絕而不是默默顯示錯誤的內容。
5. **不做假功能**：未完成的工具不得以正常狀態出現在 UI；用 `maturity: 'beta' | 'experimental'` 或不加入登錄。
6. **所有 UI 文字走 i18n**：在 `scripts/i18n/strings.txt` 新增 `key|中文|English`，執行 `node scripts/i18n/build.mjs`。`tests/unit/registry.test.ts` 會檢查缺漏。
7. **快捷鍵只在 `COMMANDS`（app/commands.ts）或工具 `meta.shortcut` 宣告**；衝突由測試偵測。

## 3. 常見擴充方式

| 想做的事 | 去哪裡 |
|---|---|
| 新工具 | `src/tools/` 實作 `Tool`，加入 `tools/registry.ts` 的 `TOOLS` 與 `TOOLBAR`；加 i18n `tool.<id>`、`tooldesc.<id>` |
| 新指令／選單項目 | `src/app/commands.ts`（含 `enabled` 理由），i18n `cmd.<id>` |
| 新濾鏡 | `src/features/filterRegistry.ts`（純函式，Worker 與主執行緒共用），參數 i18n `fparam.<key>` |
| 新調整 | `core/document/types.ts` 的 `Adjustment` 聯集 + `engine/filters/adjustments.ts` + `AdjustmentControls` |
| 新效果 | `EffectBody` + `render/effects.ts` + `svgExport` 的 `svgFilter`（無法表達就回報） |
| 新匯出格式 | `app/ops/io.ts` 的 `exportDocument` |
| 更新物件選取的模型或執行環境 | 只用授權已確認（看模型卡）的檔案；更新 `public/ml/`、`src/features/mlSelect.ts` 的 `OBJECT_MODEL`（SHA-256、大小）、`public/ml/NOTICE.txt`；`@mediapipe/tasks-vision` 固定精確版本並至少發佈兩週；`ml.spec.ts` 必須仍確認所有請求都在本網站 |
| 新匯入格式 | `app/ops/io.ts` 的 `sniff`（依檔頭，不依副檔名）＋ `importFiles`；解析器放 `src/features/`，輸出必須通過 `checkDocumentSchema`，並加入 `fuzz.test.ts` |
| 新的像素變形 | 參考 `app/ops/distort.ts`（四角透視、網格彎曲；遮色片同步變形、一步 Undo）與 `tools/distortTool.ts`（三角網格即時預覽） |
| 產生物件（展開式） | 參考 `app/ops/generate.ts`（Blend、Repeat） |
| 新面板 | `components/panels/`，在 `PanelDock.tsx` 的 `PANELS` 與工作區清單登記 |

## 4. 測試指引

- E2E 透過 `window.__formative`（`engine`、`persistence`、`run(commandId)`、`sample(x,y)`、`renderTime()`）驗證**真實文件資料與像素**，不要只檢查按鈕存在。
- 不要為了變綠刪測試或放寬斷言；若測試本身錯，修正並在 `docs/debug-log.md` 記錄原因（例：acceptance F 中 overlay 疊在白色上數學上就是白色）。
- 新增核心行為時，考慮在 `scripts/mutation-check.mjs` 增加一個變異。
- 外部閱讀器測試需要 `poppler-utils`（pdftoppm／pdftocairo）與 `librsvg2-bin`（rsvg-convert）；未安裝時那些測試會**跳過並說明原因**，CI 會安裝。
- 跨瀏覽器：`E2E_ALL_BROWSERS=1 npx playwright test --project=firefox`（需先 `npx playwright install firefox webkit`）。Firefox／WebKit 的滑鼠座標是整數像素，測試輔助函式已處理。
- 無障礙：`tests/e2e/a11y.spec.ts`（axe-core）；新增畫面或對話框時加入稽核。

## 5. 部署

- `ci.yml` 只在 `main` 部署；GitHub Pages 的 Source 必須是「GitHub Actions」。
- 回滾：Actions → *Roll back GitHub Pages* → 輸入上一個良好 commit SHA。
- Vite `base` 為 `/FORMATIVE/`；若 repo 改名，用 `BASE_PATH` 環境變數或修改 `vite.config.ts`，並更新 `public/404.html`。

## 6. 架構地圖（呼叫路徑）

```
Pointer → Viewport.tsx → engine.tool().down/move/up → tools/*  → session.begin/update/commit
Menu/Shortcut/Palette → runCommand(id) → app/ops/* → session.execute(...)
Render: Viewport rAF → renderScene(ctx, doc, res, {view}) ← 同一個函式也用於匯出與縮圖
Save:  Persistence.save → packageBytes → writePackage → IndexedDB（原子交易 + ~prev）
Load:  Home → persistence.openProject → readPackage（驗證 SHA-256、遷移、schema、修復懸空參照）→ engine.openPackage
Import: File › Open → sniff（檔頭）→ svgImport / psdImport / pdfImport / 影像 → 新文件或放入目前文件 → 相容性報告
```

## 7. 下一步建議

見 `docs/roadmap.md` 與 `DEVELOPMENT_STATUS.md` 的「下一步」。
