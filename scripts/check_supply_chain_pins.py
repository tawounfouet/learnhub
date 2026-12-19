#!/usr/bin/env python3
"""Vérifie les verrous reproductibles de la chaîne de livraison LearnHub."""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
errors: list[str] = []
sha_action = re.compile(r"^[0-9a-f]{40}$")


def fail(path: Path, line: int, message: str) -> None:
    errors.append(f"{path.relative_to(ROOT)}:{line}: {message}")


for workflow in sorted((ROOT / ".github" / "workflows").glob("*.yml")):
    text = workflow.read_text(encoding="utf-8")
    for number, line in enumerate(text.splitlines(), start=1):
        stripped = line.strip()
        if stripped.startswith("- uses:") or stripped.startswith("uses:"):
            value = stripped.split("uses:", 1)[1].strip().split(" #", 1)[0]
            if value.startswith("./"):
                continue
            if "@" not in value or not sha_action.fullmatch(value.rsplit("@", 1)[1]):
                fail(workflow, number, f"action externe non verrouillée par SHA: {value}")
        if re.match(r"^\s{8,}image:\s+", line):
            value = line.split("image:", 1)[1].strip()
            if "@sha256:" not in value:
                fail(workflow, number, f"image de service non verrouillée par digest: {value}")
        if "ubuntu-latest" in line or "macos-latest" in line:
            fail(workflow, number, "image de runner mobile interdite")
        if "vercel@latest" in line or "mailpit:latest" in line:
            fail(workflow, number, "version mobile interdite")
        if re.search(r"pip install [\"']?ansible-core(?:\s|[\"']|$)", line):
            fail(workflow, number, "ansible-core doit être verrouillé avec ==")
        if "uvx --from pip-audit " in line:
            fail(workflow, number, "pip-audit doit être verrouillé avec ==")

python_version = (ROOT / "backend" / ".python-version").read_text(encoding="utf-8").strip()
if not re.fullmatch(r"\d+\.\d+\.\d+", python_version):
    errors.append("backend/.python-version: version Python exacte attendue")

for dockerfile in [ROOT / "backend" / "Dockerfile"]:
    for number, line in enumerate(dockerfile.read_text(encoding="utf-8").splitlines(), start=1):
        if line.startswith("FROM "):
            image = line.split()[1]
            if "@sha256:" not in image:
                fail(dockerfile, number, f"image de base non verrouillée: {image}")
        match = re.search(r"--from=([^\s]+)", line)
        if match and ("/" in match.group(1) or ":" in match.group(1)) and "@sha256:" not in match.group(1):
            fail(dockerfile, number, f"image COPY non verrouillée: {match.group(1)}")

compose = ROOT / "docker-compose.yml"
for number, line in enumerate(compose.read_text(encoding="utf-8").splitlines(), start=1):
    if re.match(r"^\s+image:\s+", line) and "@sha256:" not in line:
        fail(compose, number, "image Compose non verrouillée par digest")

requirements = ROOT / "infra" / "ansible" / "requirements.yml"
for number, line in enumerate(requirements.read_text(encoding="utf-8").splitlines(), start=1):
    if "version:" in line and not re.search(r'version:\s+"\d+\.\d+\.\d+"', line):
        fail(requirements, number, "collection Ansible non verrouillée exactement")

defaults = ROOT / "infra" / "ansible" / "roles" / "app" / "defaults" / "main.yml"
for number, line in enumerate(defaults.read_text(encoding="utf-8").splitlines(), start=1):
    if line.startswith("app_caddy_image:") and "@sha256:" not in line:
        fail(defaults, number, "image Caddy non verrouillée par digest")

for versions in sorted((ROOT / "infra" / "terraform" / "stacks").glob("*/*/versions.tf")):
    lock = versions.with_name(".terraform.lock.hcl")
    if not lock.is_file():
        errors.append(f"{lock.relative_to(ROOT)}: fichier de verrouillage absent")

if errors:
    print("\n".join(errors), file=sys.stderr)
    raise SystemExit(1)

print("Chaîne de livraison verrouillée: actions, outils, images, collections et providers.")
