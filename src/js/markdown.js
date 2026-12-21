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

const inline = text => formatMarkdownInline(escHtml(text));

function classifyMarkdownLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return { kind: 'blank' };
  if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) return { kind: 'hr' };
  const h = line.match(/^\s*(#{1,4})\s+(.*)$/);
  if (h) return { kind: 'heading', level: h[1].length, text: h[2] };
  const q = line.match(/^\s*>\s?(.*)$/);
  if (q) return { kind: 'quote', text: q[1] };
  const task = line.match(/^\s*[-*•]\s+\[([ xX])\]\s+(.*)$/);
  if (task) return { kind: 'task', done: task[1].toLowerCase() === 'x', text: task[2] };
  const ul = line.match(/^\s*[-*•]\s+(.*)$/);
  if (ul) return { kind: 'ul', text: ul[1] };
  const ol = line.match(/^\s*(\d+[.)])\s+(.*)$/);
  if (ol) return { kind: 'ol', marker: ol[1], text: ol[2] };
  return { kind: 'text', text: line };
}

function renderMarkdownLine(rawLine) {
  const tok = classifyMarkdownLine(String(rawLine ?? ''));
  switch (tok.kind) {
    case 'blank': return '<span class="md-l-blank">&nbsp;</span>';
    case 'hr': return '<hr>';
    case 'heading': return `<span class="md-l-h${tok.level}">${inline(tok.text)}</span>`;
    case 'quote': return `<span class="md-l-quote">${inline(tok.text)}</span>`;
    case 'task': return `<span class="md-l-task${tok.done ? ' is-done' : ''}"><span class="md-l-check">${tok.done ? '☑' : '☐'}</span><span>${inline(tok.text)}</span></span>`;
    case 'ul': return `<span class="md-l-ul"><span class="md-l-bullet">•</span><span>${inline(tok.text)}</span></span>`;
    case 'ol': return `<span class="md-l-ol"><span class="md-l-num">${escHtml(tok.marker)}</span><span>${inline(tok.text)}</span></span>`;
    default: return `<span>${inline(tok.text)}</span>`;
  }
}

function renderMarkdown(rawText, withLineAttrs = false) {
  const normalized = String(rawText ?? '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return '';

  const lines = normalized.split('\n');
  const blocks = [];
  let paraLines = [];
  let paraStart = 0;
  let listType = null;
  let listItems = [];
  let quoteLines = [];
  let quoteStart = 0;
  const attr = n => (withLineAttrs ? ` data-src-line="${n}"` : '');

  const flushPara = () => {
    if (!paraLines.length) return;
    blocks.push(`<p${attr(paraStart)}>${paraLines.map(inline).join('<br>')}</p>`);
    paraLines = [];
  };
  const flushList = () => {
    if (!listType || !listItems.length) return;
    if (listType === 'task') {
      blocks.push(`<ul class="md-task-list">${listItems.map(it =>
        `<li class="md-task-item${it.done ? ' is-done' : ''}"${attr(it.line)}><input type="checkbox" class="md-task-cb" data-task-line="${it.line}"${it.done ? ' checked' : ''} aria-label="Toggle checklist item" /><span>${inline(it.text)}</span></li>`
      ).join('')}</ul>`);
    } else {
      blocks.push(`<${listType}>${listItems.map(it => `<li${attr(it.line)}>${inline(it.text)}</li>`).join('')}</${listType}>`);
    }
    listType = null;
    listItems = [];
  };
  const flushQuote = () => {
    if (!quoteLines.length) return;
    blocks.push(`<blockquote${attr(quoteStart)}>${quoteLines.map(inline).join('<br>')}</blockquote>`);
    quoteLines = [];
  };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };
  const pushListItem = (type, item) => {
    flushPara();
    flushQuote();
    if (listType !== type) {
      flushList();
      listType = type;
    }
    listItems.push(item);
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const tok = classifyMarkdownLine(lines[idx]);
    if (tok.kind === 'blank') { flushAll(); continue; }
    if (tok.kind === 'hr') { flushAll(); blocks.push(`<hr${attr(idx)}>`); continue; }
    if (tok.kind === 'heading') { flushAll(); blocks.push(`<h${tok.level}${attr(idx)}>${inline(tok.text)}</h${tok.level}>`); continue; }
    if (tok.kind === 'quote') {
      flushPara();
      flushList();
      if (!quoteLines.length) quoteStart = idx;
      quoteLines.push(tok.text);
      continue;
    }
    if (tok.kind === 'task' || tok.kind === 'ul' || tok.kind === 'ol') {
      pushListItem(tok.kind, tok.kind === 'task' ? { line: idx, done: tok.done, text: tok.text } : { line: idx, text: tok.text });
      continue;
    }
    flushList();
    flushQuote();
    if (!paraLines.length) paraStart = idx;
    paraLines.push(tok.text);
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


export { renderMarkdownLine, renderMarkdown, toggleMarkdownTaskLine, getNoteExcerpt };
