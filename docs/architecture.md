# 架構與工程決策

## 分層

```
┌──────────────────────────── React UI (src/components) ────────────────────────────┐
│ MenuBar · Toolbar · OptionsBar · Viewport · PanelDock · Dialogs · Home · Palette   │
└───────────────▲───────────────────────────────▲────────────────────────────────────┘
                │ useStore 訂閱                  │ runCommand / tool 事件
┌───────────────┴───────── Editor (src/app, src/tools, src/storage) ─────────────────┐
│ EditorEngine（工具生命週期、提示、對話框）· DocSession（交易、Undo、選取、視圖）      │
│ commands（單一指令登錄）· shortcuts · ops/*（向量／點陣／遮色片／文字／IO）           │
│ Persistence（IndexedDB、自動保存、復原、分頁鎖）· JobManager（Worker）               │
└───────────────▲────────────────────────────────────────────────────────────────────┘
                │ 純函式 / 不可變文件
┌───────────────┴───────── Core + Engine (src/core, src/engine) ─────────────────────┐
│ document（模型、不變量）· geometry（矩陣、Bézier、路徑、布林、位移、擬合）· history   │
│ selections · serialization（.formative、SVG 匯入、遷移）                             │
│ raster（分塊 Surface、筆刷、選取、重新取樣、變形、PNG）· filters · compositing        │
│ text（排版）· render（Canvas 渲染器、效果、SVG 匯出、資源）· workers                  │
└────────────────────────────────────────────────────────────────────────────────────┘
```

Core 與 Engine 不依賴 React，可在 Node 測試（Canvas 相關部分除外）。

## 座標系統（§5.3）

| 名稱 | 說明 | 轉換 |
|---|---|---|
| Screen（CSS px） | 相對於 viewport 元素 | `session.viewMatrix()`：world → screen（含縮放、平移、旋轉） |
| Device px | Canvas 實際像素 | `scale(devicePixelRatio) · viewMatrix` |
| World | 文件座標（document px） | 畫板是 world 中的矩形 |
| Local | 節點本地座標 | `worldMatrix(doc, id)` = 祖先 transform 連乘 |
| Raster pixel | 像素圖層的分塊座標 | 像素圖層 local 座標 1:1；遮色片為 local + (mask.x, mask.y) |

匯出尺寸只由「區域 × scale」決定，與螢幕 DPI 無關（§39.1）。

## 工程決策紀錄（ADR，§79.4）

### ADR-1 不可變文件 + 快照式 Undo + 像素 patch
**決定**：文件是不可變資料（結構共享）；歷史記錄保存前後快照的參照；像素修改以 256² 分塊的前後 patch 記錄（`TileRecorder`）。
**理由**：快照式 Undo 不需要為每種操作寫反向命令，正確性容易證明（`undo` 後文件與先前快照 `toEqual`）；結構共享使每步只多佔被修改節點的記憶體；大圖不會每一步複製整張（§16.4）。
**代價**：大型 `nodes` map 每次修改需淺拷貝一次 O(n) 參照（1000 節點仍在微秒級）。

### ADR-2 Canvas 2D 作為唯一合成器（而非 SVG DOM 或 WebGL 優先）
**決定**：viewport、縮圖與點陣匯出共用 `renderScene`（Canvas 2D）。
**理由**：(1) Canvas 2D 原生實作 W3C 16 種混合模式，且我們以 E2E 逐模式對照公式驗證；(2) 同一程式路徑保證預覽與匯出一致（§17.3）；(3) 每個瀏覽器都支援，不需要 GPU 退回路徑（§17.2）；(4) SVG DOM 在數千節點與像素圖層時效能與控制力不足（濾鏡、遮色片、像素存取都要跨 DOM）。
**代價**：濾鏡與調整需讀回像素（`getImageData`），大畫面較慢。WebGL2／WebGPU 是後續效能路線，而非正確性的前提。

### ADR-3 Pathfinder：多邊形布林 + 原曲線重建
**決定**：用 `polygon-clipping`（Martinez–Rueda–Feito，MIT，維護中、純 TS 型別、無 DOM 依賴）對細分後的多邊形做布林，再把輸出的每條邊對應回原 Bézier 線段，重建精確子曲線。
**理由**：直接對 Bézier 做布林（如 paper.js）需引入大型、依賴 Canvas 的函式庫；純多邊形結果會產生數百個錨點、失去可編輯性。重建後原曲線保持精確，只有新交點有 ≤0.02 px 的近似。fill rule：evenodd 以「扇形三角形 XOR」精確處理自交環；nonzero 多環以排列面（arrangement faces）+ winding 計算。
**替代方案**：Clipper2（WASM）——效能更好，但多一個 WASM 依賴；目前效能足夠（星形∪橢圓 ≈ 30 ms）。

### ADR-4 分塊稀疏像素儲存（256²）
**決定**：`Surface` 以 256×256 分塊、延遲配置；未配置分塊讀為 fill 值（透明或遮色片的全白）。
**理由**：大部分繪圖圖層多為透明，稀疏分塊大幅降低記憶體與檔案大小（4096² 只畫一筆的文件壓縮後 0.3 MB）；分塊同時是 Undo patch、Canvas 局部上傳、保存的單位。
**Tile size**：128 會使每筆刷 dab 的分塊簿記成本上升，512 會讓小筆觸的 Undo patch 變大；256 是兩者的折衷。**尚未做系統化的 tile size 掃描**（§40 要求依效能決定）——列為待辦，不宣稱最佳。

### ADR-5 筆觸以「覆蓋率緩衝 + 從原始像素重算」合成
**決定**：一條筆觸累積每像素的 coverage（flow 疊加、上限 1），每個被觸及像素都由「筆觸前的原始值」重新合成。
**理由**：這正確實作了 Photoshop 的 Opacity（整條筆觸不超過上限）與 Flow（在上限內累積）語意，且整條筆觸自然成為一個 Undo 步驟（§41）。

### ADR-6 選取是編輯器狀態，但可 Undo
**決定**：像素選取存在 `DocSession.rasterSelection`（世界座標 8-bit 遮罩），以「editor-only 交易」記錄進歷史——可 Undo，但不改變文件 revision、不標示未保存。

### ADR-7 文字排版自行實作（Canvas 只用於量測與繪製字形）
**決定**：`engine/text/layout.ts` 自行做 grapheme 分群、禁則斷行、對齊、直排、路徑文字；量測以 `Measurer` 介面注入。
**理由**：瀏覽器沒有可在 Canvas 使用的段落排版 API；需要逐字元位置才能做字距、路徑文字、SVG 精確輸出與游標定位；介面化讓排版在 Node 可測（`monoMeasurer`）。

### ADR-8 IME：隱藏 textarea
**決定**：編輯文字時，一個透明 textarea 位於游標處接收輸入；組字期間只顯示預覽，不寫入文件；組字結束後以 diff 更新 runs。
**理由**：瀏覽器的 IME 只對可編輯元素正常運作；contentEditable 的排版會與 Canvas 不一致。

### ADR-9 Worker 只用於可分離的大運算
**決定**：破壞性濾鏡與調整在 `filterWorker` 執行，透過 `JobManager`（任務 id、取消、過期結果丟棄）；渲染留在主執行緒。
**理由**：濾鏡是純函式且輸入可轉移（transferable），適合 Worker；渲染依賴 DOM Canvas 狀態與快取，移到 OffscreenCanvas Worker 需要搬動整個資源層，列為後續效能工作。

### ADR-10 無狀態管理函式庫
**決定**：自寫 30 行的 `Store` + `useSyncExternalStore`。
**理由**：狀態分為「不可變文件（在 DocSession）」與「少量 UI 狀態」；Zustand／Redux 不會減少程式碼，反而多一層依賴（§22：不因熱門而引入）。

### ADR-11 WebAssembly：目前不使用
**理由**：已量測的瓶頸（濾鏡）可先用演算法改良（遞迴高斯）與 Worker 解決；WASM 會增加建置複雜度。後續若做 Lanczos 大圖重新取樣或即時液化，再評估。

### ADR-12 Local-first 儲存：IndexedDB（主要）＋ File System Access（選用）＋ 下載（備援）
**理由**：IndexedDB 在所有現代瀏覽器可用、交易原子性保證「新檔 + metadata + 保留上一版」一起成功或一起失敗（§52.3）。OPFS 尚未使用（IndexedDB 已滿足需求）。私密模式下 IndexedDB 不可用時退回記憶體並警告。

## 依賴審查（§21.5、§79.3、§86.2）

| 套件 | 版本 | 授權 | 用途 | 審查結果 |
|---|---|---|---|---|
| react / react-dom | 19.2.0 | MIT | UI | 維護中 |
| polygon-clipping | 0.15.7 | MIT | 多邊形布林 | 維護中、純 JS、有 TS 型別、無 DOM |
| fflate | 0.8.3 | MIT | ZIP／zlib | 0.8.0–0.8.2 有安全公告，已使用修正版 0.8.3 |
| opentype.js | 1.3.4 | MIT | 讀字型外框 | 穩定版；動態載入 |
| @fontsource/inter | 5.2.5 | OFL-1.1 | 內建字型 | 允許嵌入與再散布 |

開發依賴（Vite 7.3.8、Vitest 4.1.12、happy-dom 21.0.4 等）在建立時以 `npm audit` 檢查為 0 vulnerabilities；已避開有公告的 vite 7.0–7.3.6、vitest/mocker ≤4.1.11、happy-dom ≤21.0.3。
