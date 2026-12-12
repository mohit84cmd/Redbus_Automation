import { Locator, Page } from '@playwright/test';
import { AccessibilityElement } from '../types';

export interface SynthesizedLocator {
  /** Idiomatic TypeScript Playwright code, e.g. `page.getByRole('button', { name: 'Search buses' })` */
  locatorCode: string;
  /** String selector usable with `page.locator(selectorString)` */
  selectorString: string;
  /** Playwright Locator bound to the page */
  locator: Locator;
  /** Whether the synthesized locator uniquely identifies the target element (count === 1) */
  isUnique: boolean;
  /** Total DOM matches for the synthesized locator */
  matchCount: number;
  /** Whether the synthesized locator resolves to the exact same DOM node as aria-ref */
  matchesTargetNode: boolean;
}

const HASHED_CLASS_OR_ID = /(___[a-f0-9]{4,}|^sc-[a-zA-Z0-9]+|css-[a-zA-Z0-9]+|[0-9]{5,})/;

function escapeQuotes(str: string): string {
  return str.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function escapeDoubleQuotes(str: string): string {
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function escapeRegexLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class SnapshotAnalyzer {
  /**
   * Capture Playwright's AI-optimized Accessibility Tree snapshot (YAML with `[ref=eN]` handles).
   */
  static async captureAriaSnapshot(page: Page, maxChars = 14_000): Promise<string> {
    const raw = await page.locator('body').ariaSnapshot({ mode: 'ai' });
    if (raw.length <= maxChars) return raw;

    // Preserve top lines + interactive elements when snapshots exceed token budget
    const lines = raw.split('\n');
    const kept: string[] = [];
    let length = 0;
    for (const line of lines) {
      if (length + line.length + 1 > maxChars) {
        kept.push('  # ... [accessibility snapshot truncated for token budget]');
        break;
      }
      kept.push(line);
      length += line.length + 1;
    }
    return kept.join('\n');
  }

  /**
   * Parse Playwright AI ARIA YAML into structured element metadata.
   */
  static parseAriaSnapshot(snapshot: string): AccessibilityElement[] {
    const lines = snapshot.split('\n');
    const elements: AccessibilityElement[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const refMatch = line.match(/\[ref=(e\d+)\]/);
      if (!refMatch) continue;

      const indentMatch = line.match(/^(\s*)-/);
      const depth = indentMatch ? Math.floor(indentMatch[1].length / 2) : 0;

      // Strip leading whitespace + dash and trailing colon
      const cleaned = line
        .replace(/^\s*-\s*/, '')
        .replace(/:$/, '')
        .trim();

      // Extract role (first token before space or quote or bracket)
      const roleMatch = cleaned.match(/^([a-zA-Z0-9_-]+)/);
      const role = roleMatch ? roleMatch[1] : 'generic';

      // Extract quoted accessible name: role "Name"
      const nameMatch = cleaned.match(/^[a-zA-Z0-9_-]+\s+"((?:[^"\\]|\\.)*)"/);
      const name = nameMatch ? nameMatch[1].replace(/\\"/g, '"') : undefined;

      const levelMatch = line.match(/\[level=(\d+)\]/);
      const checkedAttr = line.includes('[checked=mixed]')
        ? 'mixed'
        : line.includes('[checked]')
          ? true
          : undefined;
      const disabled = line.includes('[disabled]') ? true : undefined;

      // Look ahead for metadata lines like `- /placeholder: From` or `- /url: /`
      let placeholder: string | undefined;
      let url: string | undefined;
      for (let j = i + 1; j < Math.min(i + 5, lines.length); j++) {
        const sub = lines[j];
        const subIndent = sub.match(/^(\s*)-/);
        const subDepth = subIndent ? Math.floor(subIndent[1].length / 2) : 0;
        if (subDepth <= depth) break;
        const phMatch = sub.match(/-\s+\/placeholder:\s*(.+)$/);
        if (phMatch) placeholder = phMatch[1].trim().replace(/^"|"$/g, '');
        const urlMatch = sub.match(/-\s+\/url:\s*(.+)$/);
        if (urlMatch) url = urlMatch[1].trim();
      }

      elements.push({
        ref: refMatch[1],
        role,
        name,
        level: levelMatch ? Number(levelMatch[1]) : undefined,
        placeholder,
        url,
        checked: checkedAttr,
        disabled,
        rawLine: line.trim(),
        depth,
      });
    }

    return elements;
  }

  /**
   * Build a Playwright Locator from an `aria-ref=eN` handle and synthesize the most
   * durable, human-readable Playwright locator (`getByRole`, `getByTestId`, `getByLabel`, etc.).
   */
  static async synthesizeDurableLocator(
    page: Page,
    targetRef: string,
    hintRole?: string,
    hintName?: string,
  ): Promise<SynthesizedLocator | null> {
    const cleanRef = targetRef.replace(/^aria-ref=/, '').trim();
    const refLocator = page.locator(`aria-ref=${cleanRef}`);

    const refCount = await refLocator.count().catch(() => 0);
    if (refCount === 0) {
      return null;
    }

    const domMeta = await refLocator
      .first()
      .evaluate((el) => {
        const htmlEl = el as HTMLElement;
        const inputEl = el as HTMLInputElement;
        return {
          tagName: el.tagName.toLowerCase(),
          id: el.id || '',
          testId:
            el.getAttribute('data-testid') ||
            el.getAttribute('data-test-id') ||
            el.getAttribute('data-cy') ||
            '',
          ariaLabel: el.getAttribute('aria-label') || '',
          placeholder: inputEl.placeholder || el.getAttribute('placeholder') || '',
          nameAttr: el.getAttribute('name') || '',
          explicitRole: el.getAttribute('role') || '',
          typeAttr: el.getAttribute('type') || '',
          text: (htmlEl.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80),
          className: typeof el.className === 'string' ? el.className : '',
        };
      })
      .catch(() => null);

    if (!domMeta) {
      return null;
    }

    const refHandle = await refLocator.first().elementHandle().catch(() => null);

    const candidates: Array<{ locatorCode: string; selectorString: string; makeLocator: () => Locator }> = [];

    // 1. data-testid
    if (domMeta.testId) {
      candidates.push({
        locatorCode: `page.getByTestId('${escapeQuotes(domMeta.testId)}')`,
        selectorString: `[data-testid="${escapeDoubleQuotes(domMeta.testId)}"]`,
        makeLocator: () => page.getByTestId(domMeta.testId),
      });
    }

    // 2. Semantic ARIA role + accessible name
    const role = hintRole || domMeta.explicitRole || inferImplicitRole(domMeta.tagName, domMeta.typeAttr);
    const accessibleName = hintName || domMeta.ariaLabel || (isTextNamedRole(role) ? domMeta.text : '');

    if (role && role !== 'generic' && accessibleName) {
      const exactRegex = `/${escapeRegexLiteral(accessibleName)}/i`;
      candidates.push({
        locatorCode: `page.getByRole('${escapeQuotes(role)}', { name: '${escapeQuotes(accessibleName)}' })`,
        selectorString: `role=${role}[name=${exactRegex}]`,
        makeLocator: () => page.getByRole(role as any, { name: accessibleName, exact: false }),
      });
    }

    // 3. aria-label
    if (domMeta.ariaLabel) {
      candidates.push({
        locatorCode: `page.getByLabel('${escapeQuotes(domMeta.ariaLabel)}')`,
        selectorString: `[aria-label="${escapeDoubleQuotes(domMeta.ariaLabel)}"]`,
        makeLocator: () => page.getByLabel(domMeta.ariaLabel),
      });
    }

    // 4. placeholder
    if (domMeta.placeholder) {
      candidates.push({
        locatorCode: `page.getByPlaceholder('${escapeQuotes(domMeta.placeholder)}')`,
        selectorString: `[placeholder="${escapeDoubleQuotes(domMeta.placeholder)}"]`,
        makeLocator: () => page.getByPlaceholder(domMeta.placeholder),
      });
    }

    // 5. Clean static ID (non-hashed)
    if (domMeta.id && !HASHED_CLASS_OR_ID.test(domMeta.id)) {
      const sel = `#${domMeta.id}`;
      candidates.push({
        locatorCode: `page.locator('${escapeQuotes(sel)}')`,
        selectorString: sel,
        makeLocator: () => page.locator(sel),
      });
    }

    // 6. tag[name="..."]
    if (domMeta.nameAttr) {
      const sel = `${domMeta.tagName}[name="${escapeDoubleQuotes(domMeta.nameAttr)}"]`;
      candidates.push({
        locatorCode: `page.locator('${escapeQuotes(sel)}')`,
        selectorString: sel,
        makeLocator: () => page.locator(sel),
      });
    }

    // 7. Visible text
    if (domMeta.text && domMeta.text.length <= 60) {
      candidates.push({
        locatorCode: `page.getByText('${escapeQuotes(domMeta.text)}')`,
        selectorString: `text=${domMeta.text}`,
        makeLocator: () => page.getByText(domMeta.text),
      });
    }

    // 8. Static non-hashed class fallback
    const cleanClasses = domMeta.className
      .split(/\s+/)
      .filter((c) => c && !HASHED_CLASS_OR_ID.test(c));
    if (cleanClasses.length > 0) {
      const sel = `${domMeta.tagName}.${cleanClasses.slice(0, 2).join('.')}`;
      candidates.push({
        locatorCode: `page.locator('${escapeQuotes(sel)}')`,
        selectorString: sel,
        makeLocator: () => page.locator(sel),
      });
    }

    // Evaluate candidates for uniqueness and node identity
    let bestNonUnique: SynthesizedLocator | null = null;

    for (const cand of candidates) {
      const loc = cand.makeLocator();
      const count = await loc.count().catch(() => 0);
      if (count === 0) continue;

      let matchesNode = false;
      if (refHandle) {
        const candHandle = await loc.first().elementHandle().catch(() => null);
        if (candHandle) {
          matchesNode = await page
            .evaluate(([a, b]) => a === b, [refHandle, candHandle] as const)
            .catch(() => false);
        }
      }

      if (count === 1 && matchesNode) {
        return {
          locatorCode: cand.locatorCode,
          selectorString: cand.selectorString,
          locator: loc,
          isUnique: true,
          matchCount: 1,
          matchesTargetNode: true,
        };
      }

      if (!bestNonUnique && matchesNode) {
        bestNonUnique = {
          locatorCode: `${cand.locatorCode}.first()`,
          selectorString: cand.selectorString,
          locator: loc.first(),
          isUnique: count === 1,
          matchCount: count,
          matchesTargetNode: true,
        };
      }
    }

    if (bestNonUnique) {
      return bestNonUnique;
    }

    // Ultimate fallback: role without name or aria-ref
    return {
      locatorCode: `page.locator('aria-ref=${cleanRef}')`,
      selectorString: `aria-ref=${cleanRef}`,
      locator: refLocator.first(),
      isUnique: true,
      matchCount: 1,
      matchesTargetNode: true,
    };
  }
}

function inferImplicitRole(tagName: string, typeAttr: string): string {
  switch (tagName) {
    case 'button':
      return 'button';
    case 'a':
      return 'link';
    case 'select':
      return 'combobox';
    case 'textarea':
      return 'textbox';
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6':
      return 'heading';
    case 'input':
      if (typeAttr === 'checkbox') return 'checkbox';
      if (typeAttr === 'radio') return 'radio';
      if (typeAttr === 'submit' || typeAttr === 'button') return 'button';
      return 'textbox';
    default:
      return 'generic';
  }
}

function isTextNamedRole(role: string): boolean {
  return ['button', 'link', 'heading', 'menuitem', 'tab', 'option', 'checkbox', 'radio'].includes(role);
}
