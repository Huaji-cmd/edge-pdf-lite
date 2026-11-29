"""按尺寸装不同的图拼出 icon.ico。

为什么不是一份图等比缩放：白纸在方块里只占 36%~40%，缩到 24/32px 就成了一小块白，
黄条只剩 2px。大尺寸要留白和细节，小尺寸要放大和加粗 —— 这是两套视觉，不是一套的缩放。

  icon-A-dark-1024.png     大尺寸用（64 及以上）
  icon-A-compact-1024.png  小尺寸用（16/24/32/48：纸面放大、字块加粗、去掉细碎细节）

只依赖 Pillow。改完图标跑一次本脚本，再 `touch build.rs` 重新构建。

  python icon-drafts/build-icons.py
"""
import struct
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
DRAFTS = ROOT / 'icon-drafts'
ICONS = ROOT / 'src-tauri' / 'icons'

SMALL = DRAFTS / 'icon-A-compact-1024.png'
LARGE = DRAFTS / 'icon-A-dark-1024.png'

# (尺寸, 用哪张源图)
PLAN = [
    (16, SMALL), (24, SMALL), (32, SMALL), (48, SMALL),
    (64, LARGE), (256, LARGE),
]


def at(src: Path, size: int) -> Image.Image:
    im = Image.open(src).convert('RGBA')
    return im.resize((size, size), Image.LANCZOS)


def build_ico(path: Path) -> None:
    blobs = []
    for size, src in PLAN:
        tmp = DRAFTS / f'_tmp-{size}.png'
        at(src, size).save(tmp, 'PNG')
        blobs.append((size, tmp.read_bytes()))

    header = struct.pack('<HHH', 0, 1, len(blobs))
    offset = 6 + 16 * len(blobs)
    dirs = b''
    for size, data in blobs:
        dirs += struct.pack(
            '<BBBBHHII',
            size if size < 256 else 0,
            size if size < 256 else 0,
            0, 0, 1, 32, len(data), offset,
        )
        offset += len(data)
    path.write_bytes(header + dirs + b''.join(d for _, d in blobs))
    for size, _ in PLAN:
        (DRAFTS / f'_tmp-{size}.png').unlink(missing_ok=True)
    print(f'icon.ico: {[(s, "compact" if src == SMALL else "full") for s, src in PLAN]}')


def main() -> None:
    build_ico(ICONS / 'icon.ico')

    # 平铺的 PNG：Tauri 的 bundle.icon 与窗口图标会读这些
    at(SMALL, 32).save(ICONS / '32x32.png')          # 32px 是任务栏最常见的一档
    at(LARGE, 64).save(ICONS / '64x64.png')
    at(LARGE, 128).save(ICONS / '128x128.png')
    at(LARGE, 256).save(ICONS / '128x128@2x.png')
    at(LARGE, 512).save(ICONS / 'icon.png')
    print('已更新 32/64/128/256/512 平铺 PNG（32 用紧凑版，其余用完整版）')


if __name__ == '__main__':
    main()
