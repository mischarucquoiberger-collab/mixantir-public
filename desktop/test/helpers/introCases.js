// Tables shared by the overlay tests.

/** argv -> data-mx-shell: core/introMessages.js and the app preload agree. */
export const SHELL_ARGUMENT_CASES = Object.freeze([
  [[], 'off'],
  [['--mx-shell=overlay'], 'overlay'],
  [['/x/Electron', '--type=renderer', '--mx-shell=page'], 'page'],
  [['--mx-shell=off'], 'off'],
  [['--mx-shell=gone'], 'off'],
  [['--mx-shell='], 'off'],
  [['--mx-shell=OVERLAY'], 'off'],
  [['--mx-shell=overlay', '--mx-shell=page'], 'page'],
  [['--mx-shell=page', '--mx-shell=bogus'], 'off'],
  [['--mx-shellx=overlay'], 'off'],
  [['mx-shell=overlay'], 'off'],
]);
