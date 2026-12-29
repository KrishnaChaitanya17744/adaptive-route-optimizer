"""
Read-only facts about this PC's network and programs, straight from Windows (no admin needed).

These run every few seconds, also while a game is open, so they call Windows' own functions
instead of starting PowerShell, which takes seconds and would cause the lag we look for.
"""

import ctypes
import os
import socket
import struct
from ctypes import wintypes

_iphlp = ctypes.WinDLL("iphlpapi")
_kernel = ctypes.WinDLL("kernel32", use_last_error=True)
_kernel.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
_kernel.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
_kernel.OpenProcess.restype = wintypes.HANDLE
_kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
_kernel.CloseHandle.argtypes = [wintypes.HANDLE]
_kernel.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR,
                                               ctypes.POINTER(wintypes.DWORD)]

_BUFFER_TOO_SMALL = 122
_TCP_ESTABLISHED = 5


def _table(call):
    """Raw bytes of one iphlpapi table. `call(buffer, size_pointer)` is asked again when it grew."""
    size = wintypes.DWORD(0)
    buf = None
    for _ in range(5):
        rc = call(buf, ctypes.byref(size))
        if rc == 0:
            return buf.raw if buf else b"\0\0\0\0"
        if rc != _BUFFER_TOO_SMALL:
            raise OSError(rc, ctypes.FormatError(rc))
        size.value += 4096  # room for entries that appear between the two calls
        buf = ctypes.create_string_buffer(size.value)
    raise OSError(_BUFFER_TOO_SMALL, "network table kept growing")


def _rows(raw, fmt):
    """The records after the 4-byte count at the start of every table."""
    step = struct.calcsize(fmt)
    return [struct.unpack_from(fmt, raw, 4 + i * step) for i in range(struct.unpack_from("<I", raw)[0])]


# --- routes --------------------------------------------------------------------------------

def _alias(index):
    luid, name = ctypes.c_uint64(), ctypes.create_unicode_buffer(257)
    if _iphlp.ConvertInterfaceIndexToLuid(wintypes.DWORD(index), ctypes.byref(luid)):
        return None
    ok = _iphlp.ConvertInterfaceLuidToAlias(ctypes.byref(luid), name, ctypes.c_size_t(257)) == 0
    return name.value if ok else None


def default_routes():
    """IPv4 default-ish routes (0/0 and the 0/1 + 128/1 pair) with interface IPs, best first."""
    ips = {}
    for addr, index, *_ in _rows(_table(lambda b, n: _iphlp.GetIpAddrTable(b, n, False)), "<4s4IHH"):
        ips.setdefault(index, socket.inet_ntoa(addr))
    wanted = {("0.0.0.0", "0.0.0.0"): "0.0.0.0/0", ("0.0.0.0", "128.0.0.0"): "0.0.0.0/1",
              ("128.0.0.0", "128.0.0.0"): "128.0.0.0/1"}
    out = []
    # MIB_IPFORWARDROW; the metric already includes the interface's own metric
    table = _table(lambda b, n: _iphlp.GetIpForwardTable(b, n, False))
    for dest, mask, _, hop, index, *rest in _rows(table, "<4s4sI4s10I"):
        prefix = wanted.get((socket.inet_ntoa(dest), socket.inet_ntoa(mask)))
        if prefix:
            out.append({"alias": _alias(index), "index": index, "prefix": prefix, "metric": rest[4],
                        "ip": ips.get(index), "gateway": socket.inet_ntoa(hop)})
    return sorted(out, key=lambda r: r["metric"])


def pick_direct_source_ip(routes, tunnel_name):
    """IPv4 address of the best physical (non-tunnel) interface that holds a 0.0.0.0/0 route."""
    for r in routes:
        if r.get("prefix") == "0.0.0.0/0" and r.get("alias") != tunnel_name and r.get("ip"):
            return r["ip"]
    return None


def direct_source_ip(tunnel_name):
    return pick_direct_source_ip(default_routes(), tunnel_name)


# --- programs and their sockets --------------------------------------------------------------

class _ProcessEntry(ctypes.Structure):
    _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
                ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD),
                ("cntThreads", wintypes.DWORD),
                ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", ctypes.c_long), ("dwFlags", wintypes.DWORD),
                ("szExeFile", ctypes.c_wchar * 260)]


def processes():
    """{pid: exe name} of everything running."""
    snap = _kernel.CreateToolhelp32Snapshot(2, 0)  # TH32CS_SNAPPROCESS
    if snap == ctypes.c_void_p(-1).value:
        raise OSError(ctypes.get_last_error(), "could not list processes")
    try:
        entry, out = _ProcessEntry(dwSize=ctypes.sizeof(_ProcessEntry)), {}
        more = _kernel.Process32FirstW(wintypes.HANDLE(snap), ctypes.byref(entry))
        while more:
            out[entry.th32ProcessID] = entry.szExeFile
            more = _kernel.Process32NextW(wintypes.HANDLE(snap), ctypes.byref(entry))
        return out
    finally:
        _kernel.CloseHandle(snap)


def wait_for_exit(pid):
    """Block until that program ends. Returns at once if it's already gone."""
    handle = _kernel.OpenProcess(0x100000, False, pid)  # SYNCHRONIZE
    if handle:
        _kernel.WaitForSingleObject(wintypes.HANDLE(handle), wintypes.DWORD(0xFFFFFFFF))
        _kernel.CloseHandle(handle)


def process_path(pid):
    """Full path of a running program, or None when Windows won't say (protected processes)."""
    handle = _kernel.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return None
    try:
        size, buf = wintypes.DWORD(1024), ctypes.create_unicode_buffer(1024)
        ok = _kernel.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size))
        return os.path.normpath(buf.value) if ok else None
    finally:
        _kernel.CloseHandle(handle)


def _port(value):
    return socket.ntohs(value & 0xFFFF)


def sockets():
    """Established TCP connections and open UDP sockets: [{proto, pid, local, lport, remote, rport}].
    Windows does not record where a UDP socket sends to, so UDP rows have no remote side."""
    out = []
    for family, fmt in ((socket.AF_INET, "<I4sI4sII"), (socket.AF_INET6, "<16sII16sIIII")):
        # table class 4 = connections with their owner
        raw = _table(lambda b, n: _iphlp.GetExtendedTcpTable(b, n, False, int(family), 4, 0))
        for row in _rows(raw, fmt):
            if family == socket.AF_INET:
                state, local, lport, remote, rport, pid = row
            else:
                local, _, lport, remote, _, rport, state, pid = row
            if state == _TCP_ESTABLISHED:
                out.append({"proto": "tcp", "pid": pid, "local": socket.inet_ntop(family, local), "lport": _port(lport),
                            "remote": socket.inet_ntop(family, remote), "rport": _port(rport)})
    for family, fmt in ((socket.AF_INET, "<4sII"), (socket.AF_INET6, "<16sIII")):
        raw = _table(lambda b, n: _iphlp.GetExtendedUdpTable(b, n, False, int(family), 1, 0))
        for row in _rows(raw, fmt):
            out.append({"proto": "udp", "pid": row[-1],
                        "local": socket.inet_ntop(family, row[0]), "lport": _port(row[-2]),
                        "remote": None, "rport": None})
    return out
