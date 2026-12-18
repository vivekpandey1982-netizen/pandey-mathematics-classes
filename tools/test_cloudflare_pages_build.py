#!/usr/bin/env python3
"""Verify Cloudflare branch routing and Firebase build identities locally."""
import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "tools" / "cloudflare-pages-build.sh"

CASES = [
    ("cloudflare-preview", 0, "production", "pandey-mathematics-classes"),
    ("production-firebase-test", 0, "production-preview", "pandey-mathematics-classes"),
    ("cloudflare-preproduction", 0, "staging", "pmc-staging-2014"),
    ("feature/test-series-legal-policies-v1", 0, "staging", "pmc-staging-2014"),
    ("unapproved-test-branch", 1, None, None),
]

for branch, expected_code, identity, project in CASES:
    env = os.environ.copy()
    env["CF_PAGES_BRANCH"] = branch
    result = subprocess.run(
        ["bash", str(SCRIPT)],
        cwd=ROOT,
        env=env,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )

    if result.returncode != expected_code:
        print(result.stdout)
        raise SystemExit(
            f"FAIL: {branch}: expected exit {expected_code}, got {result.returncode}"
        )

    if expected_code == 0:
        manifest_dir = "staging" if identity == "staging" else "production"
        manifest_path = ROOT / "dist" / manifest_dir / "build-manifest.json"
        manifest = json.loads(manifest_path.read_text())
        env_file = ROOT / "dist" / "production" / "public" / "js" / "firebase-env.js"

        expected_target = "staging" if identity == "staging" else "production"
        if manifest.get("buildIdentity") != identity:
            raise SystemExit(f"FAIL: {branch}: incorrect build identity")
        if manifest.get("target") != expected_target:
            raise SystemExit(f"FAIL: {branch}: incorrect Firebase target")
        if manifest.get("firebaseProjectId") != project:
            raise SystemExit(f"FAIL: {branch}: incorrect Firebase project")
        if not env_file.is_file() or project not in env_file.read_text():
            raise SystemExit(f"FAIL: {branch}: generated Firebase environment mismatch")

    print(f"PASS: {branch}")

print(f"All {len(CASES)} Cloudflare routing cases passed.")
