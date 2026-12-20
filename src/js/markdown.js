import { escHtml } from './utils.js';

function formatMarkdownInline(escapedText) {
  const placeholders = [];
  const stash = html => {
    placeholders.push(html);
    return `\u0000MD${placeholders.length - 1}\u0000`;
  };

  // 1. Stash inline code spans so markers inside code aren't parsed
  let out = escapedText.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${code}</code>`));

  // 2. Stash safe links (http/https only — blocks javascript: URLs)
  out = out.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/gi, (_, label, url) =>
    stash(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`)
  );

  // 2b. Stash Obsidian-style note links: [[Note Title]] or [[Note Title|Label]]
  out = out.replace(/\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g, (_, target, alias) => {
    const cleanTarget = target.trim();
    const display = (alias || target).trim();
    if (!cleanTarget) return `[[${target}]]`;
    return stash(`<button type="button" class="md-wikilink" data-wikilink="${cleanTarget}" title="Open note: ${cleanTarget}">${display}</button>`);
  });

  // 3. Emphasis, bold, strikethrough (handles nested *italic* inside **bold**)
  out = out.replace(/(?<!\*)\*\*\*((?:(?!\*\*\*).)+)\*\*\*(?!\*)/g, '<strong><em>$1</em></strong>');
  out = out.replace(/\*\*((?:(?!\*\*).)+?)\*\*(\*?)/g, (_, inner, trail) => `<strong>${inner}${trail}</strong>`);
  out = out.replace(/__((?:(?!__).)+?)__(_?)/g, (_, inner, trail) => `<strong>${inner}${trail}</strong>`);
  out = out.replace(/~~((?:(?!~~).)+)~~/g, '<del>$1</del>');
  out = out.replace(/(^|[^\w*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  out = out.replace(/(^|[^\w_])_([^_\n]+)_(?!_)/g, '$1<em>$2</em>');

  // 4. Restore stashed inline code and links
  out = out.replace(/\u0000MD(\d+)\u0000/g, (_, idx) => placeholders[Number(idx)] ?? '');
  return out;
}

function renderMarkdownLine(rawLine) {
  const line = String(rawLine ?? '');
  const trimmed = line.trim();
  if (!trimmed) return '<span class="md-l-blank">&nbsp;</span>';

  if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
    return '<hr>';
  }

  const headingMatch = line.match(/^\s*(#{1,4})\s+(.*)$/);
  if (headingMatch) {
    const lvl = headingMatch[1].length;
    return `<span class="md-l-h${lvl}">${formatMarkdownInline(escHtml(headingMatch[2]))}</span>`;
  }

  const quoteMatch = line.match(/^\s*>\s?(.*)$/);
  if (quoteMatch) {
    return `<span class="md-l-quote">${formatMarkdownInline(escHtml(quoteMatch[1]))}</span>`;
  }

  const taskMatch = line.match(/^\s*[-*•]\s+\[([ xX])\]\s+(.*)$/);
  if (taskMatch) {
    const checked = taskMatch[1].toLowerCase() === 'x';
    return `<span class="md-l-task${checked ? ' is-done' : ''}"><span class="md-l-check">${checked ? '☑' : '☐'}</span><span>${formatMarkdownInline(escHtml(taskMatch[2]))}</span></span>`;
  }

  const ulMatch = line.match(/^\s*[-*•]\s+(.*)$/);
  if (ulMatch) {
    return `<span class="md-l-ul"><span class="md-l-bullet">•</span><span>${formatMarkdownInline(escHtml(ulMatch[1]))}</span></span>`;
  }

  const olMatch = line.match(/^\s*(\d+[.)])\s+(.*)$/);
  if (olMatch) {
    return `<span class="md-l-ol"><span class="md-l-num">${escHtml(olMatch[1])}</span><span>${formatMarkdownInline(escHtml(olMatch[2]))}</span></span>`;
  }

  return `<span>${formatMarkdownInline(escHtml(line))}</span>`;
}

function renderMarkdown(rawText, withLineAttrs = false) {
  const normalized = String(rawText ?? '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return '';

  const lines = normalized.split('\n');
  const blocks = [];
  let paraLines = [];
  let paraStart = 0;
  let listType = null; // 'ul' | 'ol' | null
  let listItems = [];
  let quoteLines = [];
  let quoteStart = 0;
  const attr = n => (withLineAttrs ? ` data-src-line="${n}"` : '');

  const flushPara = () => {
    if (!paraLines.length) return;
    blocks.push(`<p${attr(paraStart)}>${paraLines.map(l => formatMarkdownInline(escHtml(l))).join('<br>')}</p>`);
    paraLines = [];
  };
  const flushList = () => {
    if (!listType || !listItems.length) return;
    if (listType === 'task') {
      blocks.push(`<ul class="md-task-list">${listItems.map(it =>
        `<li class="md-task-item${it.done ? ' is-done' : ''}"${attr(it.line)}><input type="checkbox" class="md-task-cb" data-task-line="${it.line}"${it.done ? ' checked' : ''} aria-label="Toggle checklist item" /><span>${formatMarkdownInline(escHtml(it.text))}</span></li>`
      ).join('')}</ul>`);
    } else {
      blocks.push(`<${listType}>${listItems.map(it => `<li${attr(it.line)}>${formatMarkdownInline(escHtml(it.text))}</li>`).join('')}</${listType}>`);
    }
    listType = null;
    listItems = [];
  };
  const flushQuote = () => {
    if (!quoteLines.length) return;
    blocks.push(`<blockquote${attr(quoteStart)}>${quoteLines.map(l => formatMarkdownInline(escHtml(l))).join('<br>')}</blockquote>`);
    quoteLines = [];
  };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const trimmed = line.trim();
    if (!trimmed) {
      flushAll();
      continue;
    }

    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      flushAll();
      blocks.push(`<hr${attr(idx)}>`);
      continue;
    }

    const headingMatch = line.match(/^\s*(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      flushAll();
      const lvl = headingMatch[1].length;
      blocks.push(`<h${lvl}${attr(idx)}>${formatMarkdownInline(escHtml(headingMatch[2]))}</h${lvl}>`);
      continue;
    }

    const quoteMatch = line.match(/^\s*>\s?(.*)$/);
    if (quoteMatch) {
      flushPara();
      flushList();
      if (!quoteLines.length) quoteStart = idx;
      quoteLines.push(quoteMatch[1]);
      continue;
    }

    const taskMatch = line.match(/^\s*[-*•]\s+\[([ xX])\]\s+(.*)$/);
    if (taskMatch) {
      flushPara();
      flushQuote();
      if (listType !== 'task') {
        flushList();
        listType = 'task';
      }
      listItems.push({ line: idx, done: taskMatch[1].toLowerCase() === 'x', text: taskMatch[2] });
      continue;
    }

    const ulMatch = line.match(/^\s*[-*•]\s+(.*)$/);
    if (ulMatch) {
      flushPara();
      flushQuote();
      if (listType !== 'ul') {
        flushList();
        listType = 'ul';
      }
      listItems.push({ line: idx, text: ulMatch[1] });
      continue;
    }

    const olMatch = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (olMatch) {
      flushPara();
      flushQuote();
      if (listType !== 'ol') {
        flushList();
        listType = 'ol';
      }
      listItems.push({ line: idx, text: olMatch[1] });
      continue;
    }

    flushList();
    flushQuote();
    if (!paraLines.length) paraStart = idx;
    paraLines.push(line);
  }

  flushAll();
  return blocks.join('\n');
}

function toggleMarkdownTaskLine(rawText, lineIdx) {
  const lines = String(rawText ?? '').replace(/\r\n?/g, '\n').split('\n');
  if (lineIdx < 0 || lineIdx >= lines.length) return String(rawText ?? '');
  lines[lineIdx] = lines[lineIdx].replace(/^(\s*[-*•]\s+)\[([ xX])\](\s+)/, (_, prefix, state, sp) =>
    `${prefix}[${state.toLowerCase() === 'x' ? ' ' : 'x'}]${sp}`
  );
  return lines.join('\n');
}

function getNoteExcerpt(body) {
  const plain = String(body || '')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, t, a) => a || t)
    .replace(/^\s*[-*•]\s+\[[ xX]\]\s+/gm, '')
    .replace(/[#>*_`~-]/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return plain || 'Empty note';
}


export { formatMarkdownInline, renderMarkdownLine, renderMarkdown, toggleMarkdownTaskLine, getNoteExcerpt };
