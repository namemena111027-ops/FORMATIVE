# FORMATIVE 功能對照矩陣（Feature Matrix）

> 最後更新：2026-12-06 · 對應 commit：見 `docs/DEVELOPMENT_STATUS.md`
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

**部署狀態（2026-11-30）**：已部署到 <https://namemena111027-ops.github.io/FORMATIVE/>，部署後 Smoke Test 通過。項目仍標為 VERIFIED，逐項在公開網址重新驗證後才改為 RELEASED。以下為舊說明：GitHub Pages 部署流程已寫好且在 CI 中測試過建置，但正式部署只會在 `main` 分支執行，尚未合併（見 `DEVELOPMENT_STATUS.md`）。

欄位：U = Undo 支援，S = 保存於 `.formative`，E = 匯出行為。測試欄列出主要測試檔（`u:` 單元、`i:` 整合、`e2e:` 端對端、`r:` 渲染一致性）。

## 1. 文件核心

| ID | 功能 | 參考 | 引擎 | U | S | E | 測試 | 限制 | 狀態 |
|---|---|---|---|---|---|---|---|---|---|
| DOC-01 | 文件模型（Document／Artboard／Node／Asset／Raster） | AI/PS | core/document | ✓ | ✓ | – | u:document.tree, i:fixtures | – | VERIFIED |
| DOC-02 | Scene Graph 不變量檢查（ID、循環、父子、資源引用、NaN） | – | core/document/tree | – | ✓ | – | u:document.tree | 每次 commit 驗證 | TESTED |
| DOC-03 | 交易式編輯（原子 execute、拖曳＝一步、失敗回滾） | – | app/session | ✓ | – | – | u:session, e2e:acceptance C | – | VERIFIED |
| DOC-04 | Undo／Redo、歷史面板跳轉、輸入合併；歷史面板每一步顯示做出的時間（24 小時制到秒，滑鼠停留顯示完整日期與時間，依介面語言格式；合併的輸入顯示最後一次的時間；已復原的步驟保留時間） | AI/PS | core/history, components/panels | ✓ | – | – | u:history, u:session, e2e:A–C, 70.3, e2e:historyTime（每一步的時間等於該步驟記錄的時間、datetime 屬性、完整日期提示、復原後移到下方仍保留時間） | 預設 200 步／768 MB 上限；時間不存入檔案（歷史本身不保存，重新開啟後從頭開始） | VERIFIED |
| DOC-05 | 像素編輯以分塊 patch 記錄 Undo（不複製整張圖） | PS | engine/raster/surface | ✓ | – | – | u:surface, u:session | – | TESTED |
| DOC-06 | 多文件分頁（獨立選取／歷史／縮放／保存狀態） | AI/PS | app/engine | ✓ | ✓ | – | e2e:acceptance F | – | VERIFIED |
| DOC-07 | 多畫板：新增／複製／刪除／命名／尺寸／排列 | AI | ops/document, tools/artboard | ✓ | ✓ | ✓ | e2e:features（批次匯出） | 畫板不擁有物件（與 AI 相同） | VERIFIED |
| DOC-08 | 單位 px／mm／cm／pt／in 與 PPI | AI/PS | core/document/units | ✓ | ✓ | ✓ | u:vector-ops（單位換算來回）, e2e, e2e:verification（新文件對話框 mm→in→mm 精確來回、建立後 px／單位／PPI 正確） | – | VERIFIED |
| DOC-09 | 尺寸預設（A4／A3／B4／A5／Letter／Legal／Tabloid／海報／社群／桌布） | – | units | – | – | – | u:vector-ops（A4／A3／B4 實際尺寸）, u:artboards（A5／Letter／Tabloid 換算）, e2e:verification（A4 @300 ppi = 2480×3508 px、海報 18×24 in @150 ppi = 2700×3600 px） | – | VERIFIED |
| DOC-10 | 畫板選項與出血：屬性面板與畫板工具列的名稱、X／Y、尺寸預設（保留目前方向）、直向／橫向、寬高；物件 ▸ 畫板 ▸ 符合作品範圍／符合選取的作品；文件出血（四邊，可連結）以紅框顯示於畫布，匯出 PDF 時頁面加上出血並寫入 BleedBox／TrimBox（可取消）；格式 v5 | AI | ops/document, components/ArtboardFields, features/pdfExport | ✓ | ✓ | PDF：出血與裁切框；PNG／JPEG／WebP／SVG：只輸出畫板 | u:artboards（預設換算與比對、方向、Undo 步驟、符合範圍的取整與排除隱藏／其他畫板的物件、出血驗證與 Image Size 縮放、v4→v5 遷移與 schema、PDF 方框與座標）, i:fixtures（print-v5）, e2e:artboards（面板選預設與方向、Undo、輸入名稱與位置、出血紅框像素、PDF 下載檢查 MediaBox／TrimBox、選單符合範圍、畫板工具列） | 尺寸變更以左上角為基準（Illustrator 可選參考點）；沒有獨立的「畫板」面板與畫板順序；出血四邊共用於所有畫板（與 Illustrator 相同，但沒有每個畫板個別設定）；PDF 匯出不自動加印表機標記（作品中的剪裁標記見 VEC-52），沒有 PDF/X | VERIFIED |
| DOC-11 | 畫板面板（視窗 ▸ 畫板）：依編號列出所有畫板與尺寸；按一下設為使用中的畫板、放大鏡按鈕顯示該畫板（符合視窗）、按兩下或 F2 重新命名（Esc 取消）；上移／下移改變編號（＝PDF 頁序與「匯出全部畫板」的順序）、新增（使用中畫板的尺寸，放在所有畫板右方，名稱不重複）、刪除使用中的畫板；每個變更一個 Undo 步驟，切換使用中的畫板不是 Undo 步驟 | AI | app/ops/document, components/panels/ArtboardsPanel | – | – | – | u:artboards（新增的位置與名稱、上移／下移與 PDF 頁序、兩端不動作、重新命名、使用中的畫板與視窗）, e2e:artboardsPanel（視窗選單開啟、新增、重新命名與 Esc、上移與 Undo、顯示、刪除與 Undo、axe-core） | 沒有預設快捷鍵（Illustrator 也沒有）；沒有「重新排列全部畫板」對話框（物件 ▸ 畫板 ▸ 重新排列使用固定的 3 欄與 80 px 間距）；不在任何預設工作區中，需由視窗選單開啟；清單不能拖曳排序 | VERIFIED |

## 2. 向量引擎

| ID | 功能 | 參考 | 引擎 | U | S | E | 測試 | 限制 | 狀態 |
|---|---|---|---|---|---|---|---|---|---|
| VEC-01 | 選取工具：點選、Shift 加選、框選、移動、縮放、旋轉、Alt 再製、重疊物件循環 | AI | tools/select | ✓ | ✓ | – | e2e:C, E | – | VERIFIED |
| VEC-02 | 直接選取：錨點／控制把手、多選、Alt 分離把手；拖曳曲線線段時曲線通過游標（錨點不動、平滑錨點保持平滑），拖曳直線線段時兩端錨點一起移動 | AI | tools/pathTools, core/geometry/path（reshapeSegment） | ✓ | ✓ | – | e2e:A, 70.1, u:geometry.path, u:segmentReshape（拖曳點精確跟隨、錨點不變、平滑性、封閉段）, e2e:drawing（真實拖曳與 Undo） | 拖曳點以 t∈[0.1, 0.9] 計算（太靠近端點時改用 0.1／0.9，避免控制柄暴增） | VERIFIED |
| VEC-03 | 鋼筆：直線、曲線、封閉、延續路徑、在路徑上增刪錨點、橡皮筋預覽 | AI | tools/pathTools | ✓ | ✓ | ✓ | e2e:A, 70.1 | – | VERIFIED |
| VEC-04 | 增加／刪除／轉換錨點工具 | AI | tools/pathTools | ✓ | ✓ | – | u:geometry.path（insert 保形）, e2e:verification（三種錨點工具實際點按／拖曳、Undo） | 工具本身無 E2E | VERIFIED |
| VEC-05 | 曲率工具 | AI | tools/pathTools | ✓ | ✓ | – | e2e:coverage（點擊點即錨點、內部錨點平滑） | Catmull-Rom 式自動把手 | VERIFIED (Beta) |
| VEC-06 | 即時形狀：矩形、圓角矩形、橢圓、線段、多邊形、星形、弧形、螺旋，可改參數 | AI | geometry/shapes | ✓ | ✓ | ✓ | u:geometry.path, e2e:C, D, 70.1 | 直接編輯錨點後轉為一般路徑 | VERIFIED |
| VEC-07 | Pathfinder：聯集 | AI | geometry/boolean | ✓ | ✓ | ✓ | u:geometry.boolean, e2e:70.1 | 交點位置誤差 ≤ 0.02px | VERIFIED |
| VEC-08 | Pathfinder：減去、交集、差集、分割 | AI | geometry/boolean | ✓ | ✓ | ✓ | u:geometry.boolean, e2e:verification（減去／交集／差集／分割的像素區域） | UI 路徑同 VEC-07 | VERIFIED |
| VEC-09 | 布林結果保留原始 Bézier 曲線（非折線） | – | geometry/boolean | – | ✓ | ✓ | u:geometry.boolean, e2e:verification（兩橢圓聯集後錨點 < 20 且有曲線控制柄） | 自交且 winding>1 的多環 nonzero 情形為近似 | VERIFIED |
| VEC-10 | 形狀建立程式（拖曳合併、Alt 刪除） | AI | tools/miscTools | ✓ | ✓ | – | u:（divide）, e2e:coverage（拖曳合併、Alt 刪除） | – | VERIFIED (Beta) |
| VEC-11 | 填色：純色、線性、放射、多色標、Alpha、多重填色 | AI | renderer, PaintEditor | ✓ | ✓ | ✓ | r:gradient, e2e:70.1 | 圖樣填色只能由程式／匯入產生 | VERIFIED |
| VEC-12 | 筆畫：寬度、端點、轉角、尖角限度、虛線、位移、對齊（內／中／外）、多重筆畫 | AI | renderer | ✓ | ✓ | ✓ | u:svg, u:formats(PDF dash), e2e:verification（外觀面板：寬度、端點、轉角、虛線、內／中／外對齊、第二筆畫的實際渲染；尖角限度與虛線位移只有單元測試） | – | VERIFIED |
| VEC-13 | 可變寬度筆畫（寬度描述檔） | AI | geometry/offset | ✓ | ✓ | ✓（外框化） | u:vector-ops（寬度依描述檔）, e2e:verification（外觀面板選擇兩端漸細／終點漸細／中段加粗，沿線量測實際粗細）；u:vector-ops 新增非線性描述檔測試 | 5 種預設描述檔，無手動寬度點；測試找到並修正曲線擬合在長直邊外凸的錯誤 | VERIFIED (Beta) |
| VEC-14 | 漸層工具（向量物件上拖曳設定方向） | AI | tools/rasterTools | ✓ | ✓ | ✓ | e2e:70.1 | – | VERIFIED |
| VEC-15 | 位移路徑、外框筆畫 | AI | geometry/offset | ✓ | ✓ | ✓ | u:geometry.boolean（offset/outline）, e2e:verification（位移 +10 px 的實際邊界；外框筆畫後像素不變且為填色） | 結果為曲線擬合 | VERIFIED |
| VEC-16 | 簡化（Schneider 擬合）、反轉方向、連接、套用變形 | AI | geometry/fit, ops/vector | ✓ | ✓ | ✓ | u:vector-ops（簡化容差、反轉、連接、套用變形）, e2e:verification（簡化減少錨點而線不動、反轉、連接、套用 90° 旋轉後像素不變） | – | VERIFIED |
| VEC-17 | 複合路徑（製作／釋放）、evenodd／nonzero | AI | ops/vector | ✓ | ✓ | ✓ | u:vector-ops（製作／釋放、偶奇孔洞）, e2e:verification（Ctrl+8 孔洞像素、釋放） | – | VERIFIED |
| VEC-18 | 剪裁路徑（向量遮色片，可再編輯） | AI | ops/vector, renderer | ✓ | ✓ | ✓ | u:svg（clipPath）, i:fixtures, e2e:verification（Ctrl+7 剪裁外側變白、Ctrl+Alt+7 釋放） | – | VERIFIED |
| VEC-19 | 對齊面板（依 Illustrator 的分區）：對齊物件（6 向）；均分物件（上緣、垂直中心、下緣、左緣、水平中心、右緣，最外側的兩個物件不動）；均分間距（水平、垂直；沒有關鍵物件時為「自動」等距，有關鍵物件時可輸入間距——以文件單位，可為負數——關鍵物件不動，其他物件依序向外排列）；對齊：選取範圍／關鍵物件／畫板。**關鍵物件**：多個物件被選取時，以選取工具再按一下（不拖曳）其中一個，它就成為關鍵物件（3 px 粗外框），對齊方式自動切換為「對齊關鍵物件」，其他物件對齊它而它不動；再按一下取消，從選取範圍移除或改選其他物件也會取消；不存入檔案、不產生 Undo 步驟；選單切到「選取範圍」或「畫板」時取消關鍵物件。**使用預視範圍**（面板中的勾選框，記在偏好設定）：對齊與均分改以物件畫出的範圍計算——路徑加上每個筆畫的外框（寬度、內側／外側、轉角與端點；可變寬度以最寬處計），經過物件的變形 | AI | ops/vector, tools/select, app/session | ✓ | ✓ | – | u:vector-ops（選取範圍／畫板、中心／間距；使用預視範圍時靠左對齊與均分間距以筆畫外緣計、平頭與圓頭端點、縮放、內側筆畫的畫出範圍；以選取工具的按下與放開設定與取消關鍵物件、選取保持不變、Shift 移除時取消、單一物件沒有關鍵物件；對齊關鍵物件時它不動；四種邊緣均分的精確位置；指定間距向兩側排列、負間距、兩個物件即可、沒有關鍵物件時拒絕）, e2e:verification（對齊面板按鈕、像素位置）, e2e:alignKey（勾選使用預視範圍後靠左對齊使粗筆畫的外緣對齊並逐像素確認、Undo、重新整理後仍勾選；按一下已選取的物件：對齊方式切換、螢幕上的粗外框與一般外框寬度；靠左對齊到關鍵物件、以 10 px 垂直均分間距的像素位置、兩個 Undo 步驟；再按一下取消；均分上緣） | 預設以幾何外框對齊與均分（不含筆畫寬度，與 Illustrator 預設相同）；使用預視範圍時不計效果（陰影、光暈），文字與影像仍以其外框計；均分物件不使用關鍵物件（最外側兩個物件為基準）；沒有預設快捷鍵（Illustrator 也沒有） | VERIFIED |
| VEC-20 | 翻轉、旋轉 90°、數值變形（X/Y/W/H/角度、鎖定比例） | AI | ops/vector | ✓ | ✓ | – | e2e:C（旋轉） | – | VERIFIED |
| VEC-21 | 智慧參考線吸附（畫板、物件、參考線、格線、錨點） | AI | tools/snap | – | – | – | u:vector-ops（參考線、物件邊、畫板中心）, e2e:verification（拖曳物件時邊緣吸附到相鄰物件，超出 6 螢幕像素不吸附；參考線／格線／錨點吸附只有單元測試） | – | VERIFIED |
| VEC-22 | Blend（兩路徑補間）、Repeat（格狀／放射）— 展開式 | AI | ops/generate | ✓ | ✓ | ✓ | u:generate, e2e:coverage | 產生一般物件，修改原物件不會自動更新（即時版本見 VEC-24） | VERIFIED (Beta) |
| VEC-23 | Symbols（符號：建立 F8、置入實體、重新定義後所有實體更新、中斷連結、刪除時實體轉為群組、重新命名；可含像素） | AI | core/document/symbols, ops/symbols | ✓ | ✓ | ✓ | u:symbols, e2e:coverage（F8→置入→重新定義兩實體皆變色→中斷連結→保存→重開） | 定義不可巢狀（建立時內含的實體先展開）；實體無法覆寫定義內個別物件的屬性；無 9-slice；匯出 SVG／PDF 時展開成一般物件 | VERIFIED (Beta) |
| VEC-24 | 即時（Live）Repeat（格狀／放射）與即時 Blend：原始物件留在群組內可編輯，複本／中間步驟隨原始物件與參數即時更新；屬性面板調整參數；展開、釋放；解散群組時先展開 | AI | core/document/live, ops/live | ✓ | ✓ | ✓ | u:live（含 2500 個複本、格式 v3、schema 範圍）, e2e:coverage（改原始物件與參數後逐像素確認、保存→重開、展開；Blend 改色與移動） | 複本不能單獨選取或覆寫屬性；無「鏡像」Repeat；Blend 只支援兩個路徑、無沿路徑（spine）分佈；匯出 SVG／PDF 時展開為一般物件 | VERIFIED (Beta) |
| VEC-25 | Live Paint（即時上色）：封閉路徑交疊形成的區域以油漆桶（K）上色、Alt 點按移除；建立時保留原本外觀（重疊處取最前面的顏色）；移動／修改路徑後顏色跟著該位置的區域；展開、釋放 | AI | core/document/live, ops/live, tools/livePaintTool | ✓ | ✓ | ✓ | u:live（建立、上色、移動後跟隨、Alt 移除、Undo、展開、schema）, e2e:coverage（K 工具實際點按、逐像素確認、保存→重開） | 只有封閉路徑會分割區域（開放路徑不分割）；無間隙偵測；不能為邊（筆畫）上色；只支援純色；顏色以「點」記錄，區域移離該點時顏色會改屬新的區域或消失 | VERIFIED (Beta) |
| VEC-26 | Pathfinder：修剪、合併、裁切、外框、減去後方（補齊 10 項） | AI | ops/vector（pathfinderExtra） | ✓ | ✓ | ✓ | u:pathfinder（面積、點包含、顏色、變形後的物件、Undo、空結果）, e2e:verification（路徑管理員面板逐一點按，逐像素確認並 Undo） | 修剪／合併／裁切移除筆畫（同 Illustrator 定義）；「外框」輸出每個區域的完整外框，共用邊會重疊成兩條（Illustrator 輸出個別線段）；合併只比較純色／漸層定義是否完全相同 | VERIFIED |
| VEC-27 | 鋼筆專業操作：Backspace 刪最後錨點（只剩一點時刪除路徑）、點按／拖曳最後錨點收回並單獨重拉出控制柄、Shift 限制控制柄 45°、拖曳中按住 Space 移動錨點、Ctrl／⌘ 點按結束、Space 抓手後回到同一條路徑；在起點上拖曳閉合：起點成為平滑錨點（離開的控制柄在指標下、進入的控制柄對稱），拖曳中按住 Alt 則只移動進入的控制柄（只改變閉合那一段，第一段不變，起點成為角點） | AI | tools/pathTools, app/shortcuts | – | – | – | e2e:drawing（真實滑鼠與鍵盤輸入，逐項確認錨點與控制柄座標；閉合拖曳的兩種方式與 Undo） | 無「路徑預覽中顯示下一段曲線」以外的額外預覽選項 | VERIFIED |
| VEC-28 | 鉛筆工具（N）：手繪後以曲線擬合（精確度選項）、終點靠近起點自動封閉、可選擇為新筆畫填色；拖曳時按住 Alt 畫直線（從按下 Alt 的位置到放開或放掉 Alt 的位置，直線段精確、與手繪部分以尖角相接）；**編輯選取的路徑**（預設開啟，範圍 12 螢幕像素，可調 2～20）：從選取的開放路徑端點開始畫即延伸它（方向不變），畫到它的另一端即封閉，畫到另一條選取開放路徑的端點即把兩條連成一條（保留開始畫的那個物件，另一個刪除，複合路徑保留其他子路徑）；在選取的路徑上開始並結束即重畫中間那段（封閉路徑重畫較短的那一段）；在開放路徑上開始、離開路徑結束即從該點起依筆劃方向重畫到端點；每次編輯一個 Undo 步驟、不新增物件 | AI | tools/pencilTools, core/geometry/pencilEdit, app/ops/pathEdit | ✓ | ✓ | ✓ | u:pencilScissors（擬合誤差 ≤ 精確度、精確度越高錨點越少）, u:pencilEdit（接合處保留兩側控制柄、封閉；Alt 直線段精確且有尖角；從終點或起點延伸且方向不變；封閉、連接兩條路徑；開放路徑重畫中間（正反兩個方向畫）；封閉路徑重畫較短的一段；重畫到端點（兩個方向）；不在路徑附近、畫成封閉圈、從封閉路徑畫離開時不編輯；以指標事件操作工具：延伸一個 Undo 步驟且不新增物件、連接刪除另一個物件、選項關閉或未選取時畫新路徑、Alt 直線忽略中途位置）, e2e:drawing（實際拖曳圓與波浪線）, e2e:pencilEdit（真實滑鼠：從端點延伸為一步、重畫一段後逐像素確認新舊線條、按住 Alt 的直線段與中途位置不畫、Undo、關閉選項後畫成新路徑） | 編輯與原路徑的接合處一律為尖角（Illustrator 會平滑接合）；封閉路徑只重畫較短的那一段、從封閉路徑畫離開時不編輯（本產品自訂的規則）；兩端都在範圍內、畫成封閉圈的筆劃一律當作新路徑；只編輯選取的路徑 | VERIFIED |
| VEC-29 | 剪刀工具：在線段或錨點上剪開；封閉路徑在該處打開，開放路徑分成兩個物件（複合路徑則分成兩個子路徑） | AI | core/geometry/path（cutSubPathAt）, tools/pencilTools | ✓ | ✓ | ✓ | u:pencilScissors（剪開後外形不變、控制柄保留、端點拒絕、Undo）, e2e:drawing | 美工刀工具尚未實作；FORMATIVE 預設沒有剪刀的單鍵（C 為裁切），「Illustrator 風格」快捷鍵為 C | VERIFIED |
| VEC-30 | 貼至上層／貼至下層（Ctrl／⌘+F、B：原位貼在最前面選取物件之上／最後面選取物件之下；未選取時貼在目前圖層頂端／底部）、全選使用中畫板上的物件（Ctrl／⌘+Alt+A） | AI | ops/clipboard, ops/selection | – | – | – | u:pasteStack（堆疊順序、位置不變、Undo、畫板重疊判斷、隱藏與鎖定物件排除）, e2e:shortcuts（真實按鍵） | 「使用中的畫板」：畫板工具選取的畫板，否則為選取物件所在畫板，否則為最接近畫面中心的畫板 | VERIFIED |
| VEC-31 | 物件 ▸ 變形：再次變形（Ctrl／⌘+Alt+D；Illustrator 風格為 Ctrl／⌘+D）、移動／旋轉／鏡射（水平、垂直、任意角度軸）／縮放（等比或分別）／傾斜的數值對話框（預覽、拷貝）、個別變形（每個物件以自己的參考點縮放、移動、旋轉、鏡射，9 點參考點） | AI | ops/transform, components/dialogs | – | – | – | u:transform（矩陣、再次變形與 Undo、拷貝序列、旋轉後物件的框架記憶、數值驗證、指令啟用狀態）, e2e:transform（對話框預覽→取消→確定→記住數值→再次變形→Undo；移動拷貝＋再次變形成一列；Alt 拖曳拷貝＋再次變形；個別變形） | 角度以順時針為正（與本產品其他角度一致；Illustrator 以逆時針為正）；筆畫寬度隨物件一起縮放（沒有「縮放筆畫與效果」、「變形圖樣」選項）；個別變形沒有「隨機」；再次變形記住選取工具拖曳／方向鍵移動、翻轉與旋轉 90°、變形工具與對話框，以及屬性面板的旋轉、翻轉與傾斜（屬性面板的 X／Y／W／H 除外，見 VEC-33） | VERIFIED |
| VEC-32 | 旋轉（R）、鏡射、縮放、傾斜工具：點按設定原點（預設為選取範圍中心）、拖曳變形、Shift 限制（45°、等比）、放開時按住 Alt 變形拷貝、Alt 點按設定原點並開啟數值對話框；每次拖曳一個 Undo 步驟並可再次變形 | AI | tools/transformTools | – | – | – | u:transform（拖曳矩陣、原點）, e2e:transform（真實滑鼠：R 工具 Shift 限制、Alt 拷貝、鏡射工具 Alt 點按→垂直軸對話框） | 傾斜工具依拖曳的主要方向決定水平或垂直傾斜（任意軸只能用對話框）；放置的原點只在選取範圍不變時保留 | VERIFIED |
| VEC-33 | 屬性面板 ▸ 變形：9 點參考點（X／Y 顯示並設定該點的位置，W／H 以該點為固定點縮放，旋轉以該點為圓心；選擇保存在偏好設定，重新載入後保留）與傾斜角度欄位（單一物件：數值就是物件目前的傾斜，輸入新值會取代而不是累加，旋轉與尺寸不變；多個物件：以數值做水平傾斜）；旋轉、翻轉與傾斜可再次變形 | AI | app/ops/vector, components/panels | – | – | – | u:propertiesTransform（偏好設定只接受 9 個點、X／Y／W／H 以參考點計算、繞角落旋轉與再次變形、傾斜取代不累加且保留旋轉與尺寸、多物件傾斜、範圍檢查）, e2e:propertiesTransform（點選九宮格、欄位數值、縮放與旋轉時參考點不動、重新載入後保留、傾斜輸入與 Undo、再次變形、Esc 取消輸入、未修改的欄位不產生 Undo 步驟） | 傾斜只有水平方向（垂直傾斜用物件 ▸ 變形 ▸ 傾斜對話框）；參考點以選取範圍的外框（未旋轉的軸向外框）計算，不像 Illustrator 以單一旋轉物件自己的框；X／Y／W／H 欄位的修改不記入再次變形 | VERIFIED |
| VEC-34 | 平滑工具（鉛筆工具群組）：沿選取的路徑拖曳，筆刷範圍（半徑 10 螢幕像素）內的錨點被移除，該段重新以平滑曲線擬合（誤差 ≤ 6 螢幕像素，不保留轉角），兩側未刷到的錨點與開放路徑的兩端不動；整條封閉路徑都刷到時擬合成一條封閉曲線；可重複刷以更平滑；一次拖曳一個 Undo 步驟 | AI | core/geometry/smooth, app/ops/pathEdit, tools/pathBrushTools | – | – | – | u:smooth（錨點變少、誤差、只改刷到的一段、跨起點的封閉路徑、整圈）, u:pathEdit（經過物件變形、Undo）, e2e:pathTools（工具列群組選取、真實滑鼠、Undo） | Beta；沒有「精確度／平滑度」選項（固定值）；沒有預設快捷鍵（Illustrator 也沒有） | VERIFIED |
| VEC-35 | 路徑橡皮擦工具（鉛筆工具群組）：沿選取的路徑拖曳，擦掉筆刷範圍（半徑 5 螢幕像素）內的部分；留下的部分是原曲線的精確片段；封閉路徑會打開；單一路徑剩下多段時各自成為物件（同樣的填色、筆畫與效果）；全部擦掉時刪除物件；即時形狀變成一般路徑；沒有選取路徑時提示；一次拖曳一個 Undo 步驟 | AI | core/geometry/erase, app/ops/pathEdit, tools/pathBrushTools | – | – | – | u:erase（片段在原路徑上、開放與封閉、跨起點、曲線、全部／沒有擦到、過短片段）, u:pathEdit（分成兩個物件、樣式、Undo、全部擦掉、即時矩形）, e2e:pathTools（未選取的提示、擦開成兩個物件、Undo） | Beta；筆刷寬度固定；複合路徑保持一個物件 | VERIFIED |
| VEC-36 | 美工刀工具（剪刀工具群組）：拖曳一條手繪線穿過填色形狀，沿線切成數塊（以 Pathfinder 分割的排列計算，形狀原有的曲線保留）；按住 Alt 為直線；有選取時只切選取的封閉路徑，沒有選取時切開線條經過的所有可見、未鎖定的封閉路徑（隔離模式時只限隔離的群組）；每塊保留原物件的填色、筆畫與效果；線條沒有完整穿過時不改變並提示；一次切割一個 Undo 步驟 | AI | core/geometry/knife, app/ops/pathEdit, tools/pathBrushTools | – | – | – | u:knife（直線與折線的塊數與面積、橢圓保留曲線、未穿過／錯過／開放路徑不切、線條簡化）, u:pathEdit（未選取時切所有形狀但不切開放線、樣式、Undo、錯過時無 Undo 步驟、有選取時只切選取）, e2e:pathTools（手繪曲線切成兩塊並保留填色、Alt 直線切成四塊、錯過的提示） | Beta；切開的兩塊之間有 0.01 px 的細縫（以極細的切割帶計算，不是共用同一條邊）；開放路徑不切；手繪線以 0.5 螢幕像素簡化，切口是折線而不是擬合曲線 | VERIFIED |
| VEC-37 | 向量效果（效果 ▸ 向量效果；效果面板的「向量效果」區）：圓角（半徑）、鋸齒化（大小、每段鋸齒數、尖角／平滑；封閉路徑每個錨點後的第一個鋸齒朝外，路徑原有的轉角保持尖角）、粗糙化（大小、細節＝每 100 px 的點數、尖角／平滑、可重新隨機；有種子，同一檔案永遠畫出同樣的外框）、收縮與膨脹（−200～200 %）；非破壞：錨點不變、即時形狀仍可改參數；可開關、排序、刪除，依序套用；繪製、SVG／PDF／點陣匯出與點選都使用效果後的外框；選取框維持在原始錨點（如 Illustrator 預設）；物件 ▸ 擴充外觀把外框轉為錨點；尺寸以父層單位計算（物件縮放 2 倍時圓角半徑不會變 2 倍）；格式 v6 | AI | core/geometry/vectorEffects, core/document/pathEffects, app/ops/pathEffects, components/panels/Panels（VectorEffectsSection） | ✓ | ✓ | SVG／PDF：寫入效果後的路徑 | u:vectorEffects（圓角面積與圓弧半徑、半徑超出時縮小、開放路徑端點、平滑曲線不變；鋸齒點位、朝外方向與反向路徑、平滑模式不越過尖端；粗糙化種子決定結果、範圍、點數上限；收縮與膨脹；順序與停用）, u:pathEffects（Undo 步驟與合併、開關為獨立步驟、父層單位、移動不重算、邊界、點選、SVG 與 PDF 輸出、擴充外觀、v6 封裝往返、schema 拒絕未知類型、v5 遷移）, i:fixtures（vfx-v6：效果後外框的錨點數與起點）, e2e:vectorEffects（選單加入、面板輸入半徑、文件像素、開關、Undo／Redo、刪除、保存後重新開啟、擴充外觀、axe） | Beta；只作用於路徑（不作用於群組、文字、點陣，Illustrator 可以）；沒有「變形」「羽化」「塗寫」「彎曲（Warp）」；粗糙化只有絕對大小（沒有相對 %）；收縮與膨脹固定錨點、只移動控制柄（Illustrator 也移動錨點，形狀相近但不相同）；沒有預覽對話框（直接加入預設值，於面板調整）；Pathfinder、位移路徑、外框筆畫等指令使用原始錨點（先擴充外觀才會用效果後的外框） | VERIFIED |
| VEC-38 | 色票面板與全域色票：點按色票套用到選取路徑的填色（同時成為下方編輯的色票）；編輯名稱、顏色（HEX、RGB／HSL／HSV、色盤）、「全域」；套用到筆畫（沒有筆畫時加上 1 px 筆畫）；全域色票在角落有標記，改顏色時所有用它上色的填色與筆畫（包括符號定義內的）一起改變，連續拖曳色盤為一個 Undo 步驟；顯示使用中的物件數並可選取它們；取消全域或刪除色票時物件保留目前顏色；手動改物件顏色即解除連結；格式 v7 | AI | app/ops/swatches, components/panels/SwatchesPanel | ✓ | ✓ | – | u:swatches（連結的填色與筆畫一起改、合併為一步、未連結的不動、一般色票不連結、取消全域與刪除解除連結、手動顏色解除連結、選取使用者、符號定義、v7 封裝往返與 schema、v6 遷移）, i:fixtures（swatches-v7）, e2e:swatches（新增、命名、設為全域、套用兩個形狀、HEX 改色後畫面像素、Undo／Redo、選取使用者、保存重開、取消全域、刪除、axe） | Beta；只連結路徑的純色填色與筆畫（文字顏色、漸層色標、效果顏色不連結）；沒有色票群組、色調（Tint）、專色、匯入匯出色票庫；色票只能用點按套用（沒有拖放） | VERIFIED |
| VEC-39 | 群組選取工具（直接選取工具群組）：點按群組中的物件只選取它；再點一次選取它所在的群組，每點一次往上一層，到目前範圍（文件或隔離的群組）的最上層為止；在已選取的物件上按住拖曳是移動（不會往上一層）；Shift 加入另一個物件；框選選取群組內的物件；點空白處取消選取 | AI | tools/select（pickForGroupSelect）, tools/common（nodesInRect deep） | – | – | – | u:vectorSelect（三層巢狀群組逐層選取、最上層不再變、Shift 加入、空白處、拖曳只移動選取的物件）, e2e:vectorSelect（真實滑鼠點兩次：物件→群組；工具列顯示在直接選取的位置） | 沒有預設快捷鍵（Illustrator 也沒有；在工具列直接選取的群組中） | VERIFIED |
| VEC-40 | 魔術棒工具（物件，Y）：點按物件選取屬性相近的所有物件；工具選項列勾選要比對的屬性：填色顏色、筆畫顏色（容許度 0–255，逐色版比較）、筆畫寬度（px）、不透明度（%）、混合模式（預設：只比對填色、容許度 32，與 Illustrator 相同）；多個屬性同時勾選時全部都要符合；搜尋群組內、略過隱藏與鎖定的物件、隔離模式中只搜尋隔離的群組；Shift 加入、Alt 減去；點空白處取消選取；方向鍵微調選取的物件 | AI | app/ops/vectorSelect, tools/vectorSelectTools | – | – | – | u:vectorSelect（容許度 0／32／50 的範圍、群組內、隱藏與鎖定、筆畫寬度與不透明度組合、混合模式、Shift／Alt、隔離模式）, e2e:vectorSelect（Illustrator 預設按 Y、點按選到群組內相近的物件、Shift 加入、Alt 減去、選項列把容許度改成 0、選項列 axe）, e2e:shortcuts | 漸層與圖樣只比對是否相同（不套用容許度）；文字以第一段文字的顏色當作填色；影像、像素圖層與符號實例沒有填色與筆畫屬性，勾選這些屬性時不會被選到；沒有 Illustrator 魔術棒面板的「CMYK／灰階容許度」 | VERIFIED |
| VEC-41 | 套索工具（錨點，Q）：拖曳圈住錨點；錨點都在同一條路徑（或路徑文字的基線）時選取這些錨點，可用方向鍵移動、Delete 刪除，切到直接選取工具時保留；圈到多條路徑時改為選取這些路徑（物件）；Shift 加入、Alt 減去（錨點或物件）；點按空白處取消選取；搜尋群組內、略過隱藏與鎖定的物件 | AI | app/ops/vectorSelect, tools/vectorSelectTools | – | – | – | u:vectorSelect（多邊形內外判斷、單一路徑的錨點、Shift 加入與 Alt 減去錨點、多條路徑改選物件、群組內、隱藏與鎖定、工具拖曳與點按、方向鍵只移動選取的錨點、直接選取保留）, e2e:vectorSelect（Illustrator 預設按 Q、真實滑鼠圈住兩個錨點、右方向鍵只移動那兩個、Undo、圈到兩條路徑改選物件、點空白處） | 一次只能在一條路徑上選取錨點（資料模型的錨點選取只屬於一條路徑）：圈到多條路徑時選取的是路徑而不是各自的錨點；不選取線段（Illustrator 的套索也能選取線段） | VERIFIED |
| VEC-42 | 漸層工具的畫布控制（漸層註解者）：選取第一個填色是漸層的路徑時，畫布上顯示從起點（圓形）到終點（方形）的漸層列與色標；拖曳起點移動整個漸層、拖曳終點改變長度與角度（Shift 以 45° 為單位；放射漸層改變半徑並顯示圓），拖曳色標沿漸層列改變位置（越過其他色標時順序跟著改）、拖離漸層列放開即刪除，點按漸層列在該處新增色標（顏色取該位置原本的顏色，外觀不變），點按色標後按 Delete 刪除；兩個色標之間、漸層列上方的菱形是中點，沿漸層列拖曳改變位置（兩色標距離的 13%–87%，拖曳時顯示百分比；兩個色標在畫面上太近時不顯示）；每個動作一個 Undo 步驟；在其他地方拖曳仍是重新設定漸層方向（保留色標） | AI | app/ops/gradientEdit, tools/gradientAnnotator, tools/rasterTools（gradientTool） | – | – | – | u:gradientEdit（中點菱形拖曳、13% 下限、Undo、色標太近時隱藏；位置的顏色、新增色標不改外觀、移動與順序、最少兩個色標、線性與放射的端點、焦點跟隨圓心、工具拖曳終點／Shift／起點與 Undo、點按新增、拖曳色標、拖離刪除、兩個色標時不刪除、Delete、其他地方拖曳）, e2e:gradientAnnotator（拖曳中點菱形並逐像素確認、Undo；真實滑鼠拖曳終點後畫面像素、點按漸層列新增灰色色標、拖曳色標、拖離刪除與 Undo、Delete） | Beta；只編輯第一個填色的漸層（筆畫的漸層不顯示控制）；放射漸層的半徑控制固定在物件的水平方向（資料模型沒有放射漸層的角度與長寬比）；沒有色標之間的中點控制與不透明度色標（色標顏色含 alpha，在外觀面板編輯）；色標顏色在外觀面板的漸層編輯器修改，畫布上沒有色彩快顯視窗 | VERIFIED |
| VEC-43 | 變形效果（效果 ▸ 向量效果 ▸ 變形）：水平／垂直縮放（%）、水平／垂直移動、旋轉、鏡射 X／Y、複本數、參考點（外框的 9 個點，預設中心；格式 v9）；複本為 0 時變形路徑本身，複本 > 0 時保留原物件並加上逐次多變形一次的複本（與原物件同一個外框，鏡射的複本會反轉方向讓重疊處仍是填滿）；可停用、排序、擴充外觀；格式 v8 | AI | core/geometry/vectorEffects, app/ops/pathEffects, components/panels/Panels | ✓ | ✓ | ✓（SVG／PDF 為向量） | u:transformFeather（縮放後移動、複本位置、旋轉累加、鏡射的方向與翻轉、複本上限與點數上限、schema、v7 遷移）, i:fixtures（effects-v8：星形 3 個旋轉縮小的複本、三角形鏡射複本；以 rsvg 轉出圖片檢查）, e2e:transformFeather（效果面板輸入移動與複本數、三個位置的畫面像素、Undo／Redo、保存重開）, u:warp（左上／右下參考點縮放）, e2e:warp（按左上參考點後的畫面像素、Undo／Redo、保存重開） | Beta；沒有「隨機」選項與「變形物件／圖樣」選項；複本與原物件是同一條路徑的子路徑：使用奇偶填色規則時重疊處會變成空洞；最多 500 個複本且總錨點數有上限 | VERIFIED |
| VEC-44 | 彎曲效果（效果 ▸ 向量效果 ▸ 彎曲，即時效果）：15 種樣式（弧形、下弧形、上弧形、拱形、凸形、下凹殼形、上凹殼形、旗形、波形、魚形、上升、魚眼、膨脹、擠壓、扭轉）、水平／垂直方向、彎曲 −100～100%、水平／垂直扭曲 −100～100%；以物件外框為範圍，曲線切成小段後逐段以公式對應（控制把手用局部的導數對應），平滑錨點保持平滑；可停用、排序、擴充外觀；格式 v9 | AI | core/geometry/vectorEffects, app/ops/pathEffects, components/panels/Panels | ✓ | ✓ | ✓（SVG／PDF 為向量） | u:warp（彎曲 0 時不變；15 種樣式 × 水平／垂直沿整個外框與公式相差 < 0.5 px；所有樣式在 1:4～4:1、彎曲 ±100% 時都不會讓形狀翻折；魚眼、弧形、扭曲方向、直線也會彎曲；錨點上限；schema、v8 遷移）, i:fixtures（warp-v9：弧形、旗形、扭轉、垂直凸形、橢圓魚眼加扭曲，以及有參考點的變形效果；30 種組合另以 rsvg 轉成圖片人工檢查，未納入自動測試）, e2e:warp（效果選單加入弧形、面板切換凸形與垂直、輸入彎曲 −50%、5 個位置的畫面像素、一次 Undo 一步、保存重開） | Beta；公式是本產品自行設計的近似，**不是** Illustrator 的演算法：同樣數值下的形狀會與 Illustrator 不同；只對路徑（含形狀）有效，文字物件需先建立外框；筆畫是在彎曲後的路徑上以固定寬度描繪（Illustrator 的彎曲效果連筆畫一起變形）；漸層與圖樣填色不隨形狀彎曲；沒有「物件 ▸ 封套扭曲」；總錨點數有上限（超過時切得較粗） | VERIFIED |
| VEC-45 | 筆畫箭頭（外觀面板 ▸ 筆畫選項）：起點與終點各選一種形狀（三角形、開放箭頭、圓形、方形、菱形、橫條——本產品自行定義的幾何形狀，不是 Illustrator 箭頭庫的複製品）、各自的縮放（10–1000%，以筆畫寬度為單位）、互換起點與終點、尖端位置（延伸超過路徑終點／放在終點；放在終點時線條在箭頭下方縮短，線端與端點形狀被箭頭蓋住）；只畫在開放子路徑的兩端；箭頭以筆畫的顏色（含漸層）與不透明度填滿，虛線不影響箭頭；每次選擇是一個 Undo 步驟 | AI | geometry/arrowheads, renderer, svgExport, pdfExport, ops/vector（外框筆畫）, tools/common（點選） | ✓ | ✓（填滿的形狀） | ✓（外框筆畫） | u:arrowheads（兩種位置的精確尖端與底邊、起點朝外、縮放、每種形狀都蓋住線端、封閉路徑沒有箭頭、太短的路徑只剩箭頭、曲線上沿弦的方向；繪製範圍與點選、外框筆畫合成一個形狀且一個 Undo 步驟、SVG 的實際輸出、schema、v10→v11 遷移）, i:fixtures（arrowheads-v11：每種形狀×兩種位置與一條曲線，箭頭外框記錄在摘要中）, e2e:arrowheads（外觀面板實際操作：三角形延伸與放在終點、起點圓形、互換、200%、Undo，逐像素確認） | 只有 6 種基本形狀，沒有 Illustrator 的箭頭圖庫；沒有「連結起點與終點縮放」；箭頭設定不會套用到之後新畫的路徑（要先選取路徑）；SVG 匯出為填滿的形狀（不是 `<marker>`），PDF 只在純色、置中對齊、沒有寬度描述檔的筆畫上保持向量；SVG 匯入不讀取 `marker` | VERIFIED |
| VEC-46 | 寬度工具（Shift+W，兩種快捷鍵預設都是）：從筆畫往外拖曳加入寬度點，筆畫在那裡的寬度是游標到路徑距離的兩倍（兩側相同）；拖曳寬度點的端點改變寬度，拖曳中心沿路徑移動（不越過相鄰的點；兩端的點不移動）；點選後 Delete 刪除，只剩 100% 時恢復為一般筆畫；不改變選取範圍；每次拖曳是一個 Undo 步驟；外觀面板的寬度描述檔顯示「自訂」；寬度變大的地方也能點選 | AI | tools/widthTool, geometry/widthPoints | ✓ | ✓（外框，同 VEC-13） | ✓ | u:widthTool（內插、新增、限制寬度、移動限制在相鄰點之間、刪除、依長度定位；以指標事件操作工具：拖曳新增且選取不變、按下不拖曳不變更、端點改寬度、中心沿路徑移動、Delete、一個 Undo 步驟、寬處可點選）, u:keymap（Shift+W）, e2e:widthTool（Shift+W、實際拖曳、逐像素確認寬處與兩端、移動、Delete、Undo、外觀面板顯示自訂） | 寬度兩側相同：沒有 Illustrator 的 Alt 拖曳單側寬度；不能一次移動多個寬度點；沒有雙擊開啟的「寬度點編輯」對話框；寬度點以每個子路徑長度的比例記錄，複合路徑的每個子路徑共用同一組寬度點 | VERIFIED |
| VEC-47 | 矩形格線工具與放射網格工具（形狀工具群組的最後兩個，沒有預設快捷鍵，與 Illustrator 相同）：拖曳決定範圍（Shift 正方形／正圓、Alt 從中心）；拖曳中按 ↑／↓ 增減水平（同心圓）分隔線、→／← 增減垂直（放射）分隔線，選項列的數字跟著改變；點按不拖曳畫 100 px 的格線；選項：分隔線數量（0–200）、傾斜（−100～100%）、矩形格線「使用外框矩形」與「填色格線」、放射網格「橢圓建立複合路徑」（奇偶填色，同心環交替）與「填色格線」；結果是一個群組，內含一般路徑（使用目前的筆畫，沒有筆畫顏色時用 1 px 黑色），一個 Undo 步驟，不改變檔案格式 | AI | geometry/grids, tools/gridTools, components/Toolbar | ✓ | ✓ | ✓ | u:grids（傾斜曲線與兩端不動、單調、數量限制；矩形格線的外框、分隔線位置、沒有外框時的四邊、填色的外框或底色；放射網格由外而內的橢圓、從上方順時針的放射線、複合路徑；以指標事件操作工具：一個群組、選取、一個 Undo、方向鍵與選項、Shift＋Alt、點按、沒有筆畫顏色、Esc 不留下東西）, u:registry, e2e:grids（從工具列彈出選單選工具、真實滑鼠拖曳中按方向鍵、選項列數字、逐像素確認格線與空白處、Undo；放射網格 Shift 正圓、逐像素確認）, e2e:coverage（形狀群組彈出選單 10 個工具） | 傾斜曲線是本產品自行定義的（不是 Illustrator 的數值對應）；沒有 Illustrator 拖曳中的 F／V／X／C 傾斜按鍵與 ~ 多重格線；沒有點按開啟的選項對話框（選項在選項列）；格線畫好後不是即時形狀（不能再改分隔線數量，要重畫） | VERIFIED |
| VEC-48 | 任意變形工具（Illustrator 預設 E；FORMATIVE 預設的 E 仍是橡皮擦，Illustrator 預設的橡皮擦為 Shift+E）：選取範圍的外框——拖曳角落縮放（Shift 等比、Alt 從中心）、拖曳邊縮放單一方向（Alt 從中心；拖曳時按 Ctrl／⌘ 改為傾斜，被拖曳的邊沿自身滑動）、框內移動（Shift 45°）、框外繞中心旋轉（Shift 45°）；任意扭曲（選項列的模式，或拖曳角落時按 Ctrl／⌘）只移動一個角，透視扭曲（模式，或 Ctrl／⌘+Alt+Shift）讓同一邊的另一端反向移動；扭曲以投影變換改變路徑本身：直線段精確對應，曲線段對分到誤差小於 ¼ 像素，原本的錨點保留且角點仍是角點；每次拖曳一個 Undo 步驟 | AI | tools/freeTransformTool, geometry/projective | ✓ | ✓ | ✓ | u:freeTransform（直線段精確且不加錨點、圓形對分後在容許誤差內、仿射變換不對分、無限遠失敗；角落縮放／Shift／Alt、邊縮放、傾斜、移動 Shift、旋轉；任意扭曲與透視扭曲的四角；以指標事件操作：縮放一個 Undo、Ctrl 任意扭曲後即時形狀變一般路徑、透視模式、Ctrl 邊傾斜、框外旋轉、文字拒絕扭曲且不留下步驟；兩種預設的 E）, u:keymap, e2e:freeTransform（Illustrator 預設按 E、真實滑鼠縮放、Ctrl／⌘ 任意扭曲、選項列透視扭曲，逐像素確認、Undo） | 扭曲只用於路徑與路徑的群組（文字要先建立外框；圖片、點陣圖層、符號實體不能扭曲——點陣圖層有自己的扭曲工具）；扭曲後即時形狀成為一般路徑；漸層、圖樣填色與筆畫寬度不隨扭曲變形；外框永遠是水平的（Illustrator 旋轉後外框跟著旋轉）；沒有 Illustrator 觸控小工具的「限制」按鈕；沒有操控彎曲 | VERIFIED |
| VEC-49 | 繪圖樣式面板（視窗 ▸ 繪圖樣式；Illustrator 預設 Shift+F5）：「新增繪圖樣式」把選取物件（群組內則是最上層的物件）的外觀——填色、筆畫、向量效果、效果、不透明度、混合模式、填色不透明度——存成樣式，面板以該樣式畫出的圓角方塊作為縮圖；點按樣式套用到選取的物件（群組：套用到群組內每個物件；文字、影像等只取效果、不透明度與混合模式）；「重新定義」以選取物件的外觀取代樣式，仍顯示舊樣式的物件跟著更新，套用後又被改過的物件保持原樣；「中斷連結」、「複製」、改名（連續輸入合併為一個步驟）、刪除（物件保持外觀、失去連結）；每個動作一個 Undo 步驟；樣式與連結存入檔案（格式 v14） | AI | app/ops/graphicStyles, components/panels/GraphicStylesPanel | ✓ | ✓（v14） | –（匯出的是物件的外觀，樣式本身不匯出） | u:graphicStyles（新增時的新 id 與連結、路徑／文字／群組的套用範圍、重新定義只更新仍相符的物件、中斷連結／複製／改名合併／刪除、schema 與 v13 遷移、Shift+F5）, i:fixtures（graphic-styles-v14：兩個樣式、相符與被改過的物件）, u:keymap（Shift+F5 標示為瀏覽器保留鍵）, e2e:graphicStyles（視窗選單開啟、新增、點按套用後逐像素確認填色與筆畫、Undo／Redo、重新定義後另一個物件的像素跟著變、改名、保存並重新整理後樣式與連結仍在、刪除後外觀不變；Illustrator 預設按 Shift+F5 開啟面板） | 群組沒有自己的填色與筆畫，套用到群組等於套用到其中每個物件（Illustrator 可以把樣式放在群組本身）；文字不能取得填色與筆畫（文字顏色在文字樣式中）；沒有「合併樣式」、樣式庫、只覆蓋文字的樣式；連結以外觀比對判斷，物件改過外觀後重新定義不會更新它；Shift+F5 在 Chromium 是強制重新載入，按鍵設定會警示，視窗選單永遠可用 | VERIFIED |
| VEC-50 | 即時轉角（矩形）：每個角各自的半徑與類型——圓角、反轉圓角（以角點為圓心的四分之一圓）、斜切；內容面板以四角排列的欄位設定（連結時一起變更，預設在四角相同時連結）；選取工具選取單一即時矩形時，在每個角內側（圓角的圓心，至少離角落數個像素）顯示圓點：拖曳圓點改變四個角的半徑（最大為短邊的一半，以 0.01 取整），Alt+點按換成下一種類型（圓角→反轉圓角→斜切）；兩個相鄰角的半徑和超過邊長時四個半徑以同一比例縮小（與 CSS 相同）；矩形在畫面上太小時不顯示圓點；每個動作一個 Undo 步驟（欄位連續輸入合併）；四角相同的圓角矩形保存的點與以前完全相同 | AI | geometry/shapes, app/ops/corners, tools/liveCorners, tools/select, components/panels/Panels | ✓ | ✓（v15） | ✓（匯出的是路徑，SVG／PDF／PNG 都相同） | u:liveCorners（四角相同時與舊版逐點相同、CSS 式縮小、只有圓角的角增加錨點、三種類型的中點位置與斜切沒有控制柄、即時形狀產生路徑、精簡保存、單角與四角變更與合併、schema 與 v14 遷移、以指標事件拖曳圓點一個 Undo、超過中點取短邊一半、Alt+點按循環三種類型、一般點按不變、群組選取工具沒有圓點、太小時不顯示）, i:fixtures（live-corners-v15：不同半徑、三種類型、過大半徑、旋轉的斜切矩形；保存的路徑與重新產生的相同）, e2e:liveCorners（真實滑鼠拖曳圓點、Alt+點按兩次、內容面板取消連結後單一角設 0 與反轉圓角，逐像素確認、Undo、保存並重新整理） | 只用於即時矩形（Illustrator 的即時轉角可用於任何路徑的角點，也可用於多邊形與星形）；畫布上的圓點永遠一起改四個角（Illustrator 可用直接選取工具只選一個角；本產品在內容面板個別設定）；沒有「轉角」對話框與「縮放轉角」選項；非等比例縮放矩形時圓角跟著變形（變形矩陣作用於整個形狀） | VERIFIED |
| VEC-51 | 漸層中點：外觀面板的漸層編輯器在每兩個色標之間顯示菱形中點，拖曳它或在「位置」輸入 13%–87%（與 Illustrator 相同的範圍）決定兩色各半的地方；在漸層列上點按加入的色標取該處的顏色並調整兩側中點，外觀不變；刪除色標時合併的一段改為直線混合；反轉漸層時中點跟著鏡射；拖曳一次為一個 Undo 步驟；選取 ▸ 相同 ▸ 填色把中點也列入比較；格式 v16 | AI | core/document/gradients, components/panels/PaintEditor, engine/render/renderer, engine/render/svgExport, app/ops/gradientEdit | ✓ | ✓（v16） | ✓（畫面、PNG、PDF 以畫布點陣化；SVG 寫成中間色標，與畫面在 2% 內） | u:gradientMidpoints（中點處 50%、直線、0 與 1；渲染色標與曲線誤差小於 2%；加入色標外觀不變；刪除與反轉；面板範圍）, i:fixtures（gradient-midpoints-v16：線性兩個中點、放射、筆畫）, e2e:gradientMidpoints（拖曳菱形、輸入位置、反轉，逐像素確認；SVG 匯出的中間色標；Undo；保存並重新整理） | 混合曲線是本產品自訂的（Illustrator 未公開）；SVG 匯出沒有中點，以中間色標近似，再匯入時成為多個色標；圖層樣式的漸層覆蓋沒有中點 | VERIFIED |
| VEC-52 | 物件 ▸ 建立剪裁標記：在選取物件的幾何外框（不含筆畫寬度）四個角外側畫出 8 條剪裁線，沒有選取時改用目前的工作區域；線長 18 pt、離角 9 pt、黑色 0.3 pt，依文件解析度換算成像素；放在名為「Trim Marks」的群組裡，與一般路徑一樣可移動、匯出與列印；在變形過的群組內建立時仍對齊頁面上的物件；一次為一個 Undo 步驟；沒有預設快捷鍵（Illustrator 也沒有） | AI | app/ops/trimMarks, app/commands | ✓ | ✓（一般路徑，無格式變更） | ✓（一般路徑） | u:trimMarks（線段幾何、選取外框不含筆畫、多個物件的聯集、沒有選取時用工作區域、300 ppi 的點換算、變形群組內的位置、沒有工作區域也沒有選取時報錯、選單指令沒有快捷鍵）, e2e:trimMarks（從物件選單建立、端點位置、筆畫與填色、Undo 各一步） | 尺寸是本產品自訂的（Illustrator 未公開其數值），沒有對話框可改；只有一種樣式（Illustrator 的偏好設定另可選日式剪裁標記）；PDF 匯出不會自動加上印表機標記，工作區域周圍的剪裁標記要設定足夠的出血（至少 27 pt）才會出現在 PDF 頁面中 | VERIFIED |
| VEC-53 | 連接工具（鉛筆工具組，Beta）：在交叉的開放路徑多出來的端點上拖過，裁掉多餘部分並在交叉處以尖角連成一條路徑（保留的部分是原曲線的精確片段）；路徑自身交叉時兩端都拖過，剩下封閉的環；拖過兩個開放端點之間的空隙（筆劃穿過空隙、空隙不超過 48 螢幕像素，或筆劃離兩端都在 8 螢幕像素內）把它們連起來：兩端的延長線在前方相交且不超過空隙的三倍遠時延伸到交點（補齊畫短的轉角），否則以直線連接；同一條路徑的兩端則封閉；兩個物件連接後保留上層物件（其填色、筆畫與效果），另一個刪除（複合路徑保留其他子路徑）；有選取時只處理選取的路徑，沒有選取時處理筆劃附近的所有路徑；一個 Undo 步驟；沒有可連接時顯示訊息；沒有預設快捷鍵（Illustrator 也沒有） | AI | core/geometry/join, app/ops/pathEdit, tools/pathBrushTools | ✓ | ✓（一般路徑，無格式變更） | ✓（一般路徑） | u:joinTool（裁掉多餘部分並連接、另一組端點、曲線上保留的部分在原曲線上 1e-6 內、轉角空隙延伸到交點、筆劃穿過空隙但端點不在範圍內、空隙太長不連、平行或太遠時直線連接、曲線端點以新直線段延伸且曲線不變、封閉同一路徑、畫短的轉角封閉、自身交叉留下封閉環、封閉路徑不處理、片段保留錨點類型；文件中上層物件保留、Undo、選取時只處理選取的路徑、複合路徑保留其他子路徑、在鉛筆工具組且兩個預設都沒有快捷鍵）, e2e:pathTools（從工具列展開選單選擇、真實滑鼠拖過十字的兩個端點後成為一條有尖角的路徑並逐像素確認、Undo、拖過轉角空隙後在轉角連接、拖過空白處顯示訊息） | 空隙與裁切的判斷規則（延伸的三倍限制、48／8 像素的範圍）是本產品自訂的（Illustrator 未公開）；只處理開放路徑；連接點一律為尖角；兩條路徑交叉多次時取最靠近筆劃的交點；寬度描述檔依新的長度重新分布 | VERIFIED |
| VEC-54 | 書法筆刷（外觀面板 ▸ 筆畫選項 ▸ 筆刷，Beta）：筆畫可選「基本」或「書法筆刷」；書法筆刷是一個長度等於筆畫寬度的橢圓筆尖，有角度（−180°～180°，逆時針）與圓度（1%～100%），沿路徑不轉動地拖過，畫出的範圍以填色畫出——筆尖橫越路徑處粗、順著路徑處細，兩端與轉角是筆尖的形狀；畫布、點選（以畫出的範圍判斷）、範圍、使用預視範圍、外框筆畫（得到同一範圍的填色路徑）、箭頭都依此處理；選擇筆刷是一個 Undo 步驟，連續調整角度或圓度合併為一步；存入檔案（格式 v17）；沒有預設快捷鍵 | AI | core/geometry/calligraphic, core/geometry/offset（robustUnion）, engine/render, features/pdfExport, components/panels | ✓ | ✓（v17） | ✓（SVG、PDF：填色外框） | u:calligraphic（筆尖矩陣方向與最小圓度、水平筆尖畫水平線細而垂直線寬且兩端各多半個筆尖、45° 時的粗細與面積符合橢圓公式、圓度 100% 等於圓端筆畫、寬度 0 不畫、封閉路徑成為內側中空的環；點選只在畫出的範圍內、預視範圍與繪製範圍、筆刷欄位的 Undo 步驟與合併、外框筆畫與繪製範圍一致；SVG 為填色外框並寫入報告、PDF 為向量填色且保留不透明度；schema 與 v16 遷移）, i:fixtures（calligraphic-v17：波浪、橢圓、帶箭頭的直線，摘要含每條筆畫外框的範圍）, e2e:calligraphic（外觀面板選擇書法筆刷為一步、輸入角度與圓度後逐像素確認粗細與兩端、以真實滑鼠點選畫出的範圍、SVG 下載內容、Undo／Redo、保存後重新開啟仍相同） | 只有書法筆刷（沒有散落、線條圖、圖樣、毛刷筆刷，也沒有筆刷資料庫或筆刷面板）；角度、圓度、大小都是固定值（沒有依壓力、隨機或光筆傾斜變化）；使用筆刷時虛線、對齊筆畫、寬度描述檔不適用；筆尖的大小就是筆畫寬度；外框以折線近似後再擬合曲線（誤差約 0.05 像素）；筆刷沒有對應的繪圖工具（Illustrator 的繪圖筆刷工具 B 未實作，B 在本產品仍是點陣筆刷） | VERIFIED |

## 3. 點陣引擎

| ID | 功能 | 參考 | 引擎 | U | S | E | 測試 | 限制 | 狀態 |
|---|---|---|---|---|---|---|---|---|---|
| RAS-01 | 分塊像素圖層（256² 稀疏分塊、髒區追蹤、只上傳變更分塊） | PS | engine/raster/surface | ✓ | ✓ | ✓ | u:surface, e2e:D, 70.3 | 單層上限 16384² | VERIFIED |
| RAS-02 | 筆刷：尺寸、硬度、不透明度上限、流量、間距、平滑、壓力→尺寸／不透明度 | PS | engine/raster/brush | ✓ | ✓ | ✓ | u:raster.brush, e2e:B, D, 70.3 | 無傾斜角控制、無筆尖材質 | VERIFIED |
| RAS-03 | 橡皮擦（圖層變透明；遮色片上恢復顯示） | PS | brush | ✓ | ✓ | ✓ | u:raster.brush, e2e:70.3 | – | VERIFIED |
| RAS-04 | 仿製印章（對齊取樣、取樣前狀態） | PS | brush | ✓ | ✓ | ✓ | u:raster.brush, e2e:verification（Alt 點按取樣後塗抹） | 無 E2E | VERIFIED |
| RAS-05 | 基本修復筆刷（仿製 + 周邊色調匹配） | PS | brush | ✓ | ✓ | ✓ | u:raster.brush, e2e:verification（Alt 取樣後塗抹，瑕疵變成周圍色調） | 非 Poisson 修復 | VERIFIED (Beta) |
| RAS-06 | 加亮／加深（範圍＋曝光）、海綿（增減飽和） | PS | brush | ✓ | ✓ | ✓ | u:raster.brush, e2e:verification（加亮、加深、海綿的像素變化） | – | VERIFIED |
| RAS-07 | 液化（推移／重建） | PS | engine/raster/warp | ✓ | ✓ | ✓ | u:raster.filters（逐區更新與整張重算逐像素相同）, e2e:coverage（推移、遠處不變、一步 Undo） | 每次筆觸只重算筆刷範圍（4096² 每點約 6 ms） | VERIFIED (Beta) |
| RAS-08 | 矩形／橢圓選取畫面 | PS | core/selections | ✓* | – | – | u:selection, e2e:70.2, filter | *選取變更可 Undo 但不弄髒文件 | VERIFIED |
| RAS-09 | 套索、多邊形套索 | PS | core/selections | ✓ | – | – | u:selection（polygon）, e2e:verification（套索拖曳、多邊形套索點按＋Enter） | 工具無 E2E | VERIFIED |
| RAS-10 | 魔術棒（容許度、連續、取樣所有圖層） | PS | engine/raster/select | ✓ | – | – | u:selection, e2e:verification（點按色帶，只選到相連的同色區域） | – | VERIFIED |
| RAS-11 | 顏色範圍 | PS | select | ✓ | – | – | u:selection, e2e:verification（以目前填色選取兩個不相連的色塊，背景不被選取） | 以填色為目標色 | VERIFIED |
| RAS-12 | 選取運算：增加／減去／交集／反轉／羽化／擴張／縮減（精確 EDT）／變形／取消 | PS | selectionMask | ✓ | – | – | u:selection, e2e:verification（反轉、擴張 10 px、羽化 8 px 的遮罩值） | – | VERIFIED |
| RAS-13 | 選取範圍以 marching ants 顯示 | PS | selectionMask.contours | – | – | – | u:selection, e2e:verification（螢幕截圖：選取邊緣有黑白虛線且會移動；文件本身不含虛線。Chromium、Firefox、WebKit 皆通過（CI #40）） | – | VERIFIED |
| RAS-14 | 快速選取（筆刷依顏色延伸選取） | PS | engine/raster/select, tools/quickSelectTool | ✓ | – | – | u:selection, e2e:coverage | **依顏色判斷，非 AI** | VERIFIED (Beta) |
| RAS-20 | 物件選取（機器學習）：點按物件，由 MediaPipe MagicTouch 模型（Google，Apache-2.0）在瀏覽器中以 WebAssembly／CPU 執行並選取；Shift 加入、Alt 減去；可取樣所有圖層 | PS | features/mlSelect, tools/objectSelectTool | ✓ | ✓ | ✓ | u:mlSelect（模型 SHA-256 檢查、遮罩重取樣）, e2e:ml（正式建置＋CSP：合成照片 IoU 0.99、Alt 減去、Undo、所有請求都在本網站、首次使用後已快取可離線） | 第一次使用需下載約 21 MB（只來自本網站）；模型輸入 512×512，大圖先縮小（長邊 1024）再放大遮罩，邊緣不是像素精確；可能把相鄰物件合併、漏掉細部（模型卡所列）；需要 WebGL（MediaPipe 以 WebGL 上傳影像，即使以 CPU 推論）；沒有 WebGL 時工具明確告知。CI：Chromium、WebKit 實際選取通過；**Firefox：CI 的 headless Firefox 沒有 WebGL，只驗證了明確的錯誤訊息，選取結果未在 Firefox 驗證** | VERIFIED (Beta) |
| RAS-21 | 選取主體（不需點按，自動找出主體） | PS | – | – | – | – | – | 未整合：找不到授權已確認的主體分割模型（DeepLab-v3 模型卡無法取得），不以啟發式方法假裝 | SPECIFIED |
| RAS-15 | 裁切（比例、非破壞／刪除像素） | PS | ops/document, tools/crop | ✓ | ✓ | ✓ | e2e:70.2 | 不支援旋轉裁切 | VERIFIED |
| RAS-16 | 影像尺寸（最接近、雙線性、Bicubic、Lanczos-3）、版面尺寸（9 錨點） | PS | engine/raster/resample | ✓ | ✓ | ✓ | u:raster.filters, e2e:features | – | VERIFIED |
| RAS-17 | 填滿／清除選取像素、拷貝的圖層 | PS | brush, ops/layers | ✓ | ✓ | ✓ | e2e:filter | – | VERIFIED |
| RAS-18 | 扭曲／透視變形（四角 Homography，遮色片同步變形） | PS | ops/distort, tools/distortTool | ✓ | ✓ | ✓ | u:distort, e2e:coverage | 只作用於像素圖層（其他物件需先點陣化） | VERIFIED (Beta) |
| RAS-19 | 點陣化（影像／文字／向量／群組 → 像素圖層） | PS | ops/raster | ✓ | ✓ | ✓ | e2e:coverage（點陣化後外觀不變） | – | VERIFIED |

## 4. 遮色片與非破壞性編輯

| ID | 功能 | 參考 | 引擎 | U | S | E | 測試 | 限制 | 狀態 |
|---|---|---|---|---|---|---|---|---|---|
| MSK-01 | 圖層遮色片：建立（全顯示／全隱藏／依選取）、啟停、反轉、筆刷編輯、刪除、套用 | PS | ops/layers, renderer | ✓ | ✓ | ✓ | e2e:B, 70.2, u:svg | 「套用」僅限像素圖層 | VERIFIED |
| MSK-02 | 遮色片保留原始內容（停用即恢復） | PS | renderer | ✓ | ✓ | – | e2e:B | – | VERIFIED |
| MSK-03 | 向量遮色片 | PS/AI | renderer | ✓ | ✓ | ✓ | u:svg, i:fixtures, e2e:verification（Ctrl+7 產生的向量遮色片可在屬性面板停用／啟用，被遮住的部分完整保留） | 遮色片路徑不能直接以工具編輯：需釋放（Ctrl+Alt+7）、修改後重新剪裁 | VERIFIED |
| MSK-04 | 剪裁遮色片（上層依下層 Alpha 顯示，含混合模式） | PS | renderer.renderClipGroup | ✓ | ✓ | ✓（SVG alpha mask） | e2e:F, u:svg | – | VERIFIED |
| MSK-05 | 調整圖層：亮度/對比、曝光度、色階、曲線、色相/飽和度、自然飽和度、色彩平衡、黑白、負片、臨界值、色調分離 | PS | filters/adjustments | ✓ | ✓ | PNG ✓／SVG 省略並報告 | u:raster.filters, i:fixtures, e2e:verification（11 種調整圖層經屬性面板／曲線編輯器設定後改變下方像素，刪除後還原） | 影響同群組內下方內容；不支援混合模式下的 pass-through 群組 | VERIFIED |
| MSK-06 | 非破壞性效果鏈（投影、外光暈、高斯／動態模糊、雜訊、銳利化、色彩調整）＋快取失效 | PS/AI | render/effects | ✓ | ✓ | PNG ✓／SVG 部分 | e2e:70.2, i:fixtures | 效果在主執行緒計算（有快取） | VERIFIED |
| MSK-07 | 嵌入影像（類 Smart Object：原始位元組保留、可再點陣化） | PS | ImageNode | ✓ | ✓ | ✓ | e2e:B, 70.2, i:fixtures | 不提供內容替換／Smart Filter 堆疊 | VERIFIED |
| MSK-08 | 混合模式 27 種：W3C 16 種（Canvas 原生）＋ Photoshop 的溶解、線性加深、線性加亮、顏色變暗、顏色變亮、強烈光源、線性光源、小光源、實色疊印混合、差集（減去）、分割（軟體合成，同一公式） | PS | Canvas + compositing/blend | ✓ | ✓ | ✓ | u:raster.blend, r:16 模式對照 W3C 公式, u:blendModes（獨立參考定義對照、軟體合成＝參考公式、溶解比例與可重現）, e2e:rendering（27 種在瀏覽器中逐一對照公式）, e2e:verification（圖層面板選擇線性加深，像素符合公式；PDF／SVG 匯出明確回報無法表達） | 新增的 11 種在 SVG（CSS）與 PDF 中沒有對應，匯出時以「正常」輸出並在匯出報告中明確列出；溶解的顆粒圖樣隨縮放倍率改變；軟體合成較 Canvas 原生慢 | VERIFIED |
| MSK-09 | 圖層樣式：內陰影、內光暈（邊緣／中央）、斜角和浮雕（內斜角、外斜角、浮雕、枕狀；方向、深度、尺寸、柔化、光源角度與高度、亮部與陰影色）、筆畫（外側／內側／居中，精確距離場）、顏色覆蓋、漸層覆蓋（線性／放射、角度、反轉）、緞面；與既有投影、外光暈同一條非破壞效果鏈 | PS | engine/render/layerStyles | ✓ | ✓ | PNG／JPEG／WebP／PDF：像素；SVG：該物件以影像嵌入並回報 | u:layerStyles（距離場、筆畫位置精確到像素、光源方向、裁切到形狀、堆疊順序、schema、v3→v4 遷移）, i:fixtures（styles-v4）, e2e:verification（效果面板加入筆畫／顏色覆蓋／斜角，像素、Undo、保存→重開、SVG 匯出） | 樣式本身只有一般混合模式；無圖樣覆蓋（需要圖樣資源面板）；斜角無光澤輪廓與紋理；無「全域光源」；筆畫無漸層填色 | VERIFIED (Beta) |
| MSK-10 | 填滿不透明度（只淡化物件本身，圖層樣式與投影保持強度）與群組「穿透」（群組不單獨合成，群組內的調整圖層與混合模式作用到群組下方） | PS | renderer, layerStyles | ✓ | ✓ | 無效果時匯出併入不透明度（結果相同）；有效果時 SVG 以影像嵌入、PDF／PNG 為像素 | u:layerStyles（填滿 0 時筆畫／覆蓋／投影不變、匯出併入規則、schema）, e2e:verification（填滿 0% ＋筆畫＝外框效果、不透明度 0 全隱藏、保存→重開；穿透讓群組內的負片調整作用到背景、Undo） | 穿透只在群組不透明度 100%、正常模式、無遮色片與效果時生效（否則照常隔離）；無「內部效果混合為群組」等進階選項 | VERIFIED (Beta) |
| MSK-11 | 羽化（效果 ▸ 羽化，非破壞）：邊緣從外框處的透明漸變到半徑內的不透明，顏色不變、不向外擴散；可用於路徑、文字、影像、像素圖層與群組；格式 v8 | AI | engine/render/effects（feather） | ✓ | ✓ | PNG 等點陣格式；SVG 依現有規則把不支援的效果點陣化 | u:transformFeather（外框處 alpha、半徑內全不透明、外側不擴散、顏色不變、半徑 0、schema）, i:fixtures（effects-v8）, e2e:transformFeather（指令加入、邊緣變淡而中心與外側不變、保存重開） | 實作方式：覆蓋率以高斯模糊（σ = 半徑 / 2.5）後把 0.5–1 對應到 0–1，與 Illustrator 的演算法不同，邊緣的漸變曲線可能略有差異；很窄的形狀（寬度小於兩倍半徑）整體會變淡 | VERIFIED |
| MSK-12 | 不透明度遮色片（Illustrator 透明度面板）：物件 ▸ 不透明度遮色片 ▸ 製作——選取的物件中最上層的成為下方物件的遮色片（下方有多個時先群組），白色顯示、黑色隱藏、灰色半透明（依明度）；遮色片作品存在被遮的物件裡（物件本地座標），跟著物件移動、縮放、旋轉；屬性面板：啟用、剪裁（預設開：遮色片作品以外隱藏；關：顯示）、反轉遮色片；釋放：遮色片作品回到物件上方原位（新的 id）；每個動作一個 Undo 步驟；格式 v13 | AI | app/ops/opacityMask, engine/render/opacityMask, renderer, svgExport | ✓ | ✓ | SVG：亮度遮罩（mask），反轉以色彩反轉濾鏡；PDF：被遮的物件以影像放入（與其他遮色片相同）；PNG 等點陣格式 | u:opacityMask（製作的位置與本地座標、多個物件先群組、釋放回原位與新 id、選項各一步、需要的選取、只接受向量、亮度運算與反轉、SVG 結構、schema 不可巢狀、v12 遷移）, i:fixtures（opacity-mask-v13：放射漸層淡出的群組；旋轉物件以文字與形狀遮罩、反轉、不剪裁）, i:external-readers（匯出的 SVG 以 librsvg 繪製：漸層淡出三點、剪裁、反轉的顏色與手算值相符 ±4）, e2e:opacityMask（物件選單製作、一步 Undo、白／灰／黑與剪裁外的像素、關閉剪裁、Undo、反轉、停用、屬性面板釋放後位置與上下順序） | 遮色片作品只能是路徑、文字與群組（不能是影像、像素圖層、符號或即時群組）；不能直接編輯遮色片（要先釋放、修改、再製作）；沒有「連結」選項（遮色片永遠跟著物件）；PDF 以影像輸出；物件的點選範圍不受遮色片影響 | VERIFIED |

## 5. 濾鏡

| ID | 功能 | 測試 | 限制 | 狀態 |
|---|---|---|---|---|
| FLT-01 | 高斯模糊（σ≤8 直接卷積；更大用 Young–van Vliet 遞迴近似）、預覽／取消／套用 | u:raster.filters, e2e:filter | 2048² 約 1 秒（在 Worker 中執行） | VERIFIED |
| FLT-02 | 方框、動態、放射狀（旋轉／縮放）模糊 | u:raster.filters, e2e:verification（方框、動態、放射狀、高斯模糊改變邊緣，Undo 完全還原） | – | VERIFIED |
| FLT-03 | 銳利化、遮色片銳利化、顏色快調（High Pass） | u:raster.filters, e2e:verification（銳利化、遮色片銳利化改變邊緣；顏色快調使平坦區變中灰） | – | VERIFIED |
| FLT-04 | 增加雜訊（可重現種子）、中間值、基本降噪（雙邊濾波） | u:raster.filters, e2e:verification（雜訊使平坦區不再平坦、中間值去除大部分雜訊、降噪保持平坦） | – | VERIFIED |
| FLT-05 | Alpha 預乘卷積（無黑邊） | u:raster.filters, r:edges | – | VERIFIED |
| FLT-06 | Warp 網格變形 | u:distort（網格不動＝像素不變、分段仿射對應、遮色片）, e2e:coverage | 分段線性（三角形）而非 Bézier 曲面；只作用於像素圖層 | VERIFIED (Beta) |

## 6. 文字

| ID | 功能 | 測試 | 限制 | 狀態 |
|---|---|---|---|---|
| TXT-01 | 點文字、區域文字（溢位偵測） | u:text, e2e:C, D, 70.2 | – | VERIFIED |
| TXT-02 | 就地編輯：游標、選取、方向鍵（上下鍵依實際排版）、Home/End、刪除、複製貼上、Undo | e2e:C, IME | – | VERIFIED |
| TXT-03 | 中文輸入法（compositionstart/update/end；組字時快捷鍵不觸發） | e2e:IME | 以合成事件模擬；未在真實 IME 硬體驗證 | VERIFIED |
| TXT-04 | 字元樣式（字型、字重、字級、顏色、字元間距、字距微調、基線位移、水平／垂直縮放、斜體、底線、刪除線）、混合樣式 runs | u:text, e2e:verification（字體排版面板：字級、字元間距、字重改變實際渲染） | – | VERIFIED |
| TXT-05 | 段落（對齊含左右對齊、縮排、段前後、行距） | u:text, e2e:verification（區域文字：靠右／置中／靠左、左側縮排、段前間距、行距的實際位置） | 段落樣式以物件為單位 | VERIFIED |
| TXT-06 | 繁中排版：Grapheme Cluster、中英混排、禁則（行首／行尾）、全半形轉換 | u:text, e2e:verification（禁則開啟時「。」不在行首、關閉後會；全形／半形轉換指令；Grapheme Cluster 編輯只有單元測試） | 未做標點擠壓 | VERIFIED |
| TXT-07 | 直排文字 | u:text, e2e:verification（文字›直排後墨跡由橫向變縱向） | CJK 直立、拉丁旋轉；無標點直排字形替換 | VERIFIED (Beta) |
| TXT-08 | 路徑文字（路徑修改後重排） | u:text, u:geometry.path（直線段上依長度找點的位置；修正前字在直線段兩端擠、中段鬆，debug-log #100）, e2e:verification（路徑文字工具建立、以直接選取修改路徑後重新排列） | – | VERIFIED (Beta) |
| TXT-09 | 文字轉外框（確認對話框） | e2e:features | 僅限內建 Inter 與使用者匯入字型；系統字型無法讀取外框 | VERIFIED (Beta) |
| TXT-10 | 字型管理：內建 Inter（OFL）、匯入 TTF/OTF/WOFF 並嵌入文件、缺字型提示並保留原參照 | e2e:coverage（以 opentype.js 產生的字型匯入、嵌入、保存後重開仍使用） | – | VERIFIED |
| TXT-11 | 字元選項：全部大寫、小型大寫字母（小寫以 70% 大寫字母顯示）、上標、下標（58.3% 字級，升高／降低字級的 33.3%，Illustrator 的預設值）；字體排版面板的切換按鈕與 文字 選單（勾選狀態）；只改變顯示，文字本身的大小寫不變（編輯、搜尋、圖層名稱不受影響）；畫面、SVG、PDF、轉外框都依排版結果；格式 v8。鍵盤字體調整（規格表 §7）：Ctrl／⌘+Shift+> / < 字級 ±2、Alt+← / → 字距（有選取範圍調整字元間距，游標未選取時調整游標處的字距微調）、Ctrl／⌘+Alt+← / → ×5、Alt+↑ / ↓ 行距 ±2（自動行距從 1.2 × 字級開始）、Alt+Shift+↑ / ↓ 基線位移 ±2；編輯文字時與選取文字物件時都有效；按住按鍵連續調整算一個 Undo 步驟；兩組預設都綁定、可在鍵盤快速鍵設定中修改 | u:typeOptions（上下標的大小與位置、行高包含上下標、基線位移的方向、全部大寫與小型大寫的顯示與原文位置、ß 的大寫、runs 合併與 schema、切換與互斥、混合字級 ±2 與 Undo 合併、字距與游標處字距微調、自動行距起點、基線位移、文字框按鍵對應與輸入法保護）, i:fixtures（effects-v8 含上下標與大寫文字）, e2e:typeOptions（在文字框中按 Ctrl／⌘+Shift+>、面板下標按鈕使 2 下移的畫面像素、Alt+→ 字距微調、文字選單全部大寫使小寫變高、Undo、保存重開） | 小型大寫字母是以縮小的大寫字母合成，不使用字型的 OpenType smcp 字形（筆畫會變細）；上下標的大小與位置固定為 Illustrator 預設值，沒有文件設定；OpenType 連字、替代字、分數與字符面板見 TXT-12；Illustrator 的上下標與大寫切換快捷鍵未綁定（未能逐項查證，可自行在設定中指定） | VERIFIED |
| TXT-12 | OpenType 功能與字符面板（格式 v10）。視窗 ▸ OpenType（Ctrl／⌘+Alt+Shift+T，Illustrator 的快捷鍵）：數字（表格齊線、比例舊式、比例齊線、表格舊式）、位置（上位、下位、分子、分母）、標準連字（含 clig）、內容替代字、任意連字、花飾字、替代字、標題替代字、序數字、分數，以及字型有的風格組合 ss01–ss20；字型沒有的功能顯示但不能開啟，面板說明讀取的是哪個字型檔或為何不能讀取；每次切換一個 Undo 步驟。視窗 ▸ 字符：「整個字型」列出有字元的字符（可依字元、U+XXXX 或字符名稱搜尋，按一下在插入點插入，沿用前一字元的樣式），「目前選取範圍的替代字」列出選取的單一字元在字型中的替代字（按一下套用該功能，「預設」移除）。GSUB 由本專案自行套用（替換類型 1–8、內容格式 1–3、擴充、反向鏈結、GDEF 查詢旗標；塑形時 ccmp／locl／rlig 一律套用），以 opentype.js 讀取表格；匯入的字型檔視為不可信資料（查詢步數、巢狀深度與字符數有上限）。有功能的文字以字型外框繪製（游標可停在連字中間）；SVG 匯出為外框路徑；轉外框使用替換後的字符；字距跟隨段落的自動字距（字型的 GPOS 字偶距或 kern 表）；字型檔載入完成後文字自動重新排版 | u:opentype（Inter 的分數、表格數字與內容替代；缺字時不塑形；測試字型的連字、任意連字、替代字、風格組合、序數字；以偽造的 GSUB 檢查工作上限；連字內的游標位置；字元間距；SVG 匯出；字型檔來源、載入與損壞檔案；schema 與 v9→v10 遷移）, i:fixtures（opentype-v10：嵌入的字型檔保存後不變，保存的功能從中選出相同字符）, e2e:opentype（Inter 分數使「1/2」變窄的畫面像素與一個 Undo 步驟；匯入字型：標準連字與風格組合的畫面像素、字符面板套用替代字、插入字元、保存重開後仍以嵌入字型繪製） | 只對能讀取字型檔的字型有效（內建 Inter 與匯入的字型）——瀏覽器不提供系統字型檔，系統字型保存功能設定但不改變字形；預設不開任何功能（Illustrator 預設開啟標準連字）；內建 Inter 子集只有分數、分子／分母、表格／比例數字與內容替代，沒有連字與替代字；只處理 GSUB 與字偶距，沒有 GPOS 標記定位與需要重排的文字系統（阿拉伯文、印度系文字等）；替代字只用第一個替代字形（不能挑選 aalt 清單中的其他字形）；直排的直立 CJK 字不套用功能；SVG 匯出的有功能文字不能再以文字編輯；PDF 中的文字本來就轉為影像（沿用畫面繪製，OpenType 文字在 PDF 中的結果沒有另外測試）；字符面板最多顯示 240 格（以搜尋縮小範圍） | VERIFIED |

## 7. 檔案、儲存、匯入匯出

| ID | 功能 | 測試 | 限制 | 狀態 |
|---|---|---|---|---|
| IO-01 | `.formative` 原生格式（ZIP、manifest、SHA-256、內容定址資源、稀疏分塊、版本） | u:serialization, i:fixtures, i:fuzz（1000 個損毀容器） | – | VERIFIED |
| IO-02 | 格式遷移框架、拒絕較新版本、損毀偵測與部分修復 | u:serialization, i:fixtures, i:fuzz（1500 個結構突變）, e2e:corrupted, e2e:verification（以檔案›開啟 v1、v2 fixture：升級提示、內容完整） | 遷移鏈 v1→v2→v3（Symbols、即時群組）；完整型別檢查（schema.ts）由模糊測試驅動加入 | VERIFIED |
| IO-03 | IndexedDB 專案庫（原子保存＋保留上一版本）、重新整理後恢復 | e2e:A, D, G | – | VERIFIED |
| IO-04 | 自動保存與當機復原 | e2e:recovery | – | VERIFIED |
| IO-05 | 多分頁保護（Web Locks → 第二個分頁唯讀） | e2e:two tabs | 不支援 Web Locks 的瀏覽器僅盡力而為 | VERIFIED |
| IO-06 | 儲存空間不足處理（不覆蓋、提供下載備份） | e2e:coverage（模擬 QuotaExceededError） | – | VERIFIED |
| IO-07 | 專案管理（最近專案、重新命名、複製、刪除、下載、儲存用量、持久化請求） | e2e:coverage（重新命名、複製、下載、刪除） | – | VERIFIED |
| IO-08 | 匯入 PNG／JPEG／WebP／GIF（依檔頭判斷） | e2e:B, 70.2 | 尺寸上限 16384² | VERIFIED |
| IO-09 | 匯入 SVG（清除 script／事件／外部連結／foreignObject；相容性報告） | u:svg, i:fuzz（1500 個突變 SVG）, e2e:malicious SVG | 不套用 `<style>`、SVG mask/filter/pattern | VERIFIED |
| IO-10 | 剪貼簿：內部複製貼上（新 ID）、貼至原處、外部圖片／SVG／文字 | e2e:clipboard | 系統剪貼簿寫入依瀏覽器權限 | VERIFIED |
| IO-11 | 匯出 PNG（含 pHYs DPI）／JPEG／WebP、縮放、透明背景、品質、選取範圍、批次 zip | e2e:D, 70.2, features | – | VERIFIED |
| IO-12 | 匯出 SVG（真向量、文字、漸層、遮色片、混合模式；像素圖層 PNG 嵌入；降級報告） | u:svg, e2e:D, 70.1, e2e:external（librsvg 與瀏覽器 <img> 對照） | 調整圖層無法表達 → 省略並報告；文字依閱讀器字型（同樣式的字元合併為一個 <text>，逐字元 x 位置）；librsvg 對照找到並修正剪裁組合透明度錯誤 | VERIFIED |
| IO-13 | 匯出 PDF（每畫板一頁、實際尺寸、向量路徑、ExtGState 混合／透明；其他以 2× 影像並報告） | u:formats, i:external-readers（Poppler）, e2e:external（5 個範本以 pdftocairo 對照 PNG） | 無字型嵌入、CMYK、ICC、PDF/X、裁切標記（出血見 DOC-10） | VERIFIED (Beta) |
| IO-14 | PSD 部分匯入（8-bit RGB：圖層、群組、不透明度、混合、剪裁、遮色片、合併圖） | u:formats, i:psd-independent（ag-psd 產生的 PSD）, i:fuzz（2000 個突變）, e2e:verification（以檔案›開啟 ag-psd 產生的 PSD：Unicode 圖層名、群組、50% 色彩增值、圖層遮色片像素） | 文字／Smart Object 轉像素；調整圖層略過；16-bit／CMYK 拒絕；未以 Photoshop 實際檔案測試 | VERIFIED (Beta) |
| IO-15 | PDF／AI（PDF 相容）匯入：路徑、填色／筆畫／虛線、透明度、16 種混合、剪裁路徑、Form XObject、JPEG／Flate 影像（含 SMask）、文字（ToUnicode）、多頁 → 多畫板 | i:pdf-import（本程式匯出的 PDF 往返、cairo 產生的 PDF、損毀 xref、加密拒絕）, i:fuzz（2000 個突變）, e2e:external（範本 → PDF → 匯入 → PNG 與原圖比對；.ai） | 漸層網格（shading）、圖樣、內嵌影像、soft mask、Type 3 字型不匯入並報告；CMYK 無色彩管理；文字以最接近的字型顯示；Illustrator 專屬資料不可用 | VERIFIED (Beta) |
| IO-16 | 匯出 `.formative`（下載或 File System Access API） | e2e:coverage（匯出後重新開啟內容相同） | – | VERIFIED |

## 8. 工作區、UI、無障礙

| ID | 功能 | 測試 | 狀態 |
|---|---|---|---|
| UI-01 | 12 個選單，依狀態啟用／停用並顯示原因 | e2e（多處經由選單／指令） | VERIFIED |
| UI-02 | e2e:coverage（右鍵巢狀工具、提示、快捷鍵） | – | VERIFIED |
| UI-03 | e2e:coverage（切換工作區不改變文件） | e2e（hybrid/photo 範本） | VERIFIED |
| UI-04 | 面板系統：收合／展開、寬度調整；拖曳面板重新排序、拖到另一面板標題成為分頁、拖到畫布成為浮動視窗（移動、調整大小、停駐回去）、Esc 取消拖曳；面板選單（浮動／停駐／上移／下移／與上方合併／分開／關閉，可用鍵盤操作）；視窗選單逐一顯示／隱藏面板（勾選狀態）；版面依工作區保存於偏好設定（讀取時視為不受信任資料）；重設工作區 | u:panelLayout（移動、分頁、浮動、停駐、放置、保存資料淨化）, e2e:panels（拖曳成分頁、拖出浮動、移動／調整大小、重新載入後位置相同、停駐、重新排序、Esc 取消、面板選單全部項目、視窗選單、重設、Illustrator 預設的 F7／Shift+F7）, e2e:coverage（收合、鍵盤、寬度、重新整理後保留） | VERIFIED |
| UI-05 | e2e:coverage（尺規拖出參考線、Alt+滾輪旋轉） | – | VERIFIED |
| UI-06 | 可自訂的集中式快捷鍵：FORMATIVE／Illustrator 風格兩組預設（後者只為已實作的功能指定按鍵）、搜尋、分類、已自訂／衝突篩選、錄製新按鍵（衝突時先詢問再取代）、移除、單項與全部還原、瀏覽器保留鍵警示、匯出／匯入（檔案視為不受信任資料）、隨偏好設定保存；選單、工具提示與工具列顯示使用者目前的按鍵；Ctrl／⌘（macOS 的 Ctrl 不會觸發單鍵）、輸入欄位與 IME 安全、空白鍵手形 | u:keymap（兩組預設 × Windows／macOS，每個綁定都以 KeyboardEvent 派送確認；編輯、衝突、匯入驗證含原型污染）, e2e:shortcuts（真實鍵盤逐一按下兩組預設的全部綁定、設定對話框完整流程、重新載入後保存、匯出→匯入、拒絕格式錯誤檔案）, u:registry, e2e:IME, e2e:verification | VERIFIED |
| UI-07 | 指令搜尋（中英文） | e2e:features | VERIFIED |
| UI-08 | e2e:coverage（文字／空白畫布選單不同） | – | VERIFIED |
| UI-09 | 深色／淺色主題、繁中／英文 | u:registry（語系完整性）, e2e:verification（切換主題與語言、重新載入後保留） | VERIFIED |
| UI-10 | e2e:input（CDP 模擬：捏合、筆壓、手掌誤觸） | – | VERIFIED（模擬；未在真機測試） |
| UI-11 | e2e:coverage（390×844 手機檢視、無水平溢出、可繪圖） | 人工截圖 | VERIFIED（模擬檢視） |
| UI-12 | e2e:a11y（axe-core WCAG 2.1 AA，深／淺色主題，所有主要畫面與對話框） | – | VERIFIED（自動檢查；未做螢幕閱讀器實測） |
| UI-13 | e2e:PWA（離線啟動、所有已載入資源皆在快取；修正 Vary: Origin 造成快取失誤） | e2e:PWA | VERIFIED |
| UI-14 | e2e:features（每個範本保存→重開內容相同）, e2e:external | e2e:F（hybrid） | VERIFIED |
| UI-15 | 版本資訊（版本、Commit、建置日期、格式版本） | smoke, e2e:verification（關於對話框：版本、Commit、格式版本 3） | VERIFIED |
| UI-16 | 選取 ▸ 相同（填色顏色、筆畫顏色、筆畫寬度、填色和筆畫、不透明度、混合模式、外觀、符號實體、字體系列）與「重新選取」（Ctrl／⌘+6，以目前選取重複上一個「相同」指令）：搜尋整份文件中可見且未鎖定的物件（含群組內），多個參考物件時符合任一個；漸層以色標比較、不依物件座標；「無筆畫」也是一種筆畫顏色 | u:selectSame（9 種條件、群組與隱藏／鎖定、多個參考、錯誤訊息、指令不改文件）, e2e:selectSame（選單子選單、Ctrl／⌘+6）, e2e:shortcuts | VERIFIED |
| UI-17 | 檢視 ▸ 外框（Ctrl／⌘+Y）：向量只畫 1 CSS 像素線，不畫填色、筆畫樣式與效果；文字為黑色實心；影像與像素圖層畫成方框加叉；剪裁不套用（被遮住的路徑也看得到）；只能點路徑線選取；每個文件視窗各自切換、不存入檔案；匯出不受影響 | u:selectSame（外框模式的點選）, e2e:selectSame（畫面像素：內部變白、邊線變暗；點內部不選取、點線選取；文件像素仍為原色；選單勾選）, e2e:shortcuts | VERIFIED |
| UI-18 | 檔案 ▸ 回復至上次保存（先開啟已保存版本再關閉編輯中的文件，保留同一分頁位置與專案鎖定、清除復原快照；只在有變更時可用；未保存過的文件提示無法回復）、檔案 ▸ 全部關閉（Ctrl／⌘+Alt+W；沒有變更的文件直接關閉，未保存的文件以一個對話框列出：全部保存並關閉／全部捨棄／取消） | AI | storage/persistence, app/commands | – | – | – | u:keymap（Ctrl／⌘+Alt+W、F12 不綁定）, e2e:fileRevert（選單停用狀態、取消、回復後內容／分頁位置／可寫入／無復原記錄、重新整理後不提供復原；未保存文件的錯誤；全部關閉的保存與捨棄） | 回復沒有快捷鍵（Illustrator 的 F12 是瀏覽器開發者工具）；「全部捨棄」不刪除自動備份（與單一文件的「捨棄」相同，首頁仍可從復原區找回） | VERIFIED |
| UI-19 | 隔離模式：以選取工具雙擊群組（或 物件 ▸ 隔離選取的群組）只編輯該群組；其他物件在畫面上淡化（文件與匯出不受影響）且不能點選或框選；全選、新物件、貼上、貼至上層／下層都留在群組內；可巢狀隔離；畫布上方的列顯示文件到群組的路徑，可按返回鍵退一層或按外層名稱回到該層；Esc、雙擊空白處、物件 ▸ 結束隔離模式退一層；在圖層面板選取群組外的物件即結束隔離；Undo 移除群組時自動結束；圖層面板以淡色顯示群組外的列；不存入檔案、不產生 Undo 步驟 | AI | app/ops/isolation, tools/select, engine/render/renderer, components/IsolationBar | – | – | – | u:isolation（只能隔離群組、路徑、點選／框選／全選範圍、新物件與三種貼上位置、退一層／到外層／全部、選取外部物件結束、Undo 時的選取與群組消失）, e2e:isolation（真實滑鼠雙擊、畫面像素淡化而文件像素不變、點選外部無效、Ctrl／⌘+A、新矩形加入群組、Esc；巢狀路徑列、返回鍵、外層與文件、雙擊空白處、物件選單；axe-core 檢查隔離列與圖層列） | 沒有預設快捷鍵（Illustrator 也沒有）；圖層面板仍列出所有物件（Illustrator 只列出隔離的群組）；Photoshop 式的剪裁圖層（clipped）在群組外時不淡化；不能隔離單一路徑或符號實例 | VERIFIED |
| UI-20 | 參考線：以選取工具點選參考線（該處沒有物件時）即選取它（畫成較深、較粗），拖曳移動（尺規參考線只沿自己的軸、取整數；Shift 限制方向），拖到尺規上即刪除，方向鍵微調（Shift 為 10），Delete 刪除；選取物件時取消參考線的選取；檢視 ▸ 鎖定參考線（Ctrl／⌘+Alt+;）後不能選取或移動；檢視 ▸ 製作參考線：選取的路徑變成同形狀的參考線（保留路徑的幾何、世界變形、名稱、填色、筆畫），可吸附到它的錨點；檢視 ▸ 釋放參考線：選取的路徑參考線（未選取時為全部）變回原本的路徑（漸層與縮放過的筆畫寬度不變）；每個動作一個 Undo 步驟；路徑參考線存入檔案（格式 v12） | AI | app/ops/guides, tools/guides, tools/select, tools/snap | –（參考線不匯出，與 Illustrator 相同） | – | ✓（v12） | u:guides（製作／釋放的形狀、位置、變形、漸層、筆畫、名稱、Undo；只有路徑；只釋放選取的參考線；移動規則；以指標事件操作選取工具：點選、拖曳一步、拖到尺規刪除、物件優先、選取物件時取消、路徑參考線依外框點選並整體移動、方向鍵、Delete、鎖定；錨點吸附；schema；v11 遷移；快捷鍵）, i:fixtures（guides-v12：旋轉縮放的矩形與曲線參考線、尺規參考線）, e2e:guides（尺規拖出、真實滑鼠點選與拖曳、覆蓋層像素確認選取色、Shift+→、Delete、Undo、檢視選單鎖定、Ctrl／⌘+Alt+; 解鎖、拖回尺規刪除、製作參考線後作品像素消失而參考線畫出、釋放後路徑回來且被選取） | 物件蓋住參考線的地方點選到的是物件（路徑參考線完全在物件下方時只能用「釋放參考線」釋放全部）；直接選取工具不能選參考線；不能一次選取多條參考線；製作參考線只處理路徑（群組、文字、影像不變），即時形狀參數不保留（釋放後是一般路徑）；Ctrl／⌘+5（Illustrator 預設的製作參考線）在多數瀏覽器是切換分頁，按鍵設定會警示，選單永遠可用；沒有「參考線選項」（顏色、樣式）與精確建立參考線的對話框 | VERIFIED |

## 統計

| 狀態 | 數量 |
|---|---|
| VERIFIED | 149 |
| TESTED | 2 |
| INTEGRATED | 0 |
| IMPLEMENTED | 0 |
| SPECIFIED | 1（RAS-21 選取主體） |
| RELEASED | 0 |
| **合計** | **152** |

完成率解讀：「VERIFIED + TESTED」= 151／152 ≈ 99%（其中 VERIFIED 149／152 ≈ 98%）（以本矩陣列出的 152 項為母數，依每列最後一欄的狀態統計）。這**不是**與 Illustrator／Photoshop 的功能同等性百分比——兩者的完整功能遠多於本矩陣的項目（§92.4）；許多項目標示 Beta，限制欄列出了尚缺的部分（例如 CMYK／ICC、PSD 文字與調整圖層、PDF 漸層網格）。

瀏覽器範圍：VERIFIED 的端對端測試在 GitHub Actions 上以 Chromium、Firefox、WebKit 三種引擎執行（少數需 Chrome DevTools Protocol 的測試只在 Chromium 執行，見 `release-test-matrix.md`）。**沒有任何項目是 RELEASED**：網站已部署（見上方部署狀態），但尚未逐項在公開網址重新驗證；本分支的新功能要在合併到 `main` 並重新部署後才會出現在公開網址。
