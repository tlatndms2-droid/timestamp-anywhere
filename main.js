const { Plugin, MarkdownView, WorkspaceLeaf } = require('obsidian');
const { EditorView } = require('@codemirror/view');

const COMMAND_ID = 'media-extended:insert-timestamp-plain';
const URL_SCHEME = /^[a-z][a-z0-9+\-.]*:/i;
// 글을 쓰는 곳이 아니라 이름·검색어를 넣는 곳. <input>은 종류와 상관없이 뺀다.
const EXCLUDED = '.inline-title, .view-header-title, .nav-file-title, .tree-item-self, .canvas-group-label, .workspace-tab-header, .prompt, .metadata-container';

function deepActiveElement() {
  let el = activeDocument.activeElement;
  // 캔버스 카드 편집기는 iframe 안에 있다.
  while (el?.tagName === 'IFRAME' && el.contentDocument?.activeElement) el = el.contentDocument.activeElement;
  return el;
}

function findPrototypeWith(object, method) {
  let proto = object;
  while (proto && !Object.hasOwn(proto, method)) proto = Object.getPrototypeOf(proto);
  return proto;
}

/** Media Extended가 쓰는 Editor 메서드만 흉내 낸다. 위치는 { line: 0, ch: 글자 위치 }로만 주고받는다. */
function minimalEditor({ from, to, selected, insert }) {
  return {
    getSelection: () => selected,
    getCursor: (side) => ({ line: 0, ch: side === 'from' ? from : to }),
    posToOffset: (pos) => pos.ch,
    offsetToPos: (ch) => ({ line: 0, ch }),
    replaceRange: (text, start) => insert(text, start.ch, start.ch),
    replaceSelection: (text) => insert(text, from, to),
    setCursor: () => {},
  };
}

function codeMirrorEditor(view) {
  const { from, to } = view.state.selection.main;
  return minimalEditor({
    from, to, selected: view.state.sliceDoc(from, to),
    insert: (text, start, end) => view.dispatch({ changes: { from: start, to: end, insert: text }, selection: { anchor: start + text.length }, userEvent: 'input' }),
  });
}

function textareaEditor(el) {
  const from = el.selectionStart, to = el.selectionEnd;
  return minimalEditor({
    from, to, selected: el.value.slice(from, to),
    insert: (text, start, end) => {
      el.focus();
      el.setSelectionRange(start, end);
      // execCommand여야 실행 취소와 input 이벤트(자동 저장)가 사람이 친 것과 같게 남는다.
      el.ownerDocument.execCommand('insertText', false, text);
    },
  });
}

function contentEditableEditor(el) {
  const selection = el.ownerDocument.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0).cloneRange();
  return minimalEditor({
    from: 0, to: 1, selected: '',
    insert: (text, side) => {
      el.focus();
      range.collapse(side === 0);
      selection.removeAllRanges();
      selection.addRange(range);
      el.ownerDocument.execCommand('insertText', false, text);
    },
  });
}

module.exports = class TimestampAnywhere extends Plugin {
  onload() {
    this.app.workspace.onLayoutReady(async () => {
      await this.enableMediaLinkPatch();
      this.guardLinksWithoutFile();
      this.patchTimestampCommand();
    });
  }

  /** Media Extended에게만 잠깐 보이는 노트 탭을 건넨다. */
  withMarkdownLeaf(leaf, run) {
    const workspace = this.app.workspace;
    const original = workspace.getLeavesOfType;
    workspace.getLeavesOfType = function (type) { return type === 'markdown' ? [leaf] : original.call(this, type); };
    try { return run(); } finally { delete workspace.getLeavesOfType; }
  }

  /** Media Extended는 노트 탭이 한 번 열려야 편집기 링크 패치를 켠다. 화면에 없는 노트 편집기를 보여 줘 미리 켠다. */
  async enableMediaLinkPatch() {
    const leaf = new WorkspaceLeaf(this.app);
    const view = new MarkdownView(leaf);
    this.editorPrototype = findPrototypeWith(view.editMode, 'triggerClickableToken');
    const before = this.editorPrototype.triggerClickableToken;
    this.withMarkdownLeaf({ isDeferred: false, view }, () => this.app.workspace.trigger('layout-change'));
    for (let i = 0; i < 20 && this.editorPrototype.triggerClickableToken === before; i++) await sleep(50);
  }

  /** Media Extended의 패치는 파일이 없는 편집기(글 카드)에서 내부 링크를 누르면 오류가 난다. 그 경우만 직접 연다. */
  guardLinksWithoutFile() {
    const { app, editorPrototype } = this;
    const next = editorPrototype.triggerClickableToken;
    const guarded = function (token, newLeaf, ...rest) {
      const internal = token.type === 'internal-link' || (token.type === 'external-link' && !URL_SCHEME.test(token.text));
      if (internal && !this.file) return app.workspace.openLinkText(token.text, app.workspace.getActiveFile()?.path ?? '', newLeaf);
      return next.call(this, token, newLeaf, ...rest);
    };
    editorPrototype.triggerClickableToken = guarded;
    this.register(() => { if (editorPrototype.triggerClickableToken === guarded) editorPrototype.triggerClickableToken = next; });
  }

  patchTimestampCommand() {
    const command = this.app.commands.commands[COMMAND_ID];
    if (!command) { console.error('Timestamp Anywhere: Media Extended 명령을 찾지 못했습니다.'); return; }
    const original = command.checkCallback;
    const patched = (checking) => {
      const target = this.findTarget();
      if (!target) return original.call(command, checking);
      const view = { file: target.file, editor: target.editor, getMode: () => 'source' };
      const leaf = { isDeferred: false, isVisible: () => true, activeTime: Infinity, view };
      return this.withMarkdownLeaf(leaf, () => original.call(command, checking));
    };
    command.checkCallback = patched;
    this.register(() => { if (command.checkCallback === patched) command.checkCallback = original; });
  }

  findTarget() {
    const el = deepActiveElement();
    if (!el || el.tagName === 'INPUT' || el.closest(EXCLUDED)) return null;
    const active = this.app.workspace.activeEditor;
    const file = active?.file ?? this.app.workspace.getActiveFile() ?? { path: '' };
    const editor = this.editorFor(el, active?.editor);
    return editor && { file, editor };
  }

  editorFor(el, activeEditor) {
    if (el.closest('.cm-content')) {
      const view = EditorView.findFromDOM(el);
      if (!view) return null;
      return activeEditor?.cm === view ? activeEditor : codeMirrorEditor(view);
    }
    if (el.tagName === 'TEXTAREA') return el.readOnly || el.disabled ? null : textareaEditor(el);
    return el.isContentEditable ? contentEditableEditor(el) : null;
  }
};
