import fs from "node:fs";
import path from "node:path";

const baseUrl = process.env.FREELLMAPI_BASE_URL ?? "http://127.0.0.1:3001";
const topic = process.env.EVALUATION_TOPIC?.trim()
  || "Why does a violin and piano sound different when playing the same note?";
const runnerTemp = process.env.RUNNER_TEMP ?? process.cwd();

const apiKeyPath = path.join(runnerTemp, "freellmapi-api-key.txt");
if (!fs.existsSync(apiKeyPath)) throw new Error("Missing temporary FreeLLMAPI inference key file.");
const apiKey = fs.readFileSync(apiKeyPath, "utf8").trim();
if (!apiKey) throw new Error("Temporary FreeLLMAPI inference key file is empty.");

const outputMarkdown = path.join(runnerTemp, "evaluation.md");
const outputJson = path.join(runnerTemp, "evaluation.json");

const allowedKeylessPlatforms = new Set(["kilo", "ovh", "aihorde"]);
const requiredModelId = "kilo-auto/free";
const autoRouterModelId = "auto";
const runtimePath = path.join(runnerTemp, "freellmapi-runtime.json");
if (!fs.existsSync(runtimePath)) {
  throw new Error("Missing runtime cost-policy file; refusing to run inference.");
}
const runtime = JSON.parse(fs.readFileSync(runtimePath, "utf8"));
const costPolicy = runtime.costPolicy;
if (
  costPolicy?.mode !== "keyless-only" ||
  costPolicy.personalProviderKeysIncluded !== false ||
  !Array.isArray(costPolicy.allowedPlatforms) ||
  [...costPolicy.allowedPlatforms].sort().join(",") !== [...allowedKeylessPlatforms].sort().join(",") ||
  !Array.isArray(costPolicy.allowedKiloModels) ||
  costPolicy.allowedKiloModels.length < 1 ||
  !costPolicy.allowedKiloModels.includes(requiredModelId) ||
  new Set(costPolicy.allowedKiloModels).size !== costPolicy.allowedKiloModels.length ||
  costPolicy.allowedKiloModels.some(id => typeof id !== "string" || !id.trim())
) {
  throw new Error("Zero-cost safeguard or live Kilo free-model allowlist is invalid; refusing to send model requests.");
}
const declaredKiloModelIds = [...costPolicy.allowedKiloModels];
const declaredKiloModelSet = new Set(declaredKiloModelIds);
const reasoningDisabledModelIds = costPolicy.reasoningDisabledModelIds;
const reasoningLowEffortModelIds = costPolicy.reasoningLowEffortModelIds;
if (
  !Array.isArray(reasoningDisabledModelIds) ||
  !Array.isArray(reasoningLowEffortModelIds) ||
  [...reasoningDisabledModelIds, ...reasoningLowEffortModelIds].some(id =>
    typeof id !== "string" || !declaredKiloModelSet.has(id)
  ) ||
  new Set(reasoningDisabledModelIds).size !== reasoningDisabledModelIds.length ||
  new Set(reasoningLowEffortModelIds).size !== reasoningLowEffortModelIds.length ||
  reasoningDisabledModelIds.some(id => reasoningLowEffortModelIds.includes(id))
) {
  throw new Error("Catalog-declared reasoning controls are invalid; refusing to send model requests.");
}
const reasoningDisabledModelSet = new Set(reasoningDisabledModelIds);
const reasoningLowEffortModelSet = new Set(reasoningLowEffortModelIds);


async function apiRequest(route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(180_000),
    headers: {
      authorization: `Bearer ${apiKey}`,
      ...(options.headers ?? {}),
    },
  });

  const raw = await response.text();
  let data;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(`Non-JSON response from ${route} (HTTP ${response.status}).`);
  }

  if (!response.ok) {
    const error = new Error(`HTTP ${response.status} from ${route}: ${data?.error?.message ?? "unknown error"}`);
    error.status = response.status;
    error.retryAfter = response.headers.get("retry-after");
    throw error;
  }
  return { data, headers: response.headers };
}

function extractText(message) {
  if (typeof message?.content === "string") return message.content;
  if (Array.isArray(message?.content)) {
    return message.content.map(part =>
      typeof part === "string" ? part : part?.text ?? ""
    ).join("\n");
  }
  return "";
}

function parseJsonObject(text) {
  const cleaned = text
    .replace(/^\s*```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error("Model response was not valid JSON.");
  }
}

function requireMeaningfulString(value, label, minLength = 12) {
  if (typeof value !== "string") throw new Error(label + " must be a string.");
  const text = value.trim();
  const placeholder = /^(?:one sentence|short claim(?: \d+)?|one visual analogy|claim needing source verification|opening hook|short title|38 to 56 spoken words|observable action over time|specific issue or empty|short note|claim that needs external verification|small actionable fix|\.\.\.)$/i;
  if (text.length < minLength || placeholder.test(text) || /\b(?:placeholder|lorem ipsum|insert here|fill in|todo)\b/i.test(text)) {
    throw new Error(label + " is too short or appears to contain template placeholder text.");
  }
  return text;
}

function scoreOutput(value) {
  const narration = typeof value?.narration === "string" ? value.narration.trim() : "";
  const words = narration ? narration.split(/\s+/).filter(Boolean).length : 0;
  const scenes = Array.isArray(value?.scenes) ? value.scenes : [];
  const durations = scenes.map(scene => Number(scene?.duration_seconds));
  const durationTotal = durations.every(Number.isFinite)
    ? durations.reduce((sum, n) => sum + n, 0)
    : NaN;
  const requiredFields = ["visual", "motion", "camera", "lighting", "transition"];
  const completeScenes = scenes.filter(scene =>
    requiredFields.every(key =>
      typeof scene?.[key] === "string" && scene[key].trim().length > 0
    )
  ).length;

  let score = 0;
  if (words >= 38 && words <= 56) score += 30;
  else if (words >= 30 && words <= 65) score += 18;
  if (scenes.length >= 3 && scenes.length <= 5) score += 20;
  if (Number.isFinite(durationTotal) && durationTotal >= 20 && durationTotal <= 24) score += 25;
  if (scenes.length > 0) score += Math.round(20 * completeScenes / scenes.length);
  if (typeof value?.hook === "string" && value.hook.trim().length >= 8) score += 5;

  return {
    score,
    narrationWords: words,
    sceneCount: scenes.length,
    sceneDurationSeconds: Number.isFinite(durationTotal) ? Number(durationTotal.toFixed(2)) : null,
    completeScenes,
    validJson: true,
  };
}

const systemPrompt = "You are one specialist in a small multi-model production pipeline for Violin Prince. Complete ONLY the assigned subtask. Return exactly one JSON object and no markdown. Be original. Do not imitate any creator or reproduce copyrighted text or lyrics. Do not invent sources or claim that you searched the web. Distinguish plausible explanations from verified facts, and list claims needing external verification. Keep output concise and usable by the next specialist.";

// FreeLLMAPI unifies provider-specific model rows into canonical display slugs
// in GET /v1/models. That listing is not a reliable exact-ID inventory for the
// Kilo rows we just declared. Use only bootstrap's live, explicitly zero-priced
// IDs; the actual chat response must still prove it was served by Kilo.
const selected = declaredKiloModelIds.map(id => ({
  id,
  name: id,
  selectionSource: "bootstrap-live-zero-price-catalog",
}));

let catalog = [];
let listingDiagnostics = {
  totalEntries: 0,
  exactListedDeclaredModelIds: [],
  unlistedDeclaredModelIds: [...declaredKiloModelIds],
  executionStatusCounts: {},
  listingError: null,
};

try {
  const catalogResponse = await apiRequest("/v1/models");
  catalog = Array.isArray(catalogResponse.data?.data) ? catalogResponse.data.data : [];
  const listedIds = new Set(catalog.map(model => model?.id).filter(id => typeof id === "string"));
  const executionStatusCounts = catalog.reduce((counts, model) => {
    const status = String(model?.execution_status ?? "router-or-unclassified");
    counts[status] = (counts[status] ?? 0) + 1;
    return counts;
  }, {});
  listingDiagnostics = {
    totalEntries: catalog.length,
    exactListedDeclaredModelIds: declaredKiloModelIds.filter(id => listedIds.has(id)),
    unlistedDeclaredModelIds: declaredKiloModelIds.filter(id => !listedIds.has(id)),
    executionStatusCounts,
    listingError: null,
  };
} catch (error) {
  listingDiagnostics = {
    ...listingDiagnostics,
    listingError: error.message,
  };
}

const catalogDiagnostics = {
  ...listingDiagnostics,
  declaredKiloModelIds,
  candidateModelIds: selected.map(model => model.id),
  candidateModelSummaries: selected.map(model => ({
    id: model.id,
    source: model.selectionSource,
  })),
  routeVerification: "Successful preferred-model and Auto-fallback responses are accepted only when X-Routed-Via reports an approved anonymous keyless provider.",
};

console.log(
  "Testing " + selected.length + " bootstrap-verified zero-priced Kilo model candidate(s). " +
  "Exact IDs visible in FreeLLMAPI's unified /v1/models listing: " +
  listingDiagnostics.exactListedDeclaredModelIds.length + "/" + selected.length +
  "; actual responses must pass the Kilo route guard."
);

const stages = [
  {
    id: "research_brief",
    label: "Topic brief",
    maxTokens: 900,
    prompt: () =>
      "TASK 1 OF 5 — TOPIC BRIEF\n" +
      "Topic: " + topic + "\n\n" +
      "Choose one focused, explainable idea for a 20-second educational violin Short. Return one JSON object with these keys: " +
      "key_idea (one specific complete sentence), candidate_claims (one or two specific factual claims), analogy (one concrete visual analogy), facts_to_verify (one or more claims needing independent checking). " +
      "Use real topic-specific content in every value. Never copy schema labels or placeholder wording into the answer.\n" +
      "Do not invent citations, studies, or exact measurements. This is a planning brief, not verified research.",
    validate: value => {
      if (!value || typeof value !== "object") throw new Error("Research brief must be a JSON object.");
      requireMeaningfulString(value.key_idea, "Research brief key_idea", 30);
      if (!Array.isArray(value.candidate_claims) || value.candidate_claims.length < 1 || value.candidate_claims.length > 2) throw new Error("Research brief must contain one or two candidate_claims.");
      value.candidate_claims.forEach((claim, index) => requireMeaningfulString(claim, "Candidate claim " + (index + 1), 24));
      requireMeaningfulString(value.analogy, "Research brief analogy", 16);
      if (!Array.isArray(value.facts_to_verify) || value.facts_to_verify.length < 1) throw new Error("Research brief must list at least one claim requiring verification.");
      value.facts_to_verify.forEach((claim, index) => requireMeaningfulString(claim, "Fact to verify " + (index + 1), 12));
    },
  },
  {
    id: "narration",
    label: "Narration",
    maxTokens: 850,
    prompt: context =>
      "TASK 2 OF 5 — WRITE ONLY THE VOICEOVER\n" +
      "Topic: " + topic + "\n" +
      "Topic brief: " + JSON.stringify(context.research_brief) + "\n\n" +
      "Write a natural 20–24-second narration of 38–56 spoken words with a strong first-three-second hook. Use only the focused idea. Be clear and conversational. Do not add unsupported technical claims. " +
      (requiresMatchingViolinPianoG3(topic)
        ? "SAME-PITCH ACCURACY: explicitly name G3 in the spoken narration. State that the violin open G3 string and the piano G3 key play the same pitch; do not describe the piano as Middle C/C4. "
        : "") +
      "Return one JSON object with keys title (short specific title), hook (the exact opening words), narration (the complete 38–56-word voiceover), and facts_to_verify (claims needing independent checking). " +
      "Every value must be actual finished content, not instructions, labels, or placeholders. Do not include scene directions.",
    validate: value => {
      if (!value || typeof value !== "object") throw new Error("Narration must be a JSON object.");
      requireMeaningfulString(value.title, "Narration title", 4);
      requireMeaningfulString(value.hook, "Narration hook", 8);
      const narration = requireMeaningfulString(value.narration, "Narration", 80);
      const words = narration.split(/\s+/).filter(Boolean).length;
      if (words < 30 || words > 65) throw new Error("Narration must contain 30–65 words; received " + words + ".");
      if (requiresMatchingViolinPianoG3(topic) && !/\bG3\b/i.test(narration)) {
        throw new Error("Same-note violin/piano narration must explicitly identify the shared G3 pitch.");
      }
      if (!Array.isArray(value.facts_to_verify)) throw new Error("Narration must include facts_to_verify.");
      value.facts_to_verify.forEach((claim, index) => requireMeaningfulString(claim, "Narration fact to verify " + (index + 1), 12));
    },
  },
  {
    id: "scenes_1_2",
    label: "Scenes 1–2",
    maxTokens: 1300,
    prompt: context =>
      "TASK 3 OF 5 — DIRECT ONLY SCENES 1 AND 2\n" +
      "Topic: " + topic + "\n" +
      "Brief: " + JSON.stringify(context.research_brief) + "\n" +
      "Narration: " + context.narration.narration + "\n\n" +
      "Design exactly two connected 5-second scenes for the opening half. Show visible, continuous motion in each scene (not a static image or slideshow). Keep the visuals feasible as motion graphics or carefully directed 2.5D animation. Include one clear subject, action, camera movement, lighting, and a transition. " +
      (requiresMatchingViolinPianoG3(topic)
        ? "CRITICAL SAME-PITCH RULE: this topic compares a violin and piano playing the same note. Use G3 for BOTH instruments. Scene 1 must explicitly show the violin open G3 string; Scene 2 must explicitly show the matching piano G3 key. Do not use Middle C/C4 or a different note for either instrument. Write G3 in both visual descriptions. "
        : "") +
      "Return one JSON object with a scenes array of exactly two objects; each object must contain scene_number, duration_seconds, visual, motion, camera, lighting, and transition. " +
      "Write detailed, specific descriptions for this topic. Do not copy field names, instructions, ellipses, or placeholder phrases into values.\n" +
      "The two durations must total 10 seconds. Avoid requiring accurate human hand anatomy unless essential.",
    validate: value => validateScenePair(value, 1),
  },
  {
    id: "scenes_3_4",
    label: "Scenes 3–4",
    maxTokens: 1600,
    prompt: context => {
      const openingScenes = context.scenes_1_2.scenes.map(scene => ({
        scene_number: scene.scene_number,
        visual: String(scene.visual ?? "").slice(0, 120),
        motion: String(scene.motion ?? "").slice(0, 90),
        lighting: String(scene.lighting ?? "").slice(0, 60),
      }));
      return "TASK 4 OF 5 — DIRECT ONLY SCENES 3 AND 4\\n" +
        "Topic: " + topic + "\\n" +
        "Narration: " + context.narration.narration + "\\n" +
        "Opening-scene continuity cues: " + JSON.stringify(openingScenes) + "\\n\\n" +
        "Continue from scene 2; do not repeat the opening. Create exactly two connected 5-second closing scenes. Preserve the subject, palette and motion direction. " +
        "Return only JSON: {scenes:[{scene_number:3,duration_seconds:5,visual:string,motion:string,camera:string,lighting:string,transition:string},{scene_number:4,duration_seconds:5,visual:string,motion:string,camera:string,lighting:string,transition:string}]}. " +
        "Every field MUST be a plain-text string, especially motion; never use objects or arrays for a scene field. " +
        "Keep visual under 35 words, motion under 25, camera under 12, lighting under 12 and transition under 10 words per scene. " +
        "Make each value concrete, observable and specific. No analysis, preamble, markdown or placeholder text.";
    },
    validate: value => validateScenePair(value, 3),
  },
  {
    id: "quality_review",
    label: "Continuity and fact review",
    maxTokens: 700,
    prompt: context => {
      const allScenes = context.scenes_1_2.scenes.concat(context.scenes_3_4.scenes);
      const compactScenes = allScenes.map(scene => ({
        scene_number: scene.scene_number,
        duration_seconds: scene.duration_seconds,
        visual: String(scene.visual ?? "").slice(0, 160),
        motion: String(scene.motion ?? "").slice(0, 130),
        camera: String(scene.camera ?? "").slice(0, 80),
        lighting: String(scene.lighting ?? "").slice(0, 80),
        transition: String(scene.transition ?? "").slice(0, 80),
      }));
      const factsToCheck = [
        ...(context.research_brief.facts_to_verify ?? []),
        ...(context.narration.facts_to_verify ?? []),
      ];
      const samePitchReviewInstruction = requiresMatchingViolinPianoG3(topic)
        ? "MANDATORY PITCH CHECK: verify that the violin is identified as open G3 and the piano as the same G3 key. Flag any mismatch such as violin G-string versus piano Middle C/C4; they are not the same pitch. "
        : "";
      return "TASK 5 OF 5 — QUALITY REVIEW ONLY; DO NOT REWRITE OR APPROVE FOR PRODUCTION\n" +
        samePitchReviewInstruction +
        "Review this compact plan: " + JSON.stringify({
          topic,
          key_idea: String(context.research_brief.key_idea ?? "").slice(0, 160),
          narration: String(context.narration.narration ?? "").slice(0, 420),
          facts_to_verify: [...new Set(factsToCheck)].slice(0, 3).map(claim => String(claim).slice(0, 140)),
          scenes: compactScenes,
        }) + "\n\n" +
        "Check alignment, continuity, total timing, and claims still needing external verification. You have NOT browsed or fact-checked externally. " +
        "Return exactly one JSON object matching this shape: " +
        '{"narration_visual_alignment":"string","continuity_summary":"string","timing_summary":"string","issues":[],"continuity_notes":["one concrete note"],"facts_to_verify":["one unresolved factual claim"],"suggested_fixes":[]}' + ". " +
        "Replace every example value with concise, topic-specific content. Preserve all four array fields as JSON arrays, even when an array contains exactly one item. The three summary fields must each be one sentence of at most 16 words. Use 0–2 issues, exactly one continuity note, 1–2 unresolved facts, and 0–2 suggested fixes (at least one fix if issues are present). " +
        "Keep the complete response below 110 words. Use only supplied details. Return only these seven keys; no approval or verification metadata. No production approval.";
    },
    validate: value => {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("Quality review must be a JSON object.");
      }
      const allowedReviewFields = new Set([
        "narration_visual_alignment",
        "continuity_summary",
        "timing_summary",
        "issues",
        "continuity_notes",
        "facts_to_verify",
        "suggested_fixes",
      ]);
      const unsupportedReviewFields = Object.keys(value).filter(field => !allowedReviewFields.has(field));
      if (unsupportedReviewFields.length > 0) {
        throw new Error(
          "Quality review contains unsupported fields: " + unsupportedReviewFields.join(", ") + "."
        );
      }
      requireMeaningfulString(value.narration_visual_alignment, "Quality review narration_visual_alignment", 24);
      requireMeaningfulString(value.continuity_summary, "Quality review continuity_summary", 24);
      requireMeaningfulString(value.timing_summary, "Quality review timing_summary", 16);

      const arrayFields = ["issues", "continuity_notes", "facts_to_verify", "suggested_fixes"];
      const maximumItems = { issues: 2, continuity_notes: 1, facts_to_verify: 2, suggested_fixes: 2 };
      const reviewText = [
        value.narration_visual_alignment,
        value.continuity_summary,
        value.timing_summary,
        ...arrayFields.flatMap(field => value[field] ?? []),
      ];
      const reviewWordCount = reviewText.join(" ").trim().split(/\s+/).filter(Boolean).length;
      if (reviewWordCount > 110) {
        throw new Error("Quality review exceeds the 110-word output limit.");
      }
      for (const field of arrayFields) {
        if (!Array.isArray(value[field])) {
          throw new Error("Quality review " + field + " must be an array.");
        }
        if (value[field].length > maximumItems[field]) {
          throw new Error("Quality review " + field + " must contain no more than " + maximumItems[field] + " concise items.");
        }
        value[field].forEach((item, index) => {
          const cleanItem = requireMeaningfulString(item, "Quality review " + field + " item " + (index + 1), 12);
          if (cleanItem.split(/\s+/).length > 22) {
            throw new Error("Quality review " + field + " items must stay under 23 words.");
          }
        });
      }
      if (value.continuity_notes.length !== 1) {
        throw new Error("Quality review must include exactly one concrete continuity note.");
      }
      if (value.facts_to_verify.length < 1) {
        throw new Error("Quality review must retain at least one unresolved fact for independent verification.");
      }
      if (value.issues.length > 0 && value.suggested_fixes.length < 1) {
        throw new Error("Quality review must suggest at least one fix when it reports an issue.");
      }
    },
  },
];

// Give each specialist the full live zero-priced Kilo text-model pool in a
// rotated order. This keeps stale entries in FreeLLMAPI's broad Auto chain out
// of the normal path; Auto is used only after every live Kilo candidate fails.
const directKiloModels = selected.filter(model => model.id !== requiredModelId);
const specialistModelAssignments = stages.map((stage, index) => {
  const rotatedDirectModels = directKiloModels.map((_, offset) =>
    directKiloModels[(index + offset) % directKiloModels.length]
  );
  // The live evaluation showed the lightweight Nemotron route completing
  // scene JSON where the larger pinned routes timed out. Prefer it for the
  // closing-scene task when it remains in the live, zero-priced allowlist.
  const provenSceneModel = stage.id === "scenes_3_4"
    ? directKiloModels.find(model => model.id === "nvidia/nemotron-3.5-lightning:free")
    : null;
  const orderedDirectModels = provenSceneModel
    ? [provenSceneModel, ...rotatedDirectModels.filter(model => model.id !== provenSceneModel.id)]
    : rotatedDirectModels;
  const attemptModelIds = [
    ...orderedDirectModels.map(model => model.id),
    autoRouterModelId,
  ];
  return {
    stageId: stage.id,
    label: stage.label,
    preferredModelId: orderedDirectModels[0]?.id ?? autoRouterModelId,
    fallbackModelId: orderedDirectModels[1]?.id ?? autoRouterModelId,
    finalFallbackModelId: autoRouterModelId,
    attemptModelIds,
    usesDedicatedModel: orderedDirectModels.length > 0,
  };
});

function requiresMatchingViolinPianoG3(topicText) {
  return /\bviolin\b/i.test(topicText) &&
    /\bpiano\b/i.test(topicText) &&
    /\bsame\s+(?:musical\s+)?(?:note|pitch)\b/i.test(topicText);
}

function validateMatchingViolinPianoG3(scenes, label) {
  if (!requiresMatchingViolinPianoG3(topic)) return;
  const sceneTexts = scenes.map(scene =>
    [scene.visual, scene.motion].filter(Boolean).join(" ")
  );
  const violinUsesG3 = sceneTexts.some(text =>
    /\bviolin\b/i.test(text) &&
    (/\bG3\b/i.test(text) || /\bopen\s+G(?:3)?\s+string\b/i.test(text))
  );
  const pianoUsesG3 = sceneTexts.some(text =>
    /\bpiano\b/i.test(text) &&
    /\bG3\b/i.test(text)
  );
  if (!violinUsesG3 || !pianoUsesG3) {
    throw new Error(
      label + " compares a violin and piano playing the same note, so both must explicitly identify G3: " +
      "the violin open G3 string and the matching piano G3 key. A different pitch such as Middle C/C4 is not acceptable."
    );
  }
}

function validateScenePair(value, firstSceneNumber) {
  if (!value || !Array.isArray(value.scenes) || value.scenes.length !== 2) {
    throw new Error("Each scene task must return exactly two scenes.");
  }
  for (let i = 0; i < 2; i += 1) {
    const scene = value.scenes[i];
    const expectedNumber = firstSceneNumber + i;
    const required = ["visual", "motion", "camera", "lighting", "transition"];
    if (!scene || typeof scene !== "object") throw new Error("Scene " + expectedNumber + " is not an object.");
    const minimumLengths = { visual: 24, motion: 24, camera: 10, lighting: 10, transition: 12 };
    for (const field of required) {
      requireMeaningfulString(scene[field], "Scene " + expectedNumber + " " + field, minimumLengths[field]);
    }
    const duration = Number(scene.duration_seconds);
    if (!Number.isFinite(duration) || duration !== 5) {
      throw new Error("Scene " + expectedNumber + " must be exactly 5 seconds.");
    }
    scene.scene_number = expectedNumber;
    scene.duration_seconds = duration;
  }
  if (firstSceneNumber === 1) {
    validateMatchingViolinPianoG3(value.scenes, "Opening scenes 1–2");
  }
}


const pipelineResults = [];
const pipelineOutputs = {};
const stageContext = {};

async function runStage(stage, stageIndex) {
  const attempts = [];
  const assignment = specialistModelAssignments[stageIndex] ?? {
    preferredModelId: autoRouterModelId,
    fallbackModelId: autoRouterModelId,
    attemptModelIds: [autoRouterModelId],
  };
  if (selected.length === 0) {
    return {
      stageId: stage.id,
      label: stage.label,
      status: "failed",
      attempts,
      error: "No declared zero-priced Kilo model is available in FreeLLMAPI's catalog.",
    };
  }

  // Each ID before Auto came from the current Kilo catalogue and was verified
  // as text-capable and exactly zero-priced by bootstrap. Try every candidate
  // in this stage's rotated order. If a model truncates, retry THAT SAME model
  // once with a larger budget before moving on to the next candidate.
  const attemptModelIds = Array.isArray(assignment.attemptModelIds) &&
      assignment.attemptModelIds.length > 0
    ? assignment.attemptModelIds
    : [autoRouterModelId];
  let expandedTokenRetryUsed = false;
  let rateLimitRetryUsed = false;

  for (let candidateIndex = 0; candidateIndex < attemptModelIds.length; candidateIndex += 1) {
    const requestModelId = attemptModelIds[candidateIndex];
    let attemptMaxTokens = stage.maxTokens;

    while (true) {
      const attempt = {
        modelId: requestModelId,
        modelName: requestModelId === autoRouterModelId ? "FreeLLMAPI Auto Router" : requestModelId,
        status: "failed",
        attemptNumber: attempts.length + 1,
        candidateNumber: candidateIndex + 1,
        maxTokens: attemptMaxTokens,
        reasoningControl: reasoningDisabledModelSet.has(requestModelId)
          ? "disabled"
          : reasoningLowEffortModelSet.has(requestModelId)
            ? "low"
            : "provider-default",
      };

      try {
        console.log(
          "Stage " + stage.id + ": requesting " + requestModelId +
          " (candidate " + (candidateIndex + 1) + "/" + attemptModelIds.length +
          ", call " + attempt.attemptNumber + ")"
        );
        const requestBody = {
          model: requestModelId,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: stage.prompt(stageContext) },
          ],
          max_tokens: attemptMaxTokens,
          temperature: 0.2,
        };
        if (reasoningDisabledModelSet.has(requestModelId)) {
          requestBody.reasoning = { enabled: false, effort: "none" };
        } else if (reasoningLowEffortModelSet.has(requestModelId)) {
          requestBody.reasoning_effort = "low";
        }

        const response = await apiRequest("/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(75_000),
        });

        const message = response.data?.choices?.[0]?.message;
        const responseText = extractText(message);
        attempt.finishReason = response.data?.choices?.[0]?.finish_reason ?? null;
        attempt.responseContentLength = responseText.length;
        const routedVia = response.headers.get("x-routed-via") ?? response.data?.model ?? "not reported";
        const routedPlatform = String(routedVia).split("/")[0].trim().toLowerCase();
        attempt.routedVia = routedVia;
        attempt.routedPlatform = routedPlatform;
        attempt.usage = response.data?.usage ?? null;
        attempt.fallbackAttempts = response.headers.get("x-fallback-attempts") ?? null;
        attempt.fallbackTrail = response.headers.get("x-fallback-trail") ?? null;

        if (!allowedKeylessPlatforms.has(routedPlatform)) {
          throw new Error("Cost guard rejected an unverified upstream route: " + routedVia);
        }
        if (attempt.finishReason === "length") {
          throw new Error("Model output was truncated at max_tokens before validation.");
        }

        const parsed = parseJsonObject(responseText);
        stage.validate(parsed);
        attempt.status = "success";
        attempt.output = parsed;
        attempts.push(attempt);
        return {
          stageId: stage.id,
          label: stage.label,
          status: "success",
          modelId: requestModelId,
          modelName: requestModelId === autoRouterModelId ? "FreeLLMAPI Auto Router" : requestModelId,
          routedVia,
          routedPlatform,
          usage: attempt.usage,
          attempts,
          output: parsed,
        };
      } catch (error) {
        attempt.error = error.message;
        if (Number.isInteger(error.status)) attempt.httpStatus = error.status;
        attempts.push(attempt);
        console.log("Stage " + stage.id + " model " + requestModelId + " failed: " + error.message);

        // A rate limit gets one bounded retry on the same model. Honor a
        // reasonable Retry-After value, capped at five seconds, then continue.
        if (Number(error.status) === 429 && !rateLimitRetryUsed) {
          rateLimitRetryUsed = true;
          const retryAfterSeconds = Number(error.retryAfter);
          const retryDelayMs = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
            ? Math.min(Math.max(retryAfterSeconds * 1000, 1_000), 5_000)
            : 2_000;
          console.log(
            "Stage " + stage.id + ": retrying the same model once after HTTP 429 in " +
            retryDelayMs + "ms."
          );
          await new Promise(resolve => setTimeout(resolve, retryDelayMs));
          continue;
        }

        // A 404, repeated 429, invalid JSON, placeholder, or route-guard rejection moves
        // straight to the next live model. Only finish_reason=length earns one
        // same-model retry, and that retry is bounded to one per stage.
        if (attempt.finishReason === "length" && !expandedTokenRetryUsed) {
          expandedTokenRetryUsed = true;
          attemptMaxTokens = Math.min(stage.maxTokens * 2, 3_200);
          console.log(
            "Stage " + stage.id + ": the same model returned a truncated response; retrying it once with max_tokens=" +
            attemptMaxTokens + "."
          );
          await new Promise(resolve => setTimeout(resolve, 1_000));
          continue;
        }
        break;
      }
    }

    if (candidateIndex < attemptModelIds.length - 1) {
      console.log("Stage " + stage.id + ": moving to the next verified model candidate.");
      await new Promise(resolve => setTimeout(resolve, 1_000));
    }
  }

  return {
    stageId: stage.id,
    label: stage.label,
    status: "failed",
    attempts,
    error: "All " + attempts.length + " live zero-priced model and final Auto-fallback attempts failed for this stage.",
  };
}

console.log(
  "Starting five specialist tasks with live zero-priced Kilo model assignments, a different verified-model retry, and FreeLLMAPI Auto as the final fallback."
);
const stagePrerequisites = {
  research_brief: [],
  narration: ["research_brief"],
  scenes_1_2: ["research_brief", "narration"],
  scenes_3_4: ["research_brief", "narration", "scenes_1_2"],
  quality_review: ["research_brief", "narration", "scenes_1_2", "scenes_3_4"],
};

for (let stageIndex = 0; stageIndex < stages.length; stageIndex += 1) {
  const stage = stages[stageIndex];
  const missing = stagePrerequisites[stage.id].filter(id => !pipelineOutputs[id]);
  if (missing.length) {
    pipelineResults.push({
      stageId: stage.id,
      label: stage.label,
      status: "skipped",
      error: "Prerequisite stage unavailable: " + missing.join(", "),
      attempts: [],
    });
    console.log("Stage " + stage.id + " skipped because prerequisites are missing.");
    continue;
  }

  const result = await runStage(stage, stageIndex);
  pipelineResults.push(result);
  if (result.status === "success") {
    pipelineOutputs[stage.id] = result.output;
    stageContext[stage.id] = result.output;
  }
}

function asFactStrings(values) {
  if (!Array.isArray(values)) return [];
  return values.map(value => {
    if (typeof value === "string") return value.trim();
    if (value && typeof value.claim === "string") return value.claim.trim();
    return JSON.stringify(value);
  }).filter(Boolean);
}

let assembledOutput = null;
let finalValidation = null;
const requiredStagesSucceeded = stages.every(stage => Boolean(pipelineOutputs[stage.id]));

if (requiredStagesSucceeded) {
  const research = pipelineOutputs.research_brief;
  const narration = pipelineOutputs.narration;
  const scenes = pipelineOutputs.scenes_1_2.scenes.concat(pipelineOutputs.scenes_3_4.scenes);
  const review = pipelineOutputs.quality_review;
  const factsToVerify = [
    ...asFactStrings(research.facts_to_verify),
    ...asFactStrings(narration.facts_to_verify),
    ...asFactStrings(review?.facts_to_verify),
  ];
  assembledOutput = {
    title: narration.title,
    hook: narration.hook,
    narration: narration.narration,
    scenes,
    facts_to_verify: [...new Set(factsToVerify)],
    research_brief: research,
    quality_review: review,
    production_approval: false,
  };
  finalValidation = scoreOutput(assembledOutput);
  finalValidation.motionFieldsComplete = scenes.every(scene => typeof scene.motion === "string" && scene.motion.trim());
  finalValidation.qualityReviewComplete = true;
}

const report = {
  generatedAt: new Date().toISOString(),
  topic,
  pipelineMode: "five-stage-small-task",
  requestedModels: [...new Set(pipelineResults.flatMap(stage =>
    (stage.attempts ?? []).map(attempt => attempt.modelId)
  ))],
  specialistModelAssignments: specialistModelAssignments.map(assignment => ({ ...assignment })),
  requiredRouteModelId: requiredModelId,
  candidateModelCount: selected.length,
  candidateModelIds: selected.map(model => model.id),
  catalogDiagnostics,
  stageResults: pipelineResults,
  assembledOutput,
  finalValidation,
  costPolicy: {
    mode: "keyless-only",
    allowedPlatforms: [...allowedKeylessPlatforms],
    allowedKiloModels: declaredKiloModelIds,
    personalProviderKeysIncluded: false,
    note: "Each specialist tries its assigned live zero-priced Kilo model, then a different verified Kilo model, then FreeLLMAPI Auto as the final fallback. No personal provider keys are included, and responses from unapproved provider routes are rejected.",
  },
  note: "This is a text and scene-planning pipeline only. A valid continuity/fact review is mandatory for a successful run, but it does not verify facts externally or grant production approval. The structural score does not verify artistic quality, animation, rendering, or production readiness.",
};

fs.writeFileSync(outputJson, JSON.stringify(report, null, 2), "utf8");

const totalTokens = pipelineResults.reduce((sum, stage) =>
  sum + (stage.attempts ?? []).reduce((attemptSum, attempt) =>
    attemptSum + Number(attempt.usage?.total_tokens ?? 0), 0), 0);
const lines = [
  "# Violin Prince AI Lab — five-stage small-task pipeline",
  "",
  "- **Generated:** " + report.generatedAt,
  "- **Topic:** " + topic,
  "- **Pipeline:** " + report.pipelineMode,
  "- **Routing:** distinct preferred zero-priced Kilo model per specialist where available; FreeLLMAPI Auto fallback",
  "- **Zero-priced model candidates:** " + selected.length,
  "- **Bootstrap-verified Kilo candidates:** " + selected.map(model => model.id).join(", "),
  "- **Completed stages:** " + pipelineResults.filter(stage => stage.status === "success").length + "/5",
  "- **Total reported tokens:** " + totalTokens,
  "- **Cost mode:** " + report.costPolicy.mode + " (" + report.costPolicy.allowedPlatforms.join(", ") + ")",
  "- **Personal provider API keys included:** no",
  "",
  "> Cost safeguard: personal provider API keys are excluded; only anonymous keyless providers are configured. Responses without an approved route are rejected.",
  "> Each specialist tries a preferred live zero-priced Kilo model, then a different live Kilo model, and only then model=auto. The report records requested models, actual X-Routed-Via routes, and the fallback trail.",
  "> The pipeline assigns small specialist tasks; it does not ask every model to write the entire video plan.",
  "",
  "| Stage | Status | Model | Route | Tokens | Attempts |",
  "|---|---|---|---|---:|---:|",
  ...pipelineResults.map(stage => {
    const used = stage.attempts ?? [];
    const successful = used.find(attempt => attempt.status === "success");
    const tokens = used.reduce((sum, attempt) => sum + Number(attempt.usage?.total_tokens ?? 0), 0);
    return "| " + stage.label + " | " + stage.status + " | " +
      (successful?.modelId ?? "—") + " | " + (successful?.routedVia ?? "—") +
      " | " + tokens + " | " + used.length + " |";
  }),
  "",
];

if (assembledOutput) {
  lines.push("## Final narration", "", assembledOutput.narration, "");
  lines.push("## Four-scene plan", "");
  for (const scene of assembledOutput.scenes) {
    lines.push("### Scene " + scene.scene_number + " — " + scene.duration_seconds + " seconds", "");
    lines.push("- **Visual:** " + scene.visual);
    lines.push("- **Motion:** " + scene.motion);
    lines.push("- **Camera:** " + scene.camera);
    lines.push("- **Lighting:** " + scene.lighting);
    lines.push("- **Transition:** " + scene.transition, "");
  }
  lines.push("## Facts to verify before publication", "");
  if (assembledOutput.facts_to_verify.length) {
    for (const fact of assembledOutput.facts_to_verify) lines.push("- " + fact);
  } else {
    lines.push("- No claims were listed by the models; independently verify all factual claims.");
  }
  lines.push("");
  lines.push("## Structural validation", "");
  lines.push("- **Format score:** " + finalValidation.score + "/100");
  lines.push("- **Narration words:** " + finalValidation.narrationWords);
  lines.push("- **Scene count:** " + finalValidation.sceneCount);
  lines.push("- **Total duration:** " + finalValidation.sceneDurationSeconds + " seconds");
  lines.push("- **Motion fields complete:** " + finalValidation.motionFieldsComplete);
  lines.push("- **Quality review:** completed (mandatory structural check; not production approval)", "");
  lines.push("## Quality review notes", "");
  lines.push("- **Narration / visual alignment:** " + assembledOutput.quality_review.narration_visual_alignment);
  lines.push("- **Continuity:** " + assembledOutput.quality_review.continuity_summary);
  lines.push("- **Timing:** " + assembledOutput.quality_review.timing_summary);
  lines.push("- **Issues found:** " + assembledOutput.quality_review.issues.length);
  lines.push("- **Suggested fixes:** " + assembledOutput.quality_review.suggested_fixes.length, "");
}

for (const stage of pipelineResults.filter(item => item.status !== "success")) {
  lines.push("## Stage issue: " + stage.label, "", stage.error ?? "Stage did not complete.");
  for (const attempt of stage.attempts ?? []) {
    lines.push("- " + attempt.modelId + ": " + (attempt.error ?? attempt.status));
  }
  lines.push("");
}

lines.push(
  "## Important limits",
  "",
  "This pipeline creates text, narration, and a four-scene direction plan. It does not generate images, animate the character, render a video, approve production assets, or publish to YouTube.",
  "",
  "The reviewer checks only internal consistency. It does not independently verify scientific facts or consult external sources.",
  "",
  "A successful structure score is not approval for production or publication.",
  ""
);

fs.writeFileSync(outputMarkdown, lines.join("\n"), "utf8");

if (!assembledOutput) {
  throw new Error("The pipeline could not complete all five required stages, including the mandatory quality review. The partial report was written.");
}
if (!finalValidation.motionFieldsComplete || finalValidation.sceneCount !== 4 ||
    finalValidation.sceneDurationSeconds !== 20 || finalValidation.qualityReviewComplete !== true) {
  throw new Error("The assembled output failed final structure checks. The report was written.");
}
console.log("Pipeline completed: four scenes, 20 seconds, " + finalValidation.narrationWords + " narration words.");
