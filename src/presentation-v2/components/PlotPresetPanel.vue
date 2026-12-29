<template>
  <AcuPanel
    :title="plotCopy.panels.preset.title"
    :description="plotCopy.panels.preset.description"
  >
    <template #actions>
      <AcuBadge v-if="!store.hasPresets" variant="neutral"
        >使用默认预设</AcuBadge
      >
    </template>

    <AcuText
      variant="status-line"
      class="acu-plot-preset-panel__status-line acu-v2-plot-page__status-line"
    >
      当前聊天:
      <strong class="acu-text__value">{{
        store.activePresetName || "默认预设"
      }}</strong>
      <template v-if="store.defaultPresetName">
        · 全局默认:
        <strong class="acu-text__value">{{
          store.defaultPresetName
        }}</strong></template
      >
      <template v-else>
        · 全局默认: <strong class="acu-text__value">默认预设</strong></template
      >
      <AcuBadge :variant="store.isChatOverridden ? 'accent' : 'neutral'">
        {{ store.isChatOverridden ? "已覆盖" : "跟随全局" }}
      </AcuBadge>
    </AcuText>

    <div class="acu-plot-preset-panel__select-row">
      <AcuPresetDropdown
        :items="presetDropdownItems"
        :model-value="store.activePresetName"
        :default-name="store.defaultPresetName"
        @update:model-value="store.setActivePresetForCurrentChat($event)"
        @set-default="store.setDefaultPreset($event)"
      />
      <AcuIconButton
        v-if="showEdit"
        icon="fa-solid fa-pen"
        :title="store.activePreset ? '编辑当前预设' : '从默认新建预设'"
        @click="management.openEditCurrent"
      />
      <AcuFileButton
        icon-only
        title="导入预设 JSON"
        accept="application/json,.json"
        @file="onImportFile"
      >
        <i class="fa-solid fa-download"></i>
      </AcuFileButton>
      <AcuIconButton
        icon="fa-solid fa-gear"
        title="管理预设"
        @click="management.openManage"
      />
    </div>

    <AcuFormRow
      v-if="showApiPreset"
      label="剧情推进 API 预设"
      hint="默认使用当前的API，选择后仅影响剧情推进功能。"
    >
      <AcuSelect
        :options="pageApiSelectOptions"
        :model-value="store.pageApiPresetName"
        :placeholder="followActiveApiLabel"
        @update:model-value="store.setPageApiPreset($event)"
      />
    </AcuFormRow>

    <div v-if="showContextSettings" class="acu-plot-preset-panel__context-grid">
      <AcuFormRow
        label="AI 上下文"
        hint="仅统计 AI 最新 N 个楼层回复，不统计用户输入。"
      >
        <AcuInput
          :model-value="store.contextTurnCount"
          type="number"
          :min="0"
          :max="20"
          :step="1"
          data-acu-plot-field="contextTurnCount"
          @change="store.setContextTurnCount($event)"
        />
      </AcuFormRow>
      <AcuFormRow
        label="世界书扫描深度"
        hint="扫描世界书关键词时回看的历史消息数（本轮输入另行附加；设 1 = 上次 AI 回复 + 本轮输入，设 0 = 仅本轮输入）。"
      >
        <AcuInput
          :model-value="store.worldbookScanDepth"
          type="number"
          :min="0"
          :max="20"
          :step="1"
          data-acu-plot-field="worldbookScanDepth"
          @change="store.setWorldbookScanDepth($event)"
        />
      </AcuFormRow>
      <AcuFormRow
        class="acu-plot-preset-panel__context-full"
        label="固定排除（排除最新 N 条）"
        hint="支持非负整数（如 5，填 0 表示不排除）或含 X 的四则运算表达式（X = 当前活跃 AI 轮数，如 X-2、X/2-1）。开启「跟随活跃窗口自动排除」后，将严格按当前活跃窗口边界精确排除窗口内新增纪要（不受每 N 层填表节奏影响），既不参与检索也不注入 <recall> 编码。"
      >
        <AcuToggle
          :model-value="recentExclude.followActiveWindow.value"
          label="跟随活跃窗口自动排除（窗口内新增纪要不检索也不注入编码）"
          data-acu-plot-field="recentExcludeFollowActiveWindow"
          @update:model-value="recentExclude.setFollowActiveWindow($event)"
        />
        <p
          v-if="recentExclude.followActiveWindow.value"
          class="acu-plot-preset-panel__dynamic-preview"
          data-acu-plot-preview="recentExcludeFollowActiveWindow"
        >
          {{ recentExclude.activeWindowPreviewText.value }}
        </p>
        <AcuInput
          :model-value="recentExclude.recentFixedExcludeInput.value"
          type="text"
          :disabled="recentExclude.followActiveWindow.value"
          placeholder="如 5、X-2、X/2-1"
          data-acu-plot-field="recentFixedExcludeCount"
          @update:model-value="recentExclude.preview($event)"
          @change="recentExclude.commit($event)"
        />
        <p
          v-if="!recentExclude.followActiveWindow.value && recentExclude.resolvedExclude.value.mode === 'dynamic'"
          class="acu-plot-preset-panel__dynamic-preview"
          data-acu-plot-preview="recentFixedExclude"
        >
          当前活跃 {{ recentExclude.resolvedExclude.value.activeAiRounds }} 轮 AI → 表达式 {{ recentExclude.resolvedExclude.value.expression }} 实际排除最新 {{ recentExclude.resolvedExclude.value.count }} 条纪要
        </p>
      </AcuFormRow>

      <div class="acu-plot-preset-panel__context-full acu-plot-preset-panel__dynamic-window-card">
        <AcuFormRow
          label="动态上下文窗口（缓存优化）"
          hint="活跃 AI 轮数未满 N 时只尾部追加以锁定前缀缓存；超过 N 或空闲超时后仅在提示词组装时批量省略旧楼层（含开场白）保留最新 M 轮，聊天界面 UI 保持全部正常显示。开启后请关闭酒馆原有的「去除远楼层」正则。"
        >
          <AcuToggle
            :model-value="dynamicWindow.enabled.value"
            label="启用动态上下文窗口（满 N 轮截回 M 轮，仅隐藏提示词）"
            data-acu-plot-field="dynamicContextWindowEnabled"
            @update:model-value="onToggleDynamicWindow($event)"
          />
        </AcuFormRow>

        <AcuFormRow
          label="表格锁存快照与增量召回（旁路世界书）"
          hint="开启后暂停 ACU 世界书实时写入，改在提示词组装阶段注入「Epoch 锁存快照（可放 <!-- acu_cache_snapshot --> 锚点，默认首条对话前）+ 按楼层固定增量召回（<!-- acu_recall_start/end -->）」，配合通用防截断脚本可将每轮尾部变更压至极小。"
        >
          <AcuToggle
            :model-value="dynamicWindow.tableSnapshotEnabled.value"
            :disabled="!dynamicWindow.enabled.value"
            label="启用表格锁存快照与增量召回（旁路世界书）"
            data-acu-plot-field="dynamicContextWindowTableSnapshotEnabled"
            @update:model-value="onToggleTableSnapshot($event)"
          />
          <p
            v-if="dynamicWindow.snapshotStats.value.active"
            class="acu-plot-preset-panel__dynamic-preview"
            data-acu-plot-status="tableSnapshotCache"
          >
            {{
              dynamicWindow.snapshotStats.value.initialized
                ? `快照已锁存（锚点第 ${dynamicWindow.snapshotStats.value.anchorPromptStartIndex} 层，含 ${dynamicWindow.snapshotStats.value.snapshotIncludedRowCount} 条拆分/常驻行，当前区间增量召回 ${dynamicWindow.snapshotStats.value.floorRecallCount} 层）`
                : `快照待构建（锚点第 ${dynamicWindow.snapshotStats.value.anchorPromptStartIndex} 层，将在下次生成组装上下文时结合首轮召回构建并锁存，ACU 世界书已旁路）`
            }}
          </p>
        </AcuFormRow>

        <div class="acu-plot-preset-panel__dynamic-window-params">
          <AcuFormRow label="触发上限 N（AI 轮数）">
            <AcuInput
              :model-value="dynamicWindow.maxAiRounds.value"
              type="number"
              :min="2"
              :step="1"
              data-acu-plot-field="dynamicContextWindowMaxAiRounds"
              @change="dynamicWindow.commitMaxAiRounds($event)"
            />
          </AcuFormRow>
          <AcuFormRow label="截断保留 M（AI 轮数）">
            <AcuInput
              :model-value="dynamicWindow.keepAiRounds.value"
              type="number"
              :min="1"
              :step="1"
              data-acu-plot-field="dynamicContextWindowKeepAiRounds"
              @change="dynamicWindow.commitKeepAiRounds($event)"
            />
          </AcuFormRow>
          <AcuFormRow label="空闲顺手收缩（分钟，0 关闭）">
            <AcuInput
              :model-value="dynamicWindow.idleShrinkMinutes.value"
              type="number"
              :min="0"
              :step="1"
              data-acu-plot-field="dynamicContextWindowIdleShrinkMinutes"
              @change="dynamicWindow.commitIdleShrinkMinutes($event)"
            />
          </AcuFormRow>
        </div>

        <div class="acu-plot-preset-panel__dynamic-window-footer">
          <span
            class="acu-plot-preset-panel__dynamic-window-status"
            data-acu-plot-status="dynamicContextWindow"
          >
            当前活跃 {{ dynamicWindow.stats.value.activeAiRounds }} / {{ dynamicWindow.maxAiRounds.value }} 轮 AI（共 {{ dynamicWindow.stats.value.activeFloorCount }} 层，提示词已省略前 {{ dynamicWindow.stats.value.promptExcludedFloorCount }} 层）
          </span>
          <div class="acu-plot-preset-panel__dynamic-window-actions">
            <AcuButton
              size="sm"
              variant="default"
              data-acu-plot-action="shrinkNow"
              @click="onShrinkNow"
            >
              立即收缩
            </AcuButton>
            <AcuButton
              size="sm"
              variant="default"
              data-acu-plot-action="recalculateWindow"
              @click="onRecalculateWindow"
            >
              重算窗口
            </AcuButton>
            <AcuButton
              size="sm"
              variant="default"
              data-acu-plot-action="restoreAll"
              @click="onRestoreAll"
            >
              重置窗口
            </AcuButton>
          </div>
        </div>
      </div>
    </div>

    <PlotPresetDrawer
      :is-open="management.isDrawerOpen.value"
      :view="management.drawerView.value"
      :title="management.title.value"
      :error="management.error.value"
      :draft-meta="management.draftMeta"
      :context-rules="management.contextRules"
      :preset-meta="management.presetMeta.value"
      :default-preset-name="store.defaultPresetName"
      :api-preset-options="apiPresetOptions"
      :task-editing="management.taskEditing"
      :current-task-api-override="currentTaskApiOverride"
      :show-advanced-rates="devOptions.plotAdvanced.value"
      :rates="management.draftRates"
      :direct-recall-when-below-threshold="management.directRecallWhenBelowThreshold.value"
      :before-close="() => management.confirmIfDirty()"
      @close="management.closeDrawer"
      @back="management.backToManage"
      @open-create="management.openCreate"
      @open-edit="management.openEdit($event)"
      @set-default="store.setDefaultPreset($event)"
      @delete="onDelete"
      @export="onExport"
      @save="management.saveDraft"
      @update-name="management.draftMeta.name = $event"
      @update-context-extract-rules="management.setContextExtractRules"
      @update-context-exclude-rules="management.setContextExcludeRules"
      @update-task-api-override="onTaskApiOverride"
      @update-rate="management.setDraftRate"
      @update-direct-recall="management.setDirectRecall"
    />
  </AcuPanel>
</template>

<script setup lang="ts">
import { computed, onMounted, watch } from "vue";
import { useChatChangedTick } from "../composables/useChatChangedListener";
import { useDevOptions } from "../composables/useDevOptions";
import { useApiPresetSelectOptions } from "../composables/useApiPresetSelectOptions";
import { useDynamicContextWindowConfig } from "../composables/useDynamicContextWindowConfig";
import { usePlotPresetManagement } from "../composables/usePlotPresetManagement";
import { useRecentFixedExcludeConfig } from "../composables/useRecentFixedExcludeConfig";
import { useUiCloseGuard } from "../composables/useUiCloseGuard";
import { plotCopy } from "../copy/plot-copy";
import { useDialogStore } from "../stores/dialog-store";
import { usePlotPresetStore } from "../stores/plot-preset-store";
import { useToastStore } from "../stores/toast-store";
import AcuBadge from "./_lib/AcuBadge.vue";
import AcuButton from "./_lib/AcuButton.vue";
import AcuFileButton from "./_lib/AcuFileButton.vue";
import AcuFormRow from "./_lib/AcuFormRow.vue";
import AcuIconButton from "./_lib/AcuIconButton.vue";
import AcuInput from "./_lib/AcuInput.vue";
import AcuPanel from "./_lib/AcuPanel.vue";
import type { PresetDropdownItem } from "./_lib/AcuPresetDropdown.vue";
import AcuPresetDropdown from "./_lib/AcuPresetDropdown.vue";
import AcuSelect from "./_lib/AcuSelect.vue";
import AcuText from "./_lib/AcuText.vue";
import AcuToggle from "./_lib/AcuToggle.vue";
import PlotPresetDrawer from "./PlotPresetDrawer.vue";

const props = withDefaults(
  defineProps<{
    showEdit?: boolean;
    showApiPreset?: boolean;
    showContextSettings?: boolean;
  }>(),
  {
    showEdit: true,
    showApiPreset: true,
    showContextSettings: false,
  },
);

const store = usePlotPresetStore();
const dialogStore = useDialogStore();
const toast = useToastStore();
const {
  apiStore,
  followActiveApiLabel,
  apiPresetSelectOptions: pageApiSelectOptions,
} = useApiPresetSelectOptions();
const management = usePlotPresetManagement();
const recentExclude = useRecentFixedExcludeConfig();
const dynamicWindow = useDynamicContextWindowConfig();
const devOptions = useDevOptions();

const presetDropdownItems = computed<PresetDropdownItem[]>(() => [
  {
    value: "",
    label: "默认预设",
    meta: `${store.defaultPresetTaskCount} 个任务`,
  },
  ...store.presets.map((p) => ({
    value: p.name,
    label: p.name,
    meta: `${Array.isArray(p.raw?.plotTasks) ? p.raw.plotTasks.length : 0} 个任务`,
  })),
]);

const apiPresetOptions = computed(() =>
  apiStore.presets.map((p) => ({ name: p.name })),
);
const currentTaskApiOverride = computed<string>(() => {
  const taskId = management.taskEditing.currentTaskId.value;
  if (!taskId) return "";
  return store.taskApiOverrides[taskId] || "";
});

useUiCloseGuard(() => {
  if (!management.isDrawerOpen.value) return true;
  return management.confirmIfDirty();
});

function onTaskApiOverride(value: string): void {
  const taskId = management.taskEditing.currentTaskId.value;
  if (!taskId) return;
  store.setTaskApiOverride(taskId, value);
}

async function onDelete(name: string): Promise<void> {
  const confirmed = await dialogStore.confirm({
    title: "删除剧情推进预设",
    message: `删除剧情推进预设"${name}"？`,
    confirmLabel: "删除预设",
    confirmVariant: "danger",
  });
  if (!confirmed) return;
  management.deletePreset(name);
}

function onExport(name: string): void {
  const text = management.exportPresetAsText(name);
  if (!text) return;
  try {
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name}.plot-preset.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast.success("剧情推进预设 JSON 已导出。");
  } catch {
    toast.error("剧情推进预设 JSON 导出失败。");
  }
}

async function onImportFile(file: File): Promise<void> {
  try {
    const text = await file.text();
    management.importFromJsonText(text);
  } catch {
    /* ignore */
  }
}

async function onToggleDynamicWindow(val: boolean): Promise<void> {
  await dynamicWindow.setEnabled(val);
  recentExclude.refresh();
}

async function onToggleTableSnapshot(val: boolean): Promise<void> {
  await dynamicWindow.setTableSnapshotEnabled(val);
  recentExclude.refresh();
}

async function onShrinkNow(): Promise<void> {
  await dynamicWindow.shrinkNow();
  recentExclude.refresh();
}

async function onRecalculateWindow(): Promise<void> {
  await dynamicWindow.recalculateWindow();
  recentExclude.refresh();
}

async function onRestoreAll(): Promise<void> {
  await dynamicWindow.restoreAll();
  recentExclude.refresh();
}

function refreshAll(): void {
  store.refreshFromSettings();
  apiStore.refreshFromSettings();
  if (props.showContextSettings) {
    recentExclude.refresh();
    dynamicWindow.refresh();
  }
}

onMounted(refreshAll);
watch(useChatChangedTick(), refreshAll);
</script>

<style scoped>
.acu-plot-preset-panel__status-line {
  margin: 0 0 10px;
  font-size: var(--acu-font-size-body, 12px);
  line-height: var(--acu-line-height-body, 1.45);
}

.acu-plot-preset-panel__select-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) repeat(3, max-content);
  gap: 6px;
  align-items: stretch;
  margin-bottom: 12px;
  min-width: 0;
}

.acu-plot-preset-panel__context-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin-top: 12px;
}

.acu-plot-preset-panel__context-full {
  grid-column: 1 / -1;
}

.acu-plot-preset-panel__dynamic-preview {
  margin: 6px 0 0;
  font-size: var(--acu-font-size-caption, 11px);
  color: var(--acu-accent, var(--acu-text-2));
  line-height: 1.4;
}

.acu-plot-preset-panel__dynamic-window-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: var(--acu-radius-md, 8px);
  background: var(--acu-bg-1, rgba(255, 255, 255, 0.03));
  border: 1px solid var(--acu-border-1, rgba(255, 255, 255, 0.08));
}

.acu-plot-preset-panel__dynamic-window-params {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.acu-plot-preset-panel__dynamic-window-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.acu-plot-preset-panel__dynamic-window-status {
  font-size: var(--acu-font-size-caption, 11px);
  color: var(--acu-text-2);
}

.acu-plot-preset-panel__dynamic-window-actions {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px;
}

@media (max-width: 640px) {
  .acu-plot-preset-panel__context-grid {
    grid-template-columns: 1fr;
  }

  .acu-plot-preset-panel__dynamic-window-params {
    grid-template-columns: 1fr;
  }
}
</style>
