import * as fs from 'fs';
import * as path from 'path';
import { PullRequestDiff } from '../types';

export interface DiffGenerationInput {
  attemptId: string;
  sourceFile?: string;
  sourceLine?: number;
  brokenSelector: string;
  healedLocatorCode: string;
  healedSelectorString: string;
  targetRef: string;
  confidence: number;
  rationale: string;
  outputDir?: string;
}

export class PullRequestDiffGenerator {
  static generate(input: DiffGenerationInput): PullRequestDiff {
    const timestamp = new Date().toISOString();
    const relPath = input.sourceFile
      ? path.relative(process.cwd(), path.resolve(process.cwd(), input.sourceFile))
      : 'tests/specs/unknown.spec.ts';

    let oldCode = `page.locator('${input.brokenSelector}')`;
    let newCode = input.healedLocatorCode;
    let hunkHeader = `@@ -${input.sourceLine ?? 1},1 +${input.sourceLine ?? 1},1 @@`;
    let contextBefore: string[] = [];
    let contextAfter: string[] = [];
    let resolvedLine = input.sourceLine;

    const absPath = input.sourceFile ? path.resolve(process.cwd(), input.sourceFile) : null;
    if (absPath && fs.existsSync(absPath)) {
      const lines = fs.readFileSync(absPath, 'utf-8').split('\n');
      let targetIdx = input.sourceLine ? input.sourceLine - 1 : -1;

      if (
        targetIdx < 0 ||
        targetIdx >= lines.length ||
        !lines[targetIdx].includes(input.brokenSelector)
      ) {
        const foundIdx = lines.findIndex((l) => l.includes(input.brokenSelector));
        if (foundIdx !== -1) {
          targetIdx = foundIdx;
        }
      }

      if (targetIdx >= 0 && targetIdx < lines.length) {
        resolvedLine = targetIdx + 1;
        const originalLine = lines[targetIdx];
        oldCode = originalLine;

        // Replace either full page.locator('broken') or raw selector string inside the line
        const escapedBroken = input.brokenSelector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const fullLocatorRegex = new RegExp(
          `(?:this\\.)?page\\.locator\\(\\s*['"\`]${escapedBroken}['"\`]\\s*\\)(?:\\.first\\(\\))?`,
        );

        if (fullLocatorRegex.test(originalLine)) {
          const usesThisPage = /this\.page\.locator/.test(originalLine);
          const replacement = usesThisPage
            ? input.healedLocatorCode.replace(/^page\./, 'this.page.')
            : input.healedLocatorCode;
          newCode = originalLine.replace(fullLocatorRegex, replacement);
        } else if (originalLine.includes(input.brokenSelector)) {
          newCode = originalLine.replace(input.brokenSelector, input.healedSelectorString);
        } else {
          newCode = `${originalLine} // HEALED -> ${input.healedLocatorCode}`;
        }

        const ctxStart = Math.max(0, targetIdx - 2);
        const ctxEnd = Math.min(lines.length - 1, targetIdx + 2);
        contextBefore = lines.slice(ctxStart, targetIdx);
        contextAfter = lines.slice(targetIdx + 1, ctxEnd + 1);
        const totalLines = contextBefore.length + 1 + contextAfter.length;
        hunkHeader = `@@ -${ctxStart + 1},${totalLines} +${ctxStart + 1},${totalLines} @@`;
      }
    }

    const diffLines = [
      `--- a/${relPath}`,
      `+++ b/${relPath}`,
      hunkHeader,
      ...contextBefore.map((l) => ` ${l}`),
      `-${oldCode}`,
      `+${newCode}`,
      ...contextAfter.map((l) => ` ${l}`),
    ];
    const unifiedDiff = diffLines.join('\n');

    const prMarkdown = [
      `### 🩹 Self-Healed Locator Suggestion (\`${input.attemptId}\`)`,
      `- **File**: \`${relPath}${resolvedLine ? `:${resolvedLine}` : ''}\``,
      `- **Broken Selector**: \`${input.brokenSelector}\``,
      `- **Healed Locator**: \`${input.healedLocatorCode}\``,
      `- **Accessibility Ref**: \`[ref=${input.targetRef}]\``,
      `- **Confidence**: \`${Math.round(input.confidence * 100)}%\``,
      `- **Rationale**: ${input.rationale}`,
      '',
      '```diff',
      unifiedDiff,
      '```',
      '',
    ].join('\n');

    let diffFilePath: string | undefined;
    if (input.outputDir) {
      const diffsDir = path.join(input.outputDir, 'diffs');
      fs.mkdirSync(diffsDir, { recursive: true });
      diffFilePath = path.join(diffsDir, `${input.attemptId}.diff`);
      fs.writeFileSync(diffFilePath, `${unifiedDiff}\n`, 'utf-8');

      const prMdPath = path.join(input.outputDir, 'pr-diffs.md');
      const headerNeeded = !fs.existsSync(prMdPath);
      const prefix = headerNeeded
        ? `# Pull Request Self-Healing Locator Diffs\n\nGenerated automatically by the Accessibility-Tree Self-Healing Harness.\n\n`
        : '';
      fs.appendFileSync(prMdPath, `${prefix}${prMarkdown}\n`, 'utf-8');
    }

    return {
      id: input.attemptId,
      timestamp,
      filePath: relPath,
      line: resolvedLine,
      oldCode,
      newCode,
      unifiedDiff,
      prMarkdown,
      confidence: input.confidence,
      rationale: input.rationale,
      diffFilePath,
    };
  }
}
