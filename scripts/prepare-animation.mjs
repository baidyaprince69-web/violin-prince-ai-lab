import fs from "node:fs";
import path from "node:path";

const baseUrl = process.env.FREELLMAPI_BASE_URL ?? "http://127.0.0.1:3001";
const runnerTemp = process.env.RUNNER_TEMP ?? process.cwd();
const fps = 25;
const width = 720;
const height = 1280;
const framesPerShot = 125;
const allowedPlatforms = new Set(["kilo", "ovh", "aihorde"]);
const preferredModel = "nvidia/nemotron-3.5-super-vl:free";
const evaluationPath = path.join(runnerTemp, "evaluation.json");
const runtimePath = path.join(runnerTemp, "freellmapi-runtime.json");
const apiKeyPath = path.join(runnerTemp, "freellmapi-api-key.txt");
const outputJson = path.join(runnerTemp, "animation-package.json");
const outputMarkdown = path.join(runnerTemp, "animation-package.md");

function readJson(filePath, label) {
  if (!fs.existsSync(filePath)) throw new Error("Missing " + label + ".");
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function meaningful(value, label, minimum = 12) {
  if (typeof value !== "string" || value.trim().length < minimum) {
    throw new Error(label + " must be a meaningful string of at least " + minimum + " characters.");
  }
  return value.trim();
}

function numberInRange(value, minimum, maximum, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(label + " must be a finite number from " + minimum + " to " + maximum + ".");
  }
}

function parseObject(raw) {
  const cleaned = String(raw ?? "")
    .replace(/^\s*[\u0060]{3}(?:json)?\s*/i, "")
    .replace(/\s*[\u0060]{3}\s*$/, "")
    .trim();
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error("Animation Director response was not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Animation Director response must be a JSON object.");
  }
  return parsed;
}

function validateSourceReport(report) {
  if (!report || report.pipelineMode !== "five-stage-small-task") {
    throw new Error("Source report is not a completed five-stage evaluation.");
  }
  if (!Array.isArray(report.stageResults) || report.stageResults.length !== 5 ||
      report.stageResults.some(stage => stage.status !== "success")) {
    throw new Error("All five specialist stages must succeed before animation direction begins.");
  }
  const output = report.assembledOutput;
  if (!output || output.production_approval !== false) {
    throw new Error("A completed plan with production_approval=false is required.");
  }
  if (typeof output.narration !== "string" || !Array.isArray(output.scenes) || output.scenes.length !== 4) {
    throw new Error("The source plan must contain narration and exactly four scenes.");
  }
  if (!output.quality_review || typeof output.quality_review !== "object") {
    throw new Error("The mandatory quality-review result is missing.");
  }
  output.scenes.forEach((scene, index) => {
    if (Number(scene.scene_number) !== index + 1 || Number(scene.duration_seconds) !== 5) {
      throw new Error("Source scenes must be numbered 1–4 and last exactly five seconds.");
    }
  });
  return output;
}

function validateVisualBibleAndAssets(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Visual bible and asset response must be a JSON object.");
  }
  const style = value.visual_bible;
  if (!style || typeof style !== "object") throw new Error("visual_bible is required.");
  meaningful(style.visual_style, "visual_bible.visual_style", 30);
  meaningful(style.lighting_language, "visual_bible.lighting_language", 20);
  meaningful(style.depth_language, "visual_bible.depth_language", 20);
  meaningful(style.camera_language, "visual_bible.camera_language", 20);
  meaningful(style.typography_language, "visual_bible.typography_language", 20);
  if (!Array.isArray(style.palette) || style.palette.length < 2 || style.palette.length > 5) {
    throw new Error("visual_bible.palette must contain 2–5 colors.");
  }
  for (const [index, color] of style.palette.entries()) {
    meaningful(color?.name, "Palette color " + (index + 1) + " name", 2);
    meaningful(color?.usage, "Palette color " + (index + 1) + " usage", 8);
    if (typeof color?.hex !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color.hex)) {
      throw new Error("Palette color " + (index + 1) + " must use a six-digit HEX value.");
    }
  }

  if (!Array.isArray(value.assets) || value.assets.length < 3 || value.assets.length > 9) {
    throw new Error("assets must contain 3–9 distinct production assets.");
  }
  const ids = new Set();
  for (const [index, asset] of value.assets.entries()) {
    const label = "Asset " + (index + 1);
    if (!asset || !/^[a-z][a-z0-9_]{1,47}$/.test(asset.id ?? "")) {
      throw new Error(label + " needs a stable snake_case id.");
    }
    if (ids.has(asset.id)) throw new Error("Duplicate asset id: " + asset.id + ".");
    ids.add(asset.id);
    if (!["character", "prop", "environment", "graphic"].includes(asset.kind)) {
      throw new Error(label + " has an unsupported kind.");
    }
    meaningful(asset.name, label + " name", 3);
    meaningful(asset.description, label + " description", 20);
    meaningful(asset.generation_prompt, label + " generation_prompt", 45);
    meaningful(asset.continuity_lock, label + " continuity_lock", 12);
    numberInRange(asset.depth_default, 0, 1000, label + " depth_default");
    if (typeof asset.transparent_background !== "boolean") {
      throw new Error(label + " must declare transparent_background.");
    }
  }
  return ids;
}

function validateShot(value, sceneNumber, assetIds, source) {
  const label = "Shot " + sceneNumber;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(label + " must be a JSON object.");
  }
  if (Number(value.scene_number) !== sceneNumber) {
    throw new Error(label + " returned a mismatched scene_number.");
  }
  meaningful(value.framing, label + " framing", 16);
  meaningful(value.lighting, label + " lighting", 16);
  meaningful(value.transition, label + " transition", 12);
  meaningful(value.image_prompt, label + " image_prompt", 35);
  meaningful(value.motion_prompt, label + " motion_prompt", 35);

  if (!Array.isArray(value.layers) || value.layers.length < 2 || value.layers.length > 5) {
    throw new Error(label + " must contain 2–5 compositing layers.");
  }
  for (const [index, layer] of value.layers.entries()) {
    const layerLabel = label + " layer " + (index + 1);
    if (!assetIds.has(layer?.asset_id)) {
      throw new Error(layerLabel + " references an unknown asset.");
    }
    numberInRange(layer.depth, 0, 1000, layerLabel + " depth");
    numberInRange(layer.position?.x, 0, 1, layerLabel + " position.x");
    numberInRange(layer.position?.y, 0, 1, layerLabel + " position.y");
    numberInRange(layer.scale, 0.05, 5, layerLabel + " scale");
  }

  if (!Array.isArray(value.motion_beats) || value.motion_beats.length < 1 || value.motion_beats.length > 3) {
    throw new Error(label + " must contain 1–3 timed motion beats.");
  }
  const frameStart = (sceneNumber - 1) * framesPerShot;
  const frameEnd = frameStart + framesPerShot;
  for (const [index, beat] of value.motion_beats.entries()) {
    const beatLabel = label + " motion beat " + (index + 1);
    if (!assetIds.has(beat?.target_asset_id)) throw new Error(beatLabel + " targets an unknown asset.");
    if (!Number.isInteger(beat.start_frame) || !Number.isInteger(beat.end_frame) ||
        beat.start_frame < frameStart || beat.end_frame > frameEnd ||
        beat.end_frame <= beat.start_frame) {
      throw new Error(beatLabel + " must stay inside frames " + frameStart + "–" + (frameEnd - 1) + ".");
    }
    meaningful(beat.action, beatLabel + " action", 16);
    if (!["linear", "ease_in", "ease_out", "ease_in_out", "hold", "spring"].includes(beat.easing)) {
      throw new Error(beatLabel + " uses an unsupported easing value.");
    }
  }

  const camera = value.camera_move;
  if (!camera || typeof camera !== "object") throw new Error(label + " camera_move is required.");
  for (const endpoint of ["from", "to"]) {
    for (const field of ["x", "y", "z", "roll_deg"]) {
      const coordinate = camera[endpoint]?.[field];
      if (typeof coordinate !== "number" || !Number.isFinite(coordinate)) {
        throw new Error(label + " camera " + endpoint + "." + field + " must be numeric.");
      }
    }
  }
  if (!["linear", "ease_in", "ease_out", "ease_in_out"].includes(camera.easing)) {
    throw new Error(label + " camera easing is unsupported.");
  }

  // Carry the review's concrete shared-pitch correction into both early instrument shots.
  const sourceIssueText = JSON.stringify([
    source.quality_review.issues ?? [],
    source.quality_review.suggested_fixes ?? [],
  ]).toLowerCase();
  if (sceneNumber === 1 || sceneNumber === 2) {
    if (/g3|shared g pitch|g string/.test(sourceIssueText)) {
      const shotText = JSON.stringify(value).toLowerCase();
      if (!/(g3|shared g|g-string|g string|open g)/.test(shotText)) {
        throw new Error(label + " must establish the shared G3 pitch referenced by the quality review.");
      }
    }
  }

  return {
    id: "shot_0" + sceneNumber,
    scene_number: sceneNumber,
    start_frame: frameStart,
    end_frame_exclusive: frameEnd,
    framing: value.framing.trim(),
    layers: value.layers,
    motion_beats: value.motion_beats,
    camera_move: camera,
    lighting: value.lighting.trim(),
    transition: value.transition.trim(),
    image_prompt: value.image_prompt.trim(),
    motion_prompt: value.motion_prompt.trim(),
  };
}

function makeContinuityFixes(source) {
  const issues = source.quality_review.issues ?? [];
  const fixes = source.quality_review.suggested_fixes ?? [];
  return issues.map((issue, index) => ({
    source_issue: String(issue),
    implemented_fix: String(fixes[index] ?? "Address this review note in the corresponding shot before any render is considered."),
  }));
}

function writeMarkdown(manifest, report) {
  const lines = [
    "# Violin Prince — 2.5D Animation Production Package",
    "",
    "- **Status:** " + report.status,
    "- **Source topic:** " + report.topic,
    "- **Director calls:** " + (report.subtaskResults?.length ?? 0) + " small requests",
    "- **Canvas:** " + width + "×" + height + " at " + fps + " fps",
    "- **Timeline:** 20 seconds / 500 frames",
    "- **Assets:** " + (manifest?.assets?.length ?? 0),
    "- **Shots:** " + (manifest?.shots?.length ?? 0),
    "",
  ];
  if (manifest) {
    lines.push("## Visual direction", "", manifest.visual_bible.visual_style, "");
    lines.push("## Asset library", "");
    for (const asset of manifest.assets) {
      lines.push("### " + asset.id + " — " + asset.name, "",
        "- **Kind:** " + asset.kind,
        "- **Depth:** " + asset.depth_default,
        "- **Continuity:** " + asset.continuity_lock,
        "", asset.generation_prompt, "");
    }
    lines.push("## Shot production plan", "");
    for (const shot of manifest.shots) {
      lines.push("### " + shot.id + " — Scene " + shot.scene_number, "",
        "- **Frames:** " + shot.start_frame + "–" + (shot.end_frame_exclusive - 1),
        "- **Framing:** " + shot.framing,
        "- **Layers:** " + shot.layers.map(layer => layer.asset_id).join(", "),
        "- **Motion direction:** " + shot.motion_beats.map(beat => beat.action).join("; "),
        "- **Lighting:** " + shot.lighting,
        "- **Transition:** " + shot.transition,
        "", "**Image-generation prompt**", "", shot.image_prompt,
        "", "**Motion-generation prompt**", "", shot.motion_prompt, "");
    }
    lines.push("## Continuity fixes", "");
    for (const fix of manifest.continuity_fixes) {
      lines.push("- **Source issue:** " + fix.source_issue,
        "  **Implemented direction:** " + fix.implemented_fix);
    }
    lines.push("", "## Production constraints", "",
      "- Use the supplied narration exactly as the voiceover source; do not synthesize a replacement voice.",
      "- Use only creator-recorded violin audio already approved for the production project.",
      "- Use the creator-approved Violin Prince character asset if one is included; do not invent or redesign the presenter.",
      "- Place typography directly over the animated scene; do not use subtitle cards or text-box panels.",
      "- This is a production handoff package, not a rendered or approved video.", "");
  }
  if (report.error) lines.push("## Error", "", report.error, "");
  if (Array.isArray(report.subtaskResults) && report.subtaskResults.length) {
    lines.push("## Director request log", "");
    for (const item of report.subtaskResults) {
      lines.push("- **" + item.taskId + ":** " + item.status +
        (item.modelId ? " via " + item.routedVia : "") +
        (item.error ? " — " + item.error : ""));
    }
    lines.push("");
  }
  fs.writeFileSync(outputMarkdown, lines.join("\n"), { mode: 0o600 });
}

const evaluation = readJson(evaluationPath, "completed evaluation.json");
const source = validateSourceReport(evaluation);
const runtime = readJson(runtimePath, "temporary gateway runtime");
const costPolicy = runtime.costPolicy;
if (
  costPolicy?.mode !== "keyless-only" ||
  costPolicy.personalProviderKeysIncluded !== false ||
  !Array.isArray(costPolicy.allowedPlatforms) ||
  [...costPolicy.allowedPlatforms].sort().join(",") !== [...allowedPlatforms].sort().join(",") ||
  !Array.isArray(costPolicy.allowedKiloModels) ||
  !costPolicy.allowedKiloModels.includes("kilo-auto/free")
) {
  throw new Error("Animation Director cost safeguards are invalid; refusing live model requests.");
}
const apiKey = fs.existsSync(apiKeyPath) ? fs.readFileSync(apiKeyPath, "utf8").trim() : "";
if (!apiKey.startsWith("freellmapi-")) throw new Error("Temporary inference key is missing or invalid.");

const directModels = costPolicy.allowedKiloModels.filter(id => id !== "kilo-auto/free");
if (directModels.length < 1) throw new Error("No direct zero-priced Kilo model candidates are available.");
const orderedModels = [
  ...directModels.filter(id => id === preferredModel),
  ...directModels.filter(id => id !== preferredModel),
];
const maxDirectCandidates = Math.min(4, orderedModels.length);
const continuityFixes = makeContinuityFixes(source);
const report = {
  status: "failed",
  topic: evaluation.topic,
  architecture: "split-visual-bible-and-four-shot-calls",
  costPolicy: "keyless-only",
  personalProviderKeysIncluded: false,
  requestedDirectModels: orderedModels.slice(0, maxDirectCandidates),
  canvas: { width, height, fps, duration_seconds: 20, total_frames: 500 },
  production_approval: false,
  subtaskResults: [],
  startedAt: new Date().toISOString(),
};

const systemPrompt =
  "You are the senior animation director and technical art director for Violin Prince. " +
  "Return only one compact JSON object for the assigned subtask. No markdown, preamble, hidden reasoning, or extra commentary. " +
  "Make concrete, production-usable creative decisions. Design original cinematic 2.5D imagery with separately addressable assets, physical depth, motivated lighting and controlled camera motion. " +
  "Do not imitate named creators or copyrighted characters. Do not invent or redesign the Violin Prince presenter; include a character asset only if creator-approved source material is explicitly available. " +
  "Typography must sit directly over the animated scene: never design subtitle cards, text boxes, UI tiles, or panels.";

async function requestOneModel(taskId, prompt, modelId, maxTokens) {
  const response = await fetch(baseUrl + "/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: "Bearer " + apiKey,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: modelId,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: prompt },
      ],
      max_tokens: maxTokens,
      temperature: 0.2,
    }),
    signal: AbortSignal.timeout(70_000),
  });
  const raw = await response.text();
  let data;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error("FreeLLMAPI returned non-JSON HTTP " + response.status + ".");
  }
  if (!response.ok) {
    const error = new Error("HTTP " + response.status + ": " + (data?.error?.message ?? "unknown gateway error"));
    error.status = response.status;
    error.retryAfter = response.headers.get("retry-after");
    throw error;
  }

  const routedVia = response.headers.get("x-routed-via");
  if (!routedVia) throw new Error("Response did not include X-Routed-Via.");
  const [platform, ...modelParts] = routedVia.split("/");
  const routedModel = modelParts.join("/");
  if (!allowedPlatforms.has(String(platform).trim().toLowerCase())) {
    throw new Error("Keyless route guard rejected upstream: " + routedVia + ".");
  }
  if (modelId !== "auto" && routedModel !== modelId) {
    throw new Error("Pinned model " + modelId + " routed unexpectedly to " + routedVia + ".");
  }

  const choice = data?.choices?.[0];
  const responseText = choice?.message?.content;
  if (typeof responseText !== "string" || !responseText.trim()) {
    throw new Error("Animation Director returned an empty response.");
  }
  if (choice.finish_reason === "length") {
    const error = new Error("Animation Director response was truncated at max_tokens.");
    error.truncated = true;
    throw error;
  }
  if (!["stop", "end_turn"].includes(choice?.finish_reason)) {
    throw new Error("Animation Director did not finish naturally; finish_reason was " +
      String(choice?.finish_reason ?? "missing") + ".");
  }
  return {
    value: parseObject(responseText),
    routedVia,
    routedModel,
    finishReason: choice.finish_reason,
    usage: data.usage ?? null,
  };
}

async function runSubtask(taskId, prompt, maxTokens, validator, rotation) {
  const direct = [];
  for (let offset = 0; offset < maxDirectCandidates; offset += 1) {
    direct.push(orderedModels[(rotation + offset) % orderedModels.length]);
  }
  const candidates = [...new Set([...direct, "auto"])];
  const attempts = [];

  for (const modelId of candidates) {
    let budget = maxTokens;
    let expandedRetryUsed = false;
    while (true) {
      try {
        console.log("Animation Director " + taskId + " requesting " + modelId +
          " with max_tokens=" + budget + ".");
        const result = await requestOneModel(taskId, prompt, modelId, budget);
        validator(result.value);
        const success = {
          taskId,
          status: "success",
          modelId,
          routedVia: result.routedVia,
          finishReason: result.finishReason,
          maxTokens: budget,
          usage: result.usage,
          attemptCount: attempts.length + 1,
          attempts,
        };
        report.subtaskResults.push(success);
        return result.value;
      } catch (error) {
        const attempt = {
          modelId,
          maxTokens: budget,
          status: "failed",
          error: error.message,
          httpStatus: Number.isInteger(error.status) ? error.status : null,
        };
        attempts.push(attempt);
        console.log("Animation Director " + taskId + " / " + modelId + " failed: " + error.message);

        // A 429 is a cooldown signal. Do not hammer the same pinned route; move to another
        // independently verified free model. A different model cannot be reached through a pinned request.
        if (Number(error.status) === 429) break;

        // Retry one truncated subtask once with a modest budget increase, not a much larger
        // monolithic document. Then advance to the next independent model candidate.
        if (error.truncated && !expandedRetryUsed) {
          expandedRetryUsed = true;
          budget = Math.min(budget + 400, 2_000);
          console.log("Retrying " + taskId + " once with max_tokens=" + budget + ".");
          continue;
        }
        break;
      }
    }
  }

  const detail = {
    taskId,
    status: "failed",
    attempts,
    error: attempts.length
      ? attempts[attempts.length - 1].error
      : "No approved model candidates were available.",
  };
  report.subtaskResults.push(detail);
  throw new Error(taskId + " failed after " + attempts.length + " bounded attempts: " + detail.error);
}

function globalPrompt() {
  return [
    "TASK: create only the shared VISUAL BIBLE and reusable ASSET LIBRARY for a 20-second portrait 2.5D violin explainer.",
    "Keep this response compact. Use 4–7 assets only. Do not create any shot plans, scene prompts, narration, or camera paths here.",
    "The visual bible must contain visual_style, palette (2–4 {name, hex, usage} values), lighting_language, depth_language, camera_language, typography_language.",
    "Every asset must have id (snake_case), kind (character/prop/environment/graphic), name, description, depth_default (0–1000), transparent_background (boolean), generation_prompt, continuity_lock.",
    "Keep asset descriptions and generation prompts specific but concise. Use assets that can be reused across several shots. Use isolated instrument elements and distinct background/foreground layers where useful.",
    "Do not create a character/presenter asset unless creator-approved character source material is explicitly present below.",
    "Do not place typography inside cards or panels. Typography is direct-on-scene.",
    "Return exactly one JSON object with keys visual_bible and assets. All fields must contain finished content.",
    "Source topic: " + evaluation.topic,
    "Source narration: " + source.narration,
    "Source scenes (summaries): " + JSON.stringify(source.scenes.map(scene => ({
      scene_number: scene.scene_number,
      visual: String(scene.visual).slice(0, 260),
      motion: String(scene.motion).slice(0, 180),
    }))),
  ].join("\n");
}

function shotPrompt(sceneNumber, visualBible, assets) {
  const scene = source.scenes[sceneNumber - 1];
  const startFrame = (sceneNumber - 1) * framesPerShot;
  const endFrame = startFrame + framesPerShot;
  const sourceFixes = continuityFixes.map(item => ({
    issue: item.source_issue,
    fix: item.implemented_fix,
  }));
  const needsPitchFix = /g3|shared g pitch|g string/i.test(JSON.stringify(sourceFixes));
  const pitchInstruction = needsPitchFix && (sceneNumber === 1 || sceneNumber === 2)
    ? "SHARED G3 PITCH: explicitly establish the same G3 reference in this scene. Scene 1 identifies the violin G string; Scene 2 identifies the matching piano G3 key. Put the mark directly over the scene, never in a card."
    : needsPitchFix && sceneNumber === 4
      ? "G3 CONTINUITY: reuse exactly the same G3 pitch reference established in Scenes 1 and 2; do not introduce another pitch."
      : "Preserve the amber violin / cyan piano visual identity.";

  const sharedLook = {
    visual_style: visualBible.visual_style,
    palette: visualBible.palette,
    lighting_language: visualBible.lighting_language,
    depth_language: visualBible.depth_language,
    camera_language: visualBible.camera_language,
    typography_language: visualBible.typography_language,
  };
  const assetCandidates = assets.map(asset => ({
    id: asset.id,
    kind: asset.kind,
    name: asset.name,
    continuity_lock: asset.continuity_lock,
  }));
  const sourceScene = {
    visual: String(scene.visual).slice(0, 220),
    motion: String(scene.motion).slice(0, 150),
    camera: String(scene.camera ?? "").slice(0, 90),
    lighting: String(scene.lighting ?? "").slice(0, 90),
    transition: String(scene.transition ?? "").slice(0, 90),
  };

  return [
    "TASK: direct ONLY Scene " + sceneNumber + " of a four-shot cinematic 2.5D animation.",
    "Return a very compact JSON object. Do not return layer arrays, coordinates, frame numbers, or explanatory prose; the local assembler supplies those deterministically.",
    "Exact shot timing: 25 fps, frames " + startFrame + " to " + (endFrame - 1) + " inclusive.",
    "Choose primary_asset_id (the focal object; not an environment) and secondary_asset_id (a different existing asset) from this list only: " + JSON.stringify(assetCandidates) + ".",
    "Shared look: " + JSON.stringify(sharedLook) + ".",
    "Source narration: " + source.narration,
    "This scene: " + JSON.stringify(sourceScene) + ".",
    "Quality-review continuity: " + JSON.stringify(sourceFixes) + ".",
    pitchInstruction,
    "Return exactly these keys: scene_number, primary_asset_id, secondary_asset_id, framing, action, camera_move, lighting, transition, image_prompt, motion_prompt, continuity_cue.",
    "camera_move must be one of: push_in, pull_out, slide_left, slide_right, tilt_up, tilt_down, arc_left, arc_right.",
    "Keep framing, action, lighting, transition and continuity_cue to one short sentence each. image_prompt max 35 words; motion_prompt max 40 words.",
    "Describe visible continuous object motion, layered parallax and a motivated camera movement. No slideshow. No cards, panels, replacement presenter, synthetic voice or replacement music.",
    "scene_number must be " + sceneNumber + "."
  ].join("\n");
}

function validateCompactShot(value, sceneNumber, assetIds, assets, source) {
  const label = "Scene " + sceneNumber;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(label + " compact direction must be a JSON object.");
  }
  if (Number(value.scene_number) !== sceneNumber) {
    throw new Error(label + " returned a mismatched scene_number.");
  }
  if (!assetIds.has(value.primary_asset_id) || !assetIds.has(value.secondary_asset_id) ||
      value.primary_asset_id === value.secondary_asset_id) {
    throw new Error(label + " must choose two different existing asset IDs.");
  }
  const primary = assets.find(asset => asset.id === value.primary_asset_id);
  if (!primary || primary.kind === "environment") {
    throw new Error(label + " primary_asset_id must identify a focal non-environment asset.");
  }
  meaningful(value.framing, label + " framing", 16);
  meaningful(value.action, label + " action", 16);
  meaningful(value.lighting, label + " lighting", 16);
  meaningful(value.transition, label + " transition", 12);
  meaningful(value.image_prompt, label + " image_prompt", 30);
  meaningful(value.motion_prompt, label + " motion_prompt", 30);
  meaningful(value.continuity_cue, label + " continuity_cue", 10);
  if (!["push_in", "pull_out", "slide_left", "slide_right", "tilt_up", "tilt_down", "arc_left", "arc_right"].includes(value.camera_move)) {
    throw new Error(label + " camera_move uses an unsupported preset.");
  }

  const sourceIssueText = JSON.stringify([
    source.quality_review.issues ?? [],
    source.quality_review.suggested_fixes ?? [],
  ]).toLowerCase();
  if (/g3|shared g pitch|g string/.test(sourceIssueText) &&
      [1, 2, 4].includes(sceneNumber) &&
      !/(g3|shared g|g-string|g string|open g)/i.test(JSON.stringify(value))) {
    throw new Error(label + " must establish or preserve the shared G3 pitch reference.");
  }
}

function expandCompactShot(value, sceneNumber, assets) {
  const startFrame = (sceneNumber - 1) * framesPerShot;
  const endFrame = startFrame + framesPerShot;
  const primary = assets.find(asset => asset.id === value.primary_asset_id);
  const secondary = assets.find(asset => asset.id === value.secondary_asset_id);
  const environment = assets.find(asset => asset.kind === "environment");
  const background = environment && environment.id !== primary.id ? environment : secondary;
  const supporting = secondary.id !== background.id ? secondary : null;
  const clampDepth = number => Math.max(0, Math.min(1000, Number(number) || 0));

  const layers = [{
    asset_id: background.id,
    depth: clampDepth(background.depth_default),
    position: { x: 0.5, y: 0.5 },
    scale: 1,
  }];
  if (supporting) {
    layers.push({
      asset_id: supporting.id,
      depth: clampDepth(supporting.depth_default),
      position: { x: 0.48, y: 0.52 },
      scale: 0.96,
    });
  }
  layers.push({
    asset_id: primary.id,
    depth: clampDepth(primary.depth_default),
    position: { x: 0.52, y: 0.53 },
    scale: 1.08,
  });

  const cameraPresets = {
    push_in:    { from: { x: 0, y: 0, z: 1000, roll_deg: 0 }, to: { x: 0, y: 0, z: 920, roll_deg: 0 } },
    pull_out:   { from: { x: 0, y: 0, z: 900, roll_deg: 0 }, to: { x: 0, y: 0, z: 1000, roll_deg: 0 } },
    slide_left: { from: { x: 0.08, y: 0, z: 980, roll_deg: 0 }, to: { x: -0.08, y: 0, z: 980, roll_deg: 0 } },
    slide_right:{ from: { x: -0.08, y: 0, z: 980, roll_deg: 0 }, to: { x: 0.08, y: 0, z: 980, roll_deg: 0 } },
    tilt_up:    { from: { x: 0, y: 0.08, z: 980, roll_deg: 0 }, to: { x: 0, y: -0.08, z: 980, roll_deg: 0 } },
    tilt_down:  { from: { x: 0, y: -0.08, z: 980, roll_deg: 0 }, to: { x: 0, y: 0.08, z: 980, roll_deg: 0 } },
    arc_left:   { from: { x: 0.04, y: 0, z: 1000, roll_deg: 0.8 }, to: { x: -0.06, y: 0, z: 940, roll_deg: -0.8 } },
    arc_right:  { from: { x: -0.04, y: 0, z: 1000, roll_deg: -0.8 }, to: { x: 0.06, y: 0, z: 940, roll_deg: 0.8 } },
  };
  const camera = cameraPresets[value.camera_move];

  return {
    scene_number: sceneNumber,
    framing: value.framing,
    layers,
    motion_beats: [
      {
        start_frame: startFrame,
        end_frame: endFrame - 5,
        target_asset_id: primary.id,
        action: value.action + " Continuity: " + value.continuity_cue,
        easing: "ease_in_out",
      },
      {
        start_frame: startFrame + 8,
        end_frame: endFrame - 1,
        target_asset_id: background.id,
        action: "Move subtly opposite the camera to create steady multi-plane parallax.",
        easing: "linear",
      },
    ],
    camera_move: { ...camera, easing: "ease_in_out" },
    lighting: value.lighting,
    transition: value.transition,
    image_prompt: value.image_prompt,
    motion_prompt: value.motion_prompt + " Camera preset: " + value.camera_move +
      ". Continuity: " + value.continuity_cue + ". Maintain stable object identity and layered parallax.",
  };
}
let visualBible = null;
let assets = null;
const shots = [];

try {
  const globalResult = await runSubtask(
    "visual_bible_and_assets",
    globalPrompt(),
    1800,
    value => validateVisualBibleAndAssets(value),
    0
  );
  visualBible = globalResult.visual_bible;
  assets = globalResult.assets;
  const assetIds = validateVisualBibleAndAssets(globalResult);

  for (let sceneNumber = 1; sceneNumber <= 4; sceneNumber += 1) {
    const prompt = shotPrompt(sceneNumber, visualBible, assets);
    const shotResult = await runSubtask(
      "scene_" + sceneNumber,
      prompt,
      800,
      value => validateCompactShot(value, sceneNumber, assetIds, assets, source),
      sceneNumber % orderedModels.length
    );
    shots.push(validateShot(expandCompactShot(shotResult, sceneNumber, assets), sceneNumber, assetIds, source));
  }
} catch (error) {
  report.error = error.message;
  report.completedAt = new Date().toISOString();
  report.partial = visualBible && assets ? {
    visual_bible: visualBible,
    assets,
    shots,
    continuity_fixes: continuityFixes,
    completed_scene_count: shots.length,
  } : null;
  fs.writeFileSync(outputJson, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  const partialManifest = visualBible && assets
    ? { visual_bible: visualBible, assets, shots, continuity_fixes: continuityFixes }
    : null;
  writeMarkdown(partialManifest, report);
  throw error;
}

const packageDocument = {
  schema: "violin-prince-2p5d-animation-package/v1",
  generated_at: new Date().toISOString(),
  project: {
    title: source.title,
    topic: evaluation.topic,
    narration: source.narration,
    width,
    height,
    fps,
    duration_seconds: 20,
    total_frames: 500,
    aspect_ratio: "9:16",
  },
  visual_bible: visualBible,
  assets,
  shots,
  continuity_fixes: continuityFixes,
  creative_constraints: {
    typography: "Place animated typography directly over the scene; no subtitle cards or text-box panels.",
    voiceover: "Use the supplied narration and the existing approved private voice workflow; do not synthesize a replacement voice in the AI Lab.",
    music: "Use only creator-recorded violin audio already approved for the production project; do not generate or source substitute violin music.",
    presenter: "Use the creator-approved Violin Prince character asset if available; do not invent or redesign the presenter.",
    asset_generation: "Prompts describe assets to be created by a future renderer or approved generation service; no assets are generated by this package step.",
  },
  approval: {
    production_approval: false,
    creator_review_required: true,
    publishing_authorized: false,
  },
  source_review: {
    issues: source.quality_review.issues ?? [],
    suggested_fixes: source.quality_review.suggested_fixes ?? [],
  },
  model_provenance: {
    zero_cost_mode: "keyless-only",
    personal_provider_keys_included: false,
    subtasks: report.subtaskResults,
  },
};
report.status = "success";
report.completedAt = new Date().toISOString();
report.assetCount = assets.length;
report.shotCount = shots.length;
report.totalFrames = 500;
report.production_approval = false;
fs.writeFileSync(outputJson, JSON.stringify(packageDocument, null, 2) + "\n", { mode: 0o600 });
writeMarkdown(packageDocument, report);
console.log("2.5D animation production package created: " + assets.length +
  " assets, " + shots.length + " separately directed shots, 500 frames.");
console.log("Five small Director calls were assembled locally. No media was rendered and no production approval was granted.");
