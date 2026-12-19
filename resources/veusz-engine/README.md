# veusz-engine

A headless figure engine for the Open-Science figure editor. It runs [Veusz](https://veusz.github.io/)
without a window and lets Open-Science build, edit, render and export figures through a small JSON
protocol over standard input and output.

## Licence

This folder is licensed under the **GNU General Public License, version 2 or later** (see `LICENSE`),
because the engine imports Veusz, which is GPL-2.0-or-later. Open-Science itself (Apache-2.0) does not
import or link this code: it starts `veusz_engine.py` as a separate process and exchanges JSON lines
with it. Do not copy code from this folder, or from Veusz, into the Open-Science TypeScript sources.

## Runtime

- A dedicated conda environment with Veusz from conda-forge (for example `veusz-engine`).
  PyPI only ships Veusz as source, which needs a Qt toolchain to build.
- Start the engine with `QT_QPA_PLATFORM=offscreen`. On Windows also set `QT_QPA_FONTDIR` to the
  Windows fonts folder (`%WINDIR%\Fonts`); without it the offscreen platform finds no fonts and every
  glyph is drawn as an empty box.
- Tested with Veusz 4.2.1 / Qt 6.8.1 on Windows 11 (phase-0 check) and Veusz 3.6.2 / Qt 5.15 on Linux.

## Protocol

One JSON object per line, UTF-8. The engine first writes `{"event": "ready", ...}` (versions, Qt
platform, number of fonts, allowed ops), then answers each request in order.

```json
{"id": 1, "method": "apply", "params": {"label": "thicker line", "ops": [
  {"op": "set", "path": "/page1/g/c/PlotLine/width", "text": "2.2pt"}]}}
{"id": 1, "ok": true, "result": {"results": [{"path": "/page1/g/c/PlotLine/width"}], "revision": 12,
  "can_undo": true, "can_redo": false, "pages": 1}}
```

| method | params | result |
|---|---|---|
| `hello` | | versions, Qt platform, fonts, allowed ops |
| `new` | `page_mm`, `font` | empty document with one page `/page1` |
| `open` | `path` | loads a `.vsz`; a file with unsafe commands is refused (`unsafe_document`) |
| `save` | `path` | writes a `.vsz` |
| `outline` | | widget tree, datasets, page sizes, revision, undo/redo state |
| `schema` | `path` | every setting of a widget: path, type, label, value, text, choices |
| `apply` | `ops`, `label` | applies all ops as one undo step; if one fails, none is kept |
| `undo` / `redo` | | |
| `render` | `page` | SVG of the page, page size in mm, a box per element (mm) incl. drag handles |
| `hit` | `page`, `x_mm`, `y_mm` | path of the element drawn at that point |
| `export` | `path`, `format` (pdf, svg, png, eps, jpg, tiff), `dpi`, `page` | writes the file |
| `snapshot` | `dpi`, `page` | PNG as base64 (for the agent to look at) |
| `shutdown` | | ends the process |

Edit ops (`apply`): `set` (`path` and `value`, or `text` parsed as the editor would), `add` (`parent`,
`type`, `name`, `settings`, `autoadd`), `remove`, `rename` (`path`, `name`), `move` (`path`, `parent`,
`index`), `setData` (`name`, `values`). There is no op that runs Python.

Error codes: `bad_request`, `not_found`, `invalid_value`, `unsafe_document`, `load_failed`,
`nothing_to_undo`, `nothing_to_redo`, `engine_error`.

## Tests

```
python -m unittest discover -s resources/veusz-engine/tests -v
```

Run them with the Python of the Veusz environment. Each test starts the engine as a separate
process, the same way Open-Science does.
