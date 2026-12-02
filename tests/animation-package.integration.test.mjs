import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = path.join(repoRoot, "scripts", "prepare-animation.mjs");
const preferredModel = "nvidia/nemotron-3.5-super-vl:free";
const secondModel = "vendor/other-free:free";

function sourceEvaluation() {
  return {
    topic: "Why does a violin and piano sound different when playing the same note?",
    pipelineMode: "five-stage-small-task",
    stageResults: ["research_brief", "narration", "scenes_1_2", "scenes_3_4", "quality_review"]
      .map(stageId => ({ stageId, status: "success" })),
    assembledOutput: {
      title: "Same Pitch, Different Sound",
      hook: "Same note, different sound.",
      narration: "A violin and piano can play the same pitch yet sound different because the violin sustains its tone through bowing while the piano string is struck and fades.",
      production_approval: false,
      scenes: [1, 2, 3, 4].map(scene_number => ({
        scene_number,
        duration_seconds: 5,
        visual: "A detailed visual direction for this instrument scene.",
        motion: "The described object performs a clear action over the shot.",
        camera: "A carefully framed cinematic camera view.",
        lighting: "A motivated key light shapes the object.",
        transition: "A visual transition connects to the next scene."
      })),
      quality_review: {
        issues: ["Scene 4 introduces G3 and a violin G string without an earlier shared-pitch setup."],
        suggested_fixes: ["Establish the shared G pitch in the earlier scenes."],
        continuity_notes: ["Keep amber and cyan instrument colors consistent."]
      }
    }
  };
}

function visualBibleAndAssets() {
  return {
    visual_bible: {
      visual_style: "Premium cinematic 2.5D instrument animation with tactile materials and dimensional layered compositions.",
      palette: [
        { name: "Amber", hex: "#D99A45", usage: "Warm highlights and violin identity." },
        { name: "Cyan", hex: "#4BBBC7", usage: "Cool piano and spectrum accents." }
      ],
      lighting_language: "Motivated studio lighting with controlled highlights and softly detailed shadows.",
      depth_language: "Separate background, midground and foreground assets for visible parallax depth.",
      camera_language: "Measured macro moves and smooth transitions that preserve spatial orientation.",
      typography_language: "Place typography directly over the animated scene without card panels or subtitle boxes."
    },
    assets: [
      { id: "violin_g_string", kind: "prop", name: "Violin G string", description: "A detailed isolated violin string and bridge segment with warm maple materials and a visible vibration path.", depth_default: 540, transparent_background: true, generation_prompt: "Isolated close-up of the violin G string and bridge segment, accurate string placement, warm maple texture, controlled studio lighting, transparent background.", continuity_lock: "Preserve the same G string gauge, bridge location and amber lighting in every shot." },
      { id: "piano_g_key", kind: "prop", name: "Piano G3 key", description: "A close-up piano G3 key and corresponding hammer-string mechanism with realistic wood and felt detail.", depth_default: 520, transparent_background: true, generation_prompt: "Isolated macro view of piano G3 key action, hammer and corresponding string, plausible wood and felt, cool edge light, transparent background.", continuity_lock: "Keep the same G3 key and hammer position when revisited." },
      { id: "studio_depth", kind: "environment", name: "Instrument studio", description: "A layered dark instrument studio with atmospheric depth and tactile acoustic surfaces.", depth_default: 900, transparent_background: false, generation_prompt: "Portrait cinematic instrument studio environment, dark tactile acoustic surfaces, gentle atmospheric depth, subtle practical highlights, uncluttered negative space, no text or logos.", continuity_lock: "Maintain the same studio architecture and lighting direction." },
      { id: "spectrum_lines", kind: "graphic", name: "Harmonic spectrum", description: "A clean set of harmonic frequency lines for a visual comparison between sustained and decaying sound.", depth_default: 400, transparent_background: true, generation_prompt: "Isolated elegant harmonic spectrum line graphic with clean separated frequency bands, warm amber and cool cyan light, transparent background, no panels or labels.", continuity_lock: "Use consistent line thickness and the shared amber/cyan palette." }
    ]
  };
}

function shotDirection(sceneNumber, invalidFrame = false) {
  const start = (sceneNumber - 1) * 125;
  const end = start + 125;
  const primaryAsset = sceneNumber === 2 || sceneNumber === 4 ? "piano_g_key" : "violin_g_string";
  const pitch = sceneNumber === 1
    ? "A fine G3 glyph floats directly beside the vibrating violin G string, with no card or panel."
    : sceneNumber === 2
      ? "The piano G3 key is visibly identified by a small direct-on-scene G3 mark, matching Scene 1."
      : "The amber violin and cyan piano harmonic signatures remain spatially consistent.";
  return {
    scene_number: sceneNumber,
    framing: "Layered close-up composition with clear foreground and background separation.",
    layers: [
      { asset_id: "studio_depth", depth: 900, position: { x: 0.5, y: 0.5 }, scale: 1 },
      { asset_id: primaryAsset, depth: 450, position: { x: 0.5, y: 0.52 }, scale: 1.1 }
    ],
    motion_beats: [{
      start_frame: start,
      end_frame: invalidFrame && sceneNumber === 3 ? end + 1 : start + 100,
      target_asset_id: primaryAsset,
      action: "The instrument element moves continuously while a visible vibration animation develops.",
      easing: "ease_in_out"
    }],
    camera_move: {
      from: { x: 0, y: 0, z: 1000, roll_deg: 0 },
      to: { x: 0.1, y: -0.05, z: 900, roll_deg: 0 },
      easing: "ease_in_out"
    },
    lighting: "Warm motivated key lighting with restrained cool edge separation.",
    transition: "A match movement carries the subject into the next shot.",
    image_prompt: "Create a rich cinematic 2.5D layered shot with tactile instrument surfaces, physically coherent proportions and controlled studio lighting.",
    motion_prompt: "Animate the specified instrument action with stable object identity, continuous controlled movement, layered parallax, and the required continuity cue: " + pitch
  };
}

async function runScenario({
  routePlatform = "kilo",
  invalidFrame = false,
  truncateFirstTask = false,
  rateLimitFirstTask = false
} = {}) {
  const temp = await mkdtemp(path.join(os.tmpdir(), "vp-animation-package-"));
  const requests = [];
  let firstTaskAttemptHandled = false;
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    requests.push(body);
    const userPrompt = body.messages?.[1]?.content ?? "";
    const globalTask = userPrompt.includes("shared VISUAL BIBLE and reusable ASSET LIBRARY");
    const sceneMatch = userPrompt.match(/TASK: direct ONLY Scene ([1-4])/);
    const taskId = globalTask ? "visual_bible_and_assets" : "scene_" + (sceneMatch?.[1] ?? "unknown");
    const requestedModel = body.model;
    const routedModel = requestedModel === "auto" ? preferredModel : requestedModel;

    if (!firstTaskAttemptHandled && taskId === "visual_bible_and_assets" && rateLimitFirstTask) {
      firstTaskAttemptHandled = true;
      response.writeHead(429, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "mock rate limit" } }));
      return;
    }
    if (!firstTaskAttemptHandled && taskId === "visual_bible_and_assets" && truncateFirstTask) {
      firstTaskAttemptHandled = true;
      response.writeHead(200, {
        "content-type": "application/json",
        "x-routed-via": routePlatform + "/" + routedModel
      });
      response.end(JSON.stringify({
        choices: [{ finish_reason: "length", message: { role: "assistant", content: '{"visual_bible":' } }]
      }));
      return;
    }

    response.writeHead(200, {
      "content-type": "application/json",
      "x-routed-via": routePlatform + "/" + routedModel
    });
    const output = globalTask
      ? visualBibleAndAssets()
      : shotDirection(Number(sceneMatch?.[1] ?? 1), invalidFrame);
    response.end(JSON.stringify({
      id: "chatcmpl_mock_animation",
      model: routedModel,
      choices: [{
        finish_reason: "stop",
        message: { role: "assistant", content: JSON.stringify(output) }
      }],
      usage: { prompt_tokens: 450, completion_tokens: globalTask ? 850 : 650, total_tokens: globalTask ? 1300 : 1100 }
    }));
  });

  try {
    await writeFile(path.join(temp, "evaluation.json"), JSON.stringify(sourceEvaluation()));
    await writeFile(path.join(temp, "freellmapi-runtime.json"), JSON.stringify({
      costPolicy: {
        mode: "keyless-only",
        personalProviderKeysIncluded: false,
        allowedPlatforms: ["kilo", "ovh", "aihorde"],
        allowedKiloModels: [preferredModel, secondModel, "kilo-auto/free"]
      }
    }), { mode: 0o600 });
    await writeFile(path.join(temp, "freellmapi-api-key.txt"), "freellmapi-mock-key", { mode: 0o600 });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    const child = spawn(process.execPath, [scriptPath], {
      cwd: repoRoot,
      env: {
        ...process.env,
        RUNNER_TEMP: temp,
        FREELLMAPI_BASE_URL: "http://127.0.0.1:" + address.port
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    const exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    let report = null;
    let manifest = null;
    try {
      report = JSON.parse(await readFile(path.join(temp, "animation-package.json"), "utf8"));
      if (report.schema === "violin-prince-2p5d-animation-package/v1") manifest = report;
    } catch {
      // The script writes a compact failure report when the provider response is rejected.
    }
    return { exitCode, stdout, stderr, requests, report, manifest };
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
}

test("Animation Director makes five bounded calls and assembles a validated 2.5D package", async () => {
  const result = await runScenario();
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.requests.length, 5, "one visual bible plus four individual shot requests");
  assert.equal(result.requests[0].model, preferredModel);
  assert.equal(result.requests[0].max_tokens, 1800);
  assert.ok(result.requests.slice(1).every(request => request.max_tokens === 1300));
  assert.ok(result.requests[1].messages[1].content.includes("shared G3 pitch"));
  assert.ok(result.requests[2].messages[1].content.includes("shared G3 pitch"));
  assert.ok(result.requests.every(request => request.messages[0].content.includes("subtitle cards")));
  assert.equal(result.report.schema, "violin-prince-2p5d-animation-package/v1");
  assert.equal(result.report.project.width, 720);
  assert.equal(result.report.project.height, 1280);
  assert.equal(result.report.project.fps, 25);
  assert.equal(result.report.project.total_frames, 500);
  assert.equal(result.report.assets.length, 4);
  assert.equal(result.report.shots.length, 4);
  assert.deepEqual(
    result.report.shots.map(shot => [shot.start_frame, shot.end_frame_exclusive]),
    [[0,125],[125,250],[250,375],[375,500]]
  );
  assert.equal(result.report.approval.production_approval, false);
  assert.equal(result.report.approval.publishing_authorized, false);
  assert.match(result.report.creative_constraints.music, /creator-recorded violin audio/i);
  assert.match(result.report.creative_constraints.typography, /no subtitle cards/i);
});

test("Animation Director rejects an upstream outside the approved keyless providers", async () => {
  const result = await runScenario({ routePlatform: "openai" });
  assert.equal(result.exitCode, 1);
  assert.match(result.report.error, /Keyless route guard rejected upstream/);
  assert.equal(result.report.production_approval, false);
});

test("Animation Director rejects motion beats that cross the scene frame boundary", async () => {
  const result = await runScenario({ invalidFrame: true });
  assert.equal(result.exitCode, 1);
  assert.match(result.report.error, /Shot 3 motion beat 1 must stay inside frames 250–374/);
  assert.equal(result.report.production_approval, false);
});

test("Animation Director retries a truncated small subtask once with a modest token increase", async () => {
  const result = await runScenario({ truncateFirstTask: true });
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.requests[0].max_tokens, 1800);
  assert.equal(result.requests[1].max_tokens, 2000);
  assert.equal(result.requests.length, 6);
  assert.equal(result.report.shots.length, 4);
});

test("Animation Director advances to a different model after a pinned-model rate limit", async () => {
  const result = await runScenario({ rateLimitFirstTask: true });
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.requests[0].model, preferredModel);
  assert.equal(result.requests[1].model, secondModel);
  assert.equal(result.report.assets.length, 4);
});
