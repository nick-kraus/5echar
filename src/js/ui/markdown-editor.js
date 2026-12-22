import { $, escHtml } from '../utils.js';
import { renderMarkdown, renderMarkdownLine, toggleMarkdownTaskLine } from '../markdown.js';
import { closeLiveEditors } from '../state.js';
import { setDirty } from './core.js';

let wikilinkHandler = () => {};

function setMarkdownWikilinkHandler(fn) {
  wikilinkHandler = typeof fn === 'function' ? fn : () => {};
}

function handleMarkdownClick(e, { taskSelector = '.md-task-cb', preventTaskDefault = false, onTaskToggle = null } = {}) {
  const target = e.target;
  if (!target || typeof target.closest !== 'function') return false;
  if (target.closest('a')) return true;
  const wikiBtn = target.closest('.md-wikilink');
  if (wikiBtn) {
    e.preventDefault();
    e.stopPropagation();
    wikilinkHandler(wikiBtn.dataset.wikilink || wikiBtn.textContent || '');
    return true;
  }
  const taskEl = taskSelector ? target.closest(taskSelector) : null;
  if (taskEl && onTaskToggle) {
    if (preventTaskDefault) e.preventDefault();
    e.stopPropagation();
    onTaskToggle(taskEl);
    return true;
  }
  return false;
}

function createClickToEditMarkdown({
  getValue, setValue, placeholder, inputPlaceholder = '',
  viewClass, textareaClass = '', rows = 0, ariaLabel = '',
  isEditing = () => false, setEditing = () => {},
  focusOpen = false, preventTaskDefault = false, escapeToBlur = false,
  onInput = null, onTaskToggle = null
}) {
  const view = document.createElement('div');
  view.className = viewClass;
  if (focusOpen) view.tabIndex = 0;

  const ta = document.createElement('textarea');
  if (textareaClass) ta.className = textareaClass;
  if (rows > 0) ta.rows = rows;
  ta.value = getValue() || '';
  if (inputPlaceholder) ta.placeholder = inputPlaceholder;
  if (ariaLabel) ta.setAttribute('aria-label', ariaLabel);

  const renderView = () => {
    const val = getValue() || '';
    view.innerHTML = val.trim()
      ? renderMarkdown(val)
      : `<span class="md-placeholder">${escHtml(placeholder)}</span>`;
  };
  renderView();

  const editing = isEditing();
  view.classList.toggle('hidden', editing);
  ta.classList.toggle('hidden', !editing);

  const openEdit = () => {
    setEditing(true);
    view.classList.add('hidden');
    ta.classList.remove('hidden');
    ta.focus();
  };
  const closeEdit = () => {
    setEditing(false);
    renderView();
    ta.classList.add('hidden');
    view.classList.remove('hidden');
  };

  let pointerInitiated = false;
  if (focusOpen) {
    view.addEventListener('pointerdown', () => {
      pointerInitiated = true;
      setTimeout(() => { pointerInitiated = false; }, 0);
    });
  }
  view.addEventListener('click', e => {
    pointerInitiated = false;
    const handled = handleMarkdownClick(e, {
      preventTaskDefault,
      onTaskToggle: cb => {
        const lineIdx = Number(cb.dataset.taskLine);
        if (Number.isInteger(lineIdx)) {
          const prev = getValue() || '';
          const updated = toggleMarkdownTaskLine(prev, lineIdx);
          if (updated !== prev) {
            setValue(updated);
            ta.value = updated;
            renderView();
            if (onTaskToggle) onTaskToggle(updated);
            setDirty(true, undefined, { immediate: true });
          }
        }
      }
    });
    if (handled) return;
    openEdit();
  });
  if (focusOpen) view.addEventListener('focus', () => { if (!pointerInitiated) openEdit(); });
  ta.addEventListener('input', () => {
    setValue(ta.value);
    if (onInput) onInput(ta.value);
    setDirty(true);
  });
  if (escapeToBlur) {
    ta.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        ta.blur();
      }
    });
  }
  ta.addEventListener('blur', closeEdit);

  return { view, textarea: ta, renderView };
}

function renderMirrorDiv(div) {
  const src = $(div.dataset.mirrorFor);
  if (!src) return;
  const val = src.value || '';
  if (!val.trim()) {
    const ph = src.getAttribute('placeholder') || 'Click to edit (Markdown supported)';
    div.innerHTML = `<span class="md-placeholder">${escHtml(ph)}</span>`;
  } else {
    div.innerHTML = renderMarkdown(val, true);
  }
}

function syncPrintMirrors() {
  closeLiveEditors.forEach(fn => fn());
  document.querySelectorAll('.print-mirror[data-mirror-for]').forEach(renderMirrorDiv);
}

function autoSizeLineInput(inp) {
  inp.style.height = 'auto';
  inp.style.height = `${Math.max(inp.scrollHeight, 18)}px`;
}

function initMarkdownFields() {
  document.querySelectorAll('.print-mirror[data-mirror-for]').forEach(div => {
    const id = div.dataset.mirrorFor;
    const ta = $(id);
    if (!ta) return;

    const isCompact = ['fieldTraits', 'fieldIdeals', 'fieldBonds', 'fieldFlaws'].includes(id);
    if (isCompact) div.classList.add('md-compact');
    const explicitLabel = ta.getAttribute('aria-label')
      || document.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent?.trim()
      || div.closest('.box, .field-group')?.querySelector('.micro-label')?.textContent?.trim()
      || id.replace(/^field/, '').replace(/([A-Z])/g, ' $1').trim();
    div.setAttribute('tabindex', '0');
    div.setAttribute('role', 'textbox');
    div.setAttribute('aria-multiline', 'true');
    div.setAttribute('aria-label', explicitLabel);
    div.title = 'Click any line to edit (Live Preview: only the active line shows raw Markdown)';
    ta.classList.add('md-source-hidden');

    const editor = document.createElement('div');
    editor.className = `md-live-editor hidden no-print${isCompact ? ' md-compact' : ''}`;
    div.parentNode.insertBefore(editor, div);

    let isOpen = false;
    let lines = [''];
    let activeIdx = 0;
    let switching = false;

    const syncToSource = () => {
      const joined = lines.join('\n');
      if (ta.value !== joined) {
        ta.value = joined;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
    };

    const closeEditor = () => {
      if (!isOpen) return;
      isOpen = false;
      switching = false;
      editor.classList.add('hidden');
      editor.innerHTML = '';
      div.classList.remove('hidden');
      renderMirrorDiv(div);
    };
    closeLiveEditors.push(closeEditor);

    const renderLive = (focusLineIdx, cursorPos = null) => {
      activeIdx = Math.max(0, Math.min(lines.length - 1, focusLineIdx));
      editor.innerHTML = '';

      lines.forEach((lineText, idx) => {
        if (idx === activeIdx) {
          const inp = document.createElement('textarea');
          inp.className = 'md-live-input';
          inp.rows = 1;
          inp.value = lineText;
          inp.setAttribute('aria-label', `${explicitLabel}, line ${idx + 1}`);
          inp.spellcheck = true;

          inp.addEventListener('input', () => {
            lines[idx] = inp.value;
            autoSizeLineInput(inp);
            syncToSource();
          });

          inp.addEventListener('paste', e => {
            const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
            if (!text || !/[\r\n]/.test(text)) return;
            e.preventDefault();
            const start = inp.selectionStart;
            const end = inp.selectionEnd;
            const before = lines[idx].slice(0, start);
            const after = lines[idx].slice(end);
            const pasted = text.replace(/\r\n?/g, '\n').split('\n');
            pasted[0] = before + pasted[0];
            const lastCursor = pasted[pasted.length - 1].length;
            pasted[pasted.length - 1] += after;
            lines.splice(idx, 1, ...pasted);
            syncToSource();
            renderLive(idx + pasted.length - 1, lastCursor);
          });

          inp.addEventListener('keydown', e => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              closeEditor();
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              const pos = inp.selectionStart;
              const end = inp.selectionEnd;
              const before = lines[idx].slice(0, pos);
              const after = lines[idx].slice(end);

              const PREFIX_RULES = [
                { re: /^(\s*[-*•]\s+\[)[ xX](\]\s+)(.*)$/, content: 3, next: m => `${m[1]} ${m[2]}` },
                { re: /^(\s*[-*•]\s+)(.*)$/, content: 2, next: m => m[1] },
                { re: /^(\s*)(\d+)([.)]\s+)(.*)$/, content: 4, next: m => `${m[1]}${Number(m[2]) + 1}${m[3]}` },
                { re: /^(\s*>\s+)(.*)$/, content: 2, next: m => m[1] }
              ];
              let nextPrefix = '';
              for (const rule of PREFIX_RULES) {
                const m = before.match(rule.re);
                if (!m) continue;
                if (!m[rule.content].trim() && !after.trim()) {
                  lines[idx] = '';
                  syncToSource();
                  renderLive(idx, 0);
                  return;
                }
                nextPrefix = rule.next(m);
                break;
              }

              lines[idx] = before;
              lines.splice(idx + 1, 0, nextPrefix + after);
              syncToSource();
              renderLive(idx + 1, nextPrefix.length);
              return;
            }
            if (e.key === 'Backspace' && inp.selectionStart === 0 && inp.selectionEnd === 0 && idx > 0) {
              e.preventDefault();
              const joinPos = lines[idx - 1].length;
              lines[idx - 1] += lines[idx];
              lines.splice(idx, 1);
              syncToSource();
              renderLive(idx - 1, joinPos);
              return;
            }
            if (e.key === 'Delete' && inp.selectionStart === inp.value.length && inp.selectionEnd === inp.value.length && idx < lines.length - 1) {
              e.preventDefault();
              const joinPos = lines[idx].length;
              lines[idx] += lines[idx + 1];
              lines.splice(idx + 1, 1);
              syncToSource();
              renderLive(idx, joinPos);
              return;
            }
            const moveVertical = delta => {
              const targetIdx = idx + delta;
              if (targetIdx < 0 || targetIdx >= lines.length) return;
              const edgePos = delta < 0 ? 0 : inp.value.length;
              const beforePos = inp.selectionStart;
              if (beforePos === edgePos) {
                e.preventDefault();
                renderLive(targetIdx, delta < 0 ? 0 : lines[targetIdx].length);
              } else {
                setTimeout(() => {
                  if (document.activeElement === inp && inp.selectionStart === beforePos) {
                    renderLive(targetIdx, Math.min(lines[targetIdx].length, beforePos));
                  }
                }, 0);
              }
            };
            if (e.key === 'ArrowUp') moveVertical(-1);
            else if (e.key === 'ArrowDown') moveVertical(1);
          });

          inp.addEventListener('blur', () => {
            setTimeout(() => {
              if (switching) {
                switching = false;
                return;
              }
              if (!editor.contains(document.activeElement)) {
                closeEditor();
              }
            }, 0);
          });

          editor.appendChild(inp);
          requestAnimationFrame(() => {
            autoSizeLineInput(inp);
            inp.focus();
            const pos = cursorPos !== null ? Math.min(cursorPos, inp.value.length) : inp.value.length;
            inp.setSelectionRange(pos, pos);
          });
        } else {
          const row = document.createElement('div');
          row.className = 'md-live-line';
          row.innerHTML = renderMarkdownLine(lineText);
          row.addEventListener('mousedown', e => {
            const handled = handleMarkdownClick(e, {
              taskSelector: '.md-l-check',
              preventTaskDefault: true,
              onTaskToggle: () => {
                lines[idx] = toggleMarkdownTaskLine(lines[idx], 0);
                syncToSource();
                setDirty(true, undefined, { immediate: true });
                const curInp = editor.querySelector('.md-live-input');
                const curPos = curInp ? curInp.selectionStart : null;
                switching = true;
                renderLive(activeIdx, curPos);
                switching = false;
              }
            });
            if (handled) return;
            e.preventDefault();
            switching = true;
            renderLive(idx, lines[idx].length);
            switching = false;
          });
          editor.appendChild(row);
        }
      });
    };

    const openEditor = lineIdx => {
      if (isOpen) return;
      closeLiveEditors.forEach(fn => fn());
      isOpen = true;
      const raw = (ta.value || '').replace(/\r\n?/g, '\n');
      lines = raw.length ? raw.split('\n') : [''];
      const target = Math.max(0, Math.min(lines.length - 1, lineIdx));
      div.classList.add('hidden');
      editor.classList.remove('hidden');
      renderLive(target, lines[target].length);
    };

    let pointerInitiated = false;
    div.addEventListener('pointerdown', () => {
      pointerInitiated = true;
      setTimeout(() => { pointerInitiated = false; }, 0);
    });
    div.addEventListener('click', e => {
      pointerInitiated = false;
      const handled = handleMarkdownClick(e, {
        onTaskToggle: cb => {
          const lineIdx = Number(cb.dataset.taskLine);
          if (Number.isInteger(lineIdx)) {
            ta.value = toggleMarkdownTaskLine(ta.value, lineIdx);
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            renderMirrorDiv(div);
            setDirty(true, undefined, { immediate: true });
          }
        }
      });
      if (handled) return;
      const clickedBlock = e.target && e.target.closest ? e.target.closest('[data-src-line]') : null;
      const rawLines = (ta.value || '').replace(/\r\n?/g, '\n').split('\n');
      const targetLine = clickedBlock
        ? Number(clickedBlock.dataset.srcLine)
        : Math.max(0, rawLines.length - 1);
      openEditor(targetLine);
    });
    div.addEventListener('focus', () => { if (!pointerInitiated) openEditor(0); });
  });
}

export {
  setMarkdownWikilinkHandler, createClickToEditMarkdown,
  renderMirrorDiv, syncPrintMirrors, initMarkdownFields
};
