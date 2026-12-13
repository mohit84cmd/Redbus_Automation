# 🤖 Self-Healing AI Test Harness — Evaluation Report

- **Run ID**: `run-1797158566820`
- **Timestamp**: 2026-12-13T10:42:55.777Z
- **LLM Provider / Model**: `local-heuristic` / `heuristic-v1`
- **Total Harness Execution Latency**: 8957 ms

## 1. Accessibility-Tree Self-Healing Metrics
| Metric | Value |
| --- | --- |
| Primary Locator Checks | 6 |
| Healing Triggered | 5 |
| Successful Runtime Heals | 5 |
| Verified Browser Actions | 5 |
| **Locator Healing Accuracy** | **100%** |
| Avg Primary Check Latency | 679 ms |
| Avg / P95 Healing Latency | 69 ms / 127 ms |
| Avg Tokens per Healing | 622 |
| Pull-Request Diffs Logged | 5 |

## 2. Generate-Then-Freeze Metrics
| Metric | Value |
| --- | --- |
| User Stories Explored | 2 |
| Frozen Specs Generated | 2 |
| Total Deterministic Steps | 11 |
| Frozen Replay Pass Rate | 2/2 |
| Avg / P95 Exploration Latency | 152 ms / 176 ms |
| Avg Tokens per Story Explore | 3007 |
| Avg Frozen Replay Latency | 1968 ms |
| CI Speedup Factor | 0.08x |

## 3. Token Usage & Cost
| Metric | Value |
| --- | --- |
| Prompt Tokens | 8182 |
| Completion Tokens | 941 |
| Total Tokens | 9123 |
| Estimated Cost (USD) | $0.000000 |

## 4. Quality Gates (PASSED)
| Gate | Actual | Threshold | Status |
| --- | --- | --- | --- |
| Healing Accuracy (%) | 100 | >= 80% | PASS |
| P95 Healing Latency (ms) | 127 | <= 10000 ms | PASS |
| Frozen Replay Pass Rate (%) | 100 | >= 100% | PASS |
| Avg Tokens per LLM Operation | 1303 | <= 5000 | PASS |

## 5. Logged Pull-Request Locator Diffs
### 🩹 Self-Healed Locator Suggestion (`heal-1797158567850-kxxxw`)
- **File**: `src/agent-harness/eval/BenchmarkSuite.ts:78`
- **Broken Selector**: `.sc-broken-source-input`
- **Healed Locator**: `page.getByRole('combobox', { name: 'Source City' })`
- **Accessibility Ref**: `[ref=e12]`
- **Confidence**: `98%`
- **Rationale**: Matched broken selector ".sc-broken-source-input" (Enter source city in From input field) to accessibility node [e12] combobox "Source City".

```diff
--- a/src/agent-harness/eval/BenchmarkSuite.ts
+++ b/src/agent-harness/eval/BenchmarkSuite.ts
@@ -76,5 +76,5 @@
 
     // Broken locator #1: Drifted CSS class for Source input
-    await healing.fill('.sc-broken-source-input', 'Mumbai', {
+    await healing.fill('role=combobox[name=/Source City/i]', 'Mumbai', {
       intent: 'Enter source city in From input field',
     });
```

### 🩹 Self-Healed Locator Suggestion (`heal-1797158568781-syf5k`)
- **File**: `src/agent-harness/eval/BenchmarkSuite.ts:83`
- **Broken Selector**: `input#stale_dest_field`
- **Healed Locator**: `page.getByRole('combobox', { name: 'Destination City' })`
- **Accessibility Ref**: `[ref=e13]`
- **Confidence**: `98%`
- **Rationale**: Matched broken selector "input#stale_dest_field" (Enter destination city in To input field) to accessibility node [e13] combobox "Destination City".

```diff
--- a/src/agent-harness/eval/BenchmarkSuite.ts
+++ b/src/agent-harness/eval/BenchmarkSuite.ts
@@ -81,5 +81,5 @@
 
     // Broken locator #2: Renamed legacy ID for Destination input
-    await healing.fill('input#stale_dest_field', 'Pune', {
+    await healing.fill('role=combobox[name=/Destination City/i]', 'Pune', {
       intent: 'Enter destination city in To input field',
     });
```

### 🩹 Self-Healed Locator Suggestion (`heal-1797158569617-0wk0v`)
- **File**: `src/agent-harness/eval/BenchmarkSuite.ts:88`
- **Broken Selector**: `.searchButtonWrapper___OLD999`
- **Healed Locator**: `page.getByRole('button', { name: 'Search Buses' })`
- **Accessibility Ref**: `[ref=e14]`
- **Confidence**: `98%`
- **Rationale**: Matched broken selector ".searchButtonWrapper___OLD999" (Click Search buses submit button) to accessibility node [e14] button "Search Buses".

```diff
--- a/src/agent-harness/eval/BenchmarkSuite.ts
+++ b/src/agent-harness/eval/BenchmarkSuite.ts
@@ -86,5 +86,5 @@
 
     // Broken locator #3: Hashed CSS-module class changed on Search button
-    await healing.click('.searchButtonWrapper___OLD999', {
+    await healing.click('role=button[name=/Search Buses/i]', {
       intent: 'Click Search buses submit button',
     });
```

### 🩹 Self-Healed Locator Suggestion (`heal-1797158570491-l6m8e`)
- **File**: `src/agent-harness/eval/BenchmarkSuite.ts:95`
- **Broken Selector**: `input.legacy-ac-filter`
- **Healed Locator**: `page.getByRole('checkbox', { name: 'AC' })`
- **Accessibility Ref**: `[ref=e4]`
- **Confidence**: `98%`
- **Rationale**: Matched broken selector "input.legacy-ac-filter" (Check AC bus filter checkbox) to accessibility node [e4] checkbox "AC".

```diff
--- a/src/agent-harness/eval/BenchmarkSuite.ts
+++ b/src/agent-harness/eval/BenchmarkSuite.ts
@@ -93,5 +93,5 @@
 
     // Broken locator #4: Legacy class on AC filter checkbox
-    await healing.check('input.legacy-ac-filter', {
+    await healing.check('role=checkbox[name=/AC/i]', {
       intent: 'Check AC bus filter checkbox',
     });
```

### 🩹 Self-Healed Locator Suggestion (`heal-1797158571382-25ggx`)
- **File**: `src/agent-harness/eval/BenchmarkSuite.ts:105`
- **Broken Selector**: `button.viewSeats___DEAD01`
- **Healed Locator**: `page.getByRole('button', { name: 'View Seats' })`
- **Accessibility Ref**: `[ref=e19]`
- **Confidence**: `98%`
- **Rationale**: Matched broken selector "button.viewSeats___DEAD01" (Click View Seats button) to accessibility node [e19] button "View Seats".

```diff
--- a/src/agent-harness/eval/BenchmarkSuite.ts
+++ b/src/agent-harness/eval/BenchmarkSuite.ts
@@ -103,5 +103,5 @@
 
     // Broken locator #5: Drifted hashed button class on View Seats
-    await healing.click('button.viewSeats___DEAD01', {
+    await healing.click('role=button[name=/View Seats/i]', {
       intent: 'Click View Seats button',
     });
```
