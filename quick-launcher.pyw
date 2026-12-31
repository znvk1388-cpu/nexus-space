# -*- coding: utf-8 -*-
"""星枢 · Windows 全局快捷键悬浮搜索窗（零第三方依赖）

默认全局快捷键：Ctrl + Alt + K
功能：
  - 任意界面呼出深海天文台风格极简悬浮搜索条，实时检索星枢全部项目、成品、笔记与 AI 工具
  - 输入 `+ 你的想法` 后回车，直接写入星枢本地 SQLite 知识库
  - 回车或双击：打开本地文件夹/成品、打开网页、或跳转星枢控制台
  - 支持 `--check` 参数执行无界面连通性自检
"""

import ctypes
import ctypes.wintypes as wintypes
import json
import sys
import threading
import tkinter as tk
import urllib.parse
import urllib.request
import webbrowser

API_BASE = "http://127.0.0.1:3721"
MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
VK_K = 0x4B
HOTKEY_ID = 0x4E58  # "NX"
WM_HOTKEY = 0x0312

_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def api_get(path, timeout=2.5):
    req = urllib.request.Request(f"{API_BASE}{path}", method="GET")
    with _OPENER.open(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def api_post(path, payload, timeout=3.0):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        f"{API_BASE}{path}",
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with _OPENER.open(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


class NexusQuickLauncher:
    def __init__(self):
        self.root = tk.Tk()
        self.root.title("星枢 · 全局搜索")
        self.root.overrideredirect(True)
        self.root.attributes("-topmost", True)
        self.root.configure(bg="#E6A85C")  # 1px 琥珀金外框

        self.width = 640
        self.height = 420
        sw = self.root.winfo_screenwidth()
        sh = self.root.winfo_screenheight()
        x = (sw - self.width) // 2
        y = max(90, int(sh * 0.16))
        self.root.geometry(f"{self.width}x{self.height}+{x}+{y}")

        inner = tk.Frame(self.root, bg="#0B121D")
        inner.pack(fill="both", expand=True, padx=1, pady=1)

        head = tk.Frame(inner, bg="#0B121D")
        head.pack(fill="x", padx=16, pady=(14, 8))

        tk.Label(
            head,
            text="星枢 · 速搜（Ctrl+Alt+K）  |  输入 `+ 笔记内容` 直接速记",
            bg="#0B121D",
            fg="#93A6BD",
            font=("Microsoft YaHei UI", 9),
        ).pack(side="left")

        close_btn = tk.Label(
            head, text="×", bg="#0B121D", fg="#93A6BD",
            font=("Microsoft YaHei UI", 13), cursor="hand2"
        )
        close_btn.pack(side="right")
        close_btn.bind("<Button-1>", lambda _e: self.hide())

        self.query_var = tk.StringVar()
        self.entry = tk.Entry(
            inner,
            textvariable=self.query_var,
            bg="#070D17",
            fg="#EDF2F7",
            insertbackground="#E6A85C",
            relief="flat",
            font=("Microsoft YaHei UI", 13),
        )
        self.entry.pack(fill="x", padx=16, pady=(0, 8), ipady=8)

        self.status_var = tk.StringVar(value="输入关键词搜索项目、成品、笔记或工具...")
        tk.Label(
            inner,
            textvariable=self.status_var,
            bg="#0B121D",
            fg="#64C8E8",
            anchor="w",
            font=("Microsoft YaHei UI", 9),
        ).pack(fill="x", padx=16, pady=(0, 4))

        self.listbox = tk.Listbox(
            inner,
            bg="#0B121D",
            fg="#EDF2F7",
            selectbackground="#233349",
            selectforeground="#E6A85C",
            activestyle="none",
            relief="flat",
            highlightthickness=0,
            font=("Microsoft YaHei UI", 10),
        )
        self.listbox.pack(fill="both", expand=True, padx=16, pady=(0, 14))

        self.items = []
        self.debounce_id = None
        self.visible = True

        self.entry.bind("<KeyRelease>", self._on_key_release)
        self.entry.bind("<Return>", self._on_activate)
        self.entry.bind("<Escape>", lambda _e: self.hide())
        self.entry.bind("<Down>", self._move_down)
        self.entry.bind("<Up>", self._move_up)
        self.listbox.bind("<Double-Button-1>", self._on_activate)
        self.listbox.bind("<Return>", self._on_activate)
        self.listbox.bind("<Escape>", lambda _e: self.hide())
        self.root.bind("<FocusOut>", self._on_focus_out)

        self.refresh_results("")
        self.entry.focus_force()
        self._start_hotkey_listener()

    def _start_hotkey_listener(self):
        def worker():
            user32 = ctypes.windll.user32
            if not user32.RegisterHotKey(None, HOTKEY_ID, MOD_CONTROL | MOD_ALT, VK_K):
                self.root.after(0, lambda: self.status_var.set("提示：Ctrl+Alt+K 已被其他软件占用，浮窗仍可直接使用"))
                return
            msg = wintypes.MSG()
            while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) != 0:
                if msg.message == WM_HOTKEY and msg.wParam == HOTKEY_ID:
                    self.root.after(0, self.toggle)
                user32.TranslateMessage(ctypes.byref(msg))
                user32.DispatchMessageW(ctypes.byref(msg))
            user32.UnregisterHotKey(None, HOTKEY_ID)

        t = threading.Thread(target=worker, daemon=True)
        t.start()

    def show(self):
        self.visible = True
        self.root.deiconify()
        self.root.lift()
        self.root.attributes("-topmost", True)
        self.entry.focus_force()
        self.entry.selection_range(0, tk.END)
        self.refresh_results(self.query_var.get().strip())

    def hide(self):
        self.visible = False
        self.root.withdraw()

    def toggle(self):
        if self.visible:
            self.hide()
        else:
            self.show()

    def _on_focus_out(self, _event):
        self.root.after(120, self._check_hide_if_unfocused)

    def _check_hide_if_unfocused(self):
        if self.visible and self.root.focus_displayof() is None:
            self.hide()

    def _move_down(self, _event):
        if not self.items:
            return "break"
        sel = self.listbox.curselection()
        idx = (sel[0] + 1) % len(self.items) if sel else 0
        self.listbox.selection_clear(0, tk.END)
        self.listbox.selection_set(idx)
        self.listbox.see(idx)
        return "break"

    def _move_up(self, _event):
        if not self.items:
            return "break"
        sel = self.listbox.curselection()
        idx = (sel[0] - 1) % len(self.items) if sel else len(self.items) - 1
        self.listbox.selection_clear(0, tk.END)
        self.listbox.selection_set(idx)
        self.listbox.see(idx)
        return "break"

    def _on_key_release(self, event):
        if event.keysym in ("Up", "Down", "Return", "Escape"):
            return
        if self.debounce_id:
            self.root.after_cancel(self.debounce_id)
        self.debounce_id = self.root.after(120, lambda: self.refresh_results(self.query_var.get().strip()))

    def refresh_results(self, q):
        if q.startswith("+ ") and len(q) > 2:
            self.items = [{"type": "quick_note", "text": q[2:].strip()}]
            self.listbox.delete(0, tk.END)
            self.listbox.insert(tk.END, f"✦ 速记写入 Obsidian 收集箱：{q[2:].strip()}")
            self.listbox.selection_set(0)
            self.status_var.set("回车优先写入 Obsidian 01-收集箱/ 并记日志（未配置则存本地库）")
            return

        def fetch():
            try:
                encoded = urllib.parse.quote(q)
                data = api_get(f"/api/search?q={encoded}&limit=16")
                results = data.get("results", [])
                self.root.after(0, lambda: self._render_items(results, q))
            except Exception:
                self.root.after(0, self._render_offline)

        threading.Thread(target=fetch, daemon=True).start()

    def _render_offline(self):
        self.items = [{"type": "open_web", "url": API_BASE}]
        self.listbox.delete(0, tk.END)
        self.listbox.insert(tk.END, "本地星枢服务未启动，请先双击「一键启动.bat」")
        self.status_var.set(f"无法连接 {API_BASE}")

    def _render_items(self, results, q):
        self.items = results
        self.listbox.delete(0, tk.END)
        type_map = {"project": "项目", "note": "笔记", "vault": "Obsidian", "bookmark": "工具", "deliverable": "成品"}
        for r in results:
            label = type_map.get(r.get("type"), "条目")
            self.listbox.insert(tk.END, f"[{label}] {r.get('title', '')}   ·   {r.get('subtitle', '')}")
        if results:
            self.listbox.selection_set(0)
        self.status_var.set(f"命中 {len(results)} 条结果" + (f"（关键词：{q}）" if q else "（最近条目）"))

    def _on_activate(self, _event=None):
        sel = self.listbox.curselection()
        if not sel or sel[0] >= len(self.items):
            return
        item = self.items[sel[0]]
        t = item.get("type")

        if t == "quick_note":
            text = item["text"]
            title = text[:24]
            try:
                api_post("/api/obsidian/inbox", {"title": title, "content": text, "source": "Ctrl+Alt+K 速搜浮窗", "tags": ["速记", "浮窗"], "actor": "用户速记"})
                self.query_var.set("")
                self.status_var.set(f"已写入 Obsidian 01-收集箱：{title}")
                self.refresh_results("")
            except Exception:
                try:
                    api_post("/api/notes", {"title": title, "content": f"# {title}\n\n{text}\n", "category": "速记", "tags": ["速记", "浮窗"]})
                    self.query_var.set("")
                    self.status_var.set(f"已速记到星枢：{title}")
                    self.refresh_results("")
                except Exception as exc:
                    self.status_var.set(f"保存失败：{exc}")
            return

        if t == "vault" and item.get("obsidian_uri"):
            webbrowser.open(item["obsidian_uri"])
            self.hide()
            return

        if t == "bookmark" and item.get("url"):
            webbrowser.open(item["url"])
            self.hide()
            return

        if item.get("path"):
            try:
                api_post("/api/open-path", {"path": item["path"]})
                self.hide()
            except Exception as exc:
                self.status_var.set(f"打开失败：{exc}")
            return

        webbrowser.open(API_BASE)
        self.hide()

    def run(self):
        self.root.mainloop()


def run_check():
    health = api_get("/api/health")
    sr = api_get("/api/search?q=&limit=3")
    print(json.dumps({"ok": True, "health": health, "sampleCount": len(sr.get("results", []))}, ensure_ascii=False))


if __name__ == "__main__":
    if "--check" in sys.argv:
        run_check()
    else:
        NexusQuickLauncher().run()
