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
    # Dedicated full-body vector overlay replaces this renderer-safe alias in its shot.
    "violin_body": "violin_open_g3_string",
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


# The core renderer has a small explicit geometry catalogue. The Animation
# Director's full-violin prop is adapted through the supported violin layer,
# hidden for that shot, and replaced with this distinct authored SVG.
_BODY_FRAME_RANGES = []


def _collect_violin_body_ranges(document):
    ranges = []
    if not isinstance(document, dict):
        return ranges
    for shot in document.get("shots", []):
        if not isinstance(shot, dict):
            continue
        layer = next((item for item in shot.get("layers", [])
                      if isinstance(item, dict) and item.get("asset_id") == "violin_body"), None)
        if layer is not None:
            start = int(shot.get("start_frame", 0))
            end = int(shot.get("end_frame_exclusive", 0))
            animated_layer = dict(layer)
            animated_layer["_animation_start_frame"] = start
            animated_layer["_animation_end_frame"] = end
            ranges.append((start, end, animated_layer))
    return ranges


def _active_violin_body_layer(document, frame):
    for start, end, layer in _BODY_FRAME_RANGES:
        if start <= frame < end:
            return layer
    for start, end, layer in _collect_violin_body_ranges(document):
        if start <= frame < end:
            return layer
    return None


def _violin_body_group(frame=499, layer=None):
    layer = layer or {"position": {"x": 0.5, "y": 0.5}, "scale": 1.0}
    position = layer.get("position") if isinstance(layer.get("position"), dict) else {}
    x, y = float(position.get("x", 0.5)), float(position.get("y", 0.5))
    scale = float(layer.get("scale", 1.0))
    animation_start = float(layer.get("_animation_start_frame", 375))
    animation_end = float(layer.get("_animation_end_frame", 500))
    progress = max(0.0, min(1.0, (float(frame) - animation_start) /
                            max(1.0, animation_end - animation_start - 1.0)))
    camera_scale, bow_y = 1.055 - (0.075 * progress), 770.0 - (72.0 * progress)
    tx, ty = (x - 0.5) * 720.0, (y - 0.5) * 1280.0
    transform = (f"translate({tx:.2f} {ty:.2f}) translate(360 640) "
                 f"scale({scale * camera_scale:.4f}) translate(-360 -640)")
    return f'''<g id="vp-full-violin-body" data-vector-asset="violin-body" transform="{transform}">
      <defs>
        <linearGradient id="vpViolinVarnish" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#E7B66D"/><stop offset="0.28" stop-color="#A75C2D"/>
          <stop offset="0.62" stop-color="#6F321D"/><stop offset="1" stop-color="#321A16"/>
        </linearGradient>
        <linearGradient id="vpViolinEdge" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="#512719"/><stop offset="0.48" stop-color="#F0C47A"/><stop offset="1" stop-color="#512719"/>
        </linearGradient>
        <linearGradient id="vpFingerboard" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="#17141A"/><stop offset="0.5" stop-color="#44302A"/><stop offset="1" stop-color="#17141A"/>
        </linearGradient>
        <radialGradient id="vpBodyGlow">
          <stop offset="0" stop-color="#E9AE59" stop-opacity="0.28"/><stop offset="1" stop-color="#E9AE59" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <ellipse cx="360" cy="755" rx="230" ry="395" fill="url(#vpBodyGlow)"/>
      <path d="M360 493 C306 493 270 520 260 569 C251 613 270 657 300 686 C274 708 260 740 260 782 C260 872 307 948 360 974 C413 948 460 872 460 782 C460 740 446 708 420 686 C450 657 469 613 460 569 C450 520 414 493 360 493Z" fill="#2A160F" opacity="0.48" transform="translate(8 12)"/>
      <path d="M360 493 C306 493 270 520 260 569 C251 613 270 657 300 686 C274 708 260 740 260 782 C260 872 307 948 360 974 C413 948 460 872 460 782 C460 740 446 708 420 686 C450 657 469 613 460 569 C450 520 414 493 360 493Z" fill="url(#vpViolinVarnish)" stroke="#3E2118" stroke-width="12"/>
      <path d="M360 506 C312 506 282 531 274 574 C267 613 285 650 314 682 C286 707 275 741 275 780 C275 858 315 923 360 947 C405 923 445 858 445 780 C445 741 434 707 406 682 C435 650 453 613 446 574 C438 531 408 506 360 506Z" fill="none" stroke="url(#vpViolinEdge)" stroke-width="7" opacity="0.95"/>
      <path d="M292 574 C310 538 333 524 360 523 C387 524 410 538 428 574 M278 782 C282 855 319 915 360 936 C401 915 438 855 442 782" fill="none" stroke="#F0BD72" stroke-width="3" opacity="0.35"/>
      <path d="M332 255 L388 255 L402 660 Q360 704 318 660Z" fill="#2B1B1B" stroke="#8A5A39" stroke-width="5"/>
      <path d="M341 215 L379 215 L390 650 L330 650Z" fill="url(#vpFingerboard)" stroke="#8E6947" stroke-width="3"/>
      <path d="M349 223 L371 223 L379 647 L341 647Z" fill="none" stroke="#A68A68" stroke-width="1.8" opacity="0.48"/>
      <path d="M342 221 C330 197 333 169 347 151 C354 141 366 141 373 151 C387 169 390 197 378 221 L378 288 L342 288Z" fill="#482719" stroke="#C58A4D" stroke-width="5"/>
      <path d="M360 146 C388 140 402 161 393 180 C386 194 368 196 360 184 C353 173 362 161 372 164 C381 167 379 178 372 180" fill="none" stroke="#D6A05B" stroke-width="10" stroke-linecap="round"/>
      <path d="M342 250 L378 250" stroke="#D6A05B" stroke-width="5"/>
      <g fill="#B67B46" stroke="#4A2517" stroke-width="3">
        <ellipse cx="327" cy="269" rx="21" ry="8" transform="rotate(-28 327 269)"/>
        <ellipse cx="393" cy="292" rx="21" ry="8" transform="rotate(28 393 292)"/>
        <ellipse cx="327" cy="319" rx="21" ry="8" transform="rotate(-28 327 319)"/>
        <ellipse cx="393" cy="342" rx="21" ry="8" transform="rotate(28 393 342)"/>
      </g>
      <g stroke="#D8D0C4" stroke-width="2.1" opacity="0.92"><path d="M348 224 L348 858"/><path d="M356 224 L356 865"/><path d="M364 224 L364 865"/><path d="M372 224 L372 858"/></g>
      <g fill="none" stroke="#F3CC8A" stroke-width="5" stroke-linecap="round" opacity="0.9">
        <path d="M305 708 C288 719 298 742 288 755 C280 769 292 789 302 797"/>
        <path d="M415 708 C432 719 422 742 432 755 C440 769 428 789 418 797"/>
      </g>
      <path d="M314 716 Q360 695 406 716 L399 750 Q360 760 321 750Z" fill="#E8C78C" stroke="#54301E" stroke-width="5"/>
      <path d="M360 752 L360 882" stroke="#392018" stroke-width="10" opacity="0.9"/>
      <path d="M335 815 Q360 797 385 815 L378 920 Q360 940 342 920Z" fill="#342027" stroke="#9B7049" stroke-width="5"/>
      <path d="M342 826 Q360 816 378 826" stroke="#E9C98C" stroke-width="2" fill="none" opacity="0.8"/>
      <path d="M316 909 Q360 933 404 909" fill="none" stroke="#D8A35E" stroke-width="5"/>
      <g id="vp-bow-lift" transform="translate(0 {bow_y:.2f}) rotate(-7 360 760)">
        <path d="M148 0 Q360 -9 572 0" stroke="#21171A" stroke-width="22" stroke-linecap="round" fill="none"/>
        <path d="M148 0 Q360 -9 572 0" stroke="#B98148" stroke-width="11" stroke-linecap="round" fill="none"/>
        <path d="M151 7 Q360 -2 569 7" stroke="#F5E5C6" stroke-width="3" fill="none" opacity="0.95"/>
        <path d="M145 -8 L145 8 M575 -8 L575 8" stroke="#D8B07A" stroke-width="8" stroke-linecap="round"/>
      </g>
      <path d="M360 493 C306 493 270 520 260 569 C251 613 270 657 300 686 C274 708 260 740 260 782 C260 872 307 948 360 974 C413 948 460 872 460 782 C460 740 446 708 420 686 C450 657 469 613 460 569 C450 520 414 493 360 493Z" fill="none" stroke="#E6B36D" stroke-width="3" opacity="0.6"/>
    </g>'''


def _violin_body_asset_svg():
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="720" height="1280" viewBox="0 0 720 1280">' +
            _violin_body_group(499, {"position": {"x": 0.5, "y": 0.5}, "scale": 1.0}) + '</svg>')


_original_validate_package = validate_package
_original_render = render

def validate_package(document):
    return _original_validate_package(_renderer_compatible_package(document))

def render(document, *args, **kwargs):
    global _BODY_FRAME_RANGES
    _BODY_FRAME_RANGES = _collect_violin_body_ranges(document)
    has_violin_body = bool(_BODY_FRAME_RANGES)
    try:
        result = _original_render(_renderer_compatible_package(document), *args, **kwargs)
    finally:
        _BODY_FRAME_RANGES = []
    if has_violin_body:
        assets_dir = kwargs.get("assets_dir")
        if assets_dir is None and len(args) > 3:
            assets_dir = args[3]
        if assets_dir is not None:
            assets_path = Path(assets_dir)
            assets_path.mkdir(parents=True, exist_ok=True)
            svg_path, png_path = assets_path / "violin_body.svg", assets_path / "violin_body.png"
            svg_path.write_text(_violin_body_asset_svg(), encoding="utf-8")
            import cairosvg
            cairosvg.svg2png(url=str(svg_path), write_to=str(png_path))
        if isinstance(result, dict):
            result["asset_count"] = int(result.get("asset_count", 0)) + 1
    return result

def frame_svg(document, frame):
    body_layer = _active_violin_body_layer(document, frame)
    svg = _original_frame_svg(_renderer_compatible_package(document), frame)
    if 125 <= frame < 250:
        svg = re.sub(r'<text\b[^>]*>\s*VIOLIN\s*/\s*SUSTAINED\s*</text>', "", svg, flags=re.IGNORECASE)
        svg = re.sub(r'<text\b[^>]*>\s*PIANO\s*/\s*DECAY\s*</text>', "", svg, flags=re.IGNORECASE)
    if 375 <= frame < 500 and body_layer is None:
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
    if body_layer is not None:
        svg = re.sub(
            r'(<g\b[^>]*\bdata-asset="violin_open_g3_string"[^>]*)(>)',
            r'\1 visibility="hidden"\2',
            svg,
            count=1,
        )
        overlay = _violin_body_group(frame, body_layer)
        closing = svg.rfind("</svg>")
        if closing >= 0:
            svg = svg[:closing] + overlay + svg[closing:]
    return svg

if __name__ == "__main__":
    raise SystemExit(main())
