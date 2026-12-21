"""Turns the five frames from readme-gif.mjs into docs/access.gif (captions, step dots).
   python3 demo/scripts/readme-gif-compose.py <frames-dir> docs/access.gif
Needs Pillow and the Inter font (any sans-serif works: pass its two files as extra arguments)."""
import sys
from PIL import Image, ImageDraw, ImageFont

frames_dir, out = sys.argv[1], sys.argv[2]
bold = sys.argv[3] if len(sys.argv) > 3 else "/usr/share/fonts/opentype/inter/Inter-SemiBold.otf"
regular = sys.argv[4] if len(sys.argv) > 4 else "/usr/share/fonts/opentype/inter/Inter-Regular.otf"
CAPTIONS = [
    ("access(inventory) → Active", "The software asks the agreement. The milestone isn't due yet.", (74, 201, 155), 2800),
    ("→ Grace", "Past due and unpaid: everything still works, with a warning.", (232, 178, 80), 2600),
    ("→ ReadOnly", "Grace over: editing locks. Viewing and export stay. Nothing is deleted.", (240, 110, 120), 3200),
    ("→ Active", "The client deposits: editing is back at once. Nobody re-enabled anything.", (74, 201, 155), 2800),
    ("→ Perpetual", "Delivered, approved, paid in full: the agreement can never restrict it again.", (170, 160, 255), 3600),
]
CROP, STRIP = 470, 78  # the top of the client's pane, and the caption under it
title, body, small = ImageFont.truetype(bold, 19), ImageFont.truetype(regular, 15), ImageFont.truetype(regular, 12)

frames = []
for i, (head, sub, color, _) in enumerate(CAPTIONS):
    shot = Image.open(f"{frames_dir}/{i + 1}.png").convert("RGB")
    w = shot.size[0]
    frame = Image.new("RGB", (w, CROP + STRIP), (11, 15, 26))
    frame.paste(shot.crop((0, 0, w, CROP)), (0, 0))
    d = ImageDraw.Draw(frame)
    d.line([(0, CROP), (w, CROP)], fill=(38, 46, 66), width=1)
    d.text((20, CROP + 14), head, font=title, fill=color)
    d.text((20, CROP + 44), sub, font=body, fill=(196, 204, 222))
    for k in range(len(CAPTIONS)):
        x, y = w - 20 - (len(CAPTIONS) - 1 - k) * 16, CROP + 25
        d.ellipse([x - 4, y - 4, x + 4, y + 4], fill=color if k == i else (58, 66, 88))
    d.text((w - 20 - 4 * 16 - 82, CROP + 48), "mock mode, sped up", font=small, fill=(120, 130, 152))
    frames.append(frame)
frames[0].save(out, save_all=True, append_images=frames[1:], duration=[c[3] for c in CAPTIONS], loop=0, optimize=True)
