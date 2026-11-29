# CONTINUE_DEVELOPMENT — 接手指南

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
3. **每次 commit 都會執行 `validateDocument`**，無效文件會被拒絕並回滾——新增節點類型或欄位時，同步更新驗證、序列化、渲染器、SVG 匯出、fixtures 與測試（§62）。
4. **改格式就要升版本**：修改 `FormativeDocument` 的持久化欄位時，把 `FORMAT_VERSION` +1，在 `core/serialization/migrations.ts` 新增 `migrations[舊版本]`，**保留** `tests/fixtures/*.formative`（舊版讀取測試），新增新版 fixture（`UPDATE_FIXTURES=1 npx vitest run tests/integration`，只用於新增，不可用來掩蓋讀取失敗）。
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
| 新面板 | `components/panels/`，在 `PanelDock.tsx` 的 `PANELS` 與工作區清單登記 |

## 4. 測試指引

- E2E 透過 `window.__formative`（`engine`、`persistence`、`run(commandId)`、`sample(x,y)`、`renderTime()`）驗證**真實文件資料與像素**，不要只檢查按鈕存在。
- 不要為了變綠刪測試或放寬斷言；若測試本身錯，修正並在 `docs/debug-log.md` 記錄原因（例：acceptance F 中 overlay 疊在白色上數學上就是白色）。
- 新增核心行為時，考慮在 `scripts/mutation-check.mjs` 增加一個變異。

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
Load:  Home → persistence.openProject → readPackage（驗證 SHA-256、遷移）→ engine.openPackage
```

## 7. 下一步建議

見 `docs/roadmap.md` 與 `DEVELOPMENT_STATUS.md` 的「下一步」。
