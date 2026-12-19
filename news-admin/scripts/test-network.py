#!/usr/bin/env python3
"""OS-level network test for News Admin (Linux; run as root so it can switch to an unprivileged user).

1. Runs the development self-test under strace (all processes) as an unprivileged user, with Chromium's OS sandbox active,
   and checks at the system-call level that the app:
     - never connects to an IPv4/IPv6 address        (no connect() with AF_INET/AF_INET6)
     - never binds or listens on an IPv4/IPv6 socket  (no network listener of any kind)
     - never sends a datagram to an IPv4/IPv6 address
   Local Unix-domain sockets (Chromium/Mojo IPC, the single-instance lock) are allowed; netlink (reading interface state) too.
2. Runs the same self-test inside a new network namespace with NO network interfaces and checks the app still works fully.

    python3 news-admin/scripts/test-network.py <stage-dir> [<user>]
"""
import json, os, re, shutil, subprocess, sys, tempfile

STAGE = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.abspath("../stocklens-news-admin-build")
USER = sys.argv[2] if len(sys.argv) > 2 else "natest"
HARNESS = {"Xvfb", "xvfb-run", "xauth", "timeout", "su", "bash", "mcookie", "sh", "getopt", "kill", "sleep", "rm", "mktemp", "tempfile", "dirname", "basename", "cat", "env"}
failures = []

def check(ok, what):
    print(("  ok   " if ok else "  FAIL ") + what)
    if not ok: failures.append(what)

def run_selftest(prefix, ud):
    cmd = "cd '%s' && NODE_OPTIONS= NEWS_ADMIN_SELFTEST=1 timeout 120 xvfb-run -a ./node_modules/electron/dist/electron --user-data-dir='%s' ." % (STAGE, ud)
    p = subprocess.run(prefix + ["su", USER, "-s", "/bin/bash", "-c", cmd], capture_output=True, text=True, timeout=200)
    line = next((l for l in p.stdout.splitlines() if l.startswith("SELFTEST ")), None)
    return (json.loads(line[9:]) if line else None), p

def analyse(trace):
    exe, fam, bad = {}, {}, []
    for l in open(trace, errors="replace"):
        m = re.match(r"(\d+) +(\w+)\((.*)", l)
        if not m: continue
        pid, call, rest = m.groups()
        if call == "execve" and re.search(r"= 0\s*$", l): exe[pid] = rest.split('"')[1].rsplit("/", 1)[-1]; continue
        if exe.get(pid) in HARNESS: continue
        if call == "socket":
            r = re.search(r"= (\d+)\s*$", l)
            if r: fam[(pid, r.group(1))] = rest.split(",")[0]
        elif call == "connect" and re.search(r"sa_family=AF_INET6?\b", rest): bad.append("connect: " + l.strip()[:160])
        elif call == "bind" and re.search(r"sa_family=AF_INET6?\b", rest): bad.append("bind: " + l.strip()[:160])
        elif call == "listen":
            fd = rest.split(",")[0]
            f = fam.get((pid, fd), "unknown")
            if f != "AF_UNIX": bad.append("listen on " + f + ": " + l.strip()[:160])
        elif call in ("sendto", "sendmsg") and re.search(r"sa_family=AF_INET6?\b", rest): bad.append(call + ": " + l.strip()[:160])
    return bad, sorted({v for k, v in exe.items()})

def main():
    if os.geteuid() != 0: sys.exit("run as root (the test drops to the unprivileged user '%s')" % USER)
    tmp = tempfile.mkdtemp(prefix="na-net-")
    os.chmod(tmp, 0o777)
    print("1. System-call trace of a full self-test run (OS sandbox active, unprivileged user):")
    trace = os.path.join(tmp, "trace")
    res, p = run_selftest(["strace", "-f", "-qq", "-e", "trace=execve,socket,connect,bind,listen,sendto,sendmsg", "-o", trace], os.path.join(tmp, "ud1"))
    check(res is not None and not res.get("error"), "self-test completed (vault created, item imported, approved, edition prepared)" + ("" if res else ": " + p.stdout[-300:] + p.stderr[-300:]))
    if res:
        r, m = res["renderer"], res["main"]
        check(all(r[k] == "blocked" for k in ("fetch", "fetch_ip", "ws", "img")), "renderer: fetch, fetch to an IP address, WebSocket and image loads are blocked")
        check(r["require"] == "undefined" and r["process"] == "undefined" and r["bridge"] == "call", "renderer: no Node.js (require/process undefined); only newsAdmin.call exposed")
        check(r["open"] == "null", "renderer: window.open is refused")
        check(r["bad_channel"] == "refused" and r["bad_payload"] == "unexpected or missing fields", "IPC: unknown channel and extra fields refused")
        check(m["fetch"] == "blocked", "main process: fetch() disabled")
        check(m["session_fetch"] == "blocked" and m["session_fetch_ip"] == "blocked" and m["window_load"] == "blocked" and m["session_filter_cancelled"] >= 3,
              "session layer (below CSP): requests and page loads are cancelled by the session filter")
    bad, exes = analyse(trace)
    check(not bad, "no IPv4/IPv6 connect, bind, listen or datagram send by any app process" + ("" if not bad else ":\n      " + "\n      ".join(bad[:10])))
    print("     processes traced: " + ", ".join(exes))
    print("   Negative control - the analyser must flag a program that does connect and listen:")
    ctrl = os.path.join(tmp, "ctrl")
    subprocess.run(["strace", "-f", "-qq", "-e", "trace=execve,socket,connect,bind,listen,sendto,sendmsg", "-o", ctrl, "python3", "-c",
                    "import socket\ns=socket.socket();s.settimeout(1)\ntry: s.connect(('127.0.0.1',9))\nexcept Exception: pass\nl=socket.socket();l.bind(('127.0.0.1',0));l.listen(1)"], capture_output=True)
    cbad, _ = analyse(ctrl)
    check(any(x.startswith("connect") for x in cbad) and any(x.startswith("listen") for x in cbad), "negative control: a connect() and a TCP listen() are detected")
    print("2. Self-test inside a network namespace with no network interfaces:")
    res2, p2 = run_selftest(["unshare", "-n"], os.path.join(tmp, "ud2"))
    check(res2 is not None and not res2.get("error") and res2["flow"]["problems"] == [], "the app works fully with no network at all")
    shutil.rmtree(tmp, ignore_errors=True)
    print("\nNETWORK TEST:", "PASS" if not failures else "%d FAILURE(S)" % len(failures))
    sys.exit(1 if failures else 0)

if __name__ == "__main__":
    main()
