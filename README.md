# Selvage

A quilt planner for the phone. Design a quilt from blocks, see it in your own fabrics, and get the cutting, yardage and piecing worked out with seam allowances added.

Open it in Safari, tap Share, then **Add to Home Screen**. It works offline after the first visit and saves everything on the phone.

## What it does

- **Design:** place blocks on the quilt grid, tap a block to turn it, paint any piece, mirror, recolor, alternate two blocks, turn patterns, or mix fabrics in a scrappy fill. Undo and redo.
- **Blocks:** 17 traditional blocks (half-square triangles, hourglass, flying geese, nine-patch, log cabin, stars and more) plus your own, drawn on a grid with squares, rectangles, half and quarter-square triangles and geese.
- **Fabrics:** take a photo of a fabric to see it in the quilt, or pick a solid. Pinch to zoom and drag to crop the photo to one repeat, and set how many inches the square covers, so the print shows at its true scale. Note how much you have, and the app warns when you're short. Value check shows the quilt in gray and flags fabrics that are too close in value.
- **Size and finishing:** bed size presets, sashing with cornerstones, any number of borders, binding, backing and batting.
- **On point:** turn the layout 45° in Size and finishing. Selvage adds the side setting triangles (cut from squares cut twice on the diagonals, so the straight grain runs along the quilt's edge) and the four corner triangles, sizes them for your seam allowance with a little extra to trim, and puts them in the cutting plan, yardage and pattern.
- **Cut:** yardage for every fabric with a cushion, a cutting plan grouped into strips across the fabric width with tick boxes, and the full cut list. Seam allowance, usable width and cushion are settings (¼″ by default).
- **Pattern:** a printable pattern with the quilt picture, fabric requirements, cutting, numbered block diagrams with piecing steps, and how to put the quilt together. Print or save as PDF.
- **Quilts:** keep several quilts, copy one, and save or load a backup file.

## Files

`index.html`, `style.css`, `model.js` (all the quilt math), `app.js` (screens), `sw.js` (offline), `manifest.webmanifest`, `icons/`.

## Tests

```
node tests/model_test.js
JSDOM=/path/to/node_modules/jsdom node tests/ui_test.js
```
