# Violin Prince AI Lab

An isolated, manually triggered evaluation space for testing FreeLLMAPI models on Violin Prince creative tasks.

**This repository is separate from `violin-prince-website`.** It does not modify the production Autopilot, character rig, compositor, approval gates, or YouTube publishing workflows.

## Zero-cost safeguard

This lab is configured in **keyless-only mode** to avoid sending requests through your personal Google, Groq, or other paid API credentials.

The workflow configures only these anonymous providers:

- `kilo` — anonymous free routes; rate limits apply.
- `ovh` — anonymous access; rate limits apply.
- `aihorde` — anonymous community queue; response times and availability vary.

The lab does not read or pass `FREE_LLM_PROVIDER_KEYS_JSON` into FreeLLMAPI. If you previously added that repository secret for Google/Groq, it is now unused; you may delete it from **Settings → Secrets and variables → Actions**.

The evaluator also checks the route reported by FreeLLMAPI and rejects a response unless it is attributed to one of the three approved keyless providers. If no approved free route is available, the run should fail rather than fall back to a personal API key.

**Privacy note:** FreeLLMAPI's provider documentation states that Kilo's anonymous prompts and outputs may be logged for training. Use only non-sensitive, public-topic prompts in this lab. OVH's anonymous tier and AI Horde's anonymous queue also have provider-controlled rate and availability limits.

This safeguard prevents this workflow from using your personal Google/Groq API keys. Provider terms, anonymous-tier availability, and limits can change; no workflow can promise that third-party services will remain available forever. Do not add a payment method or upgrade a provider account for this experiment.

## What it does

A manually triggered GitHub Actions workflow:

1. Starts a temporary FreeLLMAPI Docker container on a GitHub-hosted Ubuntu runner.
2. Configures only the three anonymous keyless providers listed above.
3. Fetches Kilo's public live model catalogue without authentication, selects up to five text models marked free with exactly zero input/output prices, prioritizes models whose catalogue exposes a reasoning-disabled mode, adds the `kilo-auto/free` safety-listed route, and declares those IDs as user-owned rows. This avoids relying on stale individual IDs in FreeLLMAPI's monthly snapshot.
4. Runs five specialist tasks (topic research, scriptwriting, opening scenes, closing scenes, and quality review). Each role rotates through the full set of live, verified zero-priced Kilo text models. A 404, malformed response, or other non-rate-limit failure moves to the next model. A 429 gets one bounded retry on the same model using `Retry-After` (capped at five seconds), then advances if still limited. A truncated response gets one retry on that same model with a larger token budget before the pipeline advances. FreeLLMAPI's virtual `model=auto` route is used only after all directly verified models fail; every successful response must still report an approved keyless upstream route.
5. Rejects results whose reported route is not one of the approved keyless providers.
6. Scores returned JSON for basic structure, narration length, scene count, and timing.
7. Runs the Animation Director after the five-stage plan passes. It makes five bounded calls: one compact visual-system request plus one separately validated direction call for each five-second shot. The model directs the creative look, palette, shot framing, action, camera move and lighting; local code builds the validated violin G3, piano G3, violin/piano environment and violin-body assets and binds each scene to the matching instrument environment.
8. The isolated procedural renderer converts the G3 instrument shots and final full-violin reveal into a silent H.264 preview (720×1280, 25 fps, 500 frames, 20 seconds), plus separate SVG/PNG geometry exports, scene keyframes and a render receipt. Both current environment IDs map to one shared dark studio background. A referenced `violin_body` layer receives its own authored full-instrument vector geometry and bow-lift motion; unsupported unrelated assets still fail closed.
9. Uploads the evaluation report and renderer outputs as workflow artifacts.
10. Stops and removes the temporary gateway container and its temporary credentials.

Your personal computer does not need to be on. The gateway exists only during the workflow run; it is not a permanent cloud service.

## Automated local pipeline tests

Before contacting any provider, the workflow runs local tests. These tests make no external AI requests and verify:
- the temporary config contains only the three approved keyless providers and imports only live Kilo catalogue rows marked free with zero input/output prices, including `kilo-auto/free`, without provider keys; it also records per-model reasoning controls from the live catalogue;
- all five small tasks can be assembled into a four-scene, 20-second output only when the mandatory continuity/fact review also passes; the reviewer schema is allowlisted, and extra fields (including production-approval claims) are rejected;
- every specialist cycles through the live zero-priced Kilo text-model candidates, retries one HTTP 429 once on the same model with a bounded delay, retries truncated output once with an expanded token budget, and uses Auto only as the final fallback;
- partial stage outputs remain in the report when a later stage fails; an invalid or unavailable quality review also forces a non-zero workflow result and withholds the assembled plan;
- a valid response attributed to an unapproved provider route is rejected by the keyless-only guard.

Pull requests are validated by local-only Node.js and renderer tests. Both validation workflows skip provider-backed live evaluation for pull-request events. The standalone `Validate AI Lab changes` workflow runs the Node.js regression suites, Python renderer contract tests, and a provider-free fixture render. Neither validation path starts FreeLLMAPI or contacts Kilo/OVH/AI Horde.


## Run the experiment

1. Open the **Actions** tab.
2. Select **Manual FreeLLMAPI model evaluation**.
3. Click **Run workflow**.
4. Enter a violin topic, or keep the default.
5. Start the run.

Start the live model evaluation with **Actions → Manual FreeLLMAPI model evaluation → Run workflow**, or update `.github/triggers/live-evaluation.txt` on `main` or an enabled experiment branch. For a marker push, make the commit message begin with `[live-evaluation]`; the workflow uses that explicit prefix to select the provider-backed job. Ordinary code pushes and renderer-only marker pushes do not spend model-provider quota. The workflow never publishes anything.

The provider-free renderer proof can be triggered by updating `.github/triggers/renderer-proof.txt` on `main` or an enabled experiment branch with a commit message beginning `[renderer-proof]`. It renders the saved G3 fixture without calling a model provider.

## Read the report

When the workflow finishes, download the **violin-prince-ai-evaluation** artifact from the run page. It contains:

- `evaluation.md` — readable model comparison.
- `evaluation.json` — machine-readable results, including the active cost policy and route checks.
- `animation-package.md/json` — the locally assembled five-asset/four-shot direction package.
- `animation-render/` — the silent preview MP4, SVG/PNG geometry exports, four scene keyframes, and render receipt.

The score is a structural heuristic, not proof that musical/scientific claims are correct or that output is production-approved. Verify factual claims separately.

## What is evaluated

The evaluator uses a five-stage specialist pipeline. It does not ask one model to generate the complete video plan.

1. **Topic researcher:** identifies the focused idea, up to two candidate claims, a visual analogy, and claims requiring verification.
2. **Scriptwriter:** turns the brief into a 38–56-word voiceover with a strong hook.
3. **Opening scene director:** plans scenes 1–2, five seconds each, with visible motion, camera, lighting, and transitions.
4. **Closing scene director:** continues the same visual story in scenes 3–4, five seconds each.
5. **Quality reviewer:** receives a compact version of the narration and four scenes, checks alignment, continuity and timing, and retains unresolved claims for independent source verification. A valid review is required for pipeline success.

**Model diversity:** these are five separate specialist AI requests. Each role receives a rotated order of the live, verified zero-priced Kilo text models (up to five candidates). A model-not-found response, rate limit, malformed JSON, placeholder output, or route-policy rejection moves to the next model. When a model reports `finish_reason=length`, the evaluator retries that same model once with a larger token budget before continuing to the next candidate. FreeLLMAPI's `auto` router is the final fallback after all directly verified Kilo models have been tried.

Each task starts with a bounded output-token budget (900, 850, 1,300, 1,300, and 400 tokens respectively) and a low sampling temperature. The bootstrap reads each free model's declared reasoning modes: it prioritizes models with an explicit `none` or `instant` mode and sends `reasoning: { enabled: false, effort: "none" }` only to those models; it sends `reasoning_effort: low` only where the catalogue explicitly lists that parameter and a low variant. Models without a declared control receive no reasoning parameter. The live run #26 showed why this matters: the earlier unconditional low-effort request still left several upstreams spending the entire completion allowance on hidden reasoning tokens. This is a targeted mitigation to validate on another live run, not a guarantee that every provider honors model metadata. The final reviewer receives tightly clipped scene descriptions and must return a compact review with one continuity note and at least one unresolved fact to verify; its output is capped at 110 words by validation. If a provider reports `finish_reason=length`, the evaluator retries that exact model once with a larger `max_tokens` budget (up to 2,600 for the other stages and 800 for the reviewer) before moving to the next model. Each stage gets at most one expanded-token retry. A 429 gets one additional same-model retry using `Retry-After`, bounded to one–five seconds; a repeated 429, 404, invalid JSON, placeholder response, or unapproved route advances to the next candidate. The live zero-priced Kilo candidates are tried in rotated order, and FreeLLMAPI's virtual `auto` router is reserved for the final fallback because its active chain may contain old catalogue entries. The response's `X-Routed-Via` header is checked against the approved keyless provider allowlist, and `X-Fallback-Trail` is saved when present so failed hops are visible in the report. At bootstrap, the lab reads Kilo's unauthenticated live catalogue and imports up to five text models whose catalogue flag is `isFree=true` and whose input and output prices are both exactly zero, plus `kilo-auto/free`. The workflow assembles the four scenes locally and checks that the final plan is 20 seconds long and includes observable motion directions.

**Routing behavior:** Auto may select Kilo, OVH, or AI Horde, depending on current availability and the router's enabled fallback chain. All three are configured without personal API keys, and the evaluator rejects any response whose reported upstream platform is outside that allowlist. Provider availability, queueing, model rosters, and rate limits remain upstream-controlled.

The quality reviewer does not browse the web or independently verify facts. All factual claims listed in the report still require external checking. Its successful completion means only that the internal review produced the required structured notes; it does not mean that the plan is production-approved. If the reviewer fails, the workflow still uploads the partial report but exits unsuccessfully and does not assemble a completed plan.

After a successful review, the Animation Director asks for a compact six-field visual system and four separate shot directions. Local code—not the model—constructs the five reusable assets, verifies that the violin string and piano key are both G3, and binds each shot to the matching instrument environment. When the closing source scene features violin, the local assembler prioritizes the complete `violin_body` asset for Scene 4 so the finale resolves to a full-instrument reveal rather than another string macro. Model calls are routed only through live verified zero-priced Kilo models and keyless approved upstreams; the short global response is retried once if truncated. The package keeps creator voice/music/presenter constraints and sets `production_approval=false` and `publishing_authorized=false`.

The renderer is a bounded procedural vector 2.5D proof, not a photoreal or general-purpose image/video generator. It maps `violin_g_string` and `piano_g3_key` to the two authored instrument geometries and maps both current environment IDs to one shared studio background. When a shot actually references `violin_body`, it adds a separate full-violin silhouette, fingerboard, scroll, strings, bridge, f-holes and bow-lift geometry animated across that shot's own frame range; unreferenced body descriptors do not add an export. Unknown unrelated assets are still rejected. The output is silent: no voice, music, or creator-recorded violin audio is included. It does not rig or animate the Violin Prince presenter and is not a final creator-approved video.

The renderer can produce a bounded silent vector preview, but it does **not** generate photoreal assets, true 3D scenes, the creator-approved Violin Prince character rig, recorded voice, music, or violin audio. It is not production-approved and does not publish to YouTube.

## Important limitations

- Anonymous provider availability, queues, model rosters, supported reasoning modes, and rate limits are controlled by the upstream providers and may change.
- FreeLLMAPI's free install uses a monthly catalog snapshot. The lab now imports the current Kilo free-model IDs from Kilo's public live catalogue at each run, and refuses to add entries unless the catalogue marks them free and both token prices are zero.
- The temporary router database and its usage history disappear when the workflow ends.
- GitHub-hosted runners are independent of your PC. The renderer proof is limited to a 20-second, 500-frame instrument preview and does not provide general-purpose cinematic or character rendering.
- The keyless-only safeguard is designed to prevent this workflow from using your personal API credentials; it does not guarantee that third-party free services will always be available.

## Repository boundaries

This lab may produce evidence for a future integration proposal. It must not automatically merge code into, push to, or publish from the main Violin Prince Autopilot repository.

Any future integration must be separately reviewed and retain every existing production approval gate.

## Project links

- [FreeLLMAPI source](https://github.com/tashfeenahmed/freellmapi)
- [FreeLLMAPI supported platforms](https://github.com/tashfeenahmed/freellmapi/blob/main/docs/en/providers/01-supported-platforms.md)
- [FreeLLMAPI install guide](https://github.com/tashfeenahmed/freellmapi/blob/main/docs/en/install/01-install.md)
- [FreeLLMAPI API reference](https://github.com/tashfeenahmed/freellmapi/blob/main/docs/en/api/01-rest-api.md)
