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

def frame_svg(document, frame):
    svg = _original_frame_svg(document, frame)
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
