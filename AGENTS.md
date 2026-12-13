# AGENTS.md

Instructions for automated contributors to this repository. `CLAUDE.md` describes the stack, the layout and the design system; this file adds the rules for recurring content tasks.

## Group photos (team page slideshow)

The slideshow "The lab in person." on `/team/` reads `data/group_photos.json` (newest first, one `{image, caption}` per photo) and shows each image in a 16:9 box with `object-contain`.

Every photo carries the same colour grade. The reference is `static/img/illustrations/group-photo-04.webp` (Exoplanet Group Summer Outing, July 2025): warm, faded, half-saturated, with a soft dark vignette.

Steps for a new photo:

1. Take the original from the FormingWorldsDrive shared drive, `Photos/Group Photos/<YYMMDD event>/`. Never grade a file that is already graded.
2. Crop first (the vignette sits on the final frame). Keep heads and feet in frame and drop empty ceiling and floor; aim for an aspect ratio between 4:3 and 16:9.
3. Grade, resize and encode with `python3 scripts/group_photo_filter.py <cropped file> --out-dir static/img/illustrations`, then rename the output to the next free `group-photo-NN.webp`. The script resizes to at most 1920 px wide, never upscales, and writes webp at quality 90 without metadata.
4. Add the entry at the top of `data/group_photos.json`. Each caption is unique and follows the pattern `<Event>, <Month> <YYYY>`, for example `End-of-year dinner, December 2026`.
5. Check the slide on a served preview in the light and the dark theme.

Grade parameters (sRGB values in [0, 1]; the script is the authority):

| Step | Operation | Values |
|---|---|---|
| Saturation | `z = L + s (rgb - L)`, `L` = Rec. 709 luminance | `s = 0.5016` |
| Tone curve, red | `a0 + a1 z + a2 z^2 + a3 z^3` | `0.0684, 1.3405, 0.5771, -1.0214` |
| Tone curve, green | same | `0.0407, 1.1043, 0.5335, -0.7223` |
| Tone curve, blue | same | `0.0296, 0.9206, 0.4757, -0.5018` |
| Vignette | multiply by `1 - K t^P`, `t = clip((r - R0)/(1 - R0), 0, 1)`, `r` = centre distance with corners at 1 | `R0 = 0.288, K = 0.582, P = 2.295` |

Applied to the camera original of the reference photo, the script reproduces the published file with an RMS difference of 4.6 on the 0 to 255 scale (29.6 without the grade).
