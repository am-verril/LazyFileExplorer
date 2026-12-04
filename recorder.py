"""Screen recorder: captures the primary monitor at ~12fps to .mp4.
Run: python recorder.py OUT.mp4 [duration_sec]
Stops early when the file .stop-recording exists.
"""
import sys, os, time
import mss
import cv2
import numpy as np
import imageio.v2 as iio

OUT = sys.argv[1]
DUR = float(sys.argv[2]) if len(sys.argv) > 2 else 60
FPS = 12
STOP = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.stop-recording')
if os.path.exists(STOP):
    os.remove(STOP)

with mss.mss() as s:
    mon = s.monitors[1]
    region = {"left": mon["left"], "top": mon["top"],
              "width": mon["width"], "height": mon["height"]}

writer = None
resize_to = None
t0 = time.time()
frames = 0
try:
    while time.time() - t0 < DUR:
        if os.path.exists(STOP):
            break
        with mss.mss() as s:
            img = np.array(s.grab(region))[:, :, :3]  # RGB
        if writer is None:
            h, w = img.shape[:2]
            scale = min(1.0, 1600.0 / w)
            resize_to = (int(w * scale), int(h * scale))
            writer = iio.get_writer(OUT, fps=FPS, codec='libx264',
                                    quality=7, macro_block_size=16,
                                    pixelformat='yuv420p')
        frame = cv2.resize(img, resize_to) if (img.shape[1], img.shape[0]) != resize_to else img
        writer.append_data(frame)  # imageio expects RGB
        frames += 1
        time.sleep(1.0 / FPS)
finally:
    if writer is not None:
        writer.close()
print("recorded", frames, "frames ->", OUT, os.path.getsize(OUT), "bytes")
