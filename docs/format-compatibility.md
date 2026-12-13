# 格式相容性（§83）

層級：**Read**（可讀部分內容）· **Import**（可轉成 FORMATIVE 文件）· **Preserve**（保留指定的可編輯特性）· **Export**（可輸出有效檔案）· **Round-trip**（輸出再讀回仍保留明確定義的結構）。

| 格式 | Read | Import | Preserve | Export | Round-trip | 證據 |
|---|---|---|---|---|---|---|
| FORMATIVE | ✓ | ✓ | 全部 | ✓ | ✓ | `tests/unit/serialization.test.ts`, `tests/integration/fixtures.test.ts`, E2E A／D／G |
| PNG／JPEG／WebP／GIF | ✓ | ✓（嵌入影像或像素圖層） | 原始位元組 | PNG／JPEG／WebP | 不適用（攤平） | E2E B／D／70.2 |
| SVG | ✓ | ✓ | 路徑、填色、筆畫、虛線、漸層、文字（單一物件）、群組、transform、單一路徑 clip-path、內嵌影像 | ✓（真向量） | 路徑幾何（`svg.test.ts` 匯出→匯入） | `tests/unit/svg.test.ts`, `fuzz.test.ts`, E2E 惡意 SVG；匯出以 librsvg 與瀏覽器 `<img>` 逐像素對照（`external.spec.ts`） |
| PDF | ✓ | Beta | 路徑、顏色、透明度、混合、剪裁、影像、文字（可編輯） | Beta | 本程式匯出 → 匯入後外觀相同（平均差 < 0.3／255） | `formats.test.ts`、`pdf-import.test.ts`、`fuzz.test.ts`；匯出以 Poppler 對照（`external-readers.test.ts`、`external.spec.ts`） |
| PSD | 部分 | Beta | 見下 | Beta（8-bit RGB 分層） | 本程式匯出 → 匯入：圖層結構與屬性保留，外觀最大差 1／255 | `tests/unit/formats.test.ts`, `psd-independent.test.ts`（ag-psd 產生的檔案）, `fuzz.test.ts`；匯出：`psdExport.spec.ts`（ag-psd 讀回）、`psdExport.test.ts` |
| AI（PDF 相容） | ✓ | Beta（經由 PDF 內容） | 同 PDF；Illustrator 專屬資料不可用 | – | – | `external.spec.ts`（.ai 檔名的 PDF 相容檔） |

## SVG 匯入

**支援**：`svg`、`g`、`path`（全部命令含弧線）、`rect`（圓角）、`circle`、`ellipse`、`line`、`polyline`、`polygon`、`text`（合併為一個可編輯文字物件）、`image`（僅 `data:` PNG/JPEG/WebP/GIF）、`use`（內部參照，偵測循環）、`linearGradient`／`radialGradient`（含 href 繼承、objectBoundingBox 換算）、`viewBox`、`transform` 全部函式、inline `style` 與呈現屬性、`clip-path`（單一形狀）。

**移除並告知**：`script`、`foreignObject`、`iframe`、`object`、`embed`、動畫元素、事件屬性（`on*`）、任何外部 `href`、`url()` 外部參照、超連結（保留內容）。含 `<!ENTITY>` 的檔案整份拒絕。

**未支援（報告）**：`<style>` 樣式表、`mask`、`filter`、`pattern`、`marker`、多 `tspan` 樣式（合併）、`textPath`（轉為直線文字）。

**數值安全**：非有限或溢位的長度與 transform 被忽略；每個匯入物件須通過文件 schema，否則略過並在報告中列出數量。

## SVG 匯出

**外部閱讀器驗證**：5 個內建範本匯出的 SVG 以 librsvg（`rsvg-convert`）與瀏覽器 `<img>`（Chromium、Firefox、WebKit）渲染，與本程式 PNG 匯出逐像素比對（平均差 < 1.5／255，偏差 > 48 的像素 < 0.1%）。比對時隱藏文字（閱讀器沒有內建的 Inter 字型）與調整圖層（SVG 無法表達）。這項對照找到並修正了「剪裁組合在半透明底圖上」的輸出錯誤。

**向量保留**：路徑（含 evenodd）、多重填色與筆畫、虛線、內側／外側筆畫（clipPath／mask 模擬）、線性與放射漸層（userSpaceOnUse）、圖樣、文字（逐字元定位、字重、斜體、底線）、群組 `isolation`、不透明度、16 種 `mix-blend-mode`、向量遮色片（clipPath）、圖層遮色片（luminance mask + PNG）、剪裁遮色片（alpha mask）、高斯模糊／投影／外光暈（SVG filter）、負片與部分色相飽和度（feComponentTransfer／feColorMatrix）。

**降級（皆列入匯出報告）**：像素圖層嵌入為 PNG（本質即點陣）；可變寬度筆畫輸出為填色外框；不支援的效果（動態模糊、雜訊、銳利化、多數調整效果）將該物件點陣化為影像；調整圖層無法作用於背景 → 省略。

## PDF 匯出（Beta）

- **外部閱讀器驗證**：參考文件以 Poppler（`pdftoppm`）光柵化，逐點檢查填色、Multiply、50% 透明、偶奇孔洞與虛線；5 個範本以 `pdftocairo`（2×）光柵化，與 PNG 匯出（2×）逐像素比對（平均差 ≤ 0.57／255）。注意：Poppler 的 Splash 後端縮小嵌入影像時有約半像素偏移，屬閱讀器差異。

- 每個畫板一頁；頁面尺寸 = 畫板 px × 72 ／ 文件 PPI（例：300 px @150 ppi = 144 pt）。
- **向量**：純色填色與置中筆畫的路徑（含虛線、端點、轉角、尖角限度），透明度與 16 種混合模式（ExtGState `/BM`）。
- **以 2× 影像嵌入並報告**：漸層與圖樣、內側／外側筆畫、遮色片、效果、文字（未嵌入字型）、影像與像素圖層（本質為點陣）、剪裁組合；含調整圖層的畫板整頁點陣化。
- **未提供**：CMYK、ICC 描述檔、PDF/X、字型嵌入、出血與裁切標記。這些需另外驗證後才能宣稱支援（§14.6、§48）。

## PSD 匯入（Beta）

| 特性 | 結果 |
|---|---|
| 8-bit RGB、PSD v1 | ✓ |
| 像素圖層（RAW／RLE）、位置、透明度 | ✓ |
| 不透明度、可見性、剪裁 | ✓ |
| 混合模式（16 種對應） | ✓；其他（如線性加亮）以「正常」匯入並報告 |
| 圖層遮色片（含預設色、停用、反轉旗標） | ✓ |
| 群組（section divider）、Unicode 名稱 | ✓ |
| 無圖層的 PSD | 合併影像匯入為單一圖層並報告 |
| 文字圖層 | 轉為像素並報告（不轉為可編輯文字） |
| Smart Object | 轉為其渲染像素並報告 |
| 調整／填色圖層 | 略過並報告 |
| 16／32-bit、CMYK、Lab、灰階、索引色、PSB、ZIP 壓縮通道 | 拒絕並說明原因 |
| 損毀或惡意的尺寸宣告 | 配置記憶體前檢查實際資料量，拒絕並說明（模糊測試 2000 例） |
| 測試來源 | 本專案的測試產生器與獨立實作 ag-psd 產生的檔案；**尚未以 Photoshop 實際存檔測試** |
| 圖層效果（lfx2）、向量遮色片 | 未讀取 |
| 群組穿透、填滿不透明度（iOpa）、鎖定（lspf）、透明度鎖定 | ✓（2026-12-13） |

## PSD 匯出（Beta，2026-12-13）

| 特性 | 結果 |
|---|---|
| 8-bit RGB、PSD v1（最大 30000 px）、RLE 通道、ResolutionInfo、合併影像 | ✓ |
| 每個物件一個像素圖層（裁到非透明範圍）、群組（section divider） | ✓ |
| 名稱（Unicode `luni`）、不透明度、填滿不透明度、可見度、剪裁、鎖定、透明度鎖定 | ✓ |
| 混合模式 | 27 種中可對應者；其他以「正常」寫入並報告 |
| 群組穿透 | ✓（section divider 的混合鍵 `pass`） |
| 圖層遮色片 | 位於整數像素位置、比例 1、沒有圖層樣式的圖層保留為遮色片（含停用、反轉）；其他畫進像素並報告 |
| 工作區域背景 | 不透明匯出時成為最下層「Background」圖層 |
| 文字、向量物件 | 畫成像素並報告（Photoshop 中文字不可編輯；沒有寫入 TySh 文字資料） |
| 圖層樣式、向量遮色片、不透明度遮色片 | 畫進像素並報告 |
| 有遮色片／圖層樣式／即時 Repeat 的群組 | 整組成為一個像素圖層並報告 |
| 調整圖層 | 不輸出為 Photoshop 調整圖層；效果只在合併影像中，並報告 |
| 圖層像素與合併影像一致性 | Chromium、Firefox：重新開啟後外觀最大差 ≤ 3；WebKit：透過物件大小圖層合成的物件（如 Multiply 50%）邊緣反鋸齒差最多 1/8 像素覆蓋率（瀏覽器光柵化差異），平坦區域相同 |
| 驗證 | ag-psd（獨立實作）讀回的圖層與屬性正確、合併影像與 PNG 匯出逐像素相同；FORMATIVE 重新開啟後外觀最大差 1；**尚未以 Photoshop 本身開啟驗證** |

## PDF／AI 匯入（Beta）

以檔頭（`%PDF-`）判斷，不依副檔名。每頁一個畫板，1 pt = 1 px（文件單位 pt、72 PPI）。

| 項目 | 結果 |
|---|---|
| 檔案結構：傳統 xref、xref stream、混合檔、object stream | ✓ |
| xref 損毀 | 掃描檔案重建並在報告中說明 |
| Flate（含 PNG 預測器）、ASCIIHex、ASCII85 | ✓ |
| 加密檔案 | 拒絕並說明 |
| 路徑（m l c v y h re）、所有填色／筆畫運算子、偶奇規則 | ✓ 可編輯路徑，Bézier 控制點精確保留 |
| 筆畫寬度、端點、轉角、尖角限度、虛線 | ✓（依 CTM 縮放） |
| 灰階、RGB、CMYK（ICCBased 依通道數） | ✓；CMYK 以簡單公式轉 RGB，**無色彩管理**（報告） |
| ExtGState：填色／筆畫透明度、16 種混合模式 | ✓ |
| 剪裁路徑 | ✓ 轉為帶向量遮色片的群組 |
| Form XObject（含 BBox 剪裁） | ✓ 遞迴（深度有上限） |
| 影像：JPEG、8-bit Flate Gray／RGB／CMYK、SMask | ✓ 轉為嵌入影像物件 |
| 文字：ToUnicode、WinAnsi／Differences、寬度表（含 CID /W） | ✓ 可編輯點文字；相鄰片段合併；字型以最接近的名稱與通用字族顯示 |
| 頁面旋轉（/Rotate） | ✓ |
| Shading、圖樣、內嵌影像、soft mask、Type 3 字型、Indexed／1-bit 影像 | **不匯入**，報告中逐項列出 |
| Illustrator（PDF 相容 .ai） | 讀取其 PDF 內容；Illustrator 專屬編輯資料（即時效果、符號、畫板設定）不可用，報告中說明 |
| 舊版（PostScript 型）.ai | 不支援（不是 PDF） |

驗證：本程式匯出的 PDF 往返（幾何、顏色、Multiply、透明度、偶奇、Bézier 控制點、虛線逐值相同）；cairo 產生的 PDF（object stream、壓縮、ToUnicode 文字）；2000 個模糊測試輸入；範本 → PDF → 匯入 → PNG 與原圖比對。**尚未以 Acrobat／Illustrator 產生的檔案測試。**
