import fs from "node:fs";
import path from "node:path";

const baseUrl = process.env.FREELLMAPI_BASE_URL ?? "http://127.0.0.1:3001";
const runnerTemp = process.env.RUNNER_TEMP ?? process.cwd();
const fps = 25;
const width = 720;
const height = 1280;
const framesPerShot = 125;
const allowedPlatforms = new Set(["kilo", "ovh", "aihorde"]);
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
  let cleaned = String(raw ?? "").trim();
  const thinkEnd = cleaned.lastIndexOf("</think>");
  if (thinkEnd >= 0) cleaned = cleaned.slice(thinkEnd + "</think>".length).trim();
  cleaned = cleaned.replaceAll(String.fromCharCode(96), "").trim();

  const candidates = [cleaned];
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) candidates.push(cleaned.slice(start, end + 1));

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  throw new Error("Animation Director response did not contain a valid JSON object.");
}

function requiresMatchingViolinPianoG3(text) {
  return /\bviolin\b/i.test(text) &&
    /\bpiano\b/i.test(text) &&
    /\bsame\s+(?:musical\s+)?(?:note|pitch)\b/i.test(text);
}

function validateSamePitchScenePlan(output, topic) {
  const premise = String(topic ?? "") + " " + String(output?.narration ?? "");
  if (!requiresMatchingViolinPianoG3(premise)) return;
  if (!/\bG3\b/i.test(String(output?.narration ?? ""))) {
    throw new Error("Same-note violin/piano narration must explicitly name the shared G3 pitch before animation direction begins.");
  }
  const scenes = Array.isArray(output.scenes) ? output.scenes : [];
  const sceneTexts = scenes.map(scene =>
    [scene.visual, scene.motion].filter(Boolean).join(" ")
  );
  const violinUsesG3 = sceneTexts.some(text =>
    /\bviolin\b/i.test(text) &&
    /\bG3\b/i.test(text) &&
    /\bstring\b/i.test(text)
  );
  const pianoUsesG3 = sceneTexts.some(text =>
    /\bpiano\b/i.test(text) &&
    /\bG3\b/i.test(text) &&
    /\b(?:key|hammer|string)\b/i.test(text)
  );
  if (!violinUsesG3 || !pianoUsesG3) {
    throw new Error(
      "Same-note violin/piano comparison must explicitly use the same pitch G3: " +
      "a violin G3 string and the matching piano G3 key. Middle C/C4 or a G-string without an octave is insufficient."
    );
  }
}

function validateSourceReport(report, topic) {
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
  validateSamePitchScenePlan(output, topic);
  return output;
}

function validateVisualBible(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Compact visual direction must be a JSON object.");
  }
  const allowedKeys = new Set([
    "visual_style", "palette", "lighting_language",
    "depth_language", "camera_language", "typography_language",
  ]);
  const unexpected = Object.keys(value).filter(key => !allowedKeys.has(key));
  if (unexpected.length) {
    throw new Error("Visual-direction response contains unrequested fields: " + unexpected.join(", ") + ".");
  }
  const requiredText = [
    ["visual_style", 24],
    ["lighting_language", 12],
    ["depth_language", 12],
    ["camera_language", 12],
    ["typography_language", 12],
  ];
  for (const [field, minimum] of requiredText) {
    meaningful(value[field], "visual direction " + field, minimum);
  }
  if (!Array.isArray(value.palette) || value.palette.length !== 2) {
    throw new Error("palette must contain exactly two concise color definitions.");
  }
  for (const [index, color] of value.palette.entries()) {
    const label = "Palette color " + (index + 1);
    meaningful(color?.name, label + " name", 2);
    meaningful(color?.usage, label + " usage", 4);
    if (typeof color?.hex !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color.hex)) {
      throw new Error(label + " must use a six-digit HEX value.");
    }
  }
}

function deterministicAssetLibrary() {
  const descriptors = [
    {
      id: "violin_g_string",
      kind: "prop",
      name: "Violin G3 string",
      cue: "Violin open G3 string, maple bridge, bow contact and harmonic vibration.",
    },
    {
      id: "piano_g3_key",
      kind: "prop",
      name: "Piano G3 key and action",
      cue: "Piano G3 key, felt hammer, triple strings and descending damper assembly.",
    },
    {
      id: "violin_environment",
      kind: "environment",
      name: "Violin macro studio",
      cue: "Dark amber violin studio backdrop framing fingerboard, strings and warm reflections.",
    },
    {
      id: "piano_environment",
      kind: "environment",
      name: "Piano action studio",
      cue: "Dark cool piano studio backdrop framing keys, hammer action and strings.",
    },
    {
      id: "violin_body",
      kind: "prop",
      name: "Full violin body",
      cue: "Full violin wooden body, fingerboard and scroll with stable traditional proportions.",
    },
  ];
  const ids = new Set();
  for (const [index, asset] of descriptors.entries()) {
    const label = "Local asset " + (index + 1);
    if (!/^[a-z][a-z0-9_]{1,47}$/.test(asset.id) || ids.has(asset.id)) {
      throw new Error(label + " has an invalid or duplicate asset ID.");
    }
    ids.add(asset.id);
    if (!["prop", "environment", "graphic"].includes(asset.kind)) {
      throw new Error(label + " uses a forbidden asset kind.");
    }
    meaningful(asset.name, label + " name", 3);
    meaningful(asset.cue, label + " cue", 18);
  }
  const violinPitch = descriptors.find(asset => asset.id === "violin_g_string");
  const pianoPitch = descriptors.find(asset => asset.id === "piano_g3_key");
  if (!/\bG3\b/i.test(violinPitch?.cue ?? "") ||
      !/\bG3\b/i.test(pianoPitch?.cue ?? "") ||
      /middle\s+c|\bC4\b/i.test(pianoPitch?.cue ?? "")) {
    throw new Error("The deterministic library must pair the violin G3 string with the matching piano G3 key.");
  }
  const samePitchComparison = requiresMatchingViolinPianoG3(
    String(evaluation.topic ?? "") + " " + String(source.narration ?? "")
  );
  if (samePitchComparison && (
      !violinPitch || !pianoPitch ||
      !/\bG3\b/i.test(violinPitch.cue) ||
      !/\bG3\b/i.test(pianoPitch.cue) ||
      /middle\s+c|\bC4\b/i.test(pianoPitch.cue)
    )) {
    throw new Error("Same-note comparison is missing a distinct violin G3 string and matching piano G3 key.");
  }
  return descriptors;
}

function expandVisualBibleAndAssets(value) {
  validateVisualBible(value);
  const visualBible = {
    visual_style: value.visual_style.trim(),
    palette: value.palette.map(color => ({
      name: color.name.trim(),
      hex: color.hex,
      usage: color.usage.trim(),
    })),
    lighting_language: value.lighting_language.trim(),
    depth_language: value.depth_language.trim(),
    camera_language: value.camera_language.trim(),
    typography_language: value.typography_language.trim(),
  };
  const paletteNames = visualBible.palette.map(color => color.name).join(" and ");
  const paletteHex = visualBible.palette.map(color => color.hex).join(" / ");
  const assets = deterministicAssetLibrary().map((asset, index) => {
    const isEnvironment = asset.kind === "environment";
    const depthDefault = isEnvironment ? 900 : asset.kind === "graphic" ? 390 : 520 + index * 35;
    const description = asset.cue +
      ". Reusable " + asset.kind + " asset grounded in the validated source scenes.";
    const generationPrompt = asset.cue + ". " + visualBible.visual_style +
      ". Accurate " + asset.name + " proportions and tactile material detail; " +
      visualBible.lighting_language + "; " + visualBible.depth_language +
      "; use the " + paletteNames + " palette (" + paletteHex + "); portrait 9:16 composition; " +
      (isEnvironment
        ? "full-bleed layered environment with clear foreground and background depth"
        : "clean isolated silhouette with transparent background") +
      "; no lettering, logos, UI panels or unrelated props.";
    const continuityLock = "Preserve the exact " + asset.name +
      " silhouette, proportions, material treatment and " + paletteNames +
      " color identity consistently across every scene.";
    return {
      id: asset.id,
      kind: asset.kind,
      name: asset.name,
      description,
      depth_default: depthDefault,
      transparent_background: !isEnvironment,
      generation_prompt: generationPrompt,
      continuity_lock: continuityLock,
    };
  });
  return { visual_bible: visualBible, assets };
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
const source = validateSourceReport(evaluation, evaluation.topic);
const runtime = readJson(runtimePath, "temporary gateway runtime");
const costPolicy = runtime.costPolicy;
if (
  costPolicy?.mode !== "keyless-only" ||
  costPolicy.personalProviderKeysIncluded !== false ||
  !Array.isArray(costPolicy.allowedPlatforms) ||
  [...costPolicy.allowedPlatforms].sort().join(",") !== [...allowedPlatforms].sort().join(",") ||
  !Array.isArray(costPolicy.allowedKiloModels) ||
  !costPolicy.allowedKiloModels.includes("kilo-auto/free") ||
  (costPolicy.reasoningDisabledModelIds !== undefined &&
    !Array.isArray(costPolicy.reasoningDisabledModelIds)) ||
  (costPolicy.reasoningLowEffortModelIds !== undefined &&
    !Array.isArray(costPolicy.reasoningLowEffortModelIds))
) {
  throw new Error("Animation Director cost safeguards are invalid; refusing live model requests.");
}
const reasoningDisabledModelIds = new Set(costPolicy.reasoningDisabledModelIds ?? []);
const reasoningLowEffortModelIds = new Set(costPolicy.reasoningLowEffortModelIds ?? []);
for (const modelId of [...reasoningDisabledModelIds, ...reasoningLowEffortModelIds]) {
  if (!costPolicy.allowedKiloModels.includes(modelId)) {
    throw new Error("Reasoning control references a model outside the verified live free-model catalog.");
  }
}
for (const modelId of reasoningDisabledModelIds) {
  if (reasoningLowEffortModelIds.has(modelId)) {
    throw new Error("A model cannot be both reasoning-disabled and low-effort.");
  }
}
const apiKey = fs.existsSync(apiKeyPath) ? fs.readFileSync(apiKeyPath, "utf8").trim() : "";
if (!apiKey.startsWith("freellmapi-")) throw new Error("Temporary inference key is missing or invalid.");

const directModels = costPolicy.allowedKiloModels.filter(id => id !== "kilo-auto/free");
if (directModels.length < 1) throw new Error("No direct zero-priced Kilo model candidates are available.");
// Honor bootstrap's live catalog ranking: reasoning-disabled models first,
// explicitly low-effort models second, and provider-default models last.
const orderedModels = [
  ...directModels.filter(id => reasoningDisabledModelIds.has(id)),
  ...directModels.filter(id => reasoningLowEffortModelIds.has(id)),
  ...directModels.filter(id =>
    !reasoningDisabledModelIds.has(id) && !reasoningLowEffortModelIds.has(id)
  ),
];
const maxDirectCandidates = Math.min(4, orderedModels.length);
// The live run showed Nemotron Lightning is the responsive, schema-capable scene model.
// Prefer it for each independent shot when it remains in the verified free catalog.
const preferredShotModel = orderedModels.find(id => /nemotron-3\.5-lightning:free$/i.test(id)) ?? orderedModels[0];
const preferredShotRotation = Math.max(0, orderedModels.indexOf(preferredShotModel));
// A prior live run showed Nemotron Nano returns valid compact creative JSON quickly.
// It now handles only the short visual-system response; assets are assembled locally.
const preferredVisualModel = orderedModels.find(id => /nemotron-3-nano-omni-30b-a3b-reasoning:free$/i.test(id)) ?? orderedModels[0];
const preferredVisualRotation = Math.max(0, orderedModels.indexOf(preferredVisualModel));
const continuityFixes = makeContinuityFixes(source);
const report = {
  status: "failed",
  topic: evaluation.topic,
  architecture: "ai-directed-visual-system-local-validated-asset-library-plus-four-shot-calls",
  costPolicy: "keyless-only",
  personalProviderKeysIncluded: false,
  requestedDirectModels: orderedModels.slice(0, maxDirectCandidates),
  reasoningControls: {
    disabled: orderedModels.filter(id => reasoningDisabledModelIds.has(id)),
    lowEffort: orderedModels.filter(id => reasoningLowEffortModelIds.has(id)),
  },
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
  const requestBody = {
    model: modelId,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: prompt },
    ],
    max_tokens: maxTokens,
    temperature: 0.2,
  };
  // Apply only controls explicitly declared by the live Kilo catalog.
  if (reasoningDisabledModelIds.has(modelId)) {
    requestBody.reasoning = { enabled: false, effort: "none" };
  } else if (reasoningLowEffortModelIds.has(modelId)) {
    requestBody.reasoning_effort = "low";
  }
  const response = await fetch(baseUrl + "/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: "Bearer " + apiKey,
      "content-type": "application/json",
    },
    body: JSON.stringify(requestBody),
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
  const responseText = typeof choice?.message?.content === "string"
    ? choice.message.content
    : "";
  if (choice?.finish_reason === "length") {
    const error = new Error("Animation Director response was truncated at max_tokens.");
    error.truncated = true;
    error.finishReason = choice.finish_reason;
    error.usage = data.usage ?? null;
    error.responseContentLength = responseText.length;
    error.reasoningTokens = data?.usage?.completion_tokens_details?.reasoning_tokens ?? null;
    error.routedVia = routedVia;
    throw error;
  }
  if (!responseText.trim()) {
    throw new Error("Animation Director returned an empty response without a length finish reason.");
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
          reasoningControl: reasoningDisabledModelIds.has(modelId)
            ? "disabled"
            : reasoningLowEffortModelIds.has(modelId) ? "low" : "provider-default",
          status: "failed",
          error: error.message,
          httpStatus: Number.isInteger(error.status) ? error.status : null,
          finishReason: error.finishReason ?? null,
          responseContentLength: Number.isInteger(error.responseContentLength)
            ? error.responseContentLength : null,
          reasoningTokens: Number.isFinite(error.reasoningTokens) ? error.reasoningTokens : null,
          usage: error.usage ?? null,
          routedVia: error.routedVia ?? null,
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
          budget = Math.min(budget + 400, 1_400);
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
  const sourceContext = {
    topic: evaluation.topic,
    narration: source.narration.slice(0, 150),
  };
  return [
    "TASK: define the shared visual system for a 20-second portrait 2.5D violin explainer.",
    "Return one compact JSON object and nothing else.",
    "Exact keys: visual_style, palette, lighting_language, depth_language, camera_language, typography_language.",
    "visual_style: one cinematic sentence, 8–14 words.",
    "palette: exactly two objects, each with name, hex, usage. Keep usage to 3–5 words.",
    "Each remaining language field: one concise sentence, 7–12 words.",
    "Choose a premium, coherent instrument-film look with tactile materials and physical depth.",
    "Typography must appear directly over the animated scene, never in cards, panels, tiles or boxes.",
    "Do not return assets, character designs, IDs, shot plans, coordinates, analysis or markdown. Assets and layer IDs are authored locally from the verified source scenes.",
    "Source: " + JSON.stringify(sourceContext),
  ].join("\n");
}

function finalViolinRevealSceneNumber() {
  const scenes = Array.isArray(source.scenes) ? source.scenes : [];
  let finalSceneNumber = 0;
  // Reserve the reveal for the closing half; it may be Scene 3 or Scene 4.
  for (let index = 2; index < scenes.length; index += 1) {
    const candidate = scenes[index] ?? {};
    const focalText = [candidate.visual ?? "", candidate.motion ?? ""].join(" ");
    if (/\\bviolin\\b/i.test(focalText)) finalSceneNumber = index + 1;
  }
  return finalSceneNumber;
}

function shotPrompt(sceneNumber, visualBible, assets) {
  const scene = source.scenes[sceneNumber - 1];
  const startFrame = (sceneNumber - 1) * framesPerShot;
  const endFrame = startFrame + framesPerShot;
  const sourceFixes = continuityFixes.map(item => ({
    issue: item.source_issue,
    fix: item.implemented_fix,
  }));
  const needsPitchFix = /g3|shared g pitch|g string/i.test(JSON.stringify(sourceFixes)) ||
    requiresMatchingViolinPianoG3(String(evaluation.topic ?? "") + " " + String(source.narration ?? ""));
  const pitchInstruction = needsPitchFix && (sceneNumber === 1 || sceneNumber === 2)
    ? "SHARED G3 PITCH: explicitly establish the same G3 reference in this scene. Scene 1 identifies the violin G string; Scene 2 identifies the matching piano G3 key. Put the mark directly over the scene, never in a card."
    : needsPitchFix && sceneNumber === 4
      ? "G3 CONTINUITY: reuse exactly the same G3 pitch reference established in Scenes 1 and 2; do not introduce another pitch."
      : "Preserve the amber violin / cyan piano visual identity.";

  const finalRevealInstruction = sceneNumber === finalViolinRevealSceneNumber()
    ? "FINAL VIOLIN REVEAL: this is the last violin-featured shot in the closing half. Frame the complete instrument from scroll through lower bout, not only a bridge/string macro. Keep the bow visible as it lifts away from the strings; settle into a composed ending."
    : "";

  const sharedLook = {
    visual_style: visualBible.visual_style,
    palette: visualBible.palette,
    lighting_language: visualBible.lighting_language,
    depth_language: visualBible.depth_language,
    camera_language: visualBible.camera_language,
    typography_language: visualBible.typography_language,
  };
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
    "Asset IDs are assigned locally and deterministically from the approved reusable library; do not return or invent asset IDs.",
    "Shared look: " + JSON.stringify(sharedLook) + ".",
    "Source narration: " + source.narration,
    "This scene: " + JSON.stringify(sourceScene) + ".",
    "Quality-review continuity: " + JSON.stringify(sourceFixes) + ".",
    pitchInstruction,
    finalRevealInstruction,
    "Return exactly these keys: scene_number, framing, action, camera_move, lighting, transition, image_prompt, motion_prompt, continuity_cue.",
    "camera_move must be one of: push_in, pull_out, slide_left, slide_right, tilt_up, tilt_down, arc_left, arc_right.",
    "Keep framing, action, lighting, transition and continuity_cue to one short sentence each. image_prompt max 35 words; motion_prompt max 40 words.",
    "Describe visible continuous object motion, layered parallax and a motivated camera movement. No slideshow. No cards, panels, replacement presenter, synthetic voice or replacement music.",
    "scene_number must be " + sceneNumber + "."
  ].join("\n");
}

function validateCompactShot(value, sceneNumber, source) {
  const label = "Scene " + sceneNumber;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(label + " compact direction must be a JSON object.");
  }
  if (Number(value.scene_number) !== sceneNumber) {
    throw new Error(label + " returned a mismatched scene_number.");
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
  const samePitchComparison = requiresMatchingViolinPianoG3(
    String(evaluation.topic ?? "") + " " + String(source.narration ?? "")
  );
  if ((/g3|shared g pitch|g string/.test(sourceIssueText) || samePitchComparison) &&
      [1, 2, 4].includes(sceneNumber) &&
      !/\bG3\b/i.test(JSON.stringify(value))) {
    throw new Error(label + " must establish or preserve the shared G3 pitch reference.");
  }
}

function selectShotAssets(sceneNumber, sourceScene, assets) {
  const sceneText = [
    sourceScene?.visual ?? "",
    sourceScene?.motion ?? "",
    sourceScene?.camera ?? "",
    sourceScene?.lighting ?? "",
  ].join(" ").toLowerCase();
  const scoreAsset = asset => {
    const assetText = [
      asset.id ?? "",
      asset.name ?? "",
      asset.description ?? "",
      asset.generation_prompt ?? "",
    ].join(" ").toLowerCase();
    const weights = [
      ["violin", 14], ["piano", 14], ["g3", 6], ["string", 5],
      ["key", 6], ["hammer", 5], ["body", 10], ["bow", 3],
      ["keyboard", 4], ["bridge", 2], ["harmonic", 3], ["spectrum", 2],
    ];
    let score = 0;
    for (const [term, weight] of weights) {
      if (new RegExp("\\b" + term + "\\b", "i").test(sceneText) &&
          new RegExp("\\b" + term + "\\b", "i").test(assetText)) {
        score += weight;
      }
    }
    if (/full(?: wooden)? violin body/.test(sceneText) && /\bbody\b/.test(assetText)) score += 20;
    if (/piano.{0,40}(?:key|hammer|keyboard)/.test(sceneText) &&
        /\b(?:key|hammer|keyboard)\b/.test(assetText)) score += 8;
    return score;
  };

  // Keep each shot's background aligned with its instrument.
  const focalAssets = assets.filter(asset => asset.kind !== "environment");
  const environments = assets.filter(asset => asset.kind === "environment");
  if (focalAssets.length === 0) throw new Error("The animation library has no focal prop or graphic assets.");
  if (environments.length === 0) throw new Error("The animation library has no matching environment layer.");

  const rankedPrimary = focalAssets
    .map((asset, index) => ({ asset, index, score: scoreAsset(asset) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)[0].asset;
  // The last violin-featured shot in the closing half is the full-instrument
  // reveal, even when the model placed a piano comparison after it.
  const finalViolinBody = sceneNumber === finalViolinRevealSceneNumber() &&
      /\bviolin\b/i.test(sceneText)
    ? focalAssets.find(asset => asset.id === "violin_body")
    : null;
  const primary = finalViolinBody ?? rankedPrimary;
  const background = environments
    .map((asset, index) => ({ asset, index, score: scoreAsset(asset) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)[0].asset;
  return { primary, background };
}

function expandCompactShot(value, sceneNumber, assets, sourceScene) {
  const startFrame = (sceneNumber - 1) * framesPerShot;
  const endFrame = startFrame + framesPerShot;
  const { primary, background } = selectShotAssets(sceneNumber, sourceScene, assets);
  const clampDepth = number => Math.max(0, Math.min(1000, Number(number) || 0));

  const layers = [{
    asset_id: background.id,
    depth: clampDepth(background.depth_default),
    position: { x: 0.5, y: 0.5 },
    scale: 1,
  }, {
    asset_id: primary.id,
    depth: clampDepth(primary.depth_default),
    position: { x: 0.52, y: 0.53 },
    scale: 1.08,
  }];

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
    1_000,
    value => validateVisualBible(value),
    preferredVisualRotation
  );
  const expandedDirection = expandVisualBibleAndAssets(globalResult);
  visualBible = expandedDirection.visual_bible;
  assets = expandedDirection.assets;
  const assetIds = new Set(assets.map(asset => asset.id));

  for (let sceneNumber = 1; sceneNumber <= 4; sceneNumber += 1) {
    const prompt = shotPrompt(sceneNumber, visualBible, assets);
    const shotResult = await runSubtask(
      "scene_" + sceneNumber,
      prompt,
      800,
      value => validateCompactShot(value, sceneNumber, source),
      preferredShotRotation
    );
    shots.push(validateShot(
      expandCompactShot(shotResult, sceneNumber, assets, source.scenes[sceneNumber - 1]),
      sceneNumber,
      assetIds,
      source
    ));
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
