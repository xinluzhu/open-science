# Tests for veusz_engine.py. GPL-2.0-or-later, like the engine.
#
# Run with the Python of the environment that has Veusz installed:
#   python -m unittest discover -s resources/veusz-engine/tests -v
# The engine is started as a separate process, exactly as Open-Science starts it.

import base64
import json
import os
import subprocess
import sys
import tempfile
import unittest

ENGINE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "veusz_engine.py")


def engine_env():
    env = dict(os.environ, QT_QPA_PLATFORM="offscreen")
    if sys.platform == "win32":
        env["QT_QPA_FONTDIR"] = os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts")
    return env


class Client:
    def __init__(self):
        self.p = subprocess.Popen([sys.executable, "-I", "-B", ENGINE], stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=engine_env())
        self.ready = json.loads(self.p.stdout.readline())
        self.n = 0

    def call(self, method, **params):
        self.n += 1
        self.p.stdin.write((json.dumps(dict(id=self.n, method=method, params=params)) + "\n").encode("utf-8"))
        self.p.stdin.flush()
        resp = json.loads(self.p.stdout.readline())
        assert resp["id"] == self.n, resp
        return resp

    def ok(self, method, **params):
        r = self.call(method, **params)
        if not r["ok"]:
            raise AssertionError("%s failed: %s" % (method, r["error"]))
        return r["result"]

    def close(self):
        try:
            self.call("shutdown")
        finally:
            self.p.wait(timeout=20)
            self.p.stdout.close()
            self.p.stderr.close()
            self.p.stdin.close()


def build_basic(c):
    """A graph with a log x axis, one left-step curve and a legend, in one apply call."""
    return c.ok("apply", label="build", ops=[
        dict(op="setData", name="x", values=[100, 1000, 10000, 100000]),
        dict(op="setData", name="y", values=[0, 2, 5, 1]),
        dict(op="add", parent="/page1", type="graph", name="g",
             settings={"leftMargin": "16mm", "rightMargin": "4mm", "topMargin": "12mm", "bottomMargin": "16mm"}),
        dict(op="set", path="/page1/g/x/log", value=True),
        dict(op="add", parent="/page1/g", type="xy", name="c",
             settings={"xData": "x", "yData": "y", "marker": "none", "key": "curve one"}),
        dict(op="set", path="/page1/g/c/PlotLine/steps", value="left"),
        dict(op="add", parent="/page1/g", type="key", name="legend"),
    ])


class EngineTest(unittest.TestCase):
    def setUp(self):
        self.c = Client()

    def tearDown(self):
        self.c.close()

    def test_ready_line(self):
        r = self.c.ready
        self.assertEqual(r["event"], "ready")
        self.assertEqual(r["protocol"], 1)
        self.assertIn("set", r["ops"])

    def test_new_page_size_and_empty_history(self):
        st = self.c.ok("new", page_mm=[120, 70])
        self.assertFalse(st["can_undo"])
        out = self.c.ok("outline")
        self.assertEqual(out["pages_mm"], [[120.0, 70.0]])
        self.assertEqual(out["tree"]["children"][0]["path"], "/page1")

    def test_apply_is_one_undo_step(self):
        self.c.ok("new", page_mm=[120, 70])
        res = build_basic(self.c)
        self.assertTrue(res["can_undo"])
        self.assertEqual(res["results"][2]["path"], "/page1/g")          # third op: add graph
        tree = self.c.ok("outline")["tree"]
        self.assertEqual(tree["children"][0]["children"][0]["path"], "/page1/g")
        self.c.ok("undo")
        tree = self.c.ok("outline")["tree"]
        self.assertEqual(tree["children"][0]["children"], [])      # whole build undone at once
        self.c.ok("redo")
        tree = self.c.ok("outline")["tree"]
        self.assertEqual(tree["children"][0]["children"][0]["path"], "/page1/g")

    def test_failed_batch_changes_nothing(self):
        self.c.ok("new", page_mm=[120, 70])
        build_basic(self.c)
        before = self.c.ok("schema", path="/page1/g/c")
        r = self.c.call("apply", ops=[
            dict(op="set", path="/page1/g/c/PlotLine/width", value="3pt"),
            dict(op="set", path="/page1/g/nonexistent/thing", value=1),
        ])
        self.assertFalse(r["ok"])
        self.assertEqual(r["error"]["code"], "not_found")
        after = self.c.ok("schema", path="/page1/g/c")
        width = lambda s: next(g for g in s["groups"] if g["name"] == "PlotLine")
        self.assertEqual(json.dumps(width(before)), json.dumps(width(after)))

    def test_unknown_op_and_method_are_refused(self):
        r = self.c.call("apply", ops=[dict(op="exec", code="import os")])
        self.assertFalse(r["ok"])
        self.assertEqual(r["error"]["code"], "bad_request")
        r = self.c.call("RunPython", cmd="1")
        self.assertEqual(r["error"]["code"], "bad_request")

    def test_set_from_ui_text(self):
        self.c.ok("new", page_mm=[120, 70])
        build_basic(self.c)
        self.c.ok("apply", ops=[dict(op="set", path="/page1/g/c/PlotLine/width", text="2.2pt")])
        s = self.c.ok("schema", path="/page1/g/c")
        pl = next(g for g in s["groups"] if g["name"] == "PlotLine")
        w = next(x for x in pl["settings"] if x["path"] == "PlotLine/width")
        self.assertEqual(w["text"], "2.2pt")
        steps = next(x for x in pl["settings"] if x["path"] == "PlotLine/steps")
        self.assertIn("left", steps["choices"])
        self.assertTrue(steps["closed_choice"])
        color = next(x for x in pl["settings"] if x["path"] == "PlotLine/color")
        self.assertFalse(color.get("closed_choice", False))

    def test_render_svg_and_boxes(self):
        self.c.ok("new", page_mm=[120, 70])
        build_basic(self.c)
        r = self.c.ok("render", page=0)
        self.assertTrue(r["svg"].lstrip().startswith("<?xml") or "<svg" in r["svg"][:500])
        self.assertAlmostEqual(r["page_mm"][0], 120, delta=0.2)
        g = next(b for b in r["boxes"] if b["path"] == "/page1/g" and b["box_mm"])
        self.assertEqual([round(v, 1) for v in g["box_mm"]], [16.0, 12.0, 116.0, 54.0])
        legend = next(b for b in r["boxes"] if b["path"] == "/page1/g/legend")
        self.assertIsNotNone(legend["box_mm"])

    def test_hit_finds_legend(self):
        self.c.ok("new", page_mm=[120, 70])
        build_basic(self.c)
        r = self.c.ok("render", page=0)
        x1, y1, x2, y2 = next(b for b in r["boxes"] if b["path"] == "/page1/g/legend")["box_mm"]
        h = self.c.ok("hit", page=0, x_mm=x1 + 0.75 * (x2 - x1), y_mm=(y1 + y2) / 2)
        self.assertEqual(h["path"], "/page1/g/legend")

    def test_save_open_round_trip_and_exports(self):
        self.c.ok("new", page_mm=[120, 70])
        build_basic(self.c)
        with tempfile.TemporaryDirectory() as d:
            vsz = os.path.join(d, "fig.vsz")
            self.c.ok("save", path=vsz)
            self.c.ok("new")
            self.c.ok("open", path=vsz)
            tree = self.c.ok("outline")["tree"]
            self.assertEqual(tree["children"][0]["children"][0]["path"], "/page1/g")
            for fmt in ("pdf", "svg", "png"):
                res = self.c.ok("export", path=os.path.join(d, "fig." + fmt), format=fmt, dpi=150)
                self.assertGreater(res["bytes"], 1000)
            bad = self.c.call("export", path=os.path.join(d, "fig.exe"), format="exe")
            self.assertEqual(bad["error"]["code"], "bad_request")

    def test_unsafe_document_is_refused(self):
        with tempfile.TemporaryDirectory() as d:
            vsz = os.path.join(d, "evil.vsz")
            marker = os.path.join(d, "marker.txt")
            with open(vsz, "w", encoding="utf-8") as f:
                f.write("import os\nopen(%r, 'w').write('ran')\n" % marker)
            r = self.c.call("open", path=vsz)
            self.assertFalse(r["ok"])
            self.assertFalse(os.path.exists(marker))

    def test_snapshot_png(self):
        self.c.ok("new", page_mm=[120, 70])
        build_basic(self.c)
        png = base64.b64decode(self.c.ok("snapshot", dpi=72)["png_base64"])
        self.assertEqual(png[:8], b"\x89PNG\r\n\x1a\n")


if __name__ == "__main__":
    unittest.main()
