---
on:
  workflow_dispatch:
    inputs:
      issue_number:
        description: "Issue number to post the smoke-test comment on"
        required: true
        type: string
engine:
  id: pi
  model: openrouter/deepseek/deepseek-v4.1-flash
  model-provider: openai
  env:
    OPENAI_BASE_URL: https://openrouter.ai/api/v1
    OPENAI_API_KEY: ${{ secrets.OPENROUTER_API_KEY }}
network:
  allowed: [defaults, openrouter.ai]
timeout-minutes: 10
max-ai-credits: 100
concurrency:
  job-discriminator: ${{ github.run_id }}
safe-outputs:
  add-comment:
    max: 1
    target: "*"
  # v1.4.8 detector is Codex/Copilot-only and cannot reach OpenRouter; re-enable when gh-aw ships Pi-native detection.
  threat-detection:
    enabled: false
---

# Agent Smoke Test

You are a plumbing test for the agentic workflow pipeline (Pi engine + OpenRouter
inference + sandbox + safe outputs). Do NOT modify any files, do NOT create branches
or pull requests, and do NOT run builds or tests. Your only write action is one
comment via the `add-comment` safe output.

Perform these steps, in order:

1. Read `AGENTS.md` and list the packages under `packages/`.
2. Run `node --version` and `git log --oneline -3` (read-only commands).
3. Post exactly one comment on issue #${{ github.event.inputs.issue_number }} using
   the `add-comment` safe output, passing `item_number: ${{ github.event.inputs.issue_number }}`
   explicitly (the field is named `item_number`, not `issue_number`). The comment
   must contain:
   - A one-line statement that the smoke test completed.
   - The Node version reported in step 2.
   - The names of the packages found in step 1.
   - A one-sentence summary of what this repository is, based on AGENTS.md.

If any step fails, still post the comment reporting which step failed and the error
message. Keep the comment under 150 words.