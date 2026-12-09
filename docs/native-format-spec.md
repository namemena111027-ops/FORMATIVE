# `.formative` 原生格式規格（Format Version 13）

## 1. 封裝

ZIP（deflate），檔案順序與內容如下：

| 路徑 | 必要 | 壓縮 | 內容 |
|---|---|---|---|
| `mimetype` | ✓ | store | 純文字 `application/vnd.formative+zip`（第一個項目） |
| `manifest.json` | ✓ | deflate | 見 §2 |
| `document.json` | ✓ | deflate | 文件模型 JSON（見 §3） |
| `rasters/<rasterId>.bin` | 依文件 | deflate | 像素資料（見 §4） |
| `assets/<sha256>` | 依文件 | store | 原始影像或字型位元組（內容定址，多個物件引用同一資源只存一份） |
| `preview.png` | – | store | ≤256 px 預覽縮圖 |

## 2. Manifest

```json
{
  "format": "formative",
  "formatVersion": 3,
  "appVersion": "0.1.0",
  "documentId": "doc_…",
  "name": "海報",
  "created": "ISO-8601",
  "modified": "ISO-8601",
  "entries": { "document.json": { "sha256": "…", "size": 1234 }, "rasters/r_x.bin": { … }, "assets/<sha>": { … } },
  "preview": "preview.png"
}
```

讀取時：每個項目的大小與 SHA-256 都必須與 manifest 一致。

## 3. 文件模型（`document.json`）

頂層欄位：`id, name, formatVersion, created, modified, units (px|mm|cm|pt|in), ppi, colorSpace ("srgb"), artboards[], rootId, nodes{}, symbols{}, assets{}, rasters{}, guides[], swatches[], grid, bleed, rev`。`bleed`（v5 起）：`{ top, right, bottom, left }`，文件像素，0..100000；匯出 PDF 時頁面加上出血，畫板為 TrimBox。

- **artboards**：`{ id, name, x, y, width, height, background: RGBA|null }`（world 座標，px）。
- **nodes**：扁平 map，`id → SceneNode`；樹狀結構由 `parent` 與 group 的 `children`（由下而上的渲染順序）表示。根節點為 `rootId` 指向的 group。
- **SceneNode 共通欄位**：`id, type, name, parent, transform [a b c d e f], visible, locked, opacity 0..1, blendMode (16 種), clipped, mask, vectorMask, effects[], rev`。`effects[]` 的 `feather { radius 0..1000 }`（v8 起）：邊緣從外框處透明漸變到半徑內不透明。
- **type**：
  - `group`：`children[]`；`live`（v3 起，可省略或為 null）：即時產生器，見下方
  - `path`：`geometry { subpaths[{ closed, points[{ x, y, inX, inY, outX, outY, kind }] }], fillRule }`、`shape`（即時形狀參數或 null；矩形為 `{ kind: "rect", x, y, width, height, radius }`，v15 起可加 `radii`：四個角的半徑 [左上, 右上, 右下, 左下]，各 ≥ 0，null 或省略表示四角都用 `radius`；`cornerTypes`：同順序的 `round`（圓角）｜`inverted`（反轉圓角：以角點為圓心的四分之一圓）｜`chamfer`（斜切），null 或省略表示全部圓角。兩個相鄰角的半徑和超過該邊長時，四個半徑以同一比例縮小（與 CSS border-radius 相同）；`geometry` 是由這些參數產生並一起保存的路徑）、`fills[]`、`strokes[]`（每個筆畫可有 v11 起的 `arrowStart`／`arrowEnd`：`{ shape: triangle|open|circle|square|diamond|bar, scale 0.01..100（1＝100%，以筆畫寬度為單位） }` 或 null，與 `arrowPlacement`：`extend`（預設，箭頭尖端延伸超過路徑終點）｜`atEnd`（尖端在終點，線條在箭頭下方縮短）；只畫在開放子路徑的兩端；v17 起可有 `brush`：`{ type: "calligraphic", angle −180..180（度，逆時針）, roundness 0.01..1 }` 或 null——長度等於 `width` 的橢圓筆尖，筆畫畫成筆尖沿路徑拖過的範圍（填色），此時 `dash`、`align`、`widthProfile`、`cap`、`join` 不使用；v18 起可有 `dashAlign`：`exact`（預設，圖樣從路徑起點照原樣排列）｜`corners`（虛線對齊轉角與路徑端點：每個轉角上一段置中的虛線，開放路徑兩端是整段虛線，每段之間放整數個圖樣並同比例伸縮；此時 `dashOffset` 不使用））；`pathEffects[]`（v6 起，可省略）：向量效果，見下方
  - `text`：`runs[{ text, style }]`、`paragraph`、`mode (point|area|path)`、`boxWidth/boxHeight`、`path`、`pathStartOffset`、`writingMode`。`style` 可選的 `caps`（`allCaps`｜`smallCaps`）與 `position`（`superscript`｜`subscript`）（v8 起）只改變顯示：`text` 保存輸入的大小寫；上下標以 58.3% 字級、升降字級的 33.3% 排版，小型大寫以 70% 大寫字母排版。`style.features`（v10 起，可省略）：OpenType 功能標籤的陣列，每個是 `liga`、`calt`、`dlig`、`swsh`、`salt`、`titl`、`ordn`、`frac`、`tnum`、`pnum`、`lnum`、`onum`、`sups`、`subs`、`numr`、`dnom`、`ss01`～`ss20` 之一，不可重複；保存時排序、空陣列省略。只對能讀取字型檔的字型（內建 Inter、`assets` 中的字型）生效，其他字型保存設定但照常顯示
  - `image`：`assetId, width, height, crop, smoothing`（非破壞：原始位元組保存在 assets）
  - `raster`：`rasterId, width, height, lockAlpha`
  - `adjustment`：`adjustment`（11 種之一及其參數）
  - `symbol`（v2 起）：`symbolId`——符號實體；以自己的 transform／opacity／blendMode／effects 繪製 `symbols[symbolId]` 的內容
- **Paint**：`none | solid{color, swatchId?, tint?} | linear{stops,x1,y1,x2,y2} | radial{stops,cx,cy,r,fx,fy} | pattern{assetId,…}`；漸層座標在物件本地空間。顏色：`{ r,g,b 0..255, a 0..1 }`（sRGB、straight alpha）。
- **GradientStop**：`{ offset 0..1, color, midpoint? }`。`midpoint`（v16 起，0.01..0.99，省略為 0.5）：這個色標與下一個色標之間兩色各半的位置（佔兩者距離的比例）；最後一個色標的值不使用。混合曲線為 t ÷ (t + c·(1 − t))，c = midpoint ÷ (1 − midpoint)——本產品自訂的曲線（Illustrator 未公開其曲線），選它是因為曲線的一段或反轉後仍是同一種曲線，所以加入色標、反轉漸層都不會改變外觀。SVG 匯出把曲線寫成中間色標（SVG 沒有中點）。
- **LayerMask**：`{ rasterId, x, y, width, height, enabled, inverted, outside 0|255 }`，位於節點本地座標。
- **VectorMask**：`{ geometry, enabled, inverted }`。
- **opacityMask**（v13 起，任何節點，可省略或 null）：`{ rootId, nodes{}, enabled, clip, inverted }`。`nodes` 是一個獨立的小場景（結構與頂層 `nodes` 相同，`rootId` 指向其中的 group），座標是被遮物件的本地座標；只能包含 path、text、group（不能是即時群組），且不能再有 `opacityMask`。繪製：遮色片作品畫在黑色（`clip` 為 true）或白色背景上，物件的 alpha 乘上該處的明度（0.2125 R + 0.7154 G + 0.0721 B，sRGB 值）；`inverted` 時用 255 − 明度。
- **graphicStyles**（v14 起，頂層，可省略）：`{ id, name, fills[], strokes[], pathEffects[], effects[], opacity 0..1, blendMode, fillOpacity 0..1 }`，各陣列的上限與節點相同（填色、筆畫各 1000，效果各 100）。**graphicStyle**（v14 起，任何節點，可省略或 null）：最後套用到該物件的樣式 id。繪製只看物件自己的外觀欄位，樣式不參與繪製；連結只用於「重新定義」與「中斷連結」，指向不存在的樣式時視同沒有連結。
- **Effect**：`{ id, enabled, type, …參數 }`，依序套用於節點的原始渲染結果（非破壞）。
- **pathEffects**（v6 起，path 上，最多 100 項）：`{ id, enabled, type, …參數 }`，依序套用於路徑的外框，結果是繪製、匯出（SVG／PDF／點陣）與點選測試使用的外框；`geometry` 保存的是可編輯的原始錨點。`roundCorners { radius 0..100000 }`、`zigZag { size -10000..10000, ridges 0..1000（整數）, smooth }`、`roughen { size 0..10000, detail 0..1000（每 100 單位的點數）, smooth, seed（0..2³²−1 的整數，同一個種子永遠得到同樣的外框） }`、`puckerBloat { amount -1000..1000（%） }`、`transform { scaleX, scaleY -10000..10000（%）, moveX, moveY, angle -3600..3600（度）, reflectX, reflectY, copies 0..500（整數）, originX?, originY? 0..1 }`（v8 起；縮放、鏡射與旋轉以參考點為基準，再移動；參考點是外框上的相對位置，v9 起可保存，省略時為中心 0.5；複本 > 0 時原外框保留並加上逐次變形的複本）、`warp { style, vertical, bend, distortH, distortV }`（v9 起；`style` 為 `arc`、`arcLower`、`arcUpper`、`arch`、`bulge`、`shellLower`、`shellUpper`、`flag`、`wave`、`fish`、`rise`、`fisheye`、`inflate`、`squeeze`、`twist` 之一；`vertical` 為布林值；其餘三項 -100..100（%）。以進入此效果時的外框為範圍；公式在 `src/core/geometry/vectorEffects.ts` 的 `warpPoint`，是本程式自己的定義，與 Illustrator 的結果不同）。尺寸以父層的單位計算（在物件自身的縮放、旋轉、傾斜之後；移動不影響）。未知的 `type` 由 schema 拒絕。
- **swatches**：`{ id, name, color, global? }`。`global`（v7 起）為 true 時是全域色票：純色 Paint 的 `swatchId`（v7 起）指向它，編輯色票顏色時所有連結的 Paint 一起更新。Paint 的 `color` 永遠是實際繪製的顏色（連結本身不改變顯示）；`swatchId` 指向不存在或非全域的色票時視為沒有連結。v19 起連結的 Paint 可有 `tint`（0..100，省略＝100）：色票顏色的色調，每個色版與白色混合（`255 − (255 − c) × tint / 100`，四捨五入，alpha 不變）；色票改顏色時 `color` 以同一個色調重新計算。
- **live**（v3 起，group 上）：`{ kind: "repeatGrid", cols 1..100, rows 1..100（cols×rows ≤ 2500）, gapX, gapY }`、`{ kind: "repeatRadial", count 2..360, radius, angle -360..360 }` 、`{ kind: "blend", steps 1..200 }` 或 `{ kind: "livePaint", fills: [{ x, y, color }]（≤ 10000） }`。群組的 `children` 是**原始物件**（唯一保存的節點）；複本與中間步驟在繪製時依原始物件目前的幾何與參數計算，不寫入檔案。格狀間距以原始物件的幾何邊界（不含筆畫）為單位；放射的中心位於原始物件邊界中心下方 `radius`；Blend 需要剛好兩個子路徑數相同的路徑，否則只顯示原始物件。Live Paint：群組內可見的封閉路徑形成平面區域；每個 `fills` 項目把包含點 `(x, y)`（群組本地座標）的區域塗成 `color`（後面的項目優先）；原始路徑在群組內只繪製筆畫。
- **guides**：尺規參考線 `{ id, axis: "x"|"y", position }`（`x` 是垂直線，位置在 x 軸上）；v12 起另有路徑參考線 `{ id, axis: "path", geometry, transform（6 個數字）, name?, fills?, strokes? }`：以「檢視 ▸ 製作參考線」由路徑轉成，畫在 `transform · geometry`；`name`、`fills`、`strokes` 保留原本路徑的內容，讓「釋放參考線」還原同一個路徑。參考線不匯出到 SVG／PDF／點陣。
- **symbols**（v2 起）：`id → { id, name, rootId, nodes{} }`。`nodes` 是一個獨立的小場景（結構與頂層 `nodes` 相同），`rootId` 指向其中的 group；定義的本地原點為實體的原點。限制：定義內**不得**再含 `symbol` 節點（不巢狀，讀取時 schema 拒絕）；實體的 `symbolId` 必須存在（`validateDocument` 的 `missing-symbol`）。定義內的 raster／asset 與頂層共用 `rasters{}`／`assets{}`，保存時一併寫入。

不屬於文件的編輯器狀態（工具、選取、縮放、面板）**不寫入**。

## 4. 像素資料（`rasters/*.bin`，raster codec v1）

小端序：

```
"FRST"(4) version u8 channels u8(1|4) fill u8 reserved u8
width u32 height u32 tileSize u16(=256) pad u16 tileCount u32
tileCount × [ tileIndex u32 | 256*256*channels bytes ]
```

未出現的分塊代表全部為 `fill`。RGBA 為 straight alpha。`width/height/channels` 必須與 `document.json` 的 `rasters[id]` 一致。

## 5. 完整性與錯誤處理

| 情況 | 行為 |
|---|---|
| 非 ZIP、mimetype 錯誤 | 拒絕：「不是 FORMATIVE 檔案」 |
| 項目數 > 20000、單項 > 1 GB、總解壓 > 3 GB | 拒絕（壓縮炸彈防護） |
| 路徑含 `..` 或以 `/` 開頭 | 拒絕 |
| manifest 損毀、`document.json` 雜湊不符或結構無效 | 拒絕，不修改目前開啟的作品 |
| 某個 raster 損毀 | 以透明層取代並**列出警告**（開啟但標示已修復） |
| 某個 asset 缺失 | 警告；影像顯示為佔位框 |
| `formatVersion` 大於本程式支援 | 拒絕開啟，**絕不覆寫**（§53.3、§82.4） |

保存前一律執行 `validateDocument`；無效文件拒絕保存。

## 6. 版本與遷移（§53.2、§82.3）

- `FORMAT_VERSION` 定義於 `src/core/document/types.ts`。
- 遷移鏈：`src/core/serialization/migrations.ts` 的 `migrations[n]` 把 v`n` 轉成 v`n+1`；讀檔時依序套用，並回報「已從舊版格式升級」。
- 目前版本：**19**。
  - v1 → v2：新增頂層 `symbols`（舊檔沒有此欄位，遷移時補上 `{}`；沒有其他變更）。
  - v3 → v4：節點可有 `fillOpacity`（0..1，省略＝1）；group 可有 `passThrough`；`blendMode` 增加 11 種 Photoshop 模式；`effects` 可含圖層樣式 `innerShadow`、`innerGlow`、`bevel`、`layerStroke`、`colorOverlay`、`gradientOverlay`、`satin`（參數與範圍見 `src/core/serialization/schema.ts`）。恆等遷移，讓 v3 程式拒絕而不是丟失樣式。
  - v2 → v3：group 可帶 `live`。舊資料不需要改變（遷移為恆等），升版是為了讓只認得 v2 的程式**拒絕**含即時群組的檔案，而不是默默只顯示原始物件。
  - v4 → v5：新增頂層 `bleed`（舊檔遷移時補上四邊 0）。v4 程式拒絕 v5 檔案，而不是在再次保存時丟掉出血設定。
  - v5 → v6：path 可有 `pathEffects`（圓角、鋸齒化、粗糙化、收縮與膨脹）。恆等遷移；v5 程式拒絕 v6 檔案，而不是畫出沒有效果的路徑。
  - v6 → v7：全域色票（`swatches[].global`）與連結到色票的純色 Paint（`swatchId`）。恆等遷移；v6 程式拒絕 v7 檔案，而不是默默失去連結。
  - v7 → v8：變形向量效果（`pathEffects[].type: "transform"`）、羽化效果（`effects[].type: "feather"`）、文字樣式的 `caps` 與 `position`。恆等遷移。
  - v8 → v9：彎曲向量效果（`pathEffects[].type: "warp"`）與變形效果的參考點（`originX`、`originY`）。恆等遷移；v8 程式拒絕 v9 檔案。
  - v9 → v10：文字樣式的 OpenType 功能（`style.features`）。恆等遷移；v9 程式拒絕 v10 檔案，而不是畫出沒有連字、分數與替代字的文字。
  - v10 → v11：筆畫的箭頭（`arrowStart`、`arrowEnd`、`arrowPlacement`）。恆等遷移；v10 程式拒絕 v11 檔案，而不是畫出沒有箭頭的線條。
  - v11 → v12：路徑參考線（`guides[].axis: "path"`）。恆等遷移；v11 程式拒絕 v12 檔案，而不是丟掉這些參考線。
  - v12 → v13：不透明度遮色片（`opacityMask`）。恆等遷移；v12 程式拒絕 v13 檔案，而不是畫出沒有遮色片的物件。
  - v13 → v14：繪圖樣式（頂層 `graphicStyles`）與節點的樣式連結（`graphicStyle`）。恆等遷移；v13 程式拒絕 v14 檔案，而不是在再次保存時丟掉樣式。
  - v14 → v15：矩形的個別圓角（`shape.radii`、`shape.cornerTypes`）。恆等遷移；v14 程式拒絕 v15 檔案，而不是在下次編輯圓角時把四個角改成相同。
  - v15 → v16：漸層中點（色標的 `midpoint`）。恆等遷移；v15 程式拒絕 v16 檔案，而不是畫成直線混合。
  - v16 → v17：書法筆刷（筆畫的 `brush`）。恆等遷移；v16 程式拒絕 v17 檔案，而不是把書法筆畫畫成一般筆畫。
  - v17 → v18：虛線對齊轉角與路徑端點（筆畫的 `dashAlign`）。恆等遷移；v17 程式拒絕 v18 檔案，而不是把虛線畫成未對齊的樣子。
  - v18 → v19：全域色票的色調（連結色票的純色 Paint 的 `tint`）。恆等遷移（省略＝100%）；v18 程式拒絕 v19 檔案，而不是在下次改色票顏色時把色調變回 100%。
- 回溯相容測試：`tests/fixtures/*.formative`（前五個為 v1，`symbols-v2` 為 v2，`live-v3` 為 v3，`styles-v4` 為 v4，`print-v5` 為 v5，`vfx-v6` 為 v6，`swatches-v7` 為 v7，`effects-v8` 為 v8，`warp-v9` 為 v9，`opentype-v10` 為 v10，含嵌入的字型檔，`arrowheads-v11` 為 v11，`guides-v12` 為 v12，`opacity-mask-v13` 為 v13，`graphic-styles-v14` 為 v14，`live-corners-v15` 為 v15，`gradient-midpoints-v16` 為 v16，`calligraphic-v17` 為 v17，`dash-align-v18` 為 v18，`swatch-tint-v19` 為 v19）必須永遠可讀：讀取後回報 `migratedFrom: 1`，並與 `*.golden.json` 的語意摘要一致（`tests/integration/fixtures.test.ts`）。`UPDATE_FIXTURES=1` 只會重新產生目前版本的 fixture，舊版 fixture 永遠不會被覆寫。
- 舊版程式開啟較新版本的檔案時會拒絕並且不覆寫（見第 5 節）。

## 7. Round-trip 語意（§82.2）

`Document A → save → load → Document B`：B 與 A 的 `document.json` 深度相等，所有像素分塊位元組相等，資源位元組相等。`save → load → save → load` 亦相等（`tests/integration/fixtures.test.ts`）。

## 8. 原生格式與匯出格式的區別（§82.5）

只有 `.formative` 保留全部可編輯資訊。PNG／JPEG／WebP 為攤平影像；SVG 保留向量與文字但無法表達調整圖層與部分效果；PDF 為列印輸出，不保留編輯資訊。
