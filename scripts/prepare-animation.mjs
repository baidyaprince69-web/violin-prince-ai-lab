import fs from "node:fs";
import path from "node:path";

const baseUrl = process.env.FREELLMAPI_BASE_URL ?? "http://127.0.0.1:3001";
const runnerTemp = process.env.RUNNER_TEMP ?? process.cwd();
const fps = 25;
const width = 720;
const height = 1280;
const sceneFrames = 125;
const allowedPlatforms = ["kilo", "ovh", "aihorde"];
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

function validatePackage(value, source) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Animation package must be a JSON object.");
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

  if (!Array.isArray(value.assets) || value.assets.length < 3 || value.assets.length > 14) {
    throw new Error("assets must contain 3–14 distinct production assets.");
  }
  const assetIds = new Set();
  for (const [index, asset] of value.assets.entries()) {
    const label = "Asset " + (index + 1);
    if (!asset || !/^[a-z][a-z0-9_]{1,47}$/.test(asset.id ?? "")) {
      throw new Error(label + " needs a stable snake_case id.");
    }
    if (assetIds.has(asset.id)) throw new Error("Duplicate asset id: " + asset.id + ".");
    assetIds.add(asset.id);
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

  if (!Array.isArray(value.shots) || value.shots.length !== 4) {
    throw new Error("shots must contain exactly four shots.");
  }
  for (const [index, shot] of value.shots.entries()) {
    const sceneNumber = index + 1;
    const startFrame = index * sceneFrames;
    const endFrame = startFrame + sceneFrames;
    if (!shot || shot.scene_number !== sceneNumber ||
        shot.start_frame !== startFrame || shot.end_frame_exclusive !== endFrame) {
      throw new Error("Shot " + sceneNumber + " must map exactly to frames " + startFrame + "–" + (endFrame - 1) + ".");
    }
    if (shot.id !== "shot_0" + sceneNumber) {
      throw new Error("Shot " + sceneNumber + " must use the stable id shot_0" + sceneNumber + ".");
    }
    meaningful(shot.framing, "Shot " + sceneNumber + " framing", 16);
    meaningful(shot.lighting, "Shot " + sceneNumber + " lighting", 16);
    meaningful(shot.transition, "Shot " + sceneNumber + " transition", 12);
    meaningful(shot.image_prompt, "Shot " + sceneNumber + " image_prompt", 45);
    meaningful(shot.motion_prompt, "Shot " + sceneNumber + " motion_prompt", 45);

    if (!Array.isArray(shot.layers) || shot.layers.length < 2 || shot.layers.length > 8) {
      throw new Error("Shot " + sceneNumber + " must describe 2–8 composited layers.");
    }
    for (const [layerIndex, layer] of shot.layers.entries()) {
      const label = "Shot " + sceneNumber + " layer " + (layerIndex + 1);
      if (!assetIds.has(layer?.asset_id)) throw new Error(label + " references an unknown asset.");
      numberInRange(layer.depth, 0, 1000, label + " depth");
      numberInRange(layer.position?.x, 0, 1, label + " position.x");
      numberInRange(layer.position?.y, 0, 1, label + " position.y");
      numberInRange(layer.scale, 0.05, 5, label + " scale");
    }

    if (!Array.isArray(shot.motion_beats) || shot.motion_beats.length < 1 || shot.motion_beats.length > 5) {
      throw new Error("Shot " + sceneNumber + " must contain 1–5 timed motion direction beats.");
    }
    for (const [beatIndex, beat] of shot.motion_beats.entries()) {
      const label = "Shot " + sceneNumber + " motion beat " + (beatIndex + 1);
      if (!assetIds.has(beat?.target_asset_id)) throw new Error(label + " targets an unknown asset.");
      if (!Number.isInteger(beat.start_frame) || !Number.isInteger(beat.end_frame) ||
          beat.start_frame < startFrame || beat.end_frame > endFrame ||
          beat.end_frame <= beat.start_frame) {
        throw new Error(label + " has an invalid frame interval.");
      }
      meaningful(beat.action, label + " action", 16);
      if (!["linear", "ease_in", "ease_out", "ease_in_out", "hold", "spring"].includes(beat.easing)) {
        throw new Error(label + " uses an unsupported easing value.");
      }
    }

    const camera = shot.camera_move;
    if (!camera || typeof camera !== "object") throw new Error("Shot " + sceneNumber + " camera_move is required.");
    for (const endpoint of ["from", "to"]) {
      const point = camera[endpoint];
      for (const field of ["x", "y", "z", "roll_deg"]) {
        if (typeof point?.[field] !== "number" || !Number.isFinite(point[field])) {
          throw new Error("Shot " + sceneNumber + " camera " + endpoint + "." + field + " must be numeric.");
        }
      }
    }
    if (!["linear", "ease_in", "ease_out", "ease_in_out"].includes(camera.easing)) {
      throw new Error("Shot " + sceneNumber + " camera easing is unsupported.");
    }
  }

  if (!Array.isArray(value.continuity_fixes)) {
    throw new Error("continuity_fixes must be an array.");
  }
  if ((source.quality_review.issues ?? []).length > 0 && value.continuity_fixes.length === 0) {
    throw new Error("The animation direction must carry forward the source review's continuity fixes.");
  }
  for (const [index, fix] of value.continuity_fixes.entries()) {
    meaningful(fix?.source_issue, "Continuity fix " + (index + 1) + " source_issue", 8);
    meaningful(fix?.implemented_fix, "Continuity fix " + (index + 1) + " implemented_fix", 12);
  }
}

function writeMarkdown(manifest, report) {
  const lines = [
    "# Violin Prince — 2.5D Animation Production Package",
    "",
    "- **Status:** " + report.status,
    "- **Source topic:** " + report.topic,
    "- **Director model:** " + (report.modelId ?? "not completed"),
    "- **Verified route:** " + (report.routedVia ?? "not confirmed"),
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
      lines.push("### " + asset.id + " — " + asset.name, "", "- **Kind:** " + asset.kind,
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
      lines.push("- **Source issue:** " + fix.source_issue, "  **Implemented direction:** " + fix.implemented_fix);
    }
    lines.push("", "## Production constraints", "",
      "- Use the supplied narration exactly as the voiceover source; do not synthesize a replacement voice.",
      "- Use only creator-recorded violin audio already approved for the production project.",
      "- Use the creator-approved Violin Prince character asset if one is included; do not invent or redesign the presenter.",
      "- Place typography directly over the animated scene; do not use subtitle cards or text-box panels.",
      "- This is a production handoff package, not a rendered or approved video.",
      "");
  }
  if (report.error) lines.push("## Error", "", report.error, "");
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
const candidates = [
  ...directModels.filter(id => id === preferredModel),
  ...directModels.filter(id => id !== preferredModel),
  "auto",
];
if (candidates.length < 2) throw new Error("No direct zero-priced Kilo model candidates are available.");

const report = {
  status: "failed",
  topic: evaluation.topic,
  requestedModels: candidates,
  costPolicy: "keyless-only",
  personalProviderKeysIncluded: false,
  canvas: { width, height, fps, duration_seconds: 20, total_frames: 500 },
  production_approval: false,
  startedAt: new Date().toISOString(),
};

const systemPrompt =
  "You are the senior animation director and technical art director for Violin Prince. " +
  "Translate the supplied approved-for-planning four-scene direction into a production-facing, renderer-neutral 2.5D scene package. " +
  "This is visual production design, not a verification task. Make specific creative decisions. " +
  "Design layered environments and separately addressable assets so a real 2.5D compositor can animate parallax, camera depth, and scene elements. " +
  "Use original visual concepts only. Never imitate named creators or copyrighted characters. Do not invent a replacement design for the Violin Prince presenter; use a creator-approved asset only if explicitly available in the supplied plan. " +
  "Keep the four-scene story, narration meaning, and five-second timing. Apply the quality review's continuity fixes rather than repeating its mistakes. " +
  "Use a premium cinematic 2.5D look, strong depth separation, tactile materials, motivated lighting, and restrained, intentional color. " +
  "Typography belongs directly over the scene; do not design card panels, subtitle boxes, or UI tiles. " +
  "Return one JSON object only, with no markdown or explanation.";

const userPrompt = [
  "Create a renderer-neutral 2.5D ANIMATION PRODUCTION PACKAGE for this Violin Prince short.",
  "Canvas is portrait 720×1280, 25 fps, exactly 20 seconds and 500 frames.",
  "The four source scenes map exactly as follows: Scene 1 frames 0–124; Scene 2 frames 125–249; Scene 3 frames 250–374; Scene 4 frames 375–499. Use end_frame_exclusive values 125, 250, 375, and 500.",
  "Create 3–14 reusable assets with stable snake_case IDs. Keep background plates, foreground props, instruments, mechanisms, and graphic elements separately addressable wherever useful for parallax and animation. Every asset needs a detailed generation_prompt that describes one clean asset, its angle/materials/lighting, and whether it needs a transparent background.",
  "Create exactly four shots, one per source scene. Every shot needs 2–8 layers referencing the asset IDs; each layer uses normalized x/y positions from 0 to 1, a positive scale, and depth from 0 to 1000. Include timed motion_beats with valid target asset IDs and frame intervals inside the shot. These are intended creative directions for downstream animation, not test results.",
  "Give each shot a numeric camera_move with from/to x, y, z, roll_deg and an easing value. Include framing, lighting, transition, a detailed still-image generation prompt, and a separate motion/video generation prompt.",
  "Carry the review's issues and suggested_fixes into continuity_fixes. In particular, if the plan mentions G3 and a violin G string in the final scene, establish that shared G pitch in the earlier instrument scenes.",
  "Do not output narration audio, synthetic voice, music, final video, production approval, or claims that assets have been generated. The script will attach the fixed creator constraints and approval status.",
  "Return exactly this JSON shape:",
  JSON.stringify({
    visual_bible: {
      visual_style: "string",
      palette: [{ name: "string", hex: "#RRGGBB", usage: "string" }],
      lighting_language: "string",
      depth_language: "string",
      camera_language: "string",
      typography_language: "string"
    },
    assets: [{
      id: "snake_case",
      kind: "character|prop|environment|graphic",
      name: "string",
      description: "string",
      depth_default: 500,
      transparent_background: true,
      generation_prompt: "string",
      continuity_lock: "string"
    }],
    shots: [{
      id: "shot_01",
      scene_number: 1,
      start_frame: 0,
      end_frame_exclusive: 125,
      framing: "string",
      layers: [{ asset_id: "one_asset_id", depth: 500, position: { x: 0.5, y: 0.5 }, scale: 1 }],
      motion_beats: [{
        start_frame: 0,
        end_frame: 100,
        target_asset_id: "one_asset_id",
        action: "string",
        easing: "ease_in_out"
      }],
      camera_move: {
        from: { x: 0, y: 0, z: 1000, roll_deg: 0 },
        to: { x: 0, y: 0, z: 900, roll_deg: 0 },
        easing: "ease_in_out"
      },
      lighting: "string",
      transition: "string",
      image_prompt: "string",
      motion_prompt: "string"
    }],
    continuity_fixes: [{ source_issue: "string", implemented_fix: "string" }]
  }, null, 2),
  "",
  "SOURCE PLAN:",
  JSON.stringify({
    topic: evaluation.topic,
    title: source.title,
    hook: source.hook,
    narration: source.narration,
    scenes: source.scenes,
    quality_review: source.quality_review,
  })
].join("\n");

async function sendModel(modelId, maxTokens) {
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
        { role: "user", content: userPrompt },
      ],
      max_tokens: maxTokens,
      temperature: 0.25,
    }),
    signal: AbortSignal.timeout(100_000),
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
    throw error;
  }
  const routedVia = response.headers.get("x-routed-via");
  if (!routedVia) throw new Error("Response did not include X-Routed-Via.");
  const [platform, ...modelParts] = routedVia.split("/");
  const routedModel = modelParts.join("/");
  if (!allowedPlatforms.includes(String(platform).trim().toLowerCase())) {
    throw new Error("Keyless route guard rejected upstream: " + routedVia);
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
    throw new Error("Animation Director did not finish naturally; finish_reason was " + String(choice?.finish_reason ?? "missing") + ".");
  }
  const parsed = parseObject(responseText);
  validatePackage(parsed, source);
  return {
    parsed,
    routedVia,
    routedModel,
    usage: data.usage ?? null,
    finishReason: choice.finish_reason,
  };
}

let manifest = null;
let lastError = null;
const attempts = [];
for (const modelId of candidates) {
  let maxTokens = 4800;
  let expandedRetryUsed = false;
  while (true) {
    try {
      console.log("Animation Director requesting " + modelId + " with max_tokens=" + maxTokens + ".");
      const result = await sendModel(modelId, maxTokens);
      manifest = result.parsed;
      report.status = "success";
      report.modelId = modelId;
      report.routedVia = result.routedVia;
      report.routedModel = result.routedModel;
      report.usage = result.usage;
      report.finishReason = result.finishReason;
      report.attempts = attempts.concat([{
        modelId, status: "success", maxTokens, routedVia: result.routedVia,
        finishReason: result.finishReason, usage: result.usage,
      }]);
      report.completedAt = new Date().toISOString();
      break;
    } catch (error) {
      lastError = error;
      attempts.push({
        modelId,
        status: "failed",
        maxTokens,
        error: error.message,
        httpStatus: Number.isInteger(error.status) ? error.status : null,
      });
      console.log("Animation Director model " + modelId + " failed: " + error.message);
      if (error.truncated && !expandedRetryUsed) {
        expandedRetryUsed = true;
        maxTokens = 6000;
        console.log("Retrying the same model once with max_tokens=6000.");
        continue;
      }
      break;
    }
  }
  if (manifest) break;
}
if (!manifest) {
  report.error = lastError?.message ?? "All approved animation-director model routes failed.";
  report.attempts = attempts;
  report.completedAt = new Date().toISOString();
  fs.writeFileSync(outputJson, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  writeMarkdown(null, report);
  throw new Error(report.error);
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
  visual_bible: manifest.visual_bible,
  assets: manifest.assets,
  shots: manifest.shots,
  continuity_fixes: manifest.continuity_fixes,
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
    requested_alias: report.modelId,
    routed_via: report.routedVia,
    zero_cost_mode: "keyless-only",
    personal_provider_keys_included: false,
    usage: report.usage,
  },
};
fs.writeFileSync(outputJson, JSON.stringify(packageDocument, null, 2) + "\n", { mode: 0o600 });
report.assetCount = packageDocument.assets.length;
report.shotCount = packageDocument.shots.length;
report.totalFrames = packageDocument.project.total_frames;
writeMarkdown(packageDocument, report);
console.log("2.5D animation production package created: " + packageDocument.assets.length + " assets, " + packageDocument.shots.length + " shots, 500 frames.");
console.log("This package is a renderer handoff only; no media was generated and no production approval was granted.");
