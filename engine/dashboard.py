"""
Live terminal dashboard: a view over engine.service.Service (it measures nothing itself).

  python -m engine.service --dashboard
"""

import threading
import time

from rich import box
from rich.console import Console, Group
from rich.live import Live
from rich.panel import Panel
from rich.table import Table
from rich.text import Text


def _fmt(v, unit=" ms"):
    return "—" if v is None else f"{v:.1f}{unit}"


def render(snap):
    cycle, decision = snap.get("last_cycle"), snap.get("last_decision")
    head = Text()
    head.append("ADAPTIVE ROUTE OPTIMIZER", style="bold")
    head.append(f"   route: {snap['current_route'] or '…'}", style="bold cyan")
    head.append(f"   mode: {snap['mode']}   profile: {snap['profile']}   "
                f"VPS: {'yes' if snap['vps_ready'] else 'not configured'}   "
                f"{'elevated' if snap['elevated'] else 'not elevated'}", style="dim")

    table = Table(box=box.SIMPLE_HEAVY, expand=True)
    for col, just in (("Path", "left"), ("Target", "left"), ("Method", "left"), ("p50", "right"),
                      ("p95", "right"), ("Jitter", "right"), ("Fail", "right"), ("Note", "left")):
        table.add_column(col, justify=just)
    if cycle:
        for r in cycle["results"]:
            ok = r.get("status") == "ok"
            jit = r.get("jitter")
            jstyle = "green" if jit is not None and jit < 5 else "yellow" if jit is not None and jit < 15 else "red"
            note = "estimated" if r.get("estimated") else (r.get("errors") or [""])[0] if not ok else r.get("role", "")
            table.add_row(r["path"], r["name"], r.get("method", ""),
                          _fmt(r.get("p50")) if ok else "[red]failed[/red]", _fmt(r.get("p95")) if ok else "",
                          f"[{jstyle}]{_fmt(jit)}[/{jstyle}]" if ok else "",
                          _fmt(r.get("failure_pct"), "%") if ok else "100%", note)
        tunnel_line = Text(f"Tunnel side: {cycle['tunnel_status']}", style="dim")
    else:
        tunnel_line = Text("Measuring…", style="dim")

    if decision:
        style = "yellow" if decision["should_switch"] else "green"
        dec = Text(f"{decision['code']}: {decision['reason']}\naction: {decision['action']}", style=style)
        if decision.get("action_reason"):
            dec.append(f" — {decision['action_reason']}", style="dim")
    else:
        dec = Text("Waiting for enough samples…", style="dim")
    return Group(Panel(head, box=box.ROUNDED), table, tunnel_line, Panel(dec, title="Decision", box=box.ROUNDED))


def run_dashboard(service, minutes=None):
    console = Console()
    worker = threading.Thread(target=service.run, args=(minutes,), daemon=True)
    worker.start()
    try:
        with Live(render(service.snapshot()), console=console, refresh_per_second=2) as live:
            while worker.is_alive():
                live.update(render(service.snapshot()))
                time.sleep(0.5)
    except KeyboardInterrupt:
        service.stop()
        worker.join(5)
