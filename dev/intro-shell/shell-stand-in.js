/*
 * A stand-in for the Mac app's shell, for the overlay page in a browser
 * (development only). It gives the page window.mxIntroHost, as the
 * overlay's preload does in the app, and plays the shell's part:
 * - it answers `hello` with `init` and `first-frame` with `play`;
 * - after `video-done` it plays a timeline of start stages by itself, and
 *   after an `init` with a later phase (a reload) it plays it at once, as
 *   the shell replays the stages so far after every init;
 * - it records every message the page sent and every command it gave.
 * Address switches:
 *   ?mode=video|loading      init's mode (default video)
 *   ?sound=1|0               init's sound (default 1; the browser may still
 *                            refuse sound without a click)
 *   ?phase=wait|play|logo|finale   init's phase (default wait)
 *   ?finale=light|dark       init's finale tone (default light)
 *   ?song=plain              init's songEffects and songContinues false
 *                            (the shell's intro-settings.json switches)
 *   ?auto=0                  answer nothing: a test drives everything
 *   ?timeline=normal|fast|none     the stages after video-done (default normal)
 * For tests and the console, a development-only global:
 *   mxShellStandIn.sent        [{ name, detail, at }] messages from the page
 *   mxShellStandIn.commands    [{ command, at }] commands given to the page
 *   mxShellStandIn.command(c)  give the page any command
 *   mxShellStandIn.playTimeline([[stage, ms], ...])
 */
(function () {
  'use strict';
  var params = new URLSearchParams(window.location.search);
  var options = {
    mode: params.get('mode') === 'loading' ? 'loading' : 'video',
    sound: params.get('sound') !== '0',
    phase: params.get('phase') || 'wait',
    finale: params.get('finale') === 'dark' ? 'dark' : 'light',
    song: params.get('song') !== 'plain',
    auto: params.get('auto') !== '0',
    timeline: params.get('timeline') || 'normal',
  };
  var TIMELINES = {
    // Milliseconds after video-done, roughly as a warm start of the app.
    normal: [
      ['server', 0],
      ['page', 60],
      ['boot', 1600],
      ['scene', 1620],
      ['viewer', 1640],
      ['tiles', 2100],
      ['systems', 2250],
      ['controls', 2600],
      ['data', 2650],
      ['tools', 2700],
      ['ready', 2750],
      ['uncovered', 3750],
      ['settled', 4300],
    ],
    fast: [
      ['server', 0],
      ['page', 20],
      ['boot', 200],
      ['ready', 400],
      ['uncovered', 500],
      ['settled', 600],
    ],
    none: [],
  };
  var sent = [];
  var commands = [];
  var listeners = [];
  var timers = [];

  function command(value) {
    commands.push({ command: value, at: Math.round(performance.now()) });
    for (var i = 0; i < listeners.length; i += 1) listeners[i](value);
  }
  function later(value, ms) {
    timers.push(
      window.setTimeout(function () {
        command(value);
      }, ms || 0),
    );
  }
  // Only the timelines named here (?timeline=constructor is none of them).
  function timelineOf(name) {
    return Object.prototype.hasOwnProperty.call(TIMELINES, name)
      ? TIMELINES[name]
      : TIMELINES.normal;
  }
  function playTimeline(list) {
    for (var i = 0; i < list.length; i += 1)
      later({ type: 'stage', stage: list[i][0] }, list[i][1]);
  }

  window.mxIntroHost = {
    send: function (name, detail) {
      sent.push({
        name: name,
        detail: detail,
        at: Math.round(performance.now()),
      });
      if (!options.auto) return;
      if (name === 'hello') {
        later({
          type: 'init',
          mode: options.mode,
          sound: options.sound,
          phase: options.phase,
          finale: options.finale,
          songEffects: options.song,
          songContinues: options.song,
        });
        if (options.phase !== 'wait')
          playTimeline(timelineOf(options.timeline));
      }
      if (name === 'first-frame' && options.phase === 'wait')
        later({ type: 'play' });
      if (name === 'video-done') playTimeline(timelineOf(options.timeline));
    },
    onCommand: function (callback) {
      listeners.push(callback);
    },
  };

  Object.defineProperty(window, 'mxShellStandIn', {
    value: {
      options: options,
      sent: sent,
      commands: commands,
      command: command,
      playTimeline: playTimeline,
      timelines: TIMELINES,
    },
  });
})();
