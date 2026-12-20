# One picture and one text per query: every pooled hit as a tile (its frame at the peak) with a letter, and what is said there.
import json, os, subprocess, string
from PIL import Image, ImageDraw, ImageFont
pool = json.load(open("work/pool.json"))
ext = {"natal": "mp4", "v05": "webm", "v12": "webm", "skate": "webm", "duo": "mp4"}
words = {a: json.load(open(f"../cmp/work/{a}.words.json"))["words"] for a in ext}
os.makedirs("work/judge", exist_ok=True); os.makedirs("work/frames", exist_ok=True)
font = ImageFont.load_default(size=30)
def frame(asset, t):
    f = f"work/frames/{asset}-{t:.1f}.jpg"
    if not os.path.exists(f):
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{max(0, t):.2f}", "-i", f"../cmp/videos/{asset}.{ext[asset]}", "-frames:v", "1", "-vf", "scale=-2:360", "-q:v", "5", f], check=False)
    return f
letters = string.ascii_uppercase + string.ascii_lowercase
for p in pool:
    tiles = []; lines = [f"QUERY: {p['q']}", ""]
    for i, it in enumerate(p["items"]):
        it["letter"] = letters[i]
        try: im = Image.open(frame(it["asset"], it["peak"])).convert("RGB")
        except Exception: im = Image.new("RGB", (640, 360), (40, 40, 40))
        d = ImageDraw.Draw(im); d.rectangle([0, 0, 40, 38], fill=(0, 0, 0)); d.text((6, 1), letters[i], fill=(255, 255, 0), font=font)
        tiles.append(im)
        said = " ".join(w["text"] for w in words[it["asset"]] if w["end"] > it["start"] - 0.5 and w["start"] < it["end"] + 0.5)
        said = " ".join(said.split()[:70])
        lines.append(f"{letters[i]}: {it['end'] - it['start']:.0f} s long. Said there: \"{said}\"" if said else f"{letters[i]}: {it['end'] - it['start']:.0f} s long. Nothing is said there.")
    cols = 3; rows = (len(tiles) + cols - 1) // cols
    W = max(t.width for t in tiles); sheet = Image.new("RGB", (cols * W, rows * 360), (20, 20, 20))
    for i, t in enumerate(tiles): sheet.paste(t, ((i % cols) * W + (W - t.width) // 2, (i // cols) * 360))
    sheet.save(f"work/judge/q{p['qi']:03d}.jpg", quality=80)
    open(f"work/judge/q{p['qi']:03d}.txt", "w", encoding="utf-8").write("\n".join(lines) + "\n")
json.dump(pool, open("work/pool.json", "w"), indent=1, ensure_ascii=False)
print("sheets", len(pool))
