#!/usr/bin/env python3
"""노루·삼화 공식 컬러 DB(12MB) → 모바일용 경량 JSON 생성.

출력: repo-jaeilpaint/assets/paint-db-lite.json
형식:
{
  "v": 1,
  "updated": "2026-12-05",
  "brands": ["노루페인트", "삼화페인트"],
  "charts": ["CGI", "CVR", "NR", "TPG", "950", "600", "1200", "OTHER"],
  "colors": [["N", 0, "WT 1001", "White Shot", "EEECE0"], ...]   # 브랜드, 차트idx, 코드, 이름, HEX(무#)
             삼화는 6번째에 칩번호(page)가 붙는다: ["S", 4, "SH S 0300-N", "Milk White", "F6F3EF", "0001A"]
  "pop": [{"i": 색인, "label": "화이트"}, ...]   # 인기 스와치 24색
}

인기 스와치 정책(2026-12-05 변경)
- 매장 주력이 노루페인트이므로 인기 24색은 **노루페인트 공식 컬러**에서만 고른다.
- 후보는 노루 '컬러가이드'(CGI 차트, WT·MC·NU·MD·BT·DB 등 실제 칩번호)로 한정한다.
- 목표 색상과 CIEDE2000(Lab) 거리가 가깝고, 색상명에 해당 영문 키워드가 들어간 색을 우선한다.
- 이미 뽑힌 색과 너무 비슷한 색은 뒤로 밀어 24색이 서로 구분되게 한다.
"""
import json, math, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # repo-jaeilpaint/
SRC = os.path.join(ROOT, "..", "reports", "paint-colors-noroo-samhwa.json")
OUT = os.path.join(ROOT, "assets", "paint-db-lite.json")

CHARTS = ["CGI", "CVR", "NR", "TPG", "950", "600", "1200", "OTHER"]

d = json.load(open(SRC, encoding="utf-8"))
rows = []          # (brand_idx, chart_idx, code, name, hex, page)
seen = set()

for c in d["noroo"]["colors"]:
    key = ("N", c["chart"], c["code"], c["hex"])
    if key in seen:
        continue
    seen.add(key)
    rows.append((0, CHARTS.index("OTHER" if c["chart"] == "other" else c["chart"]), c["code"].strip(), c["name"].strip(), c["hex"].lstrip("#").upper(), ""))

for c in d["samhwa"]["colors"]:
    page = ""
    chart = c["chart"]
    for ch, obj in d["samhwa"]["charts"].items():
        if ch == chart:
            for cc in obj["colors"]:
                if cc["code"] == c["code"] and cc["hex"] == c["hex"]:
                    page = cc.get("page", "") or ""
                    break
            break
    key = ("S", chart, c["code"], c["hex"])
    if key in seen:
        continue
    seen.add(key)
    rows.append((1, CHARTS.index("OTHER" if chart == "other" else chart), c["code"].strip(), c["name"].strip(), c["hex"].lstrip("#").upper(), page))

# ---- 인기 스와치: 노루페인트 공식 컬러(컬러가이드 차트)에서 목표 색상별로 고른다 ----
# (표시 이름, 목표 HEX, 색상명 우선 키워드)
TARGETS = [
    ("화이트", "#F7F6F2", "white"), ("아이보리", "#F0E8D6", "ivory"), ("크림", "#F6EEDC", "cream"),
    ("베이지", "#E0D4C0", "beige"), ("샌드", "#D8C7AC", "sand"), ("오트밀", "#D3C8B3", "oat"),
    ("웜그레이", "#C9C4BC", "gray"), ("라이트그레이", "#D5D4D0", "gray"), ("미드그레이", "#A8A7A3", "gray"),
    ("차콜", "#4C4E50", "charcoal"), ("블랙", "#262626", "black"),
    ("세이지", "#B5C0AB", "sage"), ("올리브", "#8B8F6A", "olive"), ("딥그린", "#3C5949", "green"),
    ("민트", "#BFD6C9", "mint"), ("스카이", "#C2D4DE", "sky"), ("네이비", "#2C3A54", "navy"),
    ("라벤더", "#C6BED4", "lavender"), ("테라코타", "#C1735A", "terracotta"), ("브릭", "#9C5343", "brick"),
    ("머스터드", "#D8A94E", "yellow"), ("핑크", "#EBC9C2", "pink"), ("모카", "#A78C77", "mocha"),
    ("브라운", "#6F5747", "brown"),
]

def hex2lab(h):
    h = h.lstrip("#")
    r, g, b = (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))

    def lin(v):
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4

    r, g, b = lin(r), lin(g), lin(b)
    x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047
    y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883

    def f(t):
        return t ** (1 / 3) if t > 0.008856 else (7.787 * t + 16 / 116)

    fx, fy, fz = f(x), f(y), f(z)
    return (116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz))

labs = [hex2lab(r[4]) for r in rows]
CGI = CHARTS.index("CGI")
# 노루 컬러가이드(CGI) 후보만. 이름 없는 색은 인기 컬러로 쓰지 않는다.
cand = [i for i, r in enumerate(rows) if r[0] == 0 and r[1] == CGI and r[3]]

pop = []
for label, hexv, kw in TARGETS:
    tl = hex2lab(hexv)
    best, bestd = None, 1e9
    for i in cand:
        if i in pop:
            continue
        dist = math.dist(labs[i], tl)
        if kw and kw in rows[i][3].lower():
            dist -= 6.0                     # 이름이 목표 색과 맞는 색을 우선
        if pop:
            dist += 0.35 * min(math.dist(labs[i], labs[p]) for p in pop)   # 서로 비슷한 색 억제
        if dist < bestd:
            bestd, best = dist, i
    if best is None:                        # 이론상 도달하지 않지만 안전장치
        raise SystemExit("인기 컬러 후보를 찾지 못했습니다: " + label)
    pop.append(best)

out = {
    "v": 1,
    "updated": "2026-12-05",
    "brands": ["노루페인트", "삼화페인트"],
    "charts": CHARTS,
    "colors": [list(r[:5]) + ([r[5]] if r[5] else []) for r in rows],
    "pop": [{"i": i, "label": TARGETS[n][0]} for n, i in enumerate(pop)],
}

os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, separators=(",", ":"))

size = os.path.getsize(OUT)
noroo_pop = sum(1 for m in out["pop"] if rows[m["i"]][0] == 0)
print("rows", len(rows), "pop", len(out["pop"]), "size", f"{size/1024:.0f}KB")
print("noroo", sum(1 for r in rows if r[0] == 0), "samhwa", sum(1 for r in rows if r[0] == 1))
print(f"인기 컬러 노루페인트 {noroo_pop}/{len(out['pop'])}색")
for m in out["pop"]:
    r = rows[m["i"]]
    print(" ", m["label"], "|", out["brands"][r[0]], "|", r[2], "|", r[3], "| #" + r[4])
