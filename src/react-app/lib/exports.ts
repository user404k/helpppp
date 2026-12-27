import type { StudyNotesSheet } from '../../shared/types';

function triggerDownload(content: string, fileName: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeSlug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'helpppp-notes'
  );
}

function csvCell(value: string): string {
  const normalized = value.replace(/\r?\n/g, '<br>').trim();
  const escaped = normalized.replace(/"/g, '""');
  return `"${escaped}"`;
}

/** Exports the entire study sheet as clean Notion / Obsidian / GitHub-ready Markdown. */
export function exportSheetAsMarkdown(sheet: StudyNotesSheet): void {
  const lines: string[] = [];
  lines.push(`# ${sheet.title}`);
  lines.push('');
  lines.push(
    `> **Subject:** ${sheet.subject} · **Level:** ${sheet.level} · **Scope:** ${sheet.moduleScope === 'all' ? 'Full syllabus' : sheet.moduleScope} · **Topics:** ${sheet.topics.length}`,
  );
  lines.push('');
  if (sheet.oneLineOverview) {
    lines.push(sheet.oneLineOverview);
    lines.push('');
  }

  if (sheet.cheatSheet && sheet.cheatSheet.length > 0) {
    lines.push('## Key Takeaways & Formulas');
    lines.push('');
    for (const item of sheet.cheatSheet) {
      lines.push(`- **${item.label}** (${item.kind}): ${item.expression}${item.note ? ` — _${item.note}_` : ''}`);
    }
    lines.push('');
  } else if (sheet.quickFormulaBox.length > 0) {
    lines.push('## Key Formulas & Rules');
    lines.push('');
    for (const f of sheet.quickFormulaBox) {
      lines.push(`- ${f}`);
    }
    lines.push('');
  }

  lines.push('## Topics');
  lines.push('');
  sheet.topics.forEach((topic, idx) => {
    lines.push(`### ${String(idx + 1).padStart(2, '0')}. ${topic.title}`);
    lines.push(`_${topic.moduleLabel}${topic.pyqPriority === 'high' ? ' · High PYQ Priority' : ''}_`);
    lines.push('');
    if (topic.summary) {
      lines.push(topic.summary);
      lines.push('');
    }
    if (topic.keyPoints.length > 0) {
      lines.push('**Key Points**');
      for (const kp of topic.keyPoints) lines.push(`- ${kp}`);
      lines.push('');
    }
    if (topic.definitionsOrFormulas.length > 0) {
      lines.push('**Definitions & Formulas**');
      for (const df of topic.definitionsOrFormulas) lines.push(`- \`${df}\``);
      lines.push('');
    }
    if (topic.codeExample?.code) {
      lines.push(`**Code: ${topic.codeExample.title}**`);
      lines.push(`\`\`\`${topic.codeExample.language || ''}`);
      lines.push(topic.codeExample.code);
      lines.push('```');
      lines.push('');
    }
    if (topic.examTrap) {
      lines.push(`> **Exam Trap:** ${topic.examTrap}`);
      lines.push('');
    }
    if (topic.memoryHook) {
      lines.push(`> **Memory Hook:** ${topic.memoryHook}`);
      lines.push('');
    }
    if (topic.matchedPyqs && topic.matchedPyqs.length > 0) {
      lines.push('**Repeated PYQs**');
      for (const rq of topic.matchedPyqs) {
        lines.push(`- ${rq.question} (${rq.years.join(', ')})`);
      }
      lines.push('');
    }
  });

  lines.push('---');
  lines.push('_Generated with [helpppp.](https://helpppp.comm-pro.workers.dev)_');

  triggerDownload(lines.join('\n'), `${safeSlug(sheet.title)}-notes.md`, 'text/markdown;charset=utf-8');
}

/** Exports topic cards & formulas as an Anki/Quizlet-compatible CSV flashcard deck. */
export function exportSheetAsAnkiCsv(sheet: StudyNotesSheet): number {
  const rows: string[] = [];
  const tag = safeSlug(sheet.subject || sheet.title);

  for (const topic of sheet.topics) {
    const front = `${topic.title} (${topic.moduleLabel})`;
    const backParts: string[] = [];
    if (topic.summary) backParts.push(topic.summary);
    if (topic.keyPoints.length > 0) {
      backParts.push(`Key points: ${topic.keyPoints.slice(0, 4).join(' • ')}`);
    }
    if (topic.definitionsOrFormulas.length > 0) {
      backParts.push(`Formulas: ${topic.definitionsOrFormulas.slice(0, 3).join(' | ')}`);
    }
    if (topic.memoryHook) backParts.push(`Memory hook: ${topic.memoryHook}`);
    if (topic.examTrap) backParts.push(`Trap: ${topic.examTrap}`);
    const back = backParts.join('\n');
    if (back.trim()) {
      rows.push(`${csvCell(front)},${csvCell(back)},${csvCell(tag)}`);
    }
  }

  for (const item of sheet.cheatSheet ?? []) {
    if (item.kind === 'formula' || item.kind === 'definition' || item.kind === 'rule') {
      rows.push(
        `${csvCell(`${item.kind.toUpperCase()}: ${item.label}`)},${csvCell(
          item.note ? `${item.expression}\n${item.note}` : item.expression,
        )},${csvCell(`${tag}-formulas`)}`,
      );
    }
  }

  // Note: Anki imports Front,Back,Tags directly without header clutter
  triggerDownload(rows.join('\n'), `${safeSlug(sheet.title)}-anki.csv`, 'text/csv;charset=utf-8');
  return rows.length;
}
