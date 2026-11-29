# FORMATIVE 功能對照矩陣（Feature Matrix）

> 最後更新：2026-11-29 · 對應 commit：見 `docs/DEVELOPMENT_STATUS.md`
> 參考產品欄僅表示「長期比較基準」（§1.4），不代表已達到同等功能。

## 狀態定義（§36）

| 狀態 | 意義（本專案的判定標準） |
|---|---|
| SPECIFIED | 規格中有，尚未實作 |
| IMPLEMENTED | 程式存在，但未完整整合或未有自動化測試 |
| INTEGRATED | 已接入 UI／文件模型／Undo／保存，但只做過人工操作檢查 |
| TESTED | 有自動化單元或整合測試覆蓋其核心邏輯 |
| VERIFIED | 在**正式建置版**中以 Playwright 端對端操作驗證（含實際文件資料／像素檢查，適用時含保存→重新載入） |
| RELEASED | 已部署到公開網址並通過部署後 Smoke Test |

**目前沒有任何項目是 RELEASED**：GitHub Pages 部署流程已寫好且在 CI 中測試過建置，但正式部署只會在 `main` 分支執行，尚未合併（見 `DEVELOPMENT_STATUS.md`）。

欄位：U = Undo 支援，S = 保存於 `.formative`，E = 匯出行為。測試欄列出主要測試檔（`u:` 單元、`i:` 整合、`e2e:` 端對端、`r:` 渲染一致性）。

## 1. 文件核心

| ID | 功能 | 參考 | 引擎 | U | S | E | 測試 | 限制 | 狀態 |
|---|---|---|---|---|---|---|---|---|---|
| DOC-01 | 文件模型（Document／Artboard／Node／Asset／Raster） | AI/PS | core/document | ✓ | ✓ | – | u:document.tree, i:fixtures | – | VERIFIED |
| DOC-02 | Scene Graph 不變量檢查（ID、循環、父子、資源引用、NaN） | – | core/document/tree | – | ✓ | – | u:document.tree | 每次 commit 驗證 | TESTED |
| DOC-03 | 交易式編輯（原子 execute、拖曳＝一步、失敗回滾） | – | app/session | ✓ | – | – | u:session, e2e:acceptance C | – | VERIFIED |
| DOC-04 | Undo／Redo、歷史面板跳轉、輸入合併 | AI/PS | core/history | ✓ | – | – | u:history, u:session, e2e:A–C, 70.3 | 預設 200 步／768 MB 上限 | VERIFIED |
| DOC-05 | 像素編輯以分塊 patch 記錄 Undo（不複製整張圖） | PS | engine/raster/surface | ✓ | – | – | u:surface, u:session | – | TESTED |
| DOC-06 | 多文件分頁（獨立選取／歷史／縮放／保存狀態） | AI/PS | app/engine | ✓ | ✓ | – | e2e:acceptance F | – | VERIFIED |
| DOC-07 | 多畫板：新增／複製／刪除／命名／尺寸／排列 | AI | ops/document, tools/artboard | ✓ | ✓ | ✓ | e2e:features（批次匯出） | 畫板不擁有物件（與 AI 相同） | VERIFIED |
| DOC-08 | 單位 px／mm／cm／pt／in 與 PPI | AI/PS | core/document/units | ✓ | ✓ | ✓ | u:（間接）, e2e | – | INTEGRATED |
| DOC-09 | 尺寸預設（A4／A3／B4／海報／社群／桌布） | – | units | – | – | – | – | – | INTEGRATED |

## 2. 向量引擎

| ID | 功能 | 參考 | 引擎 | U | S | E | 測試 | 限制 | 狀態 |
|---|---|---|---|---|---|---|---|---|---|
| VEC-01 | 選取工具：點選、Shift 加選、框選、移動、縮放、旋轉、Alt 再製、重疊物件循環 | AI | tools/select | ✓ | ✓ | – | e2e:C, E | – | VERIFIED |
| VEC-02 | 直接選取：錨點／控制把手、多選、Alt 分離把手 | AI | tools/pathTools | ✓ | ✓ | – | e2e:A, 70.1, u:geometry.path | – | VERIFIED |
| VEC-03 | 鋼筆：直線、曲線、封閉、延續路徑、在路徑上增刪錨點、橡皮筋預覽 | AI | tools/pathTools | ✓ | ✓ | ✓ | e2e:A, 70.1 | – | VERIFIED |
| VEC-04 | 增加／刪除／轉換錨點工具 | AI | tools/pathTools | ✓ | ✓ | – | u:geometry.path（insert 保形） | 工具本身無 E2E | TESTED |
| VEC-05 | 曲率工具 | AI | tools/pathTools | ✓ | ✓ | – | – | Catmull-Rom 式自動把手 | INTEGRATED (Beta) |
| VEC-06 | 即時形狀：矩形、圓角矩形、橢圓、線段、多邊形、星形、弧形、螺旋，可改參數 | AI | geometry/shapes | ✓ | ✓ | ✓ | u:geometry.path, e2e:C, D, 70.1 | 直接編輯錨點後轉為一般路徑 | VERIFIED |
| VEC-07 | Pathfinder：聯集 | AI | geometry/boolean | ✓ | ✓ | ✓ | u:geometry.boolean, e2e:70.1 | 交點位置誤差 ≤ 0.02px | VERIFIED |
| VEC-08 | Pathfinder：減去、交集、差集、分割 | AI | geometry/boolean | ✓ | ✓ | ✓ | u:geometry.boolean | UI 路徑同 VEC-07 | TESTED |
| VEC-09 | 布林結果保留原始 Bézier 曲線（非折線） | – | geometry/boolean | – | ✓ | ✓ | u:geometry.boolean | 自交且 winding>1 的多環 nonzero 情形為近似 | TESTED |
| VEC-10 | 形狀建立程式（拖曳合併、Alt 刪除） | AI | tools/miscTools | ✓ | ✓ | – | u:（divide） | 無 E2E | INTEGRATED (Beta) |
| VEC-11 | 填色：純色、線性、放射、多色標、Alpha、多重填色 | AI | renderer, PaintEditor | ✓ | ✓ | ✓ | r:gradient, e2e:70.1 | 圖樣填色只能由程式／匯入產生 | VERIFIED |
| VEC-12 | 筆畫：寬度、端點、轉角、尖角限度、虛線、位移、對齊（內／中／外）、多重筆畫 | AI | renderer | ✓ | ✓ | ✓ | u:svg, u:formats(PDF dash) | – | TESTED |
| VEC-13 | 可變寬度筆畫（寬度描述檔） | AI | geometry/offset | ✓ | ✓ | ✓（外框化） | – | 5 種預設描述檔，無手動寬度點 | INTEGRATED (Beta) |
| VEC-14 | 漸層工具（向量物件上拖曳設定方向） | AI | tools/rasterTools | ✓ | ✓ | ✓ | e2e:70.1 | – | VERIFIED |
| VEC-15 | 位移路徑、外框筆畫 | AI | geometry/offset | ✓ | ✓ | ✓ | u:geometry.boolean（offset/outline） | 結果為曲線擬合 | TESTED |
| VEC-16 | 簡化（Schneider 擬合）、反轉方向、連接、套用變形 | AI | geometry/fit, ops/vector | ✓ | ✓ | ✓ | u:（fit 經 boolean/offset 間接） | – | INTEGRATED |
| VEC-17 | 複合路徑（製作／釋放）、evenodd／nonzero | AI | ops/vector | ✓ | ✓ | ✓ | u:geometry.path（填色規則） | – | INTEGRATED |
| VEC-18 | 剪裁路徑（向量遮色片，可再編輯） | AI | ops/vector, renderer | ✓ | ✓ | ✓ | u:svg（clipPath）, i:fixtures | – | TESTED |
| VEC-19 | 對齊（6 向）、均分（中心／等距）、對齊畫板 | AI | ops/vector | ✓ | ✓ | – | – | – | INTEGRATED |
| VEC-20 | 翻轉、旋轉 90°、數值變形（X/Y/W/H/角度、鎖定比例） | AI | ops/vector | ✓ | ✓ | – | e2e:C（旋轉） | – | VERIFIED |
| VEC-21 | 智慧參考線吸附（畫板、物件、參考線、格線、錨點） | AI | tools/snap | – | – | – | – | 未自動化測試 | INTEGRATED |
| VEC-22 | 進階路徑：Blend、Repeat、Symbols、Live Paint | AI | – | – | – | – | – | 未實作 | SPECIFIED |

## 3. 點陣引擎

| ID | 功能 | 參考 | 引擎 | U | S | E | 測試 | 限制 | 狀態 |
|---|---|---|---|---|---|---|---|---|---|
| RAS-01 | 分塊像素圖層（256² 稀疏分塊、髒區追蹤、只上傳變更分塊） | PS | engine/raster/surface | ✓ | ✓ | ✓ | u:surface, e2e:D, 70.3 | 單層上限 16384² | VERIFIED |
| RAS-02 | 筆刷：尺寸、硬度、不透明度上限、流量、間距、平滑、壓力→尺寸／不透明度 | PS | engine/raster/brush | ✓ | ✓ | ✓ | u:raster.brush, e2e:B, D, 70.3 | 無傾斜角控制、無筆尖材質 | VERIFIED |
| RAS-03 | 橡皮擦（圖層變透明；遮色片上恢復顯示） | PS | brush | ✓ | ✓ | ✓ | u:raster.brush, e2e:70.3 | – | VERIFIED |
| RAS-04 | 仿製印章（對齊取樣、取樣前狀態） | PS | brush | ✓ | ✓ | ✓ | u:raster.brush | 無 E2E | TESTED |
| RAS-05 | 基本修復筆刷（仿製 + 周邊色調匹配） | PS | brush | ✓ | ✓ | ✓ | u:raster.brush | 非 Poisson 修復 | TESTED (Beta) |
| RAS-06 | 加亮／加深（範圍＋曝光）、海綿（增減飽和） | PS | brush | ✓ | ✓ | ✓ | u:raster.brush | – | TESTED |
| RAS-07 | 液化（推移／重建） | PS | engine/raster/warp | ✓ | ✓ | ✓ | u:raster.filters（位移場） | 大圖每次移動重算整層，較慢 | IMPLEMENTED (Experimental) |
| RAS-08 | 矩形／橢圓選取畫面 | PS | core/selections | ✓* | – | – | u:selection, e2e:70.2, filter | *選取變更可 Undo 但不弄髒文件 | VERIFIED |
| RAS-09 | 套索、多邊形套索 | PS | core/selections | ✓ | – | – | u:selection（polygon） | 工具無 E2E | TESTED |
| RAS-10 | 魔術棒（容許度、連續、取樣所有圖層） | PS | engine/raster/select | ✓ | – | – | u:selection | – | TESTED |
| RAS-11 | 顏色範圍 | PS | select | ✓ | – | – | u:selection | 以填色為目標色 | TESTED |
| RAS-12 | 選取運算：增加／減去／交集／反轉／羽化／擴張／縮減（精確 EDT）／變形／取消 | PS | selectionMask | ✓ | – | – | u:selection | – | TESTED |
| RAS-13 | 選取範圍以 marching ants 顯示 | PS | selectionMask.contours | – | – | – | u:selection | – | TESTED |
| RAS-14 | 快速選取、物件選取、選取主體（ML） | PS | – | – | – | – | – | 未整合模型，**未假裝存在** | SPECIFIED |
| RAS-15 | 裁切（比例、非破壞／刪除像素） | PS | ops/document, tools/crop | ✓ | ✓ | ✓ | e2e:70.2 | 不支援旋轉裁切 | VERIFIED |
| RAS-16 | 影像尺寸（最接近、雙線性、Bicubic、Lanczos-3）、版面尺寸（9 錨點） | PS | engine/raster/resample | ✓ | ✓ | ✓ | u:raster.filters, e2e:features | – | VERIFIED |
| RAS-17 | 填滿／清除選取像素、拷貝的圖層 | PS | brush, ops/layers | ✓ | ✓ | ✓ | e2e:filter | – | VERIFIED |
| RAS-18 | 透視／扭曲變形（Homography） | PS | engine/raster/warp | – | – | – | u:raster.filters | 尚無 UI | IMPLEMENTED |
| RAS-19 | 點陣化（影像／文字／向量／群組 → 像素圖層） | PS | ops/raster | ✓ | ✓ | ✓ | – | – | INTEGRATED |

## 4. 遮色片與非破壞性編輯

| ID | 功能 | 參考 | 引擎 | U | S | E | 測試 | 限制 | 狀態 |
|---|---|---|---|---|---|---|---|---|---|
| MSK-01 | 圖層遮色片：建立（全顯示／全隱藏／依選取）、啟停、反轉、筆刷編輯、刪除、套用 | PS | ops/layers, renderer | ✓ | ✓ | ✓ | e2e:B, 70.2, u:svg | 「套用」僅限像素圖層 | VERIFIED |
| MSK-02 | 遮色片保留原始內容（停用即恢復） | PS | renderer | ✓ | ✓ | – | e2e:B | – | VERIFIED |
| MSK-03 | 向量遮色片 | PS/AI | renderer | ✓ | ✓ | ✓ | u:svg, i:fixtures | – | TESTED |
| MSK-04 | 剪裁遮色片（上層依下層 Alpha 顯示，含混合模式） | PS | renderer.renderClipGroup | ✓ | ✓ | ✓（SVG alpha mask） | e2e:F, u:svg | – | VERIFIED |
| MSK-05 | 調整圖層：亮度/對比、曝光度、色階、曲線、色相/飽和度、自然飽和度、色彩平衡、黑白、負片、臨界值、色調分離 | PS | filters/adjustments | ✓ | ✓ | PNG ✓／SVG 省略並報告 | u:raster.filters, i:fixtures | 影響同群組內下方內容；不支援混合模式下的 pass-through 群組 | TESTED |
| MSK-06 | 非破壞性效果鏈（投影、外光暈、高斯／動態模糊、雜訊、銳利化、色彩調整）＋快取失效 | PS/AI | render/effects | ✓ | ✓ | PNG ✓／SVG 部分 | e2e:70.2, i:fixtures | 效果在主執行緒計算（有快取） | VERIFIED |
| MSK-07 | 嵌入影像（類 Smart Object：原始位元組保留、可再點陣化） | PS | ImageNode | ✓ | ✓ | ✓ | e2e:B, 70.2, i:fixtures | 不提供內容替換／Smart Filter 堆疊 | VERIFIED |
| MSK-08 | 混合模式 16 種（含非分離式 Hue/Saturation/Color/Luminosity） | PS | Canvas + compositing/blend | ✓ | ✓ | ✓ | u:raster.blend, r:16 模式對照 W3C 公式 | – | VERIFIED |

## 5. 濾鏡

| ID | 功能 | 測試 | 限制 | 狀態 |
|---|---|---|---|---|
| FLT-01 | 高斯模糊（σ≤8 直接卷積；更大用 Young–van Vliet 遞迴近似）、預覽／取消／套用 | u:raster.filters, e2e:filter | 2048² 約 1 秒（在 Worker 中執行） | VERIFIED |
| FLT-02 | 方框、動態、放射狀（旋轉／縮放）模糊 | u:raster.filters | – | TESTED |
| FLT-03 | 銳利化、遮色片銳利化、顏色快調（High Pass） | u:raster.filters | – | TESTED |
| FLT-04 | 增加雜訊（可重現種子）、中間值、基本降噪（雙邊濾波） | u:raster.filters | – | TESTED |
| FLT-05 | Alpha 預乘卷積（無黑邊） | u:raster.filters, r:edges | – | VERIFIED |
| FLT-06 | Warp 網格變形 | – | 未實作 | SPECIFIED |

## 6. 文字

| ID | 功能 | 測試 | 限制 | 狀態 |
|---|---|---|---|---|
| TXT-01 | 點文字、區域文字（溢位偵測） | u:text, e2e:C, D, 70.2 | – | VERIFIED |
| TXT-02 | 就地編輯：游標、選取、方向鍵（上下鍵依實際排版）、Home/End、刪除、複製貼上、Undo | e2e:C, IME | – | VERIFIED |
| TXT-03 | 中文輸入法（compositionstart/update/end；組字時快捷鍵不觸發） | e2e:IME | 以合成事件模擬；未在真實 IME 硬體驗證 | VERIFIED |
| TXT-04 | 字元樣式（字型、字重、字級、顏色、字元間距、字距微調、基線位移、水平／垂直縮放、斜體、底線、刪除線）、混合樣式 runs | u:text | – | TESTED |
| TXT-05 | 段落（對齊含左右對齊、縮排、段前後、行距） | u:text | 段落樣式以物件為單位 | TESTED |
| TXT-06 | 繁中排版：Grapheme Cluster、中英混排、禁則（行首／行尾）、全半形轉換 | u:text | 未做標點擠壓 | TESTED |
| TXT-07 | 直排文字 | u:text | CJK 直立、拉丁旋轉；無標點直排字形替換 | TESTED (Beta) |
| TXT-08 | 路徑文字（路徑修改後重排） | u:text | – | TESTED (Beta) |
| TXT-09 | 文字轉外框（確認對話框） | e2e:features | 僅限內建 Inter 與使用者匯入字型；系統字型無法讀取外框 | VERIFIED (Beta) |
| TXT-10 | 字型管理：內建 Inter（OFL）、匯入 TTF/OTF/WOFF 並嵌入文件、缺字型提示並保留原參照 | – | 匯入字型未自動化測試 | INTEGRATED |

## 7. 檔案、儲存、匯入匯出

| ID | 功能 | 測試 | 限制 | 狀態 |
|---|---|---|---|---|
| IO-01 | `.formative` 原生格式（ZIP、manifest、SHA-256、內容定址資源、稀疏分塊、版本） | u:serialization, i:fixtures | – | VERIFIED |
| IO-02 | 格式遷移框架、拒絕較新版本、損毀偵測與部分修復 | u:serialization, i:fixtures, e2e:corrupted | 目前只有 v1，遷移鏈為空 | TESTED |
| IO-03 | IndexedDB 專案庫（原子保存＋保留上一版本）、重新整理後恢復 | e2e:A, D, G | – | VERIFIED |
| IO-04 | 自動保存與當機復原 | e2e:recovery | – | VERIFIED |
| IO-05 | 多分頁保護（Web Locks → 第二個分頁唯讀） | e2e:two tabs | 不支援 Web Locks 的瀏覽器僅盡力而為 | VERIFIED |
| IO-06 | 儲存空間不足處理（不覆蓋、提供下載備份） | – | 未模擬配額錯誤 | INTEGRATED |
| IO-07 | 專案管理（最近專案、重新命名、複製、刪除、下載、儲存用量、持久化請求） | e2e（開啟） | – | INTEGRATED |
| IO-08 | 匯入 PNG／JPEG／WebP／GIF（依檔頭判斷） | e2e:B, 70.2 | 尺寸上限 16384² | VERIFIED |
| IO-09 | 匯入 SVG（清除 script／事件／外部連結／foreignObject；相容性報告） | u:svg, e2e:malicious SVG | 不套用 `<style>`、SVG mask/filter/pattern | VERIFIED |
| IO-10 | 剪貼簿：內部複製貼上（新 ID）、貼至原處、外部圖片／SVG／文字 | e2e:clipboard | 系統剪貼簿寫入依瀏覽器權限 | VERIFIED |
| IO-11 | 匯出 PNG（含 pHYs DPI）／JPEG／WebP、縮放、透明背景、品質、選取範圍、批次 zip | e2e:D, 70.2, features | – | VERIFIED |
| IO-12 | 匯出 SVG（真向量、文字、漸層、遮色片、混合模式；像素圖層 PNG 嵌入；降級報告） | u:svg, e2e:D, 70.1 | 調整圖層無法表達 → 省略並報告 | VERIFIED |
| IO-13 | 匯出 PDF（每畫板一頁、實際尺寸、向量路徑、ExtGState 混合／透明；其他以 2× 影像並報告） | u:formats | 無字型嵌入、CMYK、ICC、PDF/X | TESTED (Beta) |
| IO-14 | PSD 部分匯入（8-bit RGB：圖層、群組、不透明度、混合、剪裁、遮色片、合併圖） | u:formats | 文字／Smart Object 轉像素；調整圖層略過；16-bit／CMYK 拒絕 | TESTED (Beta) |
| IO-15 | AI／PDF 匯入 | – | 未實作，誠實提示不支援 | SPECIFIED |
| IO-16 | 匯出 `.formative`（下載或 File System Access API） | – | – | INTEGRATED |

## 8. 工作區、UI、無障礙

| ID | 功能 | 測試 | 狀態 |
|---|---|---|---|
| UI-01 | 12 個選單，依狀態啟用／停用並顯示原因 | e2e（多處經由選單／指令） | VERIFIED |
| UI-02 | 工具列：巢狀工具（長按／右鍵）、提示（名稱、說明、快捷鍵、成熟度） | – | INTEGRATED |
| UI-03 | 工作區：基本、向量、點陣、混合、照片、排版、插畫（同一份文件模型） | e2e（hybrid/photo 範本） | INTEGRATED |
| UI-04 | 面板：內容、外觀、顏色、色票、字元與段落、效果、圖層（固定底部）、步驟記錄、對齊與路徑管理員、筆刷；收合、寬度調整、重設 | – | INTEGRATED |
| UI-05 | 尺規、可拖曳參考線、格點、像素格點、畫面旋轉（Alt+滾輪） | – | INTEGRATED |
| UI-06 | 集中式快捷鍵（Ctrl／⌘、衝突檢查、輸入欄位安全、空白鍵手形） | u:registry, e2e:IME | TESTED |
| UI-07 | 指令搜尋（中英文） | e2e:features | VERIFIED |
| UI-08 | 情境選單（依物件類型） | – | INTEGRATED |
| UI-09 | 深色／淺色主題、繁中／英文 | u:registry（語系完整性） | TESTED |
| UI-10 | 觸控：雙指縮放平移、手勢取消；繪圖筆壓力；手掌誤觸（筆使用中忽略觸控） | – | INTEGRATED（未在真機測試） |
| UI-11 | 手機版版面（文件管理、預覽、核心編輯） | 人工截圖 | INTEGRATED |
| UI-12 | 無障礙：鍵盤操作、可見焦點、aria 標記、Reduced Motion、狀態不只靠顏色 | – | INTEGRATED（未做螢幕閱讀器實測） |
| UI-13 | PWA 離線啟動、版本化快取、更新提示不強制重新整理 | e2e:PWA | VERIFIED |
| UI-14 | 5 個可編輯範本（全部為原生物件，無外部素材） | e2e:F（hybrid） | INTEGRATED |
| UI-15 | 版本資訊（版本、Commit、建置日期、格式版本） | smoke | TESTED |

## 統計

| 狀態 | 數量 |
|---|---|
| VERIFIED | 44 |
| TESTED | 32 |
| INTEGRATED | 23 |
| IMPLEMENTED | 2 |
| SPECIFIED | 4 |
| RELEASED | 0 |
| **合計** | **105** |

完成率解讀：「VERIFIED + TESTED」= 76／105 ≈ 72%（以本矩陣列出的 105 項為母數，依每列最後一欄的狀態統計）。這**不是**與 Illustrator／Photoshop 的功能同等性百分比——兩者的完整功能遠多於本矩陣的 105 項（§92.4）。
