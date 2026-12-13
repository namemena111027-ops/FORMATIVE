# 設計稿比對腳本

量測 FORMATIVE 與擁有者設計稿（1440 × 878）的差異。設計稿不在 repository 裡，以 `DESIGN` 指定。

```sh
export OUT=/path/to/work DESIGN=/path/to/design.jpg   # 工作資料夾與設計稿
npx vite --port 5173 &                                 # 或任何可開啟 FORMATIVE 的網址
node scripts/design-compare/shot.cjs http://localhost:5173/     # → $OUT/live.png（1440 × 878，dsf 1，zh-TW）
python3 scripts/design-compare/score.py                         # 各區域的平均灰階差
node scripts/design-compare/cat.cjs http://localhost:5173/      # → $OUT/cats.json（各類元件的方框）
python3 scripts/design-compare/cat.py                           # 各類別與最差的元件
python3 scripts/design-compare/base.py                          # 參考點：設計稿移 1 px、元件不存在
python3 scripts/design-compare/ov.py 0 30 520 66 3 $OUT/ctl.png  # 區域放大：設計稿／畫面／50 % 疊合／差異 × 3
```

需要 Playwright（本專案的 devDependency）與 Python 3 + Pillow + NumPy。
