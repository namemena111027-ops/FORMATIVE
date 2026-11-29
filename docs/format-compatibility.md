# 格式相容性（§83）

層級：**Read**（可讀部分內容）· **Import**（可轉成 FORMATIVE 文件）· **Preserve**（保留指定的可編輯特性）· **Export**（可輸出有效檔案）· **Round-trip**（輸出再讀回仍保留明確定義的結構）。

| 格式 | Read | Import | Preserve | Export | Round-trip | 證據 |
|---|---|---|---|---|---|---|
| FORMATIVE | ✓ | ✓ | 全部 | ✓ | ✓ | `tests/unit/serialization.test.ts`, `tests/integration/fixtures.test.ts`, E2E A／D／G |
| PNG／JPEG／WebP／GIF | ✓ | ✓（嵌入影像或像素圖層） | 原始位元組 | PNG／JPEG／WebP | 不適用（攤平） | E2E B／D／70.2 |
| SVG | ✓ | ✓ | 路徑、填色、筆畫、虛線、漸層、文字（單一物件）、群組、transform、單一路徑 clip-path、內嵌影像 | ✓（真向量） | 路徑幾何（`svg.test.ts` 匯出→匯入） | `tests/unit/svg.test.ts`, `fuzz.test.ts`, E2E 惡意 SVG；匯出以 librsvg 與瀏覽器 `<img>` 逐像素對照（`external.spec.ts`） |
| PDF | – | – | – | Beta | – | `tests/unit/formats.test.ts`；以 Poppler 開啟並逐像素對照（`external-readers.test.ts`、`external.spec.ts`） |
| PSD | 部分 | Beta | 見下 | – | – | `tests/unit/formats.test.ts`, `psd-independent.test.ts`（ag-psd 產生的檔案）, `fuzz.test.ts` |
| AI | – | – | – | – | – | 未實作 |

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

## AI 檔案

未實作。Illustrator 檔案多為 PDF 相容格式，但完整讀取需要 PDF 內容流直譯器；未完成前一律明確提示不支援，不宣稱相容。
