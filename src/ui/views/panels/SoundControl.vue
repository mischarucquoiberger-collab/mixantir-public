<script setup>
import { onBeforeUnmount, onMounted, shallowRef } from 'vue';
import { t } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import {
  readSoundSettings,
  requestClick,
  SETTINGS_EVENT,
  writeSoundSetting,
} from '../../../audio/soundSettings.js';

// The sound control (SPEC 23.2, 24.3 point 9): a small round button beside
// the title that opens four switches, the app's music, the click sounds, the
// motion sounds and Jarvis's voice (off: his words only). Each is kept in
// localStorage and told to the page (src/audio/soundSettings.js); the music
// (src/audio/ambience.js), the click sound, the motion sound and Jarvis
// listen. Escape or a press outside closes it.
const settings = shallowRef(readSoundSettings(globalThis));
const open = shallowRef(false);
const root = shallowRef(null);
const popupId = 'sound-control-popup';

function onSettings(event) {
  const detail = event?.detail;
  if (detail && typeof detail.music === 'boolean')
    settings.value = {
      music: detail.music,
      clicks: detail.clicks !== false,
      motion: detail.motion !== false,
      jarvis: detail.jarvis !== false,
    };
}
function toggle(name) {
  settings.value = writeSoundSetting(globalThis, name, !settings.value[name]);
  // The CLICK SOUNDS switch sounds its own click in its new state: none as
  // it turns them off, one as it turns them on (data-click-sound="own":
  // src/audio/clickSound.js leaves its presses alone). The motion sounds and
  // Jarvis's voice make no sound at a press, so their switches, like the
  // music's, have the plain click of every button.
  if (name === 'clicks') requestClick(globalThis);
}
function onOutside(event) {
  if (open.value && root.value && !root.value.contains(event.target))
    open.value = false;
}
function onKeyDown(event) {
  if (event.key === 'Escape' && open.value) {
    open.value = false;
    root.value?.querySelector('.sound-control-button')?.focus?.();
    event.stopPropagation();
  }
}
onMounted(() => {
  globalThis.addEventListener?.(SETTINGS_EVENT, onSettings);
  globalThis.addEventListener?.('pointerdown', onOutside, true);
});
onBeforeUnmount(() => {
  globalThis.removeEventListener?.(SETTINGS_EVENT, onSettings);
  globalThis.removeEventListener?.('pointerdown', onOutside, true);
});
</script>

<template>
  <div id="sound-control" ref="root" class="sound-control" :class="{ 'is-open': open }" @keydown="onKeyDown">
    <UiButton class="sound-control-button" :aria-label="t('Sound')" :title="t('Sound')" aria-haspopup="true" :aria-expanded="String(open)" :aria-controls="popupId" :data-music="settings.music ? 'on' : 'off'" @click="open = !open">
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" /><path v-if="settings.music" d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.8a7.4 7.4 0 0 1 0 10.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /><path v-else d="M15.5 9.5l5 5M20.5 9.5l-5 5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /></svg>
    </UiButton>
    <div :id="popupId" class="sound-control-popup" role="group" :aria-label="t('Sound')" :hidden="!open">
      <UiButton class="sound-control-switch" data-sound-switch="music" :pressed="settings.music" @click="toggle('music')">{{ settings.music ? t('MUSIC ON') : t('MUSIC OFF') }}</UiButton>
      <UiButton class="sound-control-switch" data-sound-switch="clicks" data-click-sound="own" :pressed="settings.clicks" @click="toggle('clicks')">{{ settings.clicks ? t('CLICK SOUNDS ON') : t('CLICK SOUNDS OFF') }}</UiButton>
      <UiButton class="sound-control-switch" data-sound-switch="motion" :pressed="settings.motion" @click="toggle('motion')">{{ settings.motion ? t('MOTION SOUNDS ON') : t('MOTION SOUNDS OFF') }}</UiButton>
      <UiButton class="sound-control-switch" data-sound-switch="jarvis" :pressed="settings.jarvis" @click="toggle('jarvis')">{{ settings.jarvis ? t('JARVIS VOICE ON') : t('JARVIS VOICE OFF') }}</UiButton>
    </div>
  </div>
</template>

<style>
/* Beside the title, out of the flow: no other control moves. */
#sound-control {
  position: absolute;
  top: 6px;
  inset-inline-start: calc(100% + 14px);
  pointer-events: auto;
  width: max-content;
}
#sound-control .sound-control-button {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid var(--glass-border);
  background: var(--glass-bg);
  color: var(--text-secondary);
  cursor: pointer;
  transition:
    color var(--transition-fast),
    border-color var(--transition-fast),
    background var(--transition-fast);
}
#sound-control .sound-control-button svg {
  width: 16px;
  height: 16px;
}
#sound-control .sound-control-button:hover,
#sound-control.is-open .sound-control-button {
  color: var(--accent);
  border-color: var(--glass-border-hover);
}
#sound-control .sound-control-button:focus-visible,
#sound-control .sound-control-switch:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
#sound-control .sound-control-popup {
  position: absolute;
  top: 34px;
  inset-inline-start: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border: 1px solid var(--glass-border);
  border-radius: var(--btn-radius);
  background: var(--glass-bg);
  backdrop-filter: blur(12px);
  z-index: 120;
}
#sound-control .sound-control-popup[hidden] {
  display: none;
}
#sound-control .sound-control-switch {
  min-width: 150px;
  padding: 7px 10px;
  border: 1px solid var(--glass-border);
  border-radius: 8px;
  background: transparent;
  color: var(--text-dim);
  font-family: var(--font-mono);
  font-size: var(--dock-label-font-size);
  letter-spacing: var(--dock-label-letter-spacing);
  text-align: start;
  cursor: pointer;
  transition:
    color var(--transition-fast),
    border-color var(--transition-fast),
    background var(--transition-fast);
}
#sound-control .sound-control-switch[aria-pressed='true'] {
  color: var(--accent);
  border-color: var(--accent-dim);
  background: var(--accent-dim);
}
</style>
