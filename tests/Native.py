"""Smoke-test the native WebView2 renderer against the isolated preview only."""
import json
import os
from pathlib import Path
import sys
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from Preview import ROOT, Start, serving


def main():
    report = ROOT / "docs" / "native-check.json"
    report.parent.mkdir(exist_ok=True, parents=True)
    result = {"ok": False, "title": Start.TITLE, "width": 1280, "height": 820}

    def save():
        report.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")

    def timeout():
        result["timeout"] = True
        save()
        os._exit(2)

    with serving() as (entry, url, base):
        import webview
        bridge = entry.WindowApi()
        view = webview.create_window(Start.TITLE, url, width=result["width"], height=result["height"],
                                     js_api=bridge, hidden=True, focus=False)
        bridge.attach(view)

        def verify():
            try:
                for _ in range(45):
                    current = view.evaluate_js("""(()=>({
                        title: document.title, home: !!document.querySelector('.en-hero'),
                        expected: document.querySelectorAll('.en-portrait').length,
                        art: [...document.querySelectorAll('.en-portrait img')].filter(img=>img.naturalWidth>0).length,
                        tools: document.querySelectorAll('.en-switch').length,
                        desktop: !!window.pywebview?.api
                    }))()""")
                    if current:
                        result.update(current)
                        if (current["desktop"] and current["home"] and current["tools"] == 3
                                and current["expected"] > 0 and current["art"] == current["expected"]):
                            result["ok"] = True
                            break
                    time.sleep(.3)
            except Exception as exc:
                result["error"] = type(exc).__name__
            finally:
                save()
                view.destroy()

        view.events.loaded += verify
        watchdog = threading.Timer(30, timeout)
        watchdog.daemon = True
        watchdog.start()
        try:
            webview.start(private_mode=True, storage_path=str(base / "webview"))
        finally:
            watchdog.cancel()
            save()
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
