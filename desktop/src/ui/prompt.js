// The one-field text sheet (T12). Classic script (F13); the only way out of
// this page is window.gevPrompt (promptPreload.cjs).
(function () {
  'use strict';

  var form = document.getElementById('sheet');
  var field = form.querySelector('[data-role="value"]');
  var error = form.querySelector('[data-role="error"]');
  var bridge = window.gevPrompt;

  function cancel() {
    if (bridge) bridge.cancel();
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (bridge) bridge.submit(field.value);
  });
  form
    .querySelector('[data-action="cancel"]')
    .addEventListener('click', cancel);
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
    }
  });
  field.addEventListener('input', function () {
    error.hidden = true;
  });

  if (!bridge) return;
  bridge.onInit(function (init) {
    form.querySelector('[data-role="title"]').textContent = init.title || '';
    form.querySelector('[data-role="message"]').textContent =
      init.message || '';
    form.querySelector('[data-action="ok"]').textContent = init.okLabel || 'OK';
    document.title = init.title || document.title;
    field.value = init.defaultValue || '';
    field.focus();
    field.select();
  });
  bridge.onError(function (message) {
    error.textContent = message;
    error.hidden = false;
    field.focus();
    field.select();
  });
})();
