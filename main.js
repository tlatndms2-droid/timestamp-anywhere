const { Keymap, Plugin, MarkdownView, WorkspaceLeaf } = require('obsidian');
const { EditorView } = require('@codemirror/view');

const MEDIA_VIEW_TYPE = 'mx-file';
const SEEK_SECONDS = 5;
const VOLUME_STEP = 0.05;

const COMMAND_ID = 'media-extended:insert-timestamp-plain';
const URL_SCHEME = /^[a-z][a-z0-9+\-.]*:/i;
// 글을 쓰는 곳이 아니라 이름·검색어를 넣는 곳. <input>은 종류와 상관없이 뺀다.
const EXCLUDED = '.inline-title, .view-header-title, .nav-file-title, .tree-item-self, .canvas-group-label, .workspace-tab-header, .prompt, .metadata-container';

// 영상 플레이어에서 누르거나 끌어 쓰는 부분. 영상 화면은 넣지 않아 그대로 잡고 카드를 옮길 수 있다.
const PLAYER_CONTROLS = '.mx-player button, .mx-player input, .mx-player [role="slider"], .mx-player [role^="menu"]';

/** 플레이어는 shadow DOM 안에 있어 event.target 대신 지나온 요소를 모두 본다. */
function isOnPlayerControl(event) {
  return event.composedPath().some((el) => el instanceof Element && el.matches(PLAYER_CONTROLS));
}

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

/** 영상의 가로÷세로. 소리만 있거나 읽지 못하면 0. */
function readVideoRatio(url) {
  return new Promise((resolve) => {
    const video = createEl('video');
    const finish = (ratio) => { video.removeAttribute('src'); video.load(); resolve(ratio); };
    video.preload = 'metadata';
    video.onloadedmetadata = () => finish(video.videoHeight ? video.videoWidth / video.videoHeight : 0);
    video.onerror = () => resolve(0);
    video.src = url;
  });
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
      this.patchTimestampCommand();
      this.listenForLabelClicks(document);
      this.registerEvent(this.app.workspace.on('window-open', (_, win) => this.listenForLabelClicks(win.document)));
      this.patchCanvas();
      // 영상 카드가 하나도 없던 캔버스는 첫 카드가 저장될 때 패치한다.
      this.registerEvent(this.app.workspace.on('layout-change', () => this.patchCanvas()));
      this.registerEvent(this.app.vault.on('modify', (file) => { if (file.extension === 'canvas') this.patchCanvas(); }));
      // 기다리는 일이 있으므로 나머지 기능을 붙인 뒤 마지막에 한다.
      await this.enableMediaLinkPatch();
      if (this._loaded) this.guardLinksWithoutFile();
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

  /** 원본을 감싼다. 끌 때, 그 뒤에 다른 플러그인이 또 감싸지 않았으면 원래대로 돌린다. */
  wrapMethod(proto, name, wrap) {
    const original = proto[name];
    const wrapped = wrap(original);
    proto[name] = wrapped;
    this.register(() => { if (proto[name] === wrapped) proto[name] = original; });
  }

  isMediaFile(file) {
    return !!file && this.app.viewRegistry.typeByExtension[file.extension] === MEDIA_VIEW_TYPE;
  }

  patchCanvas() {
    for (const leaf of this.app.workspace.getLeavesOfType('canvas')) {
      const canvas = leaf.view.canvas;
      if (!canvas) continue;
      if (!this.arrowKeysPatched) {
        this.arrowKeysPatched = true;
        this.patchArrowKeys(findPrototypeWith(canvas, 'nudgeSelection'));
      }
      const fileNode = [...canvas.nodes.values()].find((node) => findPrototypeWith(node, 'initFile'));
      if (!fileNode || this.fileNodePatched) continue;
      this.fileNodePatched = true;
      this.patchFileNode(findPrototypeWith(fileNode, 'initFile'));
      this.fitLoadedCards();
    }
  }

  patchFileNode(proto) {
    const plugin = this;
    // 플레이어는 카드가 화면에 보일 때 render 안에서 만들어진다. 새 플레이어마다 한 번만 맞춘다.
    const fitted = new WeakSet();
    this.wrapMethod(proto, 'render', (original) => function (...args) {
      original.apply(this, args);
      if (!this.child || fitted.has(this.child)) return;
      fitted.add(this.child);
      void plugin.fitCardToVideo(this);
    });
    // 이미 만들어진 카드는 자기 함수를 묶어 두었지만, 부모 함수는 누를 때마다 찾으므로 부모 쪽을 감싼다.
    const parent = findPrototypeWith(Object.getPrototypeOf(proto), 'onPointerdown');
    this.wrapMethod(parent, 'onPointerdown', (original) => function (event) {
      if (!isOnPlayerControl(event)) original.call(this, event);
    });
  }

  /** 카드는 만들어질 때 이름 클릭 함수를 묶어 두므로, 함수를 바꾸는 대신 클릭을 먼저 받는다. */
  listenForLabelClicks(doc) {
    let pressed = null;
    this.registerDomEvent(doc, 'pointerdown', (event) => { pressed = event; }, { capture: true });
    const handle = (event) => {
      const label = event.target.closest?.('.canvas-node-label');
      const node = label && this.findCanvasNode((candidate) => candidate.labelEl === label);
      if (!node || !this.isMediaFile(node.file)) return;
      event.stopPropagation();
      // 이름을 잡고 카드를 옮긴 것과, 더블클릭의 두 번째 클릭은 열기로 보지 않는다.
      const dragged = pressed && Math.hypot(event.clientX - pressed.clientX, event.clientY - pressed.clientY) > 5;
      if (event.type === 'click' && event.detail <= 1 && !dragged) this.openMedia(node.file, node.canvas.view.file, event);
    };
    this.registerDomEvent(doc, 'click', handle, { capture: true });
    this.registerDomEvent(doc, 'dblclick', handle, { capture: true });
  }

  findCanvasNode(matches) {
    for (const leaf of this.app.workspace.getLeavesOfType('canvas')) {
      for (const node of leaf.view.canvas?.nodes.values() ?? []) if (matches(node)) return node;
    }
    return null;
  }

  /** 노트의 내부 링크를 누른 것과 같은 길로 열어 Media Extended의 Link behavior 설정을 따르게 한다. */
  openMedia(file, canvasFile, event) {
    const source = { app: this.app, file: canvasFile };
    this.editorPrototype.triggerClickableToken.call(source, { type: 'internal-link', text: file.path }, Keymap.isModEvent(event));
  }

  fitLoadedCards() {
    for (const leaf of this.app.workspace.getLeavesOfType('canvas')) {
      for (const node of leaf.view.canvas?.nodes.values() ?? []) if (node.child) void this.fitCardToVideo(node);
    }
  }

  /** Obsidian은 원래 영상 카드를 비율에 맞추지만, Media Extended가 플레이어를 바꾸면 그 단계가 빠진다. 같은 규칙으로 맞춘다. */
  async fitCardToVideo(node) {
    const { file, canvas } = node;
    if (!this.isMediaFile(file)) return;
    const ratio = await readVideoRatio(this.app.vault.getResourcePath(file));
    if (!ratio || node.file !== file || node.destroyed || !this._loaded) return;
    node.aspectRatio = ratio;
    const width = Math.min(node.width, node.height * ratio);
    const height = Math.min(node.height, node.width / ratio);
    // 저장할 때 크기가 정수로 바뀌므로 1px 차이는 맞는 것으로 본다. 아니면 열 때마다 다시 저장한다.
    if (node.width - width <= 1 && node.height - height <= 1) return;
    node.resize({ width, height });
    canvas.overrideHistory();
    if (!canvas.readonly) canvas.requestSave();
  }

  patchArrowKeys(proto) {
    this.wrapMethod(proto, 'nudgeSelection', (original) => function (event, direction) {
      const playing = [...this.selection].map((node) => node.child?.service?.player).filter((player) => player && !player.paused);
      if (!playing.length) return original.call(this, event, direction);
      for (const player of playing) {
        if (direction === 'left') player.currentTime = Math.max(0, player.currentTime - SEEK_SECONDS);
        if (direction === 'right') player.currentTime = Math.min(player.duration, player.currentTime + SEEK_SECONDS);
        if (direction === 'down') player.volume = Math.max(0, player.volume - VOLUME_STEP);
        if (direction === 'up') player.volume = Math.min(1, player.volume + VOLUME_STEP);
      }
    });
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
