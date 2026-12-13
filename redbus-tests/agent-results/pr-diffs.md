# Pull Request Self-Healing Locator Diffs (run-1797159371741)

### 🩹 Self-Healed Locator Suggestion (`heal-1797159373274-9vcsa`)
- **File**: `tests/specs/self-healing-harness.spec.ts:39`
- **Broken Selector**: `.drifted-source-box___xyz`
- **Healed Locator**: `page.getByRole('combobox', { name: 'Source City' })`
- **Accessibility Ref**: `[ref=e12]`
- **Confidence**: `98%`
- **Rationale**: Matched broken selector ".drifted-source-box___xyz" (Enter source city into From input) to accessibility node [e12] combobox "Source City".

```diff
--- a/tests/specs/self-healing-harness.spec.ts
+++ b/tests/specs/self-healing-harness.spec.ts
@@ -37,5 +37,5 @@
 
     // Intentionally broken/drifted selectors simulating production DOM changes
-    const srcHeal = await healingPage.fill('.drifted-source-box___xyz', 'Mumbai', {
+    const srcHeal = await healingPage.fill('role=combobox[name=/Source City/i]', 'Mumbai', {
       intent: 'Enter source city into From input',
     });
```

### 🩹 Self-Healed Locator Suggestion (`heal-1797159374866-0aylq`)
- **File**: `tests/specs/self-healing-harness.spec.ts:49`
- **Broken Selector**: `input#deprecated_destination`
- **Healed Locator**: `page.getByRole('combobox', { name: 'Destination City' })`
- **Accessibility Ref**: `[ref=e13]`
- **Confidence**: `98%`
- **Rationale**: Matched broken selector "input#deprecated_destination" (Enter destination city into To input) to accessibility node [e13] combobox "Destination City".

```diff
--- a/tests/specs/self-healing-harness.spec.ts
+++ b/tests/specs/self-healing-harness.spec.ts
@@ -47,5 +47,5 @@
     expect(srcHeal!.prDiff?.unifiedDiff).toContain('+++ b/');
 
-    const destHeal = await healingPage.fill('input#deprecated_destination', 'Pune', {
+    const destHeal = await healingPage.fill('role=combobox[name=/Destination City/i]', 'Pune', {
       intent: 'Enter destination city into To input',
     });
```

### 🩹 Self-Healed Locator Suggestion (`heal-1797159376415-k9qhn`)
- **File**: `tests/specs/self-healing-harness.spec.ts:54`
- **Broken Selector**: `.searchButtonWrapper___999old`
- **Healed Locator**: `page.getByRole('button', { name: 'Search Buses' })`
- **Accessibility Ref**: `[ref=e14]`
- **Confidence**: `98%`
- **Rationale**: Matched broken selector ".searchButtonWrapper___999old" (Click Search buses button) to accessibility node [e14] button "Search Buses".

```diff
--- a/tests/specs/self-healing-harness.spec.ts
+++ b/tests/specs/self-healing-harness.spec.ts
@@ -52,5 +52,5 @@
     expect(destHeal!.healed).toBe(true);
 
-    const btnHeal = await healingPage.click('.searchButtonWrapper___999old', {
+    const btnHeal = await healingPage.click('role=button[name=/Search Buses/i]', {
       intent: 'Click Search buses button',
     });
```
