#!/usr/bin/env python3
"""Verified loader and presentation-fix layer for the procedural renderer."""
from __future__ import annotations
import base64
import gzip
import re
from pathlib import Path

_source_dir = Path(__file__).with_name("renderer-source")
_parts = sorted(_source_dir.glob("part-*.b64"))
if len(_parts) != 7:
    raise RuntimeError(f"Expected 7 renderer source segments; found {len(_parts)}.")
_encoded = "".join(part.read_text(encoding="ascii").strip() for part in _parts)
if len(_encoded) != 11068:
    raise RuntimeError(f"Renderer source payload is incomplete ({len(_encoded)} base64 characters).")
_source = gzip.decompress(base64.b64decode(_encoded, validate=True)).decode("utf-8")
if len(_source) != 26690:
    raise RuntimeError(f"Renderer source length check failed ({len(_source)} characters).")

# Suppress the embedded implementation's CLI guard until the correction layer is installed.
_entry_name = __name__
__name__ = "_violin_prince_renderer_implementation"
exec(compile(_source, str(Path(__file__)), "exec"), globals())
__name__ = _entry_name

_original_frame_svg = frame_svg


import json

# The animation-package v1 contract uses the IDs authored by the current
# Animation Director. This adapter maps only the currently implemented
# instrument geometry into renderer-native IDs. Unknown referenced assets
# remain unchanged and are rejected by the underlying renderer.
_CURRENT_TO_RENDERER = {
    "violin_g_string": "violin_open_g3_string",
    "piano_g3_key": "piano_g3_key_action",
    "violin_environment": "studio_instrument_void",
    "piano_environment": "studio_instrument_void",
}

def _renderer_compatible_package(document):
    if not isinstance(document, dict):
        return document
    adapted = json.loads(json.dumps(document))
    referenced = set()
    for shot in adapted.get("shots", []):
        for layer in shot.get("layers", []):
            if isinstance(layer, dict) and isinstance(layer.get("asset_id"), str):
                referenced.add(layer["asset_id"])
        for beat in shot.get("motion_beats", []):
            if isinstance(beat, dict) and isinstance(beat.get("target_asset_id"), str):
                referenced.add(beat["target_asset_id"])

    normalized_assets = []
    seen = set()
    for original in adapted.get("assets", []):
        if not isinstance(original, dict) or not isinstance(original.get("id"), str):
            normalized_assets.append(original)
            continue
        original_id = original["id"]
        # The current package includes a reusable violin-body asset that may
        # not be used by these four G3 shots. Omit it only when unreferenced.
        if original_id == "violin_body" and original_id not in referenced:
            continue
        normalized_id = _CURRENT_TO_RENDERER.get(original_id, original_id)
        asset = dict(original)
        asset["id"] = normalized_id
        if normalized_id == "studio_instrument_void":
            asset["kind"] = "environment"
            asset["name"] = "Studio Instrument Void"
            asset["transparent_background"] = False
        elif normalized_id == "violin_open_g3_string":
            asset["name"] = "Violin Open G3 String"
            asset["kind"] = "prop"
        elif normalized_id == "piano_g3_key_action":
            asset["name"] = "Piano G3 Key Action"
            asset["kind"] = "prop"
        if normalized_id not in seen:
            normalized_assets.append(asset)
            seen.add(normalized_id)
    if "spectral_comparison_arcs" not in seen:
        normalized_assets.append({
            "id": "spectral_comparison_arcs",
            "kind": "graphic",
            "name": "Spectral Comparison Arcs",
            "transparent_background": True,
        })
        seen.add("spectral_comparison_arcs")
    adapted["assets"] = normalized_assets

    for shot in adapted.get("shots", []):
        for layer in shot.get("layers", []):
            if isinstance(layer, dict):
                asset_id = layer.get("asset_id")
                layer["asset_id"] = _CURRENT_TO_RENDERER.get(asset_id, asset_id)
        for beat in shot.get("motion_beats", []):
            if isinstance(beat, dict):
                asset_id = beat.get("target_asset_id")
                beat["target_asset_id"] = _CURRENT_TO_RENDERER.get(asset_id, asset_id)
    return adapted

_original_validate_package = validate_package
_original_render = render

def validate_package(document):
    return _original_validate_package(_renderer_compatible_package(document))

def render(document, *args, **kwargs):
    return _original_render(_renderer_compatible_package(document), *args, **kwargs)

def frame_svg(document, frame):
    svg = _original_frame_svg(_renderer_compatible_package(document), frame)
    if 125 <= frame < 250:
        svg = re.sub(r'<text\b[^>]*>\s*VIOLIN\s*/\s*SUSTAINED\s*</text>', "", svg, flags=re.IGNORECASE)
        svg = re.sub(r'<text\b[^>]*>\s*PIANO\s*/\s*DECAY\s*</text>', "", svg, flags=re.IGNORECASE)
    if 375 <= frame < 500:
        layouts = (("violin_open_g3_string", 194.40, 704.00), ("piano_g3_key_action", 525.60, 704.00))
        for asset_id, x, y in layouts:
            marker = f'data-asset="{asset_id}" transform="'
            marker_at = svg.find(marker)
            if marker_at < 0:
                continue
            start = marker_at + len(marker)
            end = svg.find('">', start)
            if end < 0:
                continue
            transform = svg[start:end]
            transform = re.sub(r"translate\([^)]*\)", f"translate({x:.2f} {y:.2f})", transform, count=1)
            transform = re.sub(r"scale\(([0-9.]+)\)", lambda match: f"scale({float(match.group(1)) * (0.60 / 0.54):.4f})", transform, count=1)
            svg = svg[:start] + transform + svg[end:]
    return svg

if __name__ == "__main__":
    raise SystemExit(main())
