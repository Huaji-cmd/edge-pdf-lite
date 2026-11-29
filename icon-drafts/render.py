import subprocess, os, sys
from PIL import Image

BASE = os.path.dirname(os.path.abspath(__file__))
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"

def render(svg_name):
    svg = os.path.join(BASE, svg_name + ".svg")
    png = os.path.join(BASE, svg_name + "-1024.png")
    subprocess.run([
        EDGE, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
        "--window-size=1024,1024", "--default-background-color=00000000",
        "--screenshot=" + png, "file:///" + svg.replace("\\", "/"),
    ], capture_output=True)
    return png

def sizes(png, name):
    im = Image.open(png).convert("RGBA")
    out = {}
    for s in (512, 256, 128, 64, 48, 32, 16):
        r = im.resize((s, s), Image.LANCZOS)
        p = os.path.join(BASE, f"{name}-{s}.png")
        r.save(p)
        out[s] = r
    return out

def sheet(images, name):
    bg = (34, 36, 41, 255)
    pad = 24
    W = 1024
    H = 260
    canvas = Image.new("RGBA", (W, H), bg)
    x = pad
    for s in (128, 64, 48, 32, 16):
        im = images[s]
        canvas.alpha_composite(im, (x, (H - s) // 2))
        x += s + pad
    # 同一张 128 放在浅色底上，检查浅色环境
    light = Image.new("RGBA", (H - 2 * pad, H - 2 * pad), (237, 237, 240, 255))
    light.alpha_composite(images[128], ((H - 2 * pad - 128) // 2, (H - 2 * pad - 128) // 2))
    canvas.alpha_composite(light, (W - pad - light.width, pad))
    p = os.path.join(BASE, f"{name}-sheet.png")
    canvas.save(p)
    return p

for svg_name in sys.argv[1:]:
    png = render(svg_name)
    ims = sizes(png, svg_name)
    print(sheet(ims, svg_name))
