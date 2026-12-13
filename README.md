# 🚌 RedBus Test Automation & Self-Healing AI Agent Harness

An end-to-end automation suite and autonomous QA agent harness for **[RedBus (redbus.in)](https://www.redbus.in)** built with **Playwright**, **TypeScript**, and **LangGraph / LangChain**, following the **Page Object Model (POM)** pattern.

This repository combines deterministic cross-browser Playwright test suites with an agentic SDET harness supporting:
- **Accessibility-Tree Self-Healing** with unified Pull-Request diff generation
- **Generate-Then-Freeze** story exploration into zero-LLM Playwright TypeScript specs
- **Cyclic Supervisor-Worker Spec-to-PR Pipeline** with `interruptBefore` human-in-the-loop checkpoints
- **Healer Calibration & Quality Gates** (accuracy, P95 latency, token budget, and HTML evaluation dashboard)

---

## 🛠️ Tech Stack & Key Libraries

- **Test Runner & Browser Automation:** [Playwright](https://playwright.dev/) (`@playwright/test@1.61.0`)
- **Language & Runtime:** [TypeScript](https://www.typescriptlang.org/) (`5.5.x`), Node.js **22+** (executed via `tsx`)
- **Agent Orchestration:** `@langchain/langgraph`, `@langchain/core`, `@langchain/openai`, `@langchain/anthropic`, `@langchain/google-genai`, `zod` (plus a deterministic `local-heuristic` offline solver when no LLM API key is configured)
- **Core Automation Features:**
  - Parallel sharded cross-browser execution (`chromium`, `firefox`, `webkit`, `mobile-chrome`).
  - XHR/API interception & offline mock suite (`BasePage.ts`, `MockApiManager.ts`).
  - Visual regression snapshots (`visual.spec.ts-snapshots/`) and accessibility audits.
  - Accessibility-Tree (`ariaSnapshot({ mode: 'ai' })`) self-healing and scheduled CI auto-heal PR creation.

---

## 📂 Repository Structure

```
.
├── .github/workflows/
│   ├── playwright.yml                 # 3-shard cross-browser CI pipeline & report merge (Node 22)
│   ├── daily-playwright-tests.yml     # Daily 02:00 UTC (07:30 AM IST) tagged test run
│   ├── scheduled-self-heal.yml        # Daily 04:30 UTC (10:00 AM IST) run -> auto-heal -> PR
│   ├── docker-image.yml               # Docker image CI workflow
│   └── npm-publish.yml                # Package release workflow
├── .agents/skills/healer/SKILL.md     # Workspace self-healing skill instructions
└── redbus-tests/
    ├── src/agent-harness/             # LangGraph Self-Healing, Generate-Then-Freeze & Spec-to-PR Harness
    │   ├── accessibility/
    │   │   └── SnapshotAnalyzer.ts    # ARIA snapshot capture/parsing & durable locator synthesis
    │   ├── checkpoints/
    │   │   └── FileCheckpointSaver.ts # File-backed MemorySaver for HITL resume across CLI runs
    │   ├── diff/
    │   │   └── PullRequestDiffGenerator.ts # Unified .diff and Markdown PR suggestion generator
    │   ├── eval/
    │   │   ├── BenchmarkSuite.ts      # Self-healing + Generate-Then-Freeze evaluation suite
    │   │   ├── CalibrationRunner.ts   # Ground-truth calibration gate (>= 80% agreement)
    │   │   └── ReportHealer.ts        # Heals broken locators from results.json + error-context.md
    │   ├── graphs/
    │   │   ├── SelfHealingGraph.ts    # LangGraph StateGraph for runtime ARIA fallback healing
    │   │   ├── GenerateAndFreezeGraph.ts # LangGraph explorer -> deterministic .spec.ts compiler
    │   │   └── SpecToPrGraph.ts       # Cyclic Supervisor-Worker Spec-to-PR graph w/ interruptBefore
    │   ├── integrations/
    │   │   └── JiraClient.ts          # Optional JIRA REST v3 + ADF Markdown ticket loader
    │   ├── llm/
    │   │   └── LLMProvider.ts         # OpenAI / Anthropic / Google Gemini / local-heuristic factory
    │   ├── metrics/
    │   │   ├── MetricsCollector.ts    # Accuracy, P95 latency, token/cost telemetry & quality gates
    │   │   └── DashboardRenderer.ts   # Self-contained HTML evaluation & PR diff dashboard
    │   ├── playwright/
    │   │   ├── SelfHealingPage.ts     # Drop-in Playwright wrapper with automatic ARIA fallback
    │   │   └── healingFixture.ts      # Playwright test fixture exporting healingPage & agentMetrics
    │   ├── cli.ts                     # CLI runner & 127.0.0.1:4173 web-wrapped dashboard server
    │   └── types.ts                   # Shared TypeScript interfaces & Zod schemas
    ├── stories/                       # Sample stories, OpenAPI spec, ticket, & calibration labels
    │   ├── healing_calibration.jsonl
    │   ├── redbus-search.story.json
    │   ├── sample-openapi.yaml
    │   └── sample-ticket.md
    ├── tests/
    │   ├── fixtures/
    │   │   ├── baseTest.ts            # Custom fixtures (auto-injects MockApiManager on page/app)
    │   │   └── mockData.ts
    │   ├── pages/                     # Page Object Models & section components
    │   │   ├── BasePage.ts            # Network interception, route.fallback(), & USE_MOCKS handling
    │   │   ├── HomePage.ts
    │   │   ├── BusResultsPage.ts
    │   │   ├── HotelPage.ts
    │   │   ├── TrainPage.ts
    │   │   ├── RedBusApplication.ts
    │   │   └── sections/
    │   ├── specs/                     # Playwright test suites
    │   │   ├── auth.setup.ts
    │   │   ├── 01-ui-validation.spec.ts
    │   │   ├── 02-data-driven-search.spec.ts
    │   │   ├── redbus.spec.ts
    │   │   ├── accessibility.spec.ts  # Live-site checks (skipped when USE_MOCKS=true)
    │   │   ├── mobile.spec.ts         # Live-site checks (skipped when USE_MOCKS=true)
    │   │   ├── performance.spec.ts    # Live-site checks (skipped when USE_MOCKS=true)
    │   │   ├── playwright-core-capabilities.spec.ts
    │   │   ├── visual.spec.ts
    │   │   ├── self-healing-harness.spec.ts
    │   │   └── frozen/                # Deterministic Playwright specs frozen by agent exploration
    │   └── utils/
    │       ├── GlobalSetup.ts
    │       ├── MockApiManager.ts
    │       ├── BusDataBuilder.ts
    │       ├── StateInjector.ts
    │       ├── apiClient.ts
    │       ├── browserFactory.ts
    │       ├── helpers.ts
    │       └── testData.ts
    ├── heal-tests.ts                  # Static Playwright JSON report failure classifier CLI
    ├── playwright.config.ts
    ├── tsconfig.json
    ├── Dockerfile                     # mcr.microsoft.com/playwright:v1.61.0-noble
    └── package.json
```

---

## 🚀 Getting Started

### Prerequisites

- **Node.js 22+** (required by `@langchain/openai` and aligned with the GitHub Actions workflows).
- **Docker** (optional, for containerized Playwright or `--docker` sandbox runs).
- **GitHub CLI (`gh`)** (optional, required only if opening live PRs via `spec-to-pr`).

### Installation

1. Navigate to the `redbus-tests` directory:
   ```bash
   cd redbus-tests
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Install Playwright browser binaries and OS dependencies:
   ```bash
   npx playwright install --with-deps
   ```

4. Configure environment variables (copy `.env.example` to `.env` if needed):
   - **Mock HTML fallback:** Set `USE_MOCKS=true` to allow `BasePage.goto` to fall back to offline HTML when `redbus.in` cannot load (live-only specs skip with `"requires live site"`). Without `USE_MOCKS=true`, `BasePage.goto` fails immediately on network/HTTP2 errors.
   - **LLM Providers (optional):** Set `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `GOOGLE_API_KEY` (and optionally `AGENT_LLM_PROVIDER` / `AGENT_LLM_MODEL`). If no API key is set, the harness defaults to the deterministic offline `local-heuristic` solver.
   - **JIRA Integration (optional):** Set `JIRA_BASE_URL`, `JIRA_EMAIL`, and `JIRA_API_TOKEN` when using `spec-to-pr --jira <ISSUE-KEY>`.

---

## 🧪 Running Playwright Tests

All commands run from inside `redbus-tests/`:

```bash
# Type-check entire workspace (tests/ and src/)
npx tsc --noEmit

# Run all suites (set USE_MOCKS=true to skip live-site-only specs when offline/blocked)
USE_MOCKS=true npx playwright test

# Run specific suites or tags
npm run test:smoke
npm run test:sanity
npm run test:regression
npm run test:api
npm run test:mobile
npm run test:perf
npm run agent:test              # Runs tests/specs/self-healing-harness.spec.ts on chromium

# Run on a specific project configured in playwright.config.ts
npx playwright test --project=chromium
npx playwright test --project=firefox
npx playwright test --project=webkit
npx playwright test --project=mobile-chrome

# Open last HTML report
npm run report:show
```

---

## 🤖 Self-Healing AI Harness, Generate-Then-Freeze & Spec-to-PR CLI

Run from `redbus-tests/`:

| Script / Command | Description |
| --- | --- |
| `npm run agent:heal` | Runs the 5-scenario RedBus DOM drift recovery demo (`SelfHealingGraph`), printing healed locators and logging `.diff` files + metrics. |
| `npm run agent:heal-report` | Inspects `test-results/results.json` and `error-context.md` snapshots to heal broken locators in failing specs (pass `-- --apply` to apply `.diff` patches). |
| `npm run agent:explore` | Explores `stories/redbus-search.story.json` dynamically via `GenerateAndFreezeGraph`, compiles a zero-LLM `.frozen.spec.ts`, and verifies Playwright replay. |
| `npm run agent:calibrate` | Validates healer accuracy (`>= 80%` agreement) against labeled ground-truth positive, no-match, and ambiguous cases in `stories/healing_calibration.jsonl`. |
| `npm run agent:eval` | Runs the full evaluation benchmark with `--strict` quality gates (healing accuracy `>= 80%`, P95 latency `<= 10000 ms`, frozen replay `100%`, avg tokens `<= 5000`). |
| `npm run agent:spec-to-pr` | Runs the cyclic Supervisor-Worker Spec-to-PR pipeline (`planner → apiGenerator → uiGenerator → executor ↔ fixer → review (interruptBefore openPr) → openPr`). |
| `npm run agent:dashboard` | Starts the local web-wrapped dashboard and runner UI bound to `http://127.0.0.1:4173`. |
| `npm run heal` | Runs the legacy static failure analyzer (`heal-tests.ts`) on `test-results/results.json`. |

### Spec-to-PR Example
```bash
npx tsx src/agent-harness/cli.ts spec-to-pr \
  --ticket stories/sample-ticket.md \
  --spec stories/sample-openapi.yaml \
  --api-url https://staging.example.com/api \
  --ui-url https://staging.example.com \
  --pages / \
  --repo . \
  --dry-run
```
Use `--jira PROJ-123` instead of `--ticket` to fetch from JIRA, `--docker` to execute inside `mcr.microsoft.com/playwright:v1.61.0-noble`, `--no-prompt` to exit at the HITL checkpoint, and `--resume <threadId> --yes` to resume later from `FileCheckpointSaver`.

---

## 🐳 Running Tests with Docker

`redbus-tests/Dockerfile` uses `mcr.microsoft.com/playwright:v1.61.0-noble` (matching `@playwright/test@1.61.0`), and `.dockerignore` excludes `auth/`, `agent-results/`, `test-results/`, and `playwright-report/`.

```bash
npm run docker:build
npm run docker:test
npm run docker:test:smoke
npm run docker:heal
npm run docker:compose
```

---

## ⚙️ CI/CD Integration

Workflows are located in root `.github/workflows/` (running under `working-directory: redbus-tests` on **Node 22**):

1. **[.github/workflows/playwright.yml](.github/workflows/playwright.yml)** — Runs on every push/PR to `main`/`master` across 3 parallel shards, merges blob reports into unified HTML/JSON reports, and uploads artifacts.
2. **[.github/workflows/daily-playwright-tests.yml](.github/workflows/daily-playwright-tests.yml)** — Scheduled daily at `02:00 UTC` (`07:30 AM IST`) plus `workflow_dispatch` tag/browser selection.
3. **[.github/workflows/scheduled-self-heal.yml](.github/workflows/scheduled-self-heal.yml)** — Scheduled daily at `04:30 UTC` (**10:00 AM IST**; adjust cron to `0 10 * * *` for 10:00 AM UTC). When tests fail, runs `heal-report --apply`, verifies `tsc --noEmit` + Playwright replay, opens a Pull Request with the healed locators via `gh pr create`, and uploads `agent-results/` + `test-results/`.

---

## 🩺 Workspace Self-Healing Skill

For interactive IDE agent debugging, [.agents/skills/healer/SKILL.md](.agents/skills/healer/SKILL.md) documents the semantic locator priority and result inspection steps for this repository.
