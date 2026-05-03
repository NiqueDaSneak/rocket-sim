"""
ComfyUI-driven PBR texture generator for the rocket sim.

Generates albedo / normal / roughness PNGs for each material defined in
scripts/comfy_workflows/material_prompts.json by submitting a parameterised
FLUX (or SDXL fallback) workflow to a running ComfyUI server.

Usage:
    python scripts/comfy_textures.py --material booster_fuselage
    python scripts/comfy_textures.py --all
    python scripts/comfy_textures.py --all --backend sdxl   # Juggernaut XL fallback
    python scripts/comfy_textures.py --material heat_shield_tiles --maps albedo normal

Outputs land at:
    public/assets/textures/<material>/<map_type>.png

Run from the rocket-sim repo root.
"""
from __future__ import annotations

import argparse
import copy
import json
import sys
import time
import urllib.parse
import urllib.request
import urllib.error
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
WORKFLOWS_DIR = REPO_ROOT / "scripts" / "comfy_workflows"
TEXTURES_DIR = REPO_ROOT / "public" / "assets" / "textures"
DEFAULT_SERVER = "http://localhost:8188"
DEFAULT_MAPS = ("albedo", "normal", "roughness")


# ---------------------------------------------------------------------------
# Tiny HTTP helpers (stdlib only — no requests dependency)
# ---------------------------------------------------------------------------

def _http_post_json(url: str, payload: dict[str, Any], timeout: float = 60.0) -> dict[str, Any]:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _http_get_json(url: str, timeout: float = 30.0) -> dict[str, Any]:
    with urllib.request.urlopen(url, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _http_get_bytes(url: str, timeout: float = 60.0) -> bytes:
    with urllib.request.urlopen(url, timeout=timeout) as resp:
        return resp.read()


# ---------------------------------------------------------------------------
# Workflow assembly + submission
# ---------------------------------------------------------------------------

def _strip_meta(workflow: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in workflow.items() if not k.startswith("_")}


def _patch_workflow(
    template: dict[str, Any],
    *,
    prompt: str,
    negative_prompt: str,
    seed: int,
    width: int,
    height: int,
    filename_prefix: str,
) -> dict[str, Any]:
    wf = copy.deepcopy(_strip_meta(template))

    # Positive text encode is node "5" in both templates.
    if "5" in wf and wf["5"]["class_type"] == "CLIPTextEncode":
        wf["5"]["inputs"]["text"] = prompt
    # Negative text encode is node "6".
    if "6" in wf and wf["6"]["class_type"] == "CLIPTextEncode":
        wf["6"]["inputs"]["text"] = negative_prompt

    # Latent image (size) — node "9" in both templates.
    if "9" in wf and "width" in wf["9"]["inputs"]:
        wf["9"]["inputs"]["width"] = width
        wf["9"]["inputs"]["height"] = height

    # Sampler seed — node "10".
    if "10" in wf and "seed" in wf["10"]["inputs"]:
        wf["10"]["inputs"]["seed"] = seed

    # Filename prefix — node "12".
    if "12" in wf and wf["12"]["class_type"] == "SaveImage":
        wf["12"]["inputs"]["filename_prefix"] = filename_prefix

    return wf


def _submit_prompt(server: str, workflow: dict[str, Any]) -> str:
    response = _http_post_json(f"{server}/prompt", {"prompt": workflow})
    if "prompt_id" not in response:
        raise RuntimeError(f"ComfyUI rejected prompt: {response}")
    return response["prompt_id"]


def _wait_for_history(server: str, prompt_id: str, timeout: float = 600.0) -> dict[str, Any]:
    """Poll /history/<id> until the entry exists and has outputs."""
    start = time.time()
    backoff = 1.0
    while time.time() - start < timeout:
        try:
            history = _http_get_json(f"{server}/history/{prompt_id}")
        except urllib.error.URLError:
            history = {}
        entry = history.get(prompt_id)
        if entry and entry.get("outputs"):
            status = entry.get("status", {})
            # ComfyUI marks completed prompts in status.completed (bool) or
            # by emitting outputs at all. Outputs presence is sufficient.
            if status.get("status_str") == "error":
                raise RuntimeError(f"ComfyUI prompt {prompt_id} failed: {status}")
            return entry
        time.sleep(backoff)
        backoff = min(backoff * 1.3, 5.0)
    raise TimeoutError(f"ComfyUI prompt {prompt_id} did not finish within {timeout}s")


def _download_first_image(server: str, history_entry: dict[str, Any]) -> bytes:
    outputs = history_entry.get("outputs", {})
    for _node_id, node_out in outputs.items():
        for img in node_out.get("images", []) or []:
            if img.get("type") not in (None, "output", "temp"):
                continue
            params = {
                "filename": img["filename"],
                "subfolder": img.get("subfolder", ""),
                "type": img.get("type", "output"),
            }
            url = f"{server}/view?{urllib.parse.urlencode(params)}"
            return _http_get_bytes(url)
    raise RuntimeError(f"No image outputs found in history entry: {history_entry}")


# ---------------------------------------------------------------------------
# Generation orchestration
# ---------------------------------------------------------------------------

def _seed_for(material: str, map_type: str) -> int:
    # Deterministic-ish seed from material/map names (so reruns are reproducible
    # but each (material, map) pair is distinct).
    h = abs(hash((material, map_type)))
    return h % (2**31 - 1)


def generate_one(
    *,
    server: str,
    workflow_template: dict[str, Any],
    material: str,
    map_type: str,
    prompt: str,
    negative_prompt: str,
    width: int,
    height: int,
    out_dir: Path,
    skip_existing: bool,
) -> tuple[str, Path, float, str]:
    """Returns (status, path, elapsed_s, message). Status is one of:
    'ok', 'skipped', 'failed'.
    """
    out_path = out_dir / material / f"{map_type}.png"
    if skip_existing and out_path.exists():
        return ("skipped", out_path, 0.0, "already exists")

    out_path.parent.mkdir(parents=True, exist_ok=True)

    seed = _seed_for(material, map_type)
    prefix = f"rocket_pbr/{material}_{map_type}"
    wf = _patch_workflow(
        workflow_template,
        prompt=prompt,
        negative_prompt=negative_prompt,
        seed=seed,
        width=width,
        height=height,
        filename_prefix=prefix,
    )

    t0 = time.time()
    try:
        prompt_id = _submit_prompt(server, wf)
        entry = _wait_for_history(server, prompt_id)
        png_bytes = _download_first_image(server, entry)
    except Exception as exc:  # noqa: BLE001
        return ("failed", out_path, time.time() - t0, f"{type(exc).__name__}: {exc}")

    out_path.write_bytes(png_bytes)
    return ("ok", out_path, time.time() - t0, f"{len(png_bytes) / 1024:.1f} KB")


def _load_template(backend: str) -> dict[str, Any]:
    fname = "flux_pbr.json" if backend == "flux" else "sdxl_pbr.json"
    path = WORKFLOWS_DIR / fname
    return json.loads(path.read_text(encoding="utf-8"))


def _load_prompts() -> dict[str, Any]:
    return json.loads((WORKFLOWS_DIR / "material_prompts.json").read_text(encoding="utf-8"))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="ComfyUI PBR texture generator for rocket-sim")
    ap.add_argument("--material", help="Single material name (omit with --all)")
    ap.add_argument("--all", action="store_true", help="Generate all materials")
    ap.add_argument(
        "--maps",
        nargs="+",
        default=list(DEFAULT_MAPS),
        choices=list(DEFAULT_MAPS),
        help="Subset of map types to generate",
    )
    ap.add_argument("--backend", choices=("flux", "sdxl"), default="flux")
    ap.add_argument("--server", default=DEFAULT_SERVER)
    ap.add_argument("--width", type=int, default=1024)
    ap.add_argument("--height", type=int, default=1024)
    ap.add_argument("--out", type=Path, default=TEXTURES_DIR)
    ap.add_argument(
        "--skip-existing",
        action="store_true",
        help="Skip materials/maps whose PNG already exists",
    )
    args = ap.parse_args(argv)

    if not args.material and not args.all:
        ap.error("must pass --material <name> or --all")

    template = _load_template(args.backend)
    prompts = _load_prompts()
    negative = prompts["_meta"]["negative"]

    materials: list[str]
    if args.all:
        materials = [k for k in prompts.keys() if not k.startswith("_")]
    else:
        if args.material not in prompts:
            ap.error(
                f"unknown material '{args.material}'. Known: "
                + ", ".join(k for k in prompts.keys() if not k.startswith("_"))
            )
        materials = [args.material]

    print(f"[comfy_textures] backend={args.backend} server={args.server}")
    print(f"[comfy_textures] materials={materials}")
    print(f"[comfy_textures] maps={args.maps}")
    print(f"[comfy_textures] out={args.out}")

    overall_start = time.time()
    rows: list[tuple[str, str, str, str, float]] = []  # (material, map, status, msg, elapsed)

    for mat in materials:
        for mp in args.maps:
            if mp not in prompts[mat]:
                rows.append((mat, mp, "missing-prompt", "no prompt defined", 0.0))
                print(f"  SKIP {mat}/{mp}: no prompt defined")
                continue
            prompt = prompts[mat][mp]
            print(f"  GEN  {mat}/{mp} ...", flush=True)
            status, path, elapsed, msg = generate_one(
                server=args.server,
                workflow_template=template,
                material=mat,
                map_type=mp,
                prompt=prompt,
                negative_prompt=negative,
                width=args.width,
                height=args.height,
                out_dir=args.out,
                skip_existing=args.skip_existing,
            )
            rows.append((mat, mp, status, msg, elapsed))
            tag = {"ok": "OK  ", "skipped": "SKIP", "failed": "FAIL"}[status]
            print(f"  {tag} {mat}/{mp} ({elapsed:.1f}s) -> {path}  [{msg}]")

    total = time.time() - overall_start
    ok = sum(1 for r in rows if r[2] == "ok")
    skip = sum(1 for r in rows if r[2] in ("skipped", "missing-prompt"))
    fail = sum(1 for r in rows if r[2] == "failed")
    print()
    print(f"[comfy_textures] done in {total:.1f}s — {ok} ok, {skip} skipped, {fail} failed")
    if fail:
        print("[comfy_textures] failures:")
        for mat, mp, status, msg, elapsed in rows:
            if status == "failed":
                print(f"   - {mat}/{mp}: {msg}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
