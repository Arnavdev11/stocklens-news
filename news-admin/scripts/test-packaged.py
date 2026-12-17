#!/usr/bin/env python3
"""Tests a PACKAGED build (Linux "dir" target built from the same staging folder and configuration as the Windows .exe, so the
same fuses and startup checks apply). Run as root; the app runs as an unprivileged user with the OS sandbox active.

  - ELECTRON_RUN_AS_NODE=1 does not turn the app into a Node.js runtime        (fuse RunAsNode disabled)
  - --remote-debugging-port / --inspect / --no-sandbox / --user-data-dir: the app refuses to start, opens no listener
  - NODE_OPTIONS=--inspect is ignored                                          (fuse EnableNodeOptionsEnvironmentVariable)
  - NEWS_ADMIN_SELFTEST=1 has no effect (the self-test is not even packaged)
  - a normal start, traced at system-call level: no IPv4/IPv6 connect, bind, listen or send

    python3 news-admin/scripts/test-packaged.py <stage-dir> [<user>]
"""
import os, subprocess, sys, tempfile, shutil, importlib.util

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("tn", os.path.join(HERE, "test-network.py")); tn = importlib.util.module_from_spec(spec); spec.loader.exec_module(tn)
STAGE = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.abspath("../stocklens-news-admin-build")
USER = sys.argv[2] if len(sys.argv) > 2 else "natest"
APP = os.path.join(STAGE, "dist", "linux-unpacked")
BIN = os.path.join(APP, "stocklens-news-admin")
failures = []
def check(ok, what):
    print(("  ok   " if ok else "  FAIL ") + what)
    if not ok: failures.append(what)

def run(args, env="", trace=None, secs=12):
    cmd = "cd '%s' && %s timeout %d xvfb-run -a '%s' %s" % (APP, env, secs, BIN, " ".join("'%s'" % a for a in args))
    pre = ["strace", "-f", "-qq", "-e", "trace=execve,socket,connect,bind,listen,sendto,sendmsg", "-o", trace] if trace else []
    return subprocess.run(pre + ["su", USER, "-s", "/bin/bash", "-c", cmd], capture_output=True, text=True, timeout=secs + 60)

def main():
    if os.geteuid() != 0: sys.exit("run as root")
    print("Building the packaged Linux app (same configuration as the Windows .exe)...")
    subprocess.run(["npx", "electron-builder", "--linux", "dir", "--x64", "--publish", "never"], cwd=STAGE, check=True, capture_output=True)
    sb = os.path.join(APP, "chrome-sandbox"); os.chown(sb, 0, 0); os.chmod(sb, 0o4755)
    subprocess.run(["chmod", "-R", "o+rX", os.path.join(STAGE, "dist")], check=True)
    tmp = tempfile.mkdtemp(prefix="na-pkg-"); os.chmod(tmp, 0o777)
    r = run(["-e", "console.log('NODE-MODE-ACTIVE')"], env="ELECTRON_RUN_AS_NODE=1", secs=10)
    check("NODE-MODE-ACTIVE" not in r.stdout + r.stderr, "ELECTRON_RUN_AS_NODE=1 does not give a Node.js runtime")
    for sw in ["--remote-debugging-port=9222", "--inspect=9229", "--no-sandbox", "--user-data-dir=/tmp/x", "--remote-debugging-pipe", "--disable-web-security"]:
        t = os.path.join(tmp, "t" + str(abs(hash(sw))))
        r = run([sw], trace=t, secs=10)
        bad, _ = tn.analyse(t)
        check("refusing to start" in r.stdout + r.stderr and not bad, "refuses to start with " + sw + " and opens no network listener")
    t = os.path.join(tmp, "normal")
    r = run([], env="NODE_OPTIONS=--inspect=9229 NEWS_ADMIN_SELFTEST=1", trace=t, secs=12)
    bad, exes = tn.analyse(t)
    check("SELFTEST" not in r.stdout, "the development self-test cannot run in a packaged build")
    check(not bad, "normal start with NODE_OPTIONS=--inspect: no IPv4/IPv6 connect, bind, listen or send" + ("" if not bad else ": " + "; ".join(bad[:5])))
    check("stocklens-news-admin" in exes or "exe" in exes, "the packaged app actually started (processes: " + ", ".join(exes) + ")")
    shutil.rmtree(tmp, ignore_errors=True)
    print("\nPACKAGED TEST:", "PASS" if not failures else "%d FAILURE(S)" % len(failures))
    sys.exit(1 if failures else 0)

if __name__ == "__main__":
    main()
