"""
Wi-Fi: is the radio link the reason for the lag, although the signal looks fine?

  python -m telemetry.wifi             # one check, printed (~8 s)

`now()` is for the measuring loops: signal and channel, a few milliseconds, never starts a scan.
`run()` is the check behind a button. It asks Windows to look for networks once, which can hold up
Wi-Fi traffic for a moment, and reads what the access points announce about themselves. Windows treats
that list as location data, so it can be switched off there. Nothing of it is saved or sent.
"""

import ctypes
import sys
import time
from contextlib import contextmanager
from ctypes import wintypes
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from telemetry import probes
from telemetry.stats import answers_late, summarize

_RSSI, _CHANNEL, _CONNECTION = 0x10000102, 8, 7
_ACCESS_DENIED = 5
SCAN_S = 4.0            # Windows asks drivers to finish a scan within this time
WEAK_DBM = -70
STRONG_DBM = -67        # good enough to recommend moving to
AUDIBLE_DBM = -82       # quieter than this, others hardly make yours wait
CROWDED_PCT, CROWDED_APS = 50, 3
UNSTEADY_MS = 10.0
PINGS, TARGET = 25, "1.1.1.1"
STANDARDS = {4: "802.11a", 5: "802.11b", 6: "802.11g", 7: "Wi-Fi 4", 8: "Wi-Fi 5", 10: "Wi-Fi 6", 11: "Wi-Fi 7"}
METHOD = (f"{PINGS} ICMP pings each to your router and to {TARGET}, then one scan. "
          "Channels, widths and how busy the air is come from what each access "
          "point announces, and not all of them announce everything. "
          "Where a value counts as weak or crowded is a rule of thumb")


class _Ssid(ctypes.Structure):
    _fields_ = [("size", ctypes.c_ulong), ("name", ctypes.c_ubyte * 32)]

    def text(self):
        return bytes(self.name[:min(self.size, 32)]).decode("utf-8", "replace").strip("\0")


class _Bss(ctypes.Structure):  # WLAN_BSS_ENTRY
    _fields_ = [("ssid", _Ssid), ("phy_id", ctypes.c_ulong), ("bssid", ctypes.c_ubyte * 6), ("bss_type", ctypes.c_int),
                ("phy", ctypes.c_int), ("dbm", ctypes.c_long), ("quality", ctypes.c_ulong),
                ("in_region", ctypes.c_ubyte),
                ("beacon", ctypes.c_ushort), ("ts", ctypes.c_uint64), ("host_ts", ctypes.c_uint64),
                ("capability", ctypes.c_ushort), ("khz", ctypes.c_ulong), ("rates_len", ctypes.c_ulong),
                ("rates", ctypes.c_ushort * 126), ("ie_offset", ctypes.c_ulong), ("ie_size", ctypes.c_ulong)]


class _Connection(ctypes.Structure):  # WLAN_CONNECTION_ATTRIBUTES, up to the part that is read
    _fields_ = [("state", ctypes.c_int), ("mode", ctypes.c_int), ("profile", ctypes.c_wchar * 256), ("ssid", _Ssid),
                ("bss_type", ctypes.c_int), ("bssid", ctypes.c_ubyte * 6), ("phy", ctypes.c_int),
                ("phy_index", ctypes.c_ulong),
                ("quality", ctypes.c_ulong), ("rx_kbps", ctypes.c_ulong), ("tx_kbps", ctypes.c_ulong)]


# --- Windows' WLAN service -----------------------------------------------------------------

@contextmanager
def _adapter():
    """(wlanapi, handle, guid) of the connected Wi-Fi adapter, or None when this PC isn't on Wi-Fi."""
    try:
        wlan = ctypes.WinDLL("wlanapi")
    except OSError:
        yield None  # no Wi-Fi support on this PC
        return
    handle, version = wintypes.HANDLE(), wintypes.DWORD()
    if wlan.WlanOpenHandle(2, None, ctypes.byref(version), ctypes.byref(handle)):
        yield None
        return
    try:
        found, guid = ctypes.c_void_p(), None
        if not wlan.WlanEnumInterfaces(handle, None, ctypes.byref(found)):
            count = ctypes.cast(found, ctypes.POINTER(wintypes.DWORD)).contents.value
            # WLAN_INTERFACE_INFO_LIST: 8 bytes, then 532 per adapter (guid 16, description 512, state 4)
            raw = ctypes.string_at(found, 8 + 532 * count)
            wlan.WlanFreeMemory(found)
            guid = next((raw[at:at + 16] for at in range(8, len(raw), 532)
                         if int.from_bytes(raw[at + 528:at + 532], "little") == 1), None)  # 1 = connected
        yield (wlan, handle, ctypes.create_string_buffer(guid, 16)) if guid else None
    finally:
        wlan.WlanCloseHandle(handle, None)


def _query(adapter, opcode, kind):
    """(error code, value) of one WlanQueryInterface setting."""
    wlan, handle, guid = adapter
    size, data = wintypes.DWORD(), ctypes.c_void_p()
    rc = wlan.WlanQueryInterface(handle, guid, opcode, None, ctypes.byref(size), ctypes.byref(data), None)
    if rc:
        return rc, None
    try:
        if size.value < ctypes.sizeof(kind):
            return -1, None
        return 0, kind.from_buffer_copy(ctypes.string_at(data, ctypes.sizeof(kind)))
    finally:
        wlan.WlanFreeMemory(data)


def percent(dbm):
    """The way Windows documents it: -100 dBm = 0%, -50 dBm = 100%."""
    return max(0, min(100, 2 * (dbm + 100)))


def now():
    """(signal in %, channel) of the Wi-Fi this PC is on; (None, None) without one. Needs no location access."""
    with _adapter() as a:
        if not a:
            return None, None
        dbm, channel = _query(a, _RSSI, ctypes.c_long)[1], _query(a, _CHANNEL, ctypes.c_ulong)[1]
        return percent(dbm.value) if dbm else None, channel.value if channel else None


def signal_pct():
    return now()[0]


def _networks(adapter):
    """(error code, [(entry, announced bytes)]) of every access point in Windows' list."""
    wlan, handle, guid = adapter
    found = ctypes.c_void_p()
    rc = wlan.WlanGetNetworkBssList(handle, guid, None, 3, False, None, ctypes.byref(found))
    if rc:
        return rc, []
    try:
        count = ctypes.cast(found, ctypes.POINTER(wintypes.DWORD * 2)).contents[1]
        out = []
        for i in range(count):
            at = found.value + 8 + i * ctypes.sizeof(_Bss)
            e = _Bss.from_buffer_copy(ctypes.string_at(at, ctypes.sizeof(_Bss)))
            out.append((e, ctypes.string_at(at + e.ie_offset, e.ie_size)))
        return 0, out
    finally:
        wlan.WlanFreeMemory(found)


# --- reading what an access point announces (pure) -----------------------------------------

def elements(raw):
    """{element id: bytes} of a beacon; the first of each kind, and nothing after a cut-off one."""
    out, at = {}, 0
    while at + 2 <= len(raw):
        kind, size = raw[at], raw[at + 1]
        body = raw[at + 2:at + 2 + size]
        if len(body) < size:
            break
        out.setdefault(kind, body)
        at += 2 + size
    return out


def channel_of(mhz):
    if mhz >= 5925:
        return "6 GHz", (mhz - 5950) // 5
    if mhz >= 4900:
        return "5 GHz", (mhz - 5000) // 5
    return "2.4 GHz", 14 if mhz == 2484 else (mhz - 2407) // 5


def span(mhz, ies):
    """(lowest, highest) MHz an access point uses.
    shortcut: 6 GHz widths are announced elsewhere and count as 20 MHz, until someone here has a 6 GHz router."""
    vht, ht = ies.get(192, b""), ies.get(61, b"")
    if mhz < 5925 and len(vht) >= 3 and vht[0] >= 1 and vht[1]:
        if vht[2] and abs(vht[2] - vht[1]) == 8:  # 160 MHz: the second number is the middle of all of it
            return 5000 + 5 * vht[2] - 80, 5000 + 5 * vht[2] + 80
        half = 80 if vht[0] == 2 else 40
        return 5000 + 5 * vht[1] - half, 5000 + 5 * vht[1] + half
    if mhz < 5925 and len(ht) >= 2 and ht[1] & 3 in (1, 3):  # 40 MHz: second half above or below
        return (mhz - 10, mhz + 30) if ht[1] & 3 == 1 else (mhz - 30, mhz + 10)
    return mhz - 10, mhz + 10


def describe(name, bssid, dbm, mhz, raw):
    ies = elements(raw)
    band, channel = channel_of(mhz)
    low, high = span(mhz, ies)
    load = ies.get(11, b"")  # BSS Load: devices (2 bytes), share of time the channel is busy (of 255)
    return {"name": name, "bssid": bssid, "dbm": dbm, "band": band, "channel": channel, "low": low, "high": high,
            "devices": int.from_bytes(load[:2], "little") if len(load) >= 5 else None,
            "busy_pct": round(load[2] / 255 * 100) if len(load) >= 5 else None}


def sharing(mine, networks):
    """Other access points whose channel overlaps yours, loud enough to make it wait.
    shortcut: one box often announces several networks under near-identical addresses; those with the same
    middle bytes on the same channel count as one. A few vendors number them differently."""
    box = lambda n: (n["bssid"][1:5], n["channel"], n["band"])
    return len({box(n) for n in networks if box(n) != box(mine) and n["dbm"] >= AUDIBLE_DBM
                and n["low"] < mine["high"] and n["high"] > mine["low"]})


def judge(mine, networks, router, net):
    """(ok, summary, advice). The first thing that applies, most likely cause first."""
    others = sharing(mine, networks)
    better = max((n for n in networks if n["name"] and n["name"] == mine["name"] and n["band"] != "2.4 GHz"
                  and n["dbm"] >= STRONG_DBM), key=lambda n: n["dbm"], default=None)
    late = answers_late(router, net)
    s = net if late else router  # a router that answers late says nothing about the Wi-Fi
    lost = s["sent"] - s["received"]
    unsteady = bool(s["received"]) and (lost >= 2 or s["p95"] - s["p50"] > UNSTEADY_MS)
    if mine["dbm"] < WEAK_DBM:
        return False, f"The signal is weak ({mine['dbm']} dBm)", (
            "Move closer to the router, or put it higher and in the open. A cable avoids all of this")
    if mine["band"] == "2.4 GHz" and better:
        return False, f"You are on 2.4 GHz, and the same network is also on {better['band']}", (
            f"Switch to {better['band']}: it is wider and has fewer neighbours. If Windows keeps going back, give the "
            f"{better['band']} network its own name in the router's settings")
    if (mine["busy_pct"] or 0) >= CROWDED_PCT:
        return False, f"The channel is crowded: your access point reports it busy {mine['busy_pct']}% of the time", (
            "Wi-Fi waits for a free moment before it sends, and that wait is lag. A cable avoids it. "
            "If the router is yours, "
            "pick another channel in its settings")
    if others >= CROWDED_APS:
        return False, f"{others} other access points share your channel", (
            "They take turns with yours when they are in use. If the router is yours, "
            "pick another channel in its settings, or use a cable")
    if unsteady and late:
        return False, "The radio side looks fine, but replies from the internet come unevenly", (
            f"Typically {s['p50']:.0f} ms, worst 5% {s['p95']:.0f} ms, {lost} of {s['sent']} lost. "
            "Your router answers pings too late to "
            "tell whether that is the Wi-Fi or the line behind it. "
            "Compare with a cable, or with your phone's connection")
    if unsteady:
        return False, "The radio side looks fine, but your router's replies come unevenly", (
            f"Typically {s['p50']:.0f} ms, worst 5% {s['p95']:.0f} ms, {lost} of {s['sent']} lost. "
            "Others on the same Wi-Fi may be "
            "filling it, or this PC's Wi-Fi adapter is saving power. "
            "Compare with a cable, or with your phone's connection")
    if mine["band"] == "2.4 GHz":
        return True, "Nothing wrong right now, but you are on 2.4 GHz", (
            "Bluetooth and microwave ovens use the same band. If your router offers 5 GHz, prefer it for games")
    return True, "Your Wi-Fi looks fine right now", (
        "If games still lag, use Lag watch while you play: this is only one moment")


def run(gateway=None, scan_s=SCAN_S):
    if gateway is None:
        from tunnel import netinfo
        gateway = next((r.get("gateway") for r in netinfo.default_routes() if r.get("prefix") == "0.0.0.0/0"), None)
    empty = {"ok": None, "advice": None, "link": None, "router": None, "router_late": True, "internet": None,
             "networks": [], "sharing": 0, "method": METHOD}
    with _adapter() as a:
        if not a:
            return {**empty, "state": "no_wifi",
                    "summary": "This PC isn't on Wi-Fi right now, so Wi-Fi can't be the cause"}
        rc, link = _query(a, _CONNECTION, _Connection)
        if rc == _ACCESS_DENIED:
            return {**empty, "state": "hidden", "summary": "Windows is hiding the Wi-Fi details from desktop apps",
                    "advice": "Windows treats nearby networks as location data. "
                              "To allow it, open Windows Settings, Privacy & security, "
                              "Location, and turn on \"Let desktop apps access your location\""}
        if rc:
            raise OSError(f"Windows gave no Wi-Fi details (error {rc})")
        net, *router = map(summarize, probes.icmp_rounds([TARGET] + ([gateway] if gateway else []), PINGS, 0.15))
        router = router[0] if router else None
        wlan, handle, guid = a
        if wlan.WlanScan(handle, guid, None, None, None) == 0:
            time.sleep(scan_s)
        rc, found = _networks(a)
        if rc:
            raise OSError(f"Windows gave no list of networks (error {rc})")
    networks = [describe(e.ssid.text(), bytes(e.bssid), e.dbm, round(e.khz / 1000), raw) for e, raw in found]
    mine = next((n for n in networks if n["bssid"] == bytes(link.bssid)), None)
    if not mine:
        raise OSError("Your access point wasn't in the scan. Try again in a moment")
    ok, summary, advice = judge(mine, networks, router, net)
    show = lambda n: {k: v for k, v in n.items() if k != "bssid"}
    return {"state": "ok", "ok": ok, "summary": summary, "advice": advice,
            "router": router, "router_late": answers_late(router, net), "internet": net,
            "sharing": sharing(mine, networks),
            "link": {**show(mine), "signal_pct": percent(mine["dbm"]), "standard": STANDARDS.get(link.phy),
                     "width_mhz": mine["high"] - mine["low"],
                     "down_mbps": round(link.rx_kbps / 1000), "up_mbps": round(link.tx_kbps / 1000)},
            "networks": [{**show(n), "yours": n is mine} for n in sorted(networks, key=lambda n: -n["dbm"])],
            "method": METHOD}


if __name__ == "__main__":
    res = run()
    print(res["summary"], "\n " + res["advice"] if res["advice"] else "")
    if res["link"]:
        m = res["link"]
        print(f"  {m['band']}, channel {m['channel']}, {m['width_mhz']} MHz, {m['dbm']} dBm, {m['standard']}, "
              f"{m['down_mbps']}/{m['up_mbps']} Mbit/s, busy {m['busy_pct']}%, devices {m['devices']}, "
              f"shared with {res['sharing']}")
        print(f"  router: {res['router']}")
        print(f"  {len(res['networks'])} access points nearby")
