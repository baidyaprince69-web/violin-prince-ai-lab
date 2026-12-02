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

function productionPackage({ invalidFrame = false } = {}) {
  const assets = [
    { id: "violin_body", kind: "prop", name: "Violin body", description: "A finely crafted violin body with natural varnished maple and spruce details.", depth_default: 540, transparent_background: true, generation_prompt: "Isolated three-quarter view of a finely crafted violin body, natural maple flame, spruce top, realistic varnish, cinematic studio lighting, no bow, no text, transparent background.", continuity_lock: "Keep violin shape and amber varnish consistent in every shot." },
    { id: "piano_body", kind: "prop", name: "Piano mechanism", description: "A refined grand piano string and hammer mechanism with visible mechanical detail.", depth_default: 520, transparent_background: true, generation_prompt: "Isolated grand piano action mechanism, hammer, string and soundboard detail, physically plausible wood and metal construction, cinematic close-up, no text, transparent background.", continuity_lock: "Keep the same piano hammer, string and wood finish across shots." },
    { id: "studio_depth", kind: "environment", name: "Instrument studio", description: "A layered dark instrument studio with atmospheric depth and tactile surfaces.", depth_default: 900, transparent_background: false, generation_prompt: "Portrait cinematic instrument studio environment, dark tactile acoustic surfaces, gentle atmospheric depth, subtle practical highlights, uncluttered negative space, no text or logos.", continuity_lock: "Maintain the same studio architecture and lighting direction." },
    { id: "spectrum_lines", kind: "graphic", name: "Harmonic spectrum", description: "A clean set of harmonic frequency lines for a visual comparison.", depth_default: 400, transparent_background: true, generation_prompt: "Isolated elegant harmonic spectrum line graphic with clear spaced horizontal frequency bands, warm and cool light, clean transparent background, no labels, no letters, no numbers.", continuity_lock: "Use the same line thickness and amber/cyan palette whenever the spectrum returns." }
  ];
  const shots = [0, 1, 2, 3].map(index => {
    const start = index * 125;
    const end = start + 125;
    return {
      id: "shot_0" + (index + 1),
      scene_number: index + 1,
      start_frame: start,
      end_frame_exclusive: invalidFrame && index === 2 ? end + 1 : end,
      framing: "Layered close-up composition with clear foreground and background separation.",
      layers: [
        { asset_id: "studio_depth", depth: 900, position: { x: 0.5, y: 0.5 }, scale: 1 },
        { asset_id: index % 2 === 0 ? "violin_body" : "piano_body", depth: 450, position: { x: 0.5, y: 0.52 }, scale: 1.1 }
      ],
      motion_beats: [{
        start_frame: start,
        end_frame: start + 100,
        target_asset_id: index % 2 === 0 ? "violin_body" : "piano_body",
        action: "The instrument element follows a carefully staged scene action.",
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
      motion_prompt: "Animate the specified instrument action with stable object identity, continuous controlled movement, layered parallax and a restrained cinematic camera move."
    };
  });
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
    assets,
    shots,
    continuity_fixes: [{
      source_issue: "Scene 4 introduces G3 and a violin G string without an earlier shared-pitch setup.",
      implemented_fix: "Establish the shared G reference in Scenes 1 and 2, then retain it through the final comparison."
    }]
  };
}

async function runScenario({ routedVia = "kilo/" + preferredModel, invalidFrame = false } = {}) {
  const temp = await mkdtemp(path.join(os.tmpdir(), "vp-animation-package-"));
  let requestBody = null;
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    requestBody = raw ? JSON.parse(raw) : {};
    response.writeHead(200, {
      "content-type": "application/json",
      "x-routed-via": routedVia
    });
    response.end(JSON.stringify({
      id: "chatcmpl_mock_animation",
      model: preferredModel,
      choices: [{
        finish_reason: "stop",
        message: { role: "assistant", content: JSON.stringify(productionPackage({ invalidFrame })) }
      }],
      usage: { prompt_tokens: 700, completion_tokens: 1900, total_tokens: 2600 }
    }));
  });

  try {
    await writeFile(path.join(temp, "evaluation.json"), JSON.stringify(sourceEvaluation()));
    await writeFile(path.join(temp, "freellmapi-runtime.json"), JSON.stringify({
      costPolicy: {
        mode: "keyless-only",
        personalProviderKeysIncluded: false,
        allowedPlatforms: ["kilo", "ovh", "aihorde"],
        allowedKiloModels: [preferredModel, "vendor/other-free:free", "kilo-auto/free"]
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
    return { exitCode, stdout, stderr, requestBody, report, manifest };
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
}

test("Animation Director creates a renderer-neutral 2.5D package from a completed five-stage plan", async () => {
  const result = await runScenario();
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.requestBody.model, preferredModel);
  assert.equal(result.requestBody.max_tokens, 4800);
  assert.match(result.requestBody.messages[0].content, /renderer-neutral 2\.5D scene package/i);
  assert.match(result.requestBody.messages[0].content, /subtitle boxes|card panels/i);
  assert.equal(result.report.schema, "violin-prince-2p5d-animation-package/v1");
  assert.equal(result.report.project.width, 720);
  assert.equal(result.report.project.height, 1280);
  assert.equal(result.report.project.fps, 25);
  assert.equal(result.report.project.total_frames, 500);
  assert.equal(result.report.assets.length, 4);
  assert.equal(result.report.shots.length, 4);
  assert.equal(result.report.shots[3].start_frame, 375);
  assert.equal(result.report.shots[3].end_frame_exclusive, 500);
  assert.equal(result.report.approval.production_approval, false);
  assert.equal(result.report.approval.publishing_authorized, false);
  assert.match(result.report.creative_constraints.music, /creator-recorded violin audio/i);
  assert.match(result.report.creative_constraints.typography, /no subtitle cards/i);
});

test("Animation Director rejects an upstream outside the approved keyless providers", async () => {
  const result = await runScenario({ routedVia: "openai/" + preferredModel });
  assert.equal(result.exitCode, 1);
  assert.match(result.report.error, /Keyless route guard rejected upstream/);
  assert.equal(result.report.production_approval, false);
});

test("Animation Director rejects scene timing that does not map to the 500-frame sequence", async () => {
  const result = await runScenario({ invalidFrame: true });
  assert.equal(result.exitCode, 1);
  assert.match(result.report.error, /Shot 3 must map exactly to frames 250–374/);
  assert.equal(result.report.production_approval, false);
});
