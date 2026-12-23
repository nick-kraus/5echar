import { $, escHtml } from '../utils.js';
import { renderMarkdown, getNoteExcerpt } from '../markdown.js';
import { scoreNoteMatch, findNoteByWikilink } from '../notes.js';
import { isBlankNoteEntry } from '../model.js';
import { state, noteFilterState, closeLiveEditors, pendingNewEntries } from '../state.js';
import { setActivePage, showNotice, syncDirtyAfterPrune } from './core.js';
import { renderMirrorDiv } from './markdown-editor.js';

function resetNotesUiState() {
  noteFilterState.query = '';
  noteFilterState.tag = 'all';
  state.selectedNoteId = null;
  const inp = $('notesSearchInput');
  if (inp) inp.value = '';
}

function openNoteByWikilink(target) {
  if (!state.character || !Array.isArray(state.character.notes)) return;
  const match = findNoteByWikilink(state.character.notes, target);
  if (!match) {
    showNotice(`No note found matching "[[${target}]]".`, 'warning');
    return;
  }
  pruneBlankPendingNotes(match.id);
  noteFilterState.query = '';
  noteFilterState.tag = 'all';
  const inp = $('notesSearchInput');
  if (inp) inp.value = '';
  state.selectedNoteId = match.id;
  setActivePage(5);
  renderNotes({ forceCloseLive: true });
}

function renderNotesPrintList() {
  const container = $('notesPrintList');
  if (!container || !state.character) return;
  const notes = Array.isArray(state.character.notes) ? state.character.notes : [];
  if (notes.length === 0) {
    container.innerHTML = '';
    return;
  }
  container.innerHTML = notes.map(n => {
    const title = escHtml(n.title.trim() || 'Untitled Note');
    const metaParts = [];
    if (n.tag) metaParts.push(escHtml(n.tag));
    if (n.date) metaParts.push(escHtml(n.date));
    const bodyHtml = n.body && n.body.trim()
      ? renderMarkdown(n.body)
      : '<p style="color:#666;font-style:italic;">No content.</p>';
    return `
      <article class="note-print-card">
        <div class="note-print-head">
          <div class="note-print-title">${title}</div>
          ${metaParts.length ? `<div class="note-print-meta">${metaParts.join(' · ')}</div>` : ''}
        </div>
        <div class="note-print-body">${bodyHtml}</div>
      </article>
    `;
  }).join('');
}

function syncSelectedNoteEditor(notes, { forceCloseLive = false } = {}) {
  const fields = $('noteEditorFields');
  const placeholder = $('noteEditorPlaceholder');
  if (!fields || !placeholder) return;

  const idx = notes.findIndex(n => n.id === state.selectedNoteId);
  if (idx < 0) {
    fields.classList.add('hidden');
    placeholder.classList.remove('hidden');
    return;
  }
  const note = notes[idx];
  placeholder.classList.add('hidden');
  fields.classList.remove('hidden');

  if (forceCloseLive) {
    closeLiveEditors.forEach(fn => fn());
  }

  const titleInp = $('fieldNoteTitle');
  const tagInp = $('fieldNoteTag');
  const dateInp = $('fieldNoteDate');
  const bodyTa = $('fieldNoteBody');

  if (titleInp && document.activeElement !== titleInp) titleInp.value = note.title;
  if (tagInp && document.activeElement !== tagInp) tagInp.value = note.tag;
  if (dateInp && document.activeElement !== dateInp) dateInp.value = note.date;
  if (bodyTa && bodyTa.value !== note.body) {
    bodyTa.value = note.body;
  }
  const bodyMirror = document.querySelector('.print-mirror[data-mirror-for="fieldNoteBody"]');
  if (bodyMirror && (forceCloseLive || !bodyMirror.classList.contains('hidden'))) {
    renderMirrorDiv(bodyMirror);
  }

  const isFiltered = Boolean(noteFilterState.query.trim()) || noteFilterState.tag !== 'all';
  const upBtn = $('btnMoveNoteUp');
  const downBtn = $('btnMoveNoteDown');
  upBtn.disabled = isFiltered || idx === 0;
  downBtn.disabled = isFiltered || idx === notes.length - 1;
  upBtn.title = isFiltered ? 'Clear search/tag filter to reorder notes' : 'Move note up';
  downBtn.title = isFiltered ? 'Clear search/tag filter to reorder notes' : 'Move note down';
}

function renderNotes({ forceCloseLive = false } = {}) {
  if (!state.character) return;
  const page5 = $('page5View');
  const empty = $('notesEmpty');
  const workspace = $('notesWorkspace');
  const listEl = $('notesList');
  const tagBar = $('notesTagBar');
  if (!page5 || !empty || !workspace || !listEl || !tagBar) return;

  const notes = Array.isArray(state.character.notes) ? state.character.notes : [];
  const zipBtn = $('btnExportNotesZip');
  if (zipBtn) zipBtn.disabled = notes.length === 0;
  page5.classList.toggle('is-empty', notes.length === 0);
  empty.classList.toggle('hidden', notes.length > 0);
  workspace.classList.toggle('hidden', notes.length === 0);
  renderNotesPrintList();

  if (notes.length === 0) {
    state.selectedNoteId = null;
    listEl.innerHTML = '';
    tagBar.innerHTML = '';
    tagBar.classList.add('hidden');
    syncSelectedNoteEditor(notes, { forceCloseLive: true });
    return;
  }

  if (!notes.some(n => n.id === state.selectedNoteId)) {
    state.selectedNoteId = notes[0].id;
    forceCloseLive = true;
  }

  const uniqueTags = [];
  const seenTags = new Set();
  notes.forEach(n => {
    const t = String(n.tag || '').trim();
    const low = t.toLowerCase();
    if (t && !seenTags.has(low)) {
      seenTags.add(low);
      uniqueTags.push(t);
    }
  });
  uniqueTags.sort((a, b) => a.localeCompare(b));
  if (noteFilterState.tag !== 'all' && !seenTags.has(noteFilterState.tag.toLowerCase())) {
    noteFilterState.tag = 'all';
  }

  if (uniqueTags.length > 0) {
    tagBar.classList.remove('hidden');
    tagBar.innerHTML = '';
    const chips = [
      { label: 'All', value: 'all', active: noteFilterState.tag === 'all' },
      ...uniqueTags.map(t => ({ label: t, value: t, active: noteFilterState.tag.toLowerCase() === t.toLowerCase() }))
    ];
    chips.forEach(({ label, value, active }) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `spell-chip${active ? ' active' : ''}`;
      chip.setAttribute('aria-pressed', active ? 'true' : 'false');
      chip.textContent = label;
      chip.addEventListener('click', () => {
        noteFilterState.tag = value;
        renderNotes();
      });
      tagBar.appendChild(chip);
    });
  } else {
    tagBar.classList.add('hidden');
    tagBar.innerHTML = '';
  }

  const clearBtn = $('btnClearNotesSearch');
  if (clearBtn) clearBtn.classList.toggle('hidden', !noteFilterState.query.trim());

  const hasQuery = Boolean(noteFilterState.query.trim());
  const isFiltered = hasQuery || noteFilterState.tag !== 'all';
  const filtered = notes
    .map((n, idx) => ({ note: n, idx, score: scoreNoteMatch(n, noteFilterState) }))
    .filter(item => item.score !== null)
    .sort((a, b) => (hasQuery && b.score !== a.score ? b.score - a.score : a.idx - b.idx))
    .map(item => item.note);

  const countEl = $('notesCount');
  if (countEl) {
    countEl.textContent = isFiltered
      ? `${filtered.length} / ${notes.length} shown`
      : `${notes.length} note${notes.length === 1 ? '' : 's'}`;
  }
  listEl.innerHTML = '';
  if (filtered.length === 0) {
    const emptyMsg = document.createElement('div');
    emptyMsg.className = 'notes-list-empty';
    emptyMsg.textContent = 'No matching notes.';
    listEl.appendChild(emptyMsg);
  } else {
    filtered.forEach(note => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `note-list-item${note.id === state.selectedNoteId ? ' active' : ''}`;
      btn.dataset.noteId = note.id;

      const title = document.createElement('div');
      title.className = `note-item-title${note.title.trim() ? '' : ' empty'}`;
      title.textContent = note.title.trim() || 'Untitled Note';
      btn.appendChild(title);

      const tagTrim = String(note.tag || '').trim();
      const dateTrim = String(note.date || '').trim();
      if (tagTrim || dateTrim) {
        const meta = document.createElement('div');
        meta.className = 'note-item-meta';
        if (tagTrim) {
          const pill = document.createElement('span');
          pill.className = 'note-tag-pill';
          pill.textContent = tagTrim;
          meta.appendChild(pill);
        }
        if (dateTrim) {
          const dSpan = document.createElement('span');
          dSpan.textContent = dateTrim;
          meta.appendChild(dSpan);
        }
        btn.appendChild(meta);
      }

      const excerpt = document.createElement('div');
      excerpt.className = 'note-item-excerpt';
      excerpt.textContent = getNoteExcerpt(note.body);
      btn.appendChild(excerpt);

      btn.addEventListener('click', () => {
        if (state.selectedNoteId === note.id) return;
        pruneBlankPendingNotes(note.id);
        state.selectedNoteId = note.id;
        renderNotes({ forceCloseLive: true });
      });
      listEl.appendChild(btn);
    });
  }

  syncSelectedNoteEditor(notes, { forceCloseLive });
}


function pruneBlankPendingNotes(excludeId = null) {
  const notes = state.character?.notes;
  if (!Array.isArray(notes) || notes.length === 0) return false;
  const before = notes.length;
  state.character.notes = notes.filter(n => n.id === excludeId || !(pendingNewEntries.has(n) && isBlankNoteEntry(n)));
  if (state.character.notes.length === before) return false;
  if (state.selectedNoteId && !state.character.notes.some(n => n.id === state.selectedNoteId)) {
    state.selectedNoteId = state.character.notes[0]?.id || null;
  }
  renderNotes({ forceCloseLive: true });
  syncDirtyAfterPrune();
  return true;
}

export {
  resetNotesUiState, openNoteByWikilink, renderNotesPrintList, renderNotes, pruneBlankPendingNotes
};
