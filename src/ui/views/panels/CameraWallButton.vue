<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useCameraWallStore } from '../../stores/cameraWall.js';
import { useCctvStore } from '../../stores/cctv.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

// The LIVE pill at the end of the top-center globe actions: a green dot and
// the word LIVE, which opens the camera wall. While the camera patrol (FOLLOW
// THE SUN) runs it reads STOP and stops it. Its own component, so the globe
// actions keep their counted buttons and glyphs; it renders nothing until
// the shell connects the wall's commands. A phone shows the camera glyph in
// place of the word (camera-wall.css).
const { controls, patrol, patrolControls, view } = storeToRefs(useCameraWallStore());
const { view: cctvView } = storeToRefs(useCctvStore());
const running = computed(
  () => Boolean(patrol.value?.running) && Boolean(patrolControls.value),
);
// LIVE only in front of a wall of playing video (SPEC 22.5): the open wall's
// own mode, else the camera panel's LIVE ONLY (on until it says otherwise).
// With LIVE ONLY off the wall is the still wall (WORLD CAMERAS) and the pill
// says CCTV, the camera panel's own name, without the green live dot or
// the green rim (SPEC 22.9): green only in front of live video.
const live = computed(() => {
  const mode = view.value?.mode;
  if (mode === 'live' || mode === 'world') return mode === 'live';
  return cctvView.value?.liveOnly?.active !== false;
});
const onClick = () => {
  if (running.value) patrolControls.value?.stop();
  else controls.value?.open();
};
</script>

<template>
<UiButton v-if="controls" id="camera-wall-open" class="camera-wall-pill" :data-running="running ? 'true' : undefined" :data-live="live ? 'true' : undefined" :label="running ? t('STOP') : live ? t('LIVE CAMERAS') : t('WORLD CAMERAS')" :aria-haspopup="running ? undefined : 'dialog'" @click="onClick">
  <span v-if="running || live" class="camera-wall-pill__dot" aria-hidden="true"></span>
  <UiIcon class="camera-wall-pill__icon" name="videocam" :size="null" />
  <span class="camera-wall-pill__word">{{ running ? t('STOP') : live ? t('LIVE') : t('CCTV') }}</span>
</UiButton>
</template>
