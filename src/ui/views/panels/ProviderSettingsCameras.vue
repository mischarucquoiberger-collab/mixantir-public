<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { vFieldValue } from '../../rail/fieldValue.js';
import { useProviderSettingsStore } from '../../stores/providerSettings.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

// CAMERA SOURCES, under Provider Settings' key rows: the camera source keys
// (CAMERA_KEY_SETUP_KEYS in src/keySetupCore.mjs), closed by default. The key
// setup owner (src/keySetup.js) presents the section; the first time it opens
// the owner asks /api/cctv/status once, and each row then says what the
// camera server reports for its pack (`key.live`). A row otherwise behaves
// like a provider row: paste to save, REMOVE for a key this app saved.
const { view, controls } = storeToRefs(useProviderSettingsStore());
const removeTitle = (title) =>
  t("Remove {title} from this app's saved keys", { title });
</script>

<template>
  <section v-if="view?.cameras?.available" class="key-setup-cameras" data-key-setup-cameras :data-open="String(Boolean(view.cameras.open))">
    <UiButton class="key-setup-cameras-toggle" data-key-setup-cameras-toggle :aria-expanded="String(Boolean(view.cameras.open))" aria-controls="key-setup-camera-rows" @click="controls?.toggleCameras()">
      <UiIcon class="key-setup-cameras-chevron" name="chevron_right" :size="null" />
      <strong class="key-setup-cameras-title">{{ t('CAMERA SOURCES') }}</strong>
      <span class="key-setup-cameras-summary" data-key-setup-cameras-summary>{{ view.cameras.summary }}</span>
    </UiButton>
    <div id="key-setup-camera-rows" class="key-setup-camera-rows" data-key-setup-camera-rows :hidden="!view.cameras.open">
      <template v-if="view.cameras.open">
        <section v-for="key in view.cameras.rows" :key="`${key.id}:${view.generation}`" class="key-setup-row key-setup-camera-row" :data-camera-key-id="key.id" :data-pack="key.pack" :data-set="String(key.set)" :data-managed="key.managed || undefined">
          <div class="key-setup-row-head">
            <span class="key-setup-led" aria-hidden="true"></span>
            <strong>{{ key.title }}</strong>
            <span class="key-setup-tier" :title="key.tierTitle">{{ key.tierDot }}</span>
            <span v-if="key.live" class="key-setup-camera-state" :data-camera-state="key.live.code">{{ key.live.text }}</span>
            <span v-if="key.external" class="key-setup-external" :title="t('Supplied by your environment, Keychain, or launcher — change it where it was set')">{{ t('configured externally') }}</span>
            <a class="key-setup-get" :href="key.getUrl" target="_blank" rel="noopener noreferrer">{{ key.set ? t('MANAGE ↗') : t('GET KEY ↗') }}</a>
          </div>
          <p class="key-setup-unlocks">{{ key.unlocks }}</p>
          <div v-if="!key.external" class="key-setup-fields">
            <input v-for="envVar in key.envVars" :key="envVar" type="password" autocomplete="off" spellcheck="false" :data-env-var="envVar" :aria-label="envVar" :placeholder="key.set ? t('{envVar} saved — paste to replace', { envVar }) : t('paste {envVar}', { envVar })" v-field-value="view.fields[envVar] ?? ''" @input="controls?.setField(envVar, $event.target.value)" />
            <UiButton v-if="key.managed === 'file'" class="key-setup-remove" :data-key-setup-remove="JSON.stringify(key.envVars)" :title="removeTitle(key.title)" @click="controls?.remove(key.envVars)">{{ t('REMOVE') }}</UiButton>
          </div>
        </section>
      </template>
    </div>
  </section>
</template>
