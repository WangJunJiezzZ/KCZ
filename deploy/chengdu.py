#!/usr/bin/env python3
"""Receive and activate KCZ releases through the dedicated SSH key."""

import fcntl
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
from pathlib import Path, PurePosixPath


WEB_ROOTS = (Path("/opt/kcz-web"), Path("/opt/kcz-flower"))
SERVICES = ("kcz-web.service", "kcz-flower-web.service")
PORTS = (8765, 18765)
UPDATE = Path("/srv/kcz/update")
OFFICIAL = Path("/srv/kcz/official")
OFFICIAL_URLS = ("https://governzz.xyz/", "https://8.137.148.214/official/")
OFFICIAL_FILES = ("site.css", "motion.js", "index.html")
STATE = Path("/var/lib/kcz-deploy")
MODES = ("leanback", "mobile")
APKS = {
    f"{mode}-{abi}.apk"
    for mode in MODES
    for abi in ("arm64_v8a", "armeabi_v7a")
}
SHA = r"[a-f0-9]{40}"
VERSION_NAME = r"[0-9]+(?:\.[0-9]+){2,3}"


def command(*args):
    subprocess.run(args, check=True)


def fetch(url):
    with urllib.request.urlopen(url, timeout=6) as response:
        return response.read()


def checksum(path):
    with path.open("rb") as artifact:
        return hashlib.file_digest(artifact, "sha256").hexdigest()


def unpack(destination, *, kind):
    web = kind == "web"
    max_entries, limit = {
        "web": (12000, 120 * 1024 * 1024),
        "app": (5, 750 * 1024 * 1024),
        "official": (len(OFFICIAL_FILES), 1024 * 1024),
    }[kind]
    total = 0
    entries = 0
    with tarfile.open(fileobj=sys.stdin.buffer, mode="r|gz" if web else "r|") as archive:
        for item in archive:
            path = PurePosixPath(item.name)
            entries += 1
            total += item.size
            if path.is_absolute() or ".." in path.parts or not path.parts:
                raise ValueError("Invalid archive path")
            if web:
                allowed = path.parts[0] == "web" and path.parts[1:2] != ("data",)
            elif kind == "official":
                allowed = item.name in OFFICIAL_FILES
            else:
                allowed = item.name in APKS | {"SHA256SUMS"}
            if not allowed or not (item.isfile() or (web and item.isdir())):
                raise ValueError(f"Unexpected archive entry: {path}")
            if entries > max_entries or total > limit:
                raise ValueError("Release archive exceeds its size limit")
            target = destination.joinpath(*path.parts)
            if item.isdir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(item) as source, target.open("xb") as output:
                shutil.copyfileobj(source, output)


def manifest(mode):
    data = json.loads((UPDATE / f"{mode}.json").read_bytes())
    if type(data["code"]) is not int or data["code"] < 1:
        raise ValueError(f"Invalid current {mode} version")
    return data


def web_health(expected_hash=None):
    for attempt in range(12):
        try:
            for port in PORTS:
                base = f"http://127.0.0.1:{port}"
                if not fetch(base + "/"):
                    raise ValueError("Empty web home page")
                sites = json.loads(fetch(base + "/sources.json"))["sites"]
                has_flower = any(site.get("api") == "./catalog/huajuan" for site in sites)
                if not sites or has_flower != (port == 18765):
                    raise ValueError(f"Unexpected catalog configuration on port {port}")
                if expected_hash:
                    actual = hashlib.sha256(fetch(base + "/app.js")).hexdigest()
                    if actual != expected_hash:
                        raise ValueError(f"Incorrect web bundle on port {port}")
            return
        except (OSError, ValueError, KeyError):
            if attempt == 11:
                raise
            time.sleep(1)


def switch(root, target, scratch):
    link = scratch / root.name
    link.symlink_to(target, target_is_directory=True)
    os.replace(link, root / "current")


def deploy_web(stage, sha, check_only):
    unpack(stage, kind="web")
    web = stage / "web"
    for required in (
        "server.mjs", "package-lock.json", "dist/index.html", "dist/app.js",
        "dist/hls.js", "dist/sources.json", "node_modules/cheerio/package.json",
    ):
        if not (web / required).stat().st_size:
            raise ValueError(f"Empty web release file: {required}")
    expected = checksum(web / "dist/app.js")
    if check_only:
        web_health()
        print(f"Web release validated: {sha}")
        return

    previous = [root.joinpath("current").resolve(strict=True) for root in WEB_ROOTS]
    releases = [root / "releases" / sha for root in WEB_ROOTS]
    if previous == releases:
        web_health(expected)
        print(f"Web release already active: {sha}")
        return
    if any(path.exists() for path in releases):
        raise ValueError("A web release directory already exists")

    created = []
    switched = False
    try:
        for release in releases:
            release.mkdir(mode=0o755)
            created.append(release)
            shutil.copytree(web, release / "web")
        for root, release in zip(WEB_ROOTS, releases):
            switch(root, release, stage)
            switched = True
        command("systemctl", "restart", *SERVICES)
        web_health(expected)
    except BaseException:
        if switched:
            for root, old in zip(WEB_ROOTS, previous):
                (stage / root.name).unlink(missing_ok=True)
                switch(root, old, stage)
            command("systemctl", "restart", *SERVICES)
            web_health()
        for release in created:
            shutil.rmtree(release)
        raise
    print(f"Web release active: {sha}")


def deploy_official(stage, sha):
    unpack(stage, kind="official")
    expected = {}
    for filename in OFFICIAL_FILES:
        artifact = stage / filename
        if not artifact.stat().st_size:
            raise ValueError(f"Empty official site file: {filename}")
        expected[filename] = checksum(artifact)

    previous = stage / "previous"
    previous.mkdir()
    for filename in OFFICIAL_FILES:
        os.link(OFFICIAL / filename, previous / filename)

    try:
        for filename in OFFICIAL_FILES:
            os.replace(stage / filename, OFFICIAL / filename)
        for origin in OFFICIAL_URLS:
            for filename, digest in expected.items():
                url = origin if filename == "index.html" else origin + filename
                if hashlib.sha256(fetch(url)).hexdigest() != digest:
                    raise ValueError(f"Unexpected hosted official site file: {url}")
    except BaseException:
        for filename in reversed(OFFICIAL_FILES):
            os.replace(previous / filename, OFFICIAL / filename)
        raise
    print(f"Official site release active: {sha}")


def check_apks(stage):
    hashes = {}
    for line in (stage / "SHA256SUMS").read_text(encoding="ascii").splitlines():
        digest, filename = line.split("  ")
        if filename not in APKS or filename in hashes or not re.fullmatch(r"[a-f0-9]{64}", digest):
            raise ValueError("Invalid APK checksum list")
        hashes[filename] = digest
    if hashes.keys() != APKS:
        raise ValueError("Missing APK checksums")
    for filename, digest in hashes.items():
        if checksum(stage / filename) != digest:
            raise ValueError(f"APK checksum mismatch: {filename}")
    return hashes


def verify_apk_downloads(code, artifacts):
    for filename, digest in artifacts.items():
        path = UPDATE / "releases" / str(code) / filename
        request = urllib.request.Request(
            f"http://127.0.0.1:8080/update/releases/{code}/{filename}",
            headers={"Range": "bytes=0-0"},
        )
        with urllib.request.urlopen(request, timeout=6) as response:
            if response.status != 206 or response.headers["Content-Range"] != f"bytes 0-0/{path.stat().st_size}":
                raise ValueError(f"APK is not available via nginx: {filename}")
        if checksum(path) != digest:
            raise ValueError(f"Unexpected hosted APK: {filename}")


def deploy_app(stage, sha, code, name, check_only):
    unpack(stage, kind="app")
    artifacts = check_apks(stage)
    current = {mode: manifest(mode) for mode in MODES}
    if check_only:
        print(f"Four APKs received and validated for {name} ({code}) at {sha}")
        return
    versions = [data["code"] for data in current.values()]
    if min(versions) == max(versions) == code:
        print(f"TV and mobile release already active: {code}")
        return
    if code < max(versions):
        raise ValueError(f"Version {code} is older than an active version: {versions}")
    release = UPDATE / "releases" / str(code)
    download = json.loads((STATE / "config.json").read_bytes())["android_update"]
    update = {
        "code": code,
        "name": name,
        "desc": "界面和功能优化",
        "apk": f"{download}/releases/{code}",
    }
    if release.exists():
        if (release / ".commit").read_text(encoding="ascii") != sha:
            raise ValueError(f"APK release directory belongs to another commit: {code}")
        artifacts = check_apks(release)
    else:
        prepared = stage / "release"
        prepared.mkdir()
        for filename in APKS:
            os.replace(stage / filename, prepared / filename)
        os.replace(stage / "SHA256SUMS", prepared / "SHA256SUMS")
        (prepared / ".commit").write_text(sha, encoding="ascii")
        for mode in MODES:
            path = prepared / f"{mode}.json"
            path.write_text(json.dumps(update, ensure_ascii=False) + "\n", encoding="utf-8")
        os.replace(prepared, release)

    backup = stage / "previous"
    updated = []
    try:
        verify_apk_downloads(code, artifacts)
        # Preserve unversioned URLs used by the manual download page and older clients.
        targets = sorted(APKS) + [f"{mode}.json" for mode in MODES]
        backup.mkdir()
        for filename in targets:
            os.link(UPDATE / filename, backup / filename)
            staged = stage / filename
            staged.unlink(missing_ok=True)
            os.link(release / filename, staged)
        for filename in targets:
            os.replace(stage / filename, UPDATE / filename)
            updated.append(filename)
    except BaseException:
        for filename in reversed(updated):
            os.replace(backup / filename, UPDATE / filename)
        raise
    print(f"TV and mobile release active: {name} ({code}) at {sha}")


def main():
    request = os.getenv("SSH_ORIGINAL_COMMAND", "")
    if request == "app-versions":
        versions = {mode: manifest(mode)["code"] for mode in MODES}
        versions["android_update"] = json.loads((STATE / "config.json").read_bytes())["android_update"]
        print(json.dumps(versions))
        return
    web = re.fullmatch(rf"(web|web-check) ({SHA})", request)
    app = re.fullmatch(rf"(app|app-check) ({SHA}) ([1-9][0-9]{{0,9}}) ({VERSION_NAME})", request)
    official = re.fullmatch(rf"official ({SHA})", request)
    if not (web or app or official):
        raise ValueError("Unsupported deploy command")

    os.umask(0o022)
    with (STATE / "deploy.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        with tempfile.TemporaryDirectory(prefix="incoming-", dir=STATE) as directory:
            stage = Path(directory)
            if web:
                deploy_web(stage, web[2], web[1] == "web-check")
            elif official:
                deploy_official(stage, official[1])
            else:
                deploy_app(stage, app[2], int(app[3]), app[4], app[1] == "app-check")


if __name__ == "__main__":
    def interrupted(signum, _frame):
        raise InterruptedError(f"Deployment interrupted by signal {signum}")

    for signum in (signal.SIGHUP, signal.SIGTERM):
        signal.signal(signum, interrupted)
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError, tarfile.TarError) as exc:
        sys.exit(f"KCZ deployment failed: {exc}")
