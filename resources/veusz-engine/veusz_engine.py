# veusz-engine: a headless figure engine for Open-Science, built on Veusz.
#
# Copyright (C) 2026 the Open-Science figure-editor contributors.
#
# This program is free software; you can redistribute it and/or modify it under the terms of
# the GNU General Public License as published by the Free Software Foundation; either version 2
# of the License, or (at your option) any later version. It imports Veusz (GPL-2.0-or-later)
# and runs as a separate process; Open-Science talks to it only through the JSON protocol
# below. See LICENSE and README.md in this folder.
"""Headless Veusz engine speaking JSON lines over stdin/stdout.

Protocol (one JSON object per line, UTF-8):
  request   {"id": <int|str>, "method": "<name>", "params": {...}}
  response  {"id": ..., "ok": true, "result": {...}}
            {"id": ..., "ok": false, "error": {"code": "<code>", "message": "..."}}
On start the engine writes one line {"event": "ready", ...} before reading requests.

Methods: hello, new, open, save, outline, schema, apply, undo, redo, render, hit, export,
snapshot, shutdown. Only the edit operations listed in OPS are accepted; there is no way to
run arbitrary Python, and documents are loaded with Veusz's own safety check (a .vsz that
contains unsafe commands is refused).

Start it with QT_QPA_PLATFORM=offscreen. On Windows also set QT_QPA_FONTDIR to the Windows
fonts folder: without it the offscreen platform finds no fonts and every glyph is drawn as a box.
"""

import base64
import io
import json
import os
import sys
import tempfile
import traceback

PROTOCOL = 1
SVG_DPI = 960.0      # internal SVG resolution; Veusz writes the file at 96 dpi (scale 0.1)
HIT_DPI = 96.0       # hit-testing resolution: a 7 px probe is about 1.9 mm on the page
MM_PER_IN = 25.4
OPS = ("set", "add", "remove", "rename", "move", "setData")


class EngineError(Exception):
    def __init__(self, code, message):
        Exception.__init__(self, message)
        self.code = code


def _protocol_stream():
    """Keep the real stdout for protocol lines; send anything else printed to stderr."""
    fd = os.dup(1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    return os.fdopen(fd, "w", encoding="utf-8", newline="\n")


def _jsonable(v):
    if isinstance(v, (str, int, float, bool)) or v is None:
        return v
    if isinstance(v, (list, tuple)):
        return [_jsonable(x) for x in v]
    if isinstance(v, dict):
        return {str(k): _jsonable(x) for k, x in v.items()}
    try:
        return float(v)
    except Exception:
        return str(v)


class Engine:
    def __init__(self):
        from veusz import qtall as qt
        self.qt = qt
        self.app = qt.QApplication.instance() or qt.QApplication(["veusz-engine"])
        # registering widget, setting and import types happens on import
        from veusz import setting, widgets, dataimport, document  # noqa: F401
        from veusz.document import operations, painthelper, svg_export
        from veusz import utils
        self.document_mod = document
        self.setting_mod = setting
        self.operations = operations
        self.painthelper = painthelper
        self.svg_export = svg_export
        self.utils = utils
        self.doc = None
        self.ci = None
        self._hit_cache = None   # (changeset, page, PaintHelper)
        self.new({})

    # ---------------------------------------------------------------- helpers
    def _fonts(self):
        qt = self.qt
        try:
            fams = list(qt.QFontDatabase.families())
        except TypeError:
            fams = list(qt.QFontDatabase().families())
        return dict(families=len(fams), arial=qt.QFontInfo(qt.QFont("Arial")).family())

    def _widget(self, path):
        try:
            w = self.doc.resolveWidgetPath(None, path)
        except Exception:
            w = None
        if w is None:
            raise EngineError("not_found", "No widget at %s" % path)
        return w

    def _setting(self, path):
        try:
            s = self.doc.resolveSettingPath(None, path)
        except Exception:
            s = None
        if s is None:
            raise EngineError("not_found", "No setting at %s" % path)
        return s

    def _state(self):
        d = self.doc
        return dict(revision=d.changeset, can_undo=d.canUndo(), can_redo=d.canRedo(),
                    pages=d.getNumberPages())

    def _page_mm(self, page):
        w, h = self.doc.pageSize(page, dpi=(MM_PER_IN, MM_PER_IN), integer=False)
        return [round(w, 3), round(h, 3)]

    def _paint(self, page, dpi):
        size = self.doc.pageSize(page, dpi=(dpi, dpi), integer=False)
        ph = self.painthelper.PaintHelper(self.doc, size, dpi=(dpi, dpi))
        self.doc.paintTo(ph, page)
        return ph

    def _boxes(self, ph, dpi):
        k = MM_PER_IN / dpi
        mm = lambda vals: [round(v * k, 3) for v in vals]
        out = []
        for (w, layer), st in ph.states.items():
            if st.bounds is None:
                continue
            handles = []
            for c in st.cgis or []:
                posn, dims = getattr(c, "posn", None), getattr(c, "dims", None)
                box = None
                if dims is not None and posn is not None and len(posn) == 2:
                    box = [posn[0], posn[1], posn[0] + dims[0], posn[1] + dims[1]]
                elif posn is not None and len(posn) == 4:
                    box = list(posn)
                handles.append(dict(kind=type(c).__name__, mm=mm(box) if box else None))
            area = mm(st.bounds)
            box = next((h["mm"] for h in handles if h["mm"]), None)
            out.append(dict(path=w.path, type=w.typename, layer=layer, area_mm=area,
                            box_mm=box, handles=handles))
        return out

    # ---------------------------------------------------------------- methods
    def hello(self, p):
        return dict(protocol=PROTOCOL, veusz=self.utils.version(),
                    qt=getattr(self.qt, "QT_VERSION_STR", "?"),
                    qt_platform=self.qt.QGuiApplication.platformName(),
                    fonts=self._fonts(), ops=list(OPS))

    def new(self, p):
        w_mm, h_mm = p.get("page_mm", [183.0, 120.0])
        self.doc = self.document_mod.Document()
        self.ci = self.document_mod.CommandInterpreter(self.doc).interface
        self.ci.Set("width", "%gmm" % float(w_mm))
        self.ci.Set("height", "%gmm" % float(h_mm))
        if p.get("font"):
            self.ci.Set("StyleSheet/Font/font", str(p["font"]))
        self.ci.Add("page", name="page1", autoadd=False)
        # a new document starts with an empty history: the set-up is not an undoable edit
        self.doc.historyundo, self.doc.historyredo = [], []
        self._hit_cache = None
        return self._state()

    def open(self, p):
        path = p["path"]
        doc = self.document_mod.Document()
        try:
            doc.load(path, mode="vsz", callbackunsafe=None)   # None: refuse unsafe commands
        except Exception as e:
            msg = str(e)
            code = "unsafe_document" if "nsafe" in msg else "load_failed"
            raise EngineError(code, "Could not open %s: %s" % (path, msg))
        self.doc = doc
        self.ci = self.document_mod.CommandInterpreter(doc).interface
        self._hit_cache = None
        return self._state()

    def save(self, p):
        path = p["path"]
        self.doc.save(path, mode="vsz")
        return dict(path=path, bytes=os.path.getsize(path), **self._state())

    def outline(self, p):
        def node(w):
            return dict(path=w.path, type=w.typename, name=w.name,
                        children=[node(c) for c in w.children])
        datasets = []
        for name in sorted(self.doc.data):
            ds = self.doc.data[name]
            try:
                n = len(ds.data) if getattr(ds, "data", None) is not None else None
            except TypeError:
                n = None
            datasets.append(dict(name=name, kind=type(ds).__name__, n=n))
        pages = [self._page_mm(i) for i in range(self.doc.getNumberPages())]
        return dict(tree=node(self.doc.basewidget), datasets=datasets, pages_mm=pages, **self._state())

    def schema(self, p):
        w = self._widget(p["path"])

        def walk(settings, prefix):
            items = []
            for s in settings.getSettingList():
                entry = dict(path=prefix + s.name, type=type(s).__name__,
                             label=getattr(s, "usertext", "") or s.name,
                             descr=getattr(s, "descr", ""), text=s.toUIText(),
                             reference=s.isReference())
                try:
                    entry["value"] = _jsonable(s.get())
                except Exception:
                    entry["value"] = None
                choices = getattr(s, "vallist", None)
                if choices:
                    entry["choices"] = _jsonable(list(choices))
                    # Choice and its subclasses take only listed values; ChoiceOrMore (colours,
                    # sizes) also takes free text.
                    entry["closed_choice"] = isinstance(s, self.setting_mod.Choice)
                items.append(entry)
            groups = []
            for g in settings.getSettingsList():
                groups.append(dict(name=g.name, label=getattr(g, "usertext", "") or g.name,
                                   settings=walk(g, prefix + g.name + "/")["settings"],
                                   groups=walk(g, prefix + g.name + "/")["groups"]))
            return dict(settings=items, groups=groups)
        out = walk(w.settings, "")
        out.update(path=w.path, type=w.typename)
        return out

    def _apply_one(self, op):
        ci, kind = self.ci, op.get("op")
        if kind == "set":
            s = self._setting(op["path"])
            if "text" in op:
                try:
                    val = s.fromUIText(op["text"])
                except Exception as e:
                    raise EngineError("invalid_value", "%s: %s" % (op["path"], e))
            else:
                val = op["value"]
            try:
                ci.Set(op["path"], val)
            except Exception as e:
                raise EngineError("invalid_value", "%s: %s" % (op["path"], e))
            return dict(path=op["path"])
        if kind == "add":
            parent = self._widget(op["parent"])
            ci.To(parent.path)
            kw = dict(autoadd=bool(op.get("autoadd", True)))
            if op.get("name"):
                kw["name"] = op["name"]
            name = ci.Add(op["type"], **kw)
            path = parent.path.rstrip("/") + "/" + name
            for rel, val in (op.get("settings") or {}).items():
                ci.Set(path + "/" + rel, val)
            return dict(path=path)
        if kind == "remove":
            self._widget(op["path"])
            ci.Remove(op["path"])
            return dict(path=op["path"])
        if kind == "rename":
            w = self._widget(op["path"])
            ci.Rename(op["path"], op["name"])
            return dict(path=w.path)
        if kind == "move":
            self._widget(op["path"])
            parent = op.get("parent") or self._widget(op["path"]).parent.path
            self.doc.applyOperation(self.operations.OperationWidgetMove(op["path"], parent, int(op["index"])))
            return dict(path=self._widget(parent).path)
        if kind == "setData":
            vals = op["values"]
            if not isinstance(vals, list):
                raise EngineError("invalid_value", "setData values must be a list")
            ci.SetData(op["name"], vals)
            return dict(name=op["name"])
        raise EngineError("bad_request", "Unknown op %r" % kind)

    def apply(self, p):
        ops = p.get("ops")
        if not isinstance(ops, list) or not ops:
            raise EngineError("bad_request", "apply needs a non-empty list of ops")
        for op in ops:
            if not isinstance(op, dict) or op.get("op") not in OPS:
                raise EngineError("bad_request", "Unknown op %r" % (op.get("op") if isinstance(op, dict) else op))
        engine, results = self, []
        operations = self.operations

        class Batch(operations.OperationMultiple):
            """All ops of one apply call: one undo step, all or nothing."""

            def __init__(self):
                operations.OperationMultiple.__init__(self, [], descr=str(p.get("label") or "edit"))
                self.first = True

            def do(self, document):
                if not self.first:                      # redo
                    return operations.OperationMultiple.do(self, document)
                document.batchHistory(self)
                try:
                    for op in ops:
                        results.append(engine._apply_one(op))
                except Exception:
                    document.batchHistory(None)
                    for done in self.operations[::-1]:  # roll back what already ran
                        done.undo(document)
                    raise
                document.batchHistory(None)
                self.first = False

        self.doc.applyOperation(Batch())
        return dict(results=results, **self._state())

    def undo(self, p):
        if not self.doc.canUndo():
            raise EngineError("nothing_to_undo", "Nothing to undo")
        self.doc.undoOperation()
        return self._state()

    def redo(self, p):
        if not self.doc.canRedo():
            raise EngineError("nothing_to_redo", "Nothing to redo")
        self.doc.redoOperation()
        return self._state()

    def render(self, p):
        page = int(p.get("page", 0))
        if not 0 <= page < self.doc.getNumberPages():
            raise EngineError("not_found", "No page %d" % page)
        ph = self._paint(page, SVG_DPI)
        buf = io.StringIO()
        w_in, h_in = ph.pagesize[0] / SVG_DPI, ph.pagesize[1] / SVG_DPI
        dev = self.svg_export.SVGPaintDevice(buf, w_in, h_in, writetextastext=bool(p.get("text_as_text")),
                                             dpi=SVG_DPI * 0.1, scale=0.1)
        painter = self.qt.QPainter(dev)
        painter.setClipRect(self.qt.QRectF(self.qt.QPointF(0, 0), self.qt.QPointF(*ph.pagesize)))
        painter.save()
        ph.renderToPainter(painter)
        painter.restore()
        painter.end()
        return dict(page=page, page_mm=[round(w_in * MM_PER_IN, 3), round(h_in * MM_PER_IN, 3)],
                    svg=buf.getvalue(), boxes=self._boxes(ph, SVG_DPI), **self._state())

    def hit(self, p):
        page = int(p.get("page", 0))
        key = (self.doc.changeset, page)
        if self._hit_cache is None or self._hit_cache[0] != key:
            self._hit_cache = (key, self._paint(page, HIT_DPI))
        ph = self._hit_cache[1]
        k = HIT_DPI / MM_PER_IN
        w = ph.identifyWidgetAtPoint(float(p["x_mm"]) * k, float(p["y_mm"]) * k)
        return dict(path=w.path if w is not None else None, type=w.typename if w is not None else None)

    def export(self, p):
        path, fmt = p["path"], str(p.get("format") or os.path.splitext(p["path"])[1].lstrip(".")).lower()
        if fmt not in ("pdf", "svg", "png", "eps", "jpg", "tiff"):
            raise EngineError("bad_request", "Unsupported format %s" % fmt)
        if not path.lower().endswith("." + fmt):
            raise EngineError("bad_request", "File name must end with .%s" % fmt)
        kw = {}
        if fmt in ("png", "jpg", "tiff"):
            kw["dpi"] = int(p.get("dpi", 300))
        if "page" in p:
            kw["page"] = [int(p["page"])]
        self.ci.Export(path, **kw)
        return dict(path=path, bytes=os.path.getsize(path))

    def snapshot(self, p):
        fd, tmp = tempfile.mkstemp(suffix=".png")
        os.close(fd)
        try:
            self.ci.Export(tmp, dpi=int(p.get("dpi", 110)), page=[int(p.get("page", 0))])
            data = open(tmp, "rb").read()
        finally:
            try:
                os.remove(tmp)
            except OSError:
                pass
        return dict(png_base64=base64.b64encode(data).decode("ascii"), **self._state())


METHODS = ("hello", "new", "open", "save", "outline", "schema", "apply", "undo", "redo",
           "render", "hit", "export", "snapshot")


def main():
    out = _protocol_stream()

    def send(obj):
        out.write(json.dumps(obj, ensure_ascii=False, default=str) + "\n")
        out.flush()

    try:
        engine = Engine()
    except Exception:
        send(dict(event="failed", error=traceback.format_exc()[-2000:]))
        return 1
    send(dict(event="ready", **engine.hello({})))
    stdin = sys.stdin.buffer
    while True:
        line = stdin.readline()
        if not line:
            return 0
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            req = json.loads(line.decode("utf-8"))
            rid = req.get("id")
            method = req.get("method")
            if method == "shutdown":
                send(dict(id=rid, ok=True, result={}))
                return 0
            if method not in METHODS:
                raise EngineError("bad_request", "Unknown method %r" % method)
            params = req.get("params") or {}
            if not isinstance(params, dict):
                raise EngineError("bad_request", "params must be an object")
            send(dict(id=rid, ok=True, result=getattr(engine, method)(params)))
        except EngineError as e:
            send(dict(id=rid, ok=False, error=dict(code=e.code, message=str(e))))
        except KeyError as e:
            send(dict(id=rid, ok=False, error=dict(code="bad_request", message="Missing parameter %s" % e)))
        except Exception as e:
            sys.stderr.write(traceback.format_exc())
            send(dict(id=rid, ok=False, error=dict(code="engine_error", message="%s: %s" % (type(e).__name__, e))))


if __name__ == "__main__":
    sys.exit(main())
