"""Apply the group-photo colour grade used in the team page slideshow.

The grade reproduces the look of the slideshow photos imported from the
former site (reference: ``static/img/illustrations/group-photo-04.webp``,
fitted against its camera original). It has three steps, applied to sRGB
values in [0, 1]:

1. Saturation: mix each pixel with ``L = 0.2126 R + 0.7152 G + 0.0722 B``
   (Rec. 709 weights on the sRGB values), ``z = L + SATURATION * (rgb - L)``.
2. Tone curve per channel: ``out_c = a0 + a1*z + a2*z**2 + a3*z**3``
   with the coefficients in ``CURVES`` (warm, faded blacks, soft highlights).
3. Vignette: multiply by ``1 - K * t**P`` with
   ``t = clip((r - R0) / (1 - R0), 0, 1)`` and
   ``r = sqrt(((x - w/2) / (w/2))**2 + ((y - h/2) / (h/2))**2) / sqrt(2)``,
   so the vignette follows the frame's aspect ratio and ``r = 1`` at the corners.

The input is used with its stored pixel values (no ICC conversion), which is
how the parameters were fitted. Requires numpy and Pillow with WebP support.

Usage
-----
    python3 scripts/group_photo_filter.py IN [IN ...] --out-dir DIR [--width 1920]

Each input is rotated upright from its EXIF orientation, resized to at most
``--width`` pixels wide (never upscaled), graded and written as
``<stem>.webp`` at quality 90 without metadata. An existing output file is
never overwritten.
Crop the photo before grading, so the vignette sits on the final frame.
"""

import argparse
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

SATURATION = 0.5016
CURVES = np.array(
    [
        [0.0684, 1.3405, 0.5771, -1.0214],  # red
        [0.0407, 1.1043, 0.5335, -0.7223],  # green
        [0.0296, 0.9206, 0.4757, -0.5018],  # blue
    ]
)
R0, K, P = 0.288, 0.582, 2.295
LUMA = np.array([0.2126, 0.7152, 0.0722])


def grade(img):
    """Return a graded copy of an RGB image.

    Parameters
    ----------
    img : PIL.Image.Image
        Input photo, any mode convertible to RGB.

    Returns
    -------
    PIL.Image.Image
        Graded RGB image of the same size.
    """
    a = np.asarray(img.convert("RGB"), dtype=float) / 255.0
    lum = a @ LUMA
    z = lum[..., None] + SATURATION * (a - lum[..., None])
    out = np.stack([np.polyval(CURVES[c][::-1], z[..., c]) for c in range(3)], axis=-1)
    h, w = lum.shape
    yy, xx = np.mgrid[0:h, 0:w]
    r = np.hypot((xx - w / 2) / (w / 2), (yy - h / 2) / (h / 2)) / np.sqrt(2)
    t = np.clip((r - R0) / (1 - R0), 0, 1)
    out *= (1 - K * t**P)[..., None]
    return Image.fromarray((np.clip(out, 0, 1) * 255 + 0.5).astype(np.uint8))


def main():
    """Grade, resize and save each input photo as webp."""
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("inputs", nargs="+", type=Path)
    ap.add_argument("--out-dir", type=Path, required=True)
    ap.add_argument("--width", type=int, default=1920)
    args = ap.parse_args()
    args.out_dir.mkdir(parents=True, exist_ok=True)
    for path in args.inputs:
        dest = args.out_dir / f"{path.stem}.webp"
        if dest.exists():
            raise SystemExit(f"{dest} exists; choose another --out-dir")
        img = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
        if img.width > args.width:
            img = img.resize(
                (args.width, round(img.height * args.width / img.width)),
                Image.LANCZOS,
            )
        grade(img).save(dest, quality=90, method=6)
        print(dest)


if __name__ == "__main__":
    main()
