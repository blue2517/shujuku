<template>
  <div class="acu-viz-placement">
    <h3 class="acu-viz-placement__title">{{ title }}</h3>
    <p v-if="hint" class="acu-viz-placement__hint">{{ hint }}</p>
    <div class="acu-viz-placement__grid">
      <AcuFormRow label="位置">
        <AcuSelect
          :model-value="positionType"
          :options="options"
          @update:model-value="onPositionTypeChange"
        />
      </AcuFormRow>
      <AcuFormRow label="身份">
        <AcuSelect
          :model-value="depthRole"
          :options="roleOptions"
          :disabled="!isAtDepth"
          @update:model-value="onDepthRoleChange"
        />
      </AcuFormRow>
      <AcuFormRow label="Depth">
        <AcuInput
          class="acu-viz-placement__number"
          type="number"
          :model-value="placement.depth"
          :disabled="!isAtDepth"
          :step="1"
          @update:model-value="value => updateField('depth', value)"
        />
      </AcuFormRow>
      <AcuFormRow label="Order">
        <AcuInput
          class="acu-viz-placement__number"
          type="number"
          :model-value="placement.order"
          :min="1"
          :step="1"
          @update:model-value="value => updateField('order', value)"
        />
      </AcuFormRow>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import AcuFormRow from '../../components/_lib/AcuFormRow.vue';
import AcuInput from '../../components/_lib/AcuInput.vue';
import AcuSelect from '../../components/_lib/AcuSelect.vue';
import {
  LOREBOOK_DEPTH_ROLE_OPTIONS_ACU,
  composeLorebookPosition_ACU,
  normalizeLorebookDepthRole_ACU,
  splitLorebookPosition_ACU,
  type LorebookDepthRole_ACU,
} from '../../../shared/lorebook-position-utils';
import type { VisualizerPlacementDraft } from '../../composables/visualizer/useVisualizerConfigEditing';

const props = withDefaults(defineProps<{
  title: string;
  hint?: string;
  placement: VisualizerPlacementDraft;
  options: Array<{ value: string; label: string }>;
  roleOptions?: Array<{ value: string; label: string }>;
  updateField: (field: keyof VisualizerPlacementDraft, value: string | number) => void;
}>(), {
  hint: undefined,
  roleOptions: () => LOREBOOK_DEPTH_ROLE_OPTIONS_ACU,
});

const parsedPlacement = computed(() => splitLorebookPosition_ACU(props.placement.position));
const positionType = computed(() => parsedPlacement.value.positionType);
const isAtDepth = computed(() => positionType.value === 'at_depth');
const lastDepthRole = ref<LorebookDepthRole_ACU>(parsedPlacement.value.role);

watch(
  () => props.placement.position,
  nextPos => {
    const parsed = splitLorebookPosition_ACU(nextPos);
    if (parsed.positionType === 'at_depth') {
      lastDepthRole.value = parsed.role;
    }
  },
);

const depthRole = computed(() => (isAtDepth.value ? parsedPlacement.value.role : lastDepthRole.value));

function updateField(field: keyof VisualizerPlacementDraft, value: string | number): void {
  props.updateField(field, value);
}

function onPositionTypeChange(value: string): void {
  updateField('position', composeLorebookPosition_ACU(value, lastDepthRole.value));
}

function onDepthRoleChange(value: string): void {
  lastDepthRole.value = normalizeLorebookDepthRole_ACU(value, lastDepthRole.value);
  updateField('position', composeLorebookPosition_ACU('at_depth', lastDepthRole.value));
}
</script>

<style scoped>
.acu-viz-placement {
  min-width: 0;
  display: grid;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--acu-border-2);
}

.acu-viz-placement:first-of-type {
  margin-top: 12px;
}

.acu-viz-placement__title {
  margin: 0;
  color: var(--acu-text-1);
  font-size: var(--acu-font-size-body-lg, 13px);
  line-height: 1.35;
}

.acu-viz-placement__hint {
  margin: 0;
  color: var(--acu-text-2);
  font-size: var(--acu-font-size-body, 12px);
  line-height: 1.5;
}

.acu-viz-placement__grid {
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr) minmax(88px, 110px) minmax(88px, 110px);
  gap: 10px;
}

.acu-viz-placement__number {
  max-width: 110px;
}

@media (max-width: 860px) {
  .acu-viz-placement__grid {
    grid-template-columns: 1fr;
  }

  .acu-viz-placement__number {
    max-width: 100%;
  }
}
</style>
