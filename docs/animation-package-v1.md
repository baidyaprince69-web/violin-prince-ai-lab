# 2.5D Animation Package — v1

## Purpose

This contract carries the five-stage Director plan into an isolated animation-production system. It is renderer-neutral so a later Remotion, WebGL, or other compositor adapter can consume it without changing the creative pipeline.

The package contains directions and prompts, not generated media. It is not a render receipt, production approval, or publishing authorization.

## Project coordinate system

The current output target is portrait 720×1280 at 25 frames per second:

- Total duration: 20 seconds.
- Total frames: 500.
- Four shots, each 125 frames.
- Frame ranges are start-inclusive and end-exclusive.

| Shot | Start frame | End frame (exclusive) | Duration |
|---|---:|---:|---:|
| shot_01 | 0 | 125 | 5 s |
| shot_02 | 125 | 250 | 5 s |
| shot_03 | 250 | 375 | 5 s |
| shot_04 | 375 | 500 | 5 s |

Layer positions use normalized stage coordinates: x and y range from 0 to 1, with (0,0) at the upper-left. Layer depth is a relative value from 0 to 1000; the compositor adapter defines the exact camera-space mapping. Scale is a positive multiplier. Camera x/y/z and roll values are renderer-neutral transform values; an adapter maps them to the chosen engine.

## Package structure

The generated `animation-package.json` has these top-level fields:

- `schema`: the versioned identifier `violin-prince-2p5d-animation-package/v1`.
- `project`: title, topic, narration, dimensions, frame rate, duration, frame count, and aspect ratio.
- `visual_bible`: shared visual style, palette, lighting language, depth language, camera language, and typography language.
- `assets`: reusable visual assets and their prompts.
- `shots`: the four ordered shot instructions.
- `continuity_fixes`: fixes carried forward from the mandatory quality review.
- `creative_constraints`: creator-specific voice, music, presenter, and typography rules.
- `approval`: creator-review and publishing authorization flags.
- `source_review`: the fifth-stage issues and suggested fixes.
- `model_provenance`: requested model, verified upstream route, usage, and keyless policy.

## Assets

Each asset has:

- A stable `id` in snake_case.
- `kind`: character, prop, environment, or graphic.
- A human-readable name and visual description.
- `depth_default` from 0 to 1000.
- `transparent_background` to indicate whether an isolated layer is expected.
- `generation_prompt` for an approved downstream image/asset generator.
- `continuity_lock` describing features that must remain consistent across shots.

A presenter asset must not be invented or redesigned by the Animation Director. A renderer may use the creator-approved Violin Prince character asset if one is available; otherwise it must omit the presenter or mark the asset as awaiting creator-approved source material.

## Shots

Each shot has a stable ID, source scene number, exact frame range, framing, layers, motion beats, camera move, lighting, transition, image prompt, and motion prompt.

Each layer references an existing asset ID and contains normalized position, scale, and relative depth. Each motion beat references an existing asset ID and defines a start-inclusive/end-exclusive frame interval, action, and easing. Supported easing values are linear, ease_in, ease_out, ease_in_out, hold, and spring.

Camera moves contain numeric `from` and `to` transforms with x, y, z, and roll_deg, plus an easing value. The contract expresses creative direction; the renderer adapter is responsible for mapping it to the target engine.

## Cross-instrument pitch consistency

When the source topic compares a violin and piano playing the same note, the package requires one explicit shared pitch across both instruments:

- Violin: open G3 string.
- Piano: matching G3 key.
- The spoken narration, scene descriptions and generated asset cues must explicitly identify G3.
- The narration must say that both instruments play G3; omitting the note name fails validation.
- A violin G-string reference paired with piano Middle C/C4 is a mismatch and must fail validation.

This is a content-integrity check, not a visual-style preference. The source-scene validator, Animation Director asset validator, and shot validator all enforce it before a package can be accepted.

## Creator and production constraints

- Use the supplied narration as the script source; the AI Lab does not synthesize voice.
- Use only creator-recorded violin audio already approved for the production project.
- Use the creator-approved Violin Prince presenter asset if available; do not create an unapproved replacement.
- Place typography directly over animated footage; do not use subtitle cards or card-style text boxes.
- Keep the package in the AI Lab. It must not write into the production website repository or alter production publishing workflows.

The package always records:

- `approval.production_approval = false`
- `approval.creator_review_required = true`
- `approval.publishing_authorized = false`

## Procedural 2.5D renderer proof v1

The AI Lab includes a separate procedural vector renderer for the current G3 violin-versus-piano package. It consumes the package's four shots, compositing layers, motion beats and camera transforms and exports:

- A silent H.264 MP4 at 720×1280, 25 fps, 500 frames and 20 seconds.
- Three unique renderer-native SVG and PNG geometry assets for the two instruments and one shared studio background.
- Four full-resolution PNG scene keyframes.
- A JSON render receipt with frame count, codec, duration, file size and SHA-256.

The adapter maps the current Animation Director IDs `violin_g_string` and `piano_g3_key` to the renderer's authored violin-string and piano-action geometry. The two instrument-specific environment IDs currently map to one shared `studio_instrument_void` background. The locally authored `violin_body` asset is omitted only while no shot references it. If a shot references an asset without authored renderer geometry, validation fails instead of substituting generic art.

This is a procedural vector proof, not photoreal image generation, a general-purpose renderer, a true-3D scene, or the creator-approved Violin Prince presenter rig. It contains no voice, music or creator-recorded violin audio. Production approval and publishing authorization remain false, and creator review is required.

## Next adapter milestone

Future adapter work can add dedicated violin and piano environments, render the full locally authored asset set, add creator-approved character rigging, and integrate approved recorded audio. Any accepted output moving into the production Autopilot remains a separate, explicitly reviewed integration.
