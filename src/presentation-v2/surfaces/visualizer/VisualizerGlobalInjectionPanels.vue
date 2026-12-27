<template>
  <div class="acu-viz-global" data-acu-visualizer-global>
    <AcuPanel
      title="全局注入配置"
      description="全局配置属于整套模板，不依附单张表。它会控制可读数据条目、外层包裹条目的注入位置与包裹文案模板；如果所有表的世界书内容整体位置或外层提示词不对，先检查本面板。"
    >
      <PlacementEditor
        title="可读数据条目位置"
        :placement="config.getGlobalPlacement('readableEntryPlacement')"
        :options="config.placementOptions"
        :role-options="config.placementRoleOptions"
        :update-field="(field, value) => config.updateGlobalPlacement('readableEntryPlacement', field, value)"
      />

      <PlacementEditor
        title="包裹条目位置"
        :placement="config.getGlobalPlacement('wrapperPlacement')"
        :options="config.placementOptions"
        :role-options="config.placementRoleOptions"
        :update-field="(field, value) => config.updateGlobalPlacement('wrapperPlacement', field, value)"
      />

      <AcuFormRow
        label="全局包裹模板"
        hint="用 $1 代表合并后的表格内容。留空沿用默认的 <最新数据与记录> 文案；填成 $1 则去掉外层包裹。同时作用于世界书包裹条目（WrapperStart / WrapperEnd）与表格锁存快照。"
      >
        <AcuTextarea
          :model-value="config.getGlobalWrapperTemplate()"
          :rows="5"
          auto-resize
          :placeholder="config.defaultGlobalWrapperTemplate"
          data-acu-global-wrapper-template
          @update:model-value="value => config.updateGlobalWrapperTemplate(value)"
        />
      </AcuFormRow>

      <div class="acu-viz-global__template-actions">
        <AcuButton size="sm" @click="config.updateGlobalWrapperTemplate(config.defaultGlobalWrapperTemplate)">
          载入默认模板
        </AcuButton>
        <AcuButton size="sm" @click="config.updateGlobalWrapperTemplate('$1')">
          去掉外层包裹 ($1)
        </AcuButton>
        <AcuButton size="sm" @click="config.updateGlobalWrapperTemplate('')">
          清空恢复默认
        </AcuButton>
      </div>
    </AcuPanel>
  </div>
</template>

<script setup lang="ts">
import AcuButton from '../../components/_lib/AcuButton.vue';
import AcuFormRow from '../../components/_lib/AcuFormRow.vue';
import AcuPanel from '../../components/_lib/AcuPanel.vue';
import AcuTextarea from '../../components/_lib/AcuTextarea.vue';
import { useVisualizerConfigEditing } from '../../composables/visualizer/useVisualizerConfigEditing';
import PlacementEditor from './VisualizerPlacementEditor.vue';

const config = useVisualizerConfigEditing();
</script>

<style scoped>
.acu-viz-global {
  min-width: 0;
  display: grid;
  gap: 12px;
}

.acu-viz-global__template-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

</style>
