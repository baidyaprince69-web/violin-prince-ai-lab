#!/usr/bin/env python3
"""Verified loader for the compressed procedural 2.5D renderer source."""
from __future__ import annotations

import base64
import gzip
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
exec(compile(_source, str(Path(__file__)), "exec"), globals())
