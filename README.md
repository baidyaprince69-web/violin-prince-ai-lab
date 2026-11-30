# Violin Prince AI Lab

An isolated, cloud-run evaluation space for testing FreeLLMAPI models on real Violin Prince creative tasks.

**This repository is separate from `violin-prince-website`.** It does not modify the production Autopilot, character rig, compositor, approval gates, or YouTube publishing workflows.

## What it does

A manually triggered GitHub Actions workflow:

1. Starts a temporary FreeLLMAPI Docker container on a GitHub-hosted Ubuntu runner.
2. Configures optional provider credentials from GitHub Secrets and three keyless gateway entries (Kilo, OVH and AI Horde).
3. Discovers models currently marked ready by the router.
4. Sends the same violin-video writing and scene-planning task to up to five models, with fallback candidates when earlier models fail.
5. Scores the returned JSON for basic structure, narration length, scene count, and timing.
6. Uploads a Markdown and JSON comparison report as a workflow artifact.
7. Stops and removes the temporary gateway container.

Your personal computer does not need to be on. The gateway exists only during the workflow run; it is not a permanent cloud service.

## First-time setup

### 1. Add provider keys (recommended)

Open **Settings → Secrets and variables → Actions → New repository secret**.

Create a secret named `FREE_LLM_PROVIDER_KEYS_JSON`. Its value is a JSON object mapping FreeLLMAPI provider IDs to API keys, for example:

```json
{
  "google": "YOUR_GOOGLE_AI_STUDIO_KEY",
  "groq": "YOUR_GROQ_KEY",
  "cerebras": "YOUR_CEREBRAS_KEY"
}
```

Supported provider IDs in this starter: `google`, `groq`, `cerebras`, `mistral`, `nvidia`, and `openrouter`. Use only keys you obtained from the providers and are permitted to use.

The workflow also configures FreeLLMAPI's registered keyless gateways `kilo`, `ovh` and `aihorde` as a baseline. Their availability, model rosters, queues and anonymous limits are controlled by those providers and may change. For a useful multi-provider comparison, add at least two provider keys that have usable free model access in your own accounts.

**Never commit provider keys.** The workflow writes its short-lived config only to the temporary hosted runner. That file is not uploaded as an artifact.

### 2. Run the experiment

1. Open the **Actions** tab.
2. Select **Manual FreeLLMAPI model evaluation**.
3. Click **Run workflow**.
4. Enter a violin topic, or keep the default.
5. Start the run.

The workflow is manual only. It does not run on every push and does not publish anything.

### 3. Read the report

When the workflow finishes, download the **violin-prince-ai-evaluation** artifact from the run page. It contains:

- `evaluation.md` — readable model comparison.
- `evaluation.json` — machine-readable results.

The score is a structural heuristic, not proof that musical/scientific claims are correct or that output is production-approved. Verify factual claims separately.

## What is evaluated

Each model receives the same prompt to return a 20–24-second narration and a cinematic scene plan as JSON. The evaluator checks:

- narration length (target 38–56 words);
- 3–5 scenes;
- total scene timing of 20–24 seconds;
- required visual, camera, lighting, and transition fields.

It does **not** assess visual quality, animate a character, render a video, approve production assets, or publish to YouTube.

## Important limitations

- FreeLLMAPI aggregates upstream free tiers; it does not guarantee a personal token allowance. Provider quotas, availability, latency and terms apply.
- The advertised aggregate token figure is not guaranteed capacity for this repository.
- The temporary router database and its usage history disappear when the workflow ends. Upstream providers still enforce their own quotas.
- Model catalogs and IDs can change. The workflow selects models marked ready at run time.
- FreeLLMAPI describes itself as experimental, not production infrastructure. Keep this lab experimental too.
- GitHub-hosted runners are independent of your PC. Rendering full cinematic videos is deliberately outside this lab.

## Repository boundaries

This lab may produce evidence for a future integration proposal. It must not automatically merge code into, push to, or publish from the main Violin Prince Autopilot repository.

Any future integration must be separately reviewed and retain every existing production approval gate.

## Project links

- [FreeLLMAPI source](https://github.com/tashfeenahmed/freellmapi)
- [FreeLLMAPI install guide](https://github.com/tashfeenahmed/freellmapi/blob/main/docs/en/install/01-install.md)
- [FreeLLMAPI API reference](https://github.com/tashfeenahmed/freellmapi/blob/main/docs/en/api/01-rest-api.md)
