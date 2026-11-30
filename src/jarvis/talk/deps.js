/**
 * What the owner's talk needs from the app (src/jarvis/start.js passes it to
 * mountTalk): the store's face, the omnibar's rows engine, the voice
 * controls and their view, the translator and its locale event, his caption,
 * and the page's brief notice (src/ui/toast.js, the one the scene chrome
 * shows) for the one sentence of the last resort.
 */
import { onLocaleChange, t } from '../../i18n/index.js';
import { mountCaption } from '../snapshot/shell/caption.js';
import { useOmnibarStore } from '../../ui/stores/omnibar.js';
import { useVoiceStore } from '../../ui/stores/voice.js';
import { createToast } from '../../ui/toast.js';
import { applicationPinia } from '../../ui/vueRuntime.js';
import { createStoreFace } from './face.js';

/**
 * How long the last resort's sentence stays: a whole sentence to read, so
 * longer than the scene's own two-second toasts.
 */
export const NOTICE_MS = 6000;

/** @param {object} store The Pinia store "jarvis". */
export function appTalk(store) {
  const pinia = applicationPinia();
  const omnibar = useOmnibarStore(pinia);
  const voice = useVoiceStore(pinia);
  let toast = null;
  return {
    face: createStoreFace(store),
    omnibar,
    controls: () => voice.controls ?? null,
    voiceView: () => voice.view ?? null,
    watchVoice: (fn) => voice.$subscribe(() => fn(), { detached: true }),
    t,
    onLocale: (fn) => onLocaleChange(fn),
    mountCaption,
    notice: (text) => {
      toast ??= createToast({ durationMs: NOTICE_MS });
      toast.show(text);
    },
  };
}
