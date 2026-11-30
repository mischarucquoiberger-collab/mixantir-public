// The launcher page: splash, error screen (T12) and the server log view
// (T16, its own window). Classic script (F13); the only way out of this page
// is window.gevLauncher (launcherPreload.cjs).
(function () {
  'use strict';

  var LABELS = {
    retry: 'Try Again',
    'choose-folder': 'Choose Folder…',
    'open-logs': 'Open Logs Folder',
    'open-project': 'Open Project Folder',
    'open-privacy-settings': 'Open Privacy Settings',
    'open-in-browser': 'Open in Browser',
    quit: 'Quit',
  };
  var PRIMARY = { retry: true, 'choose-folder': true };
  var LOG_TITLE = 'Server Log';
  var LOG_EMPTY = 'The server has not printed anything yet.';
  // The log view follows new lines while it is scrolled to (near) the end;
  // a reader who scrolled up keeps their place. Whether it follows is set
  // only by scrolling: a smaller window moves the end away without a scroll.
  var FOLLOW_SLACK_PX = 24;

  var root = document.getElementById('launcher');
  var log = root.querySelector('[data-role="log"]');
  var current = null;
  var ticker = null;
  var following = true;
  // A state that arrived while the reader was selecting text in the log.
  var held = null;

  function part(role) {
    return root.querySelector('[data-role="' + role + '"]');
  }

  function setText(role, text) {
    var element = part(role);
    var value = typeof text === 'string' ? text : '';
    element.textContent = value;
    element.hidden = value === '';
  }

  function tick() {
    var element = part('elapsed');
    if (!current || current.view !== 'starting' || !current.startedAt) {
      element.hidden = true;
      return;
    }
    var seconds = Math.floor((Date.now() - current.startedAt) / 1000);
    element.textContent = seconds + ' s';
    element.hidden = seconds < 2;
  }

  function buttons(actions) {
    var box = part('actions');
    var focused =
      document.activeElement && document.activeElement.dataset
        ? document.activeElement.dataset.action
        : null;
    box.textContent = '';
    actions.forEach(function (name) {
      if (!Object.prototype.hasOwnProperty.call(LABELS, name)) return;
      var button = document.createElement('button');
      button.type = 'button';
      button.dataset.action = name;
      button.textContent = LABELS[name];
      if (PRIMARY[name]) button.className = 'primary';
      box.appendChild(button);
      if (name === focused) button.focus();
    });
  }

  function atEnd() {
    return (
      log.scrollHeight - log.scrollTop - log.clientHeight <= FOLLOW_SLACK_PX
    );
  }

  function pinToEnd() {
    if (!log.hidden) log.scrollTop = log.scrollHeight;
  }

  /** True while a selection (not just a caret) starts or ends in the log. */
  function selectingInLog() {
    var selection = window.getSelection ? window.getSelection() : null;
    if (!selection || selection.isCollapsed || selection.rangeCount === 0)
      return false;
    return (
      log.contains(selection.anchorNode) || log.contains(selection.focusNode)
    );
  }

  function render(state) {
    if (!state || typeof state !== 'object') return;
    // Replacing the text would clear what the reader is selecting to copy:
    // keep the newest state until the selection is gone.
    if (state.view === 'log' && selectingInLog()) {
      held = state;
      return;
    }
    held = null;
    current = state;
    var view =
      state.view === 'error' || state.view === 'log' ? state.view : 'starting';
    root.dataset.view = view;
    var isLog = view === 'log';
    var failure = view === 'error' && state.failure ? state.failure : null;
    var appName = state.app && state.app.name ? state.app.name : 'Mixantir';
    var lines = Array.isArray(state.logTail) ? state.logTail : [];

    part('title').textContent = failure
      ? failure.title
      : isLog
        ? LOG_TITLE
        : appName;
    var status = '';
    if (view === 'starting') status = state.status;
    else if (isLog && lines.length === 0) status = LOG_EMPTY;
    setText('status', status);
    setText('body', failure ? failure.body : '');
    setText('hint', view === 'starting' ? state.hint : '');
    setText('notice', state.notice);

    var text = lines.join('\n');
    if (log.textContent !== text) log.textContent = text;
    log.hidden = lines.length === 0;
    if (!isLog || following) pinToEnd();

    if (failure) buttons(Array.isArray(failure.actions) ? failure.actions : []);
    else buttons(view === 'starting' && state.hint ? ['quit'] : []);

    document.title = failure
      ? failure.title
      : isLog
        ? LOG_TITLE + ' — ' + appName
        : appName;
    tick();
  }

  root.addEventListener('click', function (event) {
    var target =
      event.target && event.target.closest
        ? event.target.closest('button[data-action]')
        : null;
    if (target && window.gevLauncher)
      window.gevLauncher.action(target.dataset.action);
  });

  log.addEventListener('scroll', function () {
    following = atEnd();
  });
  // While following, a resize keeps the end in view.
  var onResize = function () {
    if (following) pinToEnd();
  };
  window.addEventListener('resize', onResize);
  if (typeof window.ResizeObserver === 'function') {
    new window.ResizeObserver(onResize).observe(log);
  }
  document.addEventListener('selectionchange', function () {
    if (held && !selectingInLog()) render(held);
  });

  ticker = setInterval(tick, 500);
  window.addEventListener('unload', function () {
    clearInterval(ticker);
  });

  if (window.gevLauncher) window.gevLauncher.onState(render);
})();
