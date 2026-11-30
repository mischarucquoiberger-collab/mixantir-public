import { createStandaloneApplication } from './standalone/application.js';
import { describeError } from './standalone/errors.js';
import { t } from './i18n/index.js';
import { PHOTON_SETTING as photonSetting } from './search/photonSetting.js';
import { bootGate } from './intro/gate.js';
import { reportBoot, reportFailure } from './intro/bootReport.js';
import { getAmbience, startMusic } from './audio/startMusic.js';
import { readSoundSettings } from './audio/soundSettings.js';
import { jarvisEnabled } from './jarvis/enabled.js';
import { JARVIS_LEVELS, JARVIS_TIMES } from './jarvis/timeline.js';
import { startJarvis } from './jarvis/start.js';
import { createOrbFrame } from './jarvis/orbFrame.js';
import { createVoicePlayer } from './jarvis/voicePlayer.js';
import { createSpeaker } from './jarvis/speaker.js';
import { useJarvisStore } from './ui/stores/jarvis.js';
import { applicationPinia } from './ui/vueRuntime.js';

let application;

// Jarvis (SPEC 24): the entrance three seconds after the app is shown, then
// the orb in the dock, answering in his own conversation, with his voice. One
// voice player serves the entrance and the speaker. Off (JARVIS_ENABLED or
// the server's status), nothing of him runs and the music keeps its old
// rules.
const jarvis = jarvisEnabled()
  ? startJarvis({
      window,
      document,
      store: useJarvisStore(applicationPinia()),
      createOrb: createOrbFrame,
      createVoice: createVoicePlayer,
      createSpeaker,
      getAmbience,
      fetch: (...args) => window.fetch(...args),
      settings: () => readSoundSettings(window),
    })
  : null;

// The app's music after the splash song (SPEC 23.2); with Jarvis, its bed at
// the mark (SPEC 24.3 point 5), once the server has said he is on.
startMusic(
  jarvis
    ? {
        window,
        jarvis: {
          on: true,
          markMs: JARVIS_TIMES.markMs,
          bed: JARVIS_LEVELS.bed,
          decided: jarvis.decided,
        },
      }
    : undefined,
);

// The opening's video holds the heavy start until it is over (src/intro/gate.js);
// without an opening this runs at once, as it always did.
bootGate(document, () => {
  try {
    application = createStandaloneApplication({
      googleApiKey: import.meta.env.GOOGLE_MAPS_API_KEY,
      cesiumToken: import.meta.env.CESIUM_ION_TOKEN,
      geospatial:
        photonSetting === undefined
          ? {}
          : { endpoints: { photon: photonSetting } },
      allowQaRegistration: import.meta.env.DEV,
    });
  } catch (error) {
    // The opening ends at once, so the failure is seen.
    reportFailure(document);
    throw error;
  }
  try {
    reportBoot(application, document);
  } catch {
    // The opening's report never keeps the app from starting.
  }

  application.start().catch((error) => {
    console.error('Mixantir initialization failed:', error);
    const loaderStatus = document.querySelector(
      '#loading-screen .loader-status',
    );
    loaderStatus.textContent = t('Error: {message}', {
      message: describeError(error),
    });
    loaderStatus.style.color = '#ff4444';
  });
});

export { application };
