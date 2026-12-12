<template>
  <section class="acu-v2-worldbook-cache-page">
    <AcuMobilePanelNav :items="panelNavItems" />

    <AcuMessage v-if="!cfg.dynamicWindowEnabled.value" kind="warning">
      <div class="acu-v2-worldbook-cache-page__gate-banner">
        <span>
          当前未开启记忆优化模式（「动态上下文窗口（缓存优化）」）。请先在「剧情推进」页开启缓存优化后，世界书记忆优化管理才会激活。
        </span>
        <AcuButton size="sm" variant="default" @click="cfg.goToPlotPage">
          前往剧情推进页
        </AcuButton>
      </div>
    </AcuMessage>
    <AcuMessage v-else-if="cfg.enabled.value && cfg.managedPositions.value.length === 0" kind="info">
      已开启世界书记忆优化管理，但尚未勾选任何管理位置；当前所有非数据库世界书条目均保持原生实时生效。
    </AcuMessage>
    <AcuMessage v-else-if="cfg.stats.value.active" kind="success">
      {{
        cfg.stats.value.initialized
          ? `世界书缓存已激活并锁存：锚点第 ${cfg.stats.value.anchorPromptStartIndex} 层 · 已锁存 ${cfg.stats.value.latchedEntryCount} 条外部条目 · 当前周期增量召回 ${cfg.stats.value.recalledEntryCount} 条（分布于 ${cfg.stats.value.floorRecallCount} 层）`
          : `世界书缓存已激活，待锁存：锚点第 ${cfg.stats.value.anchorPromptStartIndex} 层，将在下次真实生成时锁存所选位置的外部世界书条目。`
      }}
    </AcuMessage>

    <AcuPanelGrid class="acu-v2-worldbook-cache-page__grid">
      <AcuPanel
        id="worldbook-cache-scope-panel"
        title="世界书记忆优化管理"
        description="按插入位置选择需要随数据库压缩周期同步锁存的非数据库世界书条目；未勾选的位置（如后置世界书、小深度条目）完全不纳入管理，继续保持实时更新。"
      >
        <AcuFormRow
          label="启用世界书记忆优化管理"
          hint="仅在同时开启「动态上下文窗口（缓存优化）」与本开关、且至少勾选一个位置时激活。不会修改任何原世界书文件，仅在提示词组装阶段运行时接管。"
        >
          <AcuToggle
            :model-value="cfg.enabled.value"
            :disabled="!cfg.dynamicWindowEnabled.value"
            label="启用外部世界书锁存与增量召回"
            data-acu-wb-cache-field="externalWorldbookCacheEnabled"
            @update:model-value="cfg.setEnabled($event)"
          />
        </AcuFormRow>

        <AcuFormRow
          label="纳入管理的世界书位置"
          hint="只对勾选位置内的外部世界书条目执行锁存与增量召回；未勾选的位置完全不触碰。ACU 数据库自身生成的世界书条目会自动排除。"
        >
          <div class="acu-v2-worldbook-cache-page__position-grid">
            <label
              v-for="opt in cfg.positionOptions"
              :key="opt.key"
              :class="[
                'acu-v2-worldbook-cache-page__position-card',
                cfg.managedPositions.value.includes(opt.key) ? 'is-selected' : '',
                !cfg.canConfigure.value ? 'is-disabled' : '',
              ]"
            >
              <AcuCheckbox
                :model-value="cfg.managedPositions.value.includes(opt.key)"
                :disabled="!cfg.canConfigure.value"
                :label="`${opt.label} (${opt.badge})`"
                :data-acu-wb-cache-pos="opt.key"
                @update:model-value="cfg.togglePosition(opt.key, $event)"
              />
              <span class="acu-v2-worldbook-cache-page__position-desc">{{ opt.description }}</span>
            </label>
          </div>
        </AcuFormRow>

        <AcuFormRow
          v-if="cfg.isAtDepthSelected.value"
          label="@D 纳入管理的最小深度阈值（depth ≥ 阈值）"
          hint="SillyTavern 中 @D 深度数值越大位置越靠前。例如设为 1000，则 @D1000 及更靠前（如 @D10000）的条目纳入管理；@D999 及更靠后（如 @D4、@D0）的条目保持每轮实时更新。"
        >
          <div class="acu-v2-worldbook-cache-page__depth-row">
            <AcuInput
              :model-value="cfg.atDepthMin.value"
              type="number"
              :min="0"
              :step="1"
              :disabled="!cfg.canConfigure.value"
              data-acu-wb-cache-field="externalWorldbookCacheAtDepthMin"
              @change="cfg.commitAtDepthMin($event)"
            />
            <span class="acu-v2-worldbook-cache-page__depth-preview">
              当前规则：@D ≥ {{ cfg.atDepthMin.value }} 纳入管理，@D &lt; {{ cfg.atDepthMin.value }} 实时生效
            </span>
          </div>
        </AcuFormRow>

        <AcuFormRow
          label="排除世界书（可选）"
          hint="填写需要放行不管理的世界书名称（多个名称用逗号或换行分隔）。即使其条目落在已勾选位置内，也会保持原生实时更新。"
        >
          <AcuInput
            :model-value="cfg.excludedWorldsText.value"
            type="text"
            placeholder="例如：实时状态栏世界书, MVU变量世界书"
            :disabled="!cfg.canConfigure.value"
            data-acu-wb-cache-field="externalWorldbookCacheExcludedWorlds"
            @change="cfg.commitExcludedWorlds($event)"
          />
        </AcuFormRow>
      </AcuPanel>

      <AcuPanel
        id="worldbook-cache-status-panel"
        title="当前周期锁存与增量召回状态"
        description="外部世界书与数据库共享同一个动态上下文窗口压缩周期（Epoch）；窗口收缩、重算或修改纳管范围时会自动作废并在下次生成重新锁存。"
      >
        <div class="acu-v2-worldbook-cache-page__stats-grid">
          <div class="acu-v2-worldbook-cache-page__stat-box">
            <span class="acu-v2-worldbook-cache-page__stat-label">运行状态</span>
            <strong class="acu-v2-worldbook-cache-page__stat-value" data-acu-wb-cache-stat="active">
              {{ cfg.stats.value.active ? (cfg.stats.value.initialized ? '已锁存' : '待锁存') : '未激活' }}
            </strong>
          </div>
          <div class="acu-v2-worldbook-cache-page__stat-box">
            <span class="acu-v2-worldbook-cache-page__stat-label">窗口锚点</span>
            <strong class="acu-v2-worldbook-cache-page__stat-value">
              第 {{ cfg.stats.value.anchorPromptStartIndex }} 层
            </strong>
          </div>
          <div class="acu-v2-worldbook-cache-page__stat-box">
            <span class="acu-v2-worldbook-cache-page__stat-label">已锁存前缀条目</span>
            <strong class="acu-v2-worldbook-cache-page__stat-value" data-acu-wb-cache-stat="latchedCount">
              {{ cfg.stats.value.latchedEntryCount }} 条
            </strong>
          </div>
          <div class="acu-v2-worldbook-cache-page__stat-box">
            <span class="acu-v2-worldbook-cache-page__stat-label">本周期增量召回</span>
            <strong class="acu-v2-worldbook-cache-page__stat-value" data-acu-wb-cache-stat="recalledCount">
              {{ cfg.stats.value.recalledEntryCount }} 条 / {{ cfg.stats.value.floorRecallCount }} 层
            </strong>
          </div>
        </div>

        <div class="acu-v2-worldbook-cache-page__actions">
          <AcuButton size="sm" variant="default" @click="cfg.refresh">
            刷新状态
          </AcuButton>
          <AcuButton
            size="sm"
            variant="default"
            :disabled="!cfg.stats.value.initialized"
            data-acu-wb-cache-action="resetEpoch"
            @click="cfg.resetEpoch"
          >
            清空当前周期锁存（下次生成重建）
          </AcuButton>
        </div>

        <div
          v-if="cfg.stats.value.latchedEntryPreviews.length > 0"
          class="acu-v2-worldbook-cache-page__preview-block"
        >
          <div class="acu-v2-worldbook-cache-page__section-title">
            已锁存的前缀外部条目（{{ cfg.stats.value.latchedEntryPreviews.length }}）
          </div>
          <ul class="acu-v2-worldbook-cache-page__preview-list">
            <li
              v-for="item in cfg.stats.value.latchedEntryPreviews"
              :key="item.entryKey"
              class="acu-v2-worldbook-cache-page__preview-item"
            >
              <span class="acu-v2-worldbook-cache-page__badge">{{ item.positionLabel }}</span>
              <span class="acu-v2-worldbook-cache-page__item-title">
                {{ item.world }} · {{ item.comment || `#${item.uid}` }}
              </span>
            </li>
          </ul>
        </div>

        <div
          v-if="cfg.stats.value.floorRecallPreviews.length > 0"
          class="acu-v2-worldbook-cache-page__preview-block"
        >
          <div class="acu-v2-worldbook-cache-page__section-title">
            当前周期按楼层固定的外部增量召回（{{ cfg.stats.value.floorRecallPreviews.length }} 层）
          </div>
          <ul class="acu-v2-worldbook-cache-page__preview-list">
            <li
              v-for="floor in cfg.stats.value.floorRecallPreviews"
              :key="floor.floorIndex"
              class="acu-v2-worldbook-cache-page__preview-item"
            >
              <span class="acu-v2-worldbook-cache-page__badge">第 {{ floor.floorIndex }} 层</span>
              <span class="acu-v2-worldbook-cache-page__item-title">
                {{
                  floor.entries.map((e) => `${e.world}·${e.comment || `#${e.uid}`}`).join(' / ')
                  || `${floor.entryCount} 条`
                }}
              </span>
            </li>
          </ul>
        </div>

        <div class="acu-v2-worldbook-cache-page__rules">
          <div class="acu-v2-worldbook-cache-page__section-title">管理规则说明</div>
          <ul>
            <li>周期第 1 轮：锁存勾选位置内所有已激活的外部世界书条目，保持原位置进入前缀。</li>
            <li>周期内已锁存条目的修改、删除或不再触发：强制还原为锁存快照，前缀字节级不动。</li>
            <li>周期内首次触发的条件条目，以及同人增强等扩展实时新增的条目：从前缀移出，首次出现时直接以原文通过 <code>&lt;!-- acu_recall_start/end --&gt;</code> 固定插在当轮用户消息前；本周期后续再有变更或删除不再理会。</li>
            <li>窗口收缩/重算进入新周期后自动清空旧锁存并重新采集最新世界书状态。</li>
          </ul>
        </div>
      </AcuPanel>
    </AcuPanelGrid>
  </section>
</template>

<script setup lang="ts">
import { onMounted, watch } from 'vue';
import AcuButton from '../components/_lib/AcuButton.vue';
import AcuCheckbox from '../components/_lib/AcuCheckbox.vue';
import AcuFormRow from '../components/_lib/AcuFormRow.vue';
import AcuInput from '../components/_lib/AcuInput.vue';
import AcuMessage from '../components/_lib/AcuMessage.vue';
import AcuMobilePanelNav from '../components/_lib/AcuMobilePanelNav.vue';
import AcuPanel from '../components/_lib/AcuPanel.vue';
import AcuPanelGrid from '../components/_lib/AcuPanelGrid.vue';
import AcuToggle from '../components/_lib/AcuToggle.vue';
import { useChatChangedTick } from '../composables/useChatChangedListener';
import { useExternalWorldbookCacheConfig } from '../composables/useExternalWorldbookCacheConfig';

const cfg = useExternalWorldbookCacheConfig();
const chatChangedTick = useChatChangedTick();

const panelNavItems = [
  { id: 'worldbook-cache-scope-panel', label: '纳管范围' },
  { id: 'worldbook-cache-status-panel', label: '锁存状态' },
];

onMounted(() => {
  cfg.refresh();
});

watch(chatChangedTick, () => {
  cfg.refresh();
});
</script>

<style scoped>
.acu-v2-worldbook-cache-page {
  min-height: 100%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.acu-v2-worldbook-cache-page__gate-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.acu-v2-worldbook-cache-page__position-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.acu-v2-worldbook-cache-page__position-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-radius: var(--acu-radius-sm, 6px);
  border: 1px solid var(--acu-border-1);
  background: var(--acu-bg-1);
  transition: border-color 0.15s ease, background 0.15s ease;
}

.acu-v2-worldbook-cache-page__position-card.is-selected {
  border-color: var(--acu-accent);
  background: var(--acu-bg-2);
}

.acu-v2-worldbook-cache-page__position-card.is-disabled {
  opacity: 0.65;
}

.acu-v2-worldbook-cache-page__position-desc {
  font-size: var(--acu-font-size-body-sm, 12px);
  color: var(--acu-text-3);
  line-height: 1.4;
  padding-left: 24px;
}

.acu-v2-worldbook-cache-page__depth-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.acu-v2-worldbook-cache-page__depth-row > :first-child {
  max-width: 160px;
}

.acu-v2-worldbook-cache-page__depth-preview {
  font-size: var(--acu-font-size-body-sm, 12px);
  color: var(--acu-text-2);
}

.acu-v2-worldbook-cache-page__stats-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.acu-v2-worldbook-cache-page__stat-box {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-radius: var(--acu-radius-sm, 6px);
  border: 1px solid var(--acu-border-1);
  background: var(--acu-bg-1);
}

.acu-v2-worldbook-cache-page__stat-label {
  font-size: var(--acu-font-size-body-sm, 12px);
  color: var(--acu-text-3);
}

.acu-v2-worldbook-cache-page__stat-value {
  font-size: var(--acu-font-size-body-lg, 14px);
  color: var(--acu-text-1);
}

.acu-v2-worldbook-cache-page__actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.acu-v2-worldbook-cache-page__preview-block,
.acu-v2-worldbook-cache-page__rules {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--acu-border-1);
}

.acu-v2-worldbook-cache-page__section-title {
  font-size: var(--acu-font-size-body-sm, 12px);
  font-weight: 600;
  color: var(--acu-text-2);
}

.acu-v2-worldbook-cache-page__preview-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
}

.acu-v2-worldbook-cache-page__preview-item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--acu-font-size-body-sm, 12px);
  color: var(--acu-text-2);
}

.acu-v2-worldbook-cache-page__badge {
  flex: 0 0 auto;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--acu-bg-2);
  border: 1px solid var(--acu-border-1);
  color: var(--acu-text-1);
  font-size: 11px;
}

.acu-v2-worldbook-cache-page__item-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.acu-v2-worldbook-cache-page__rules ul {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--acu-font-size-body-sm, 12px);
  color: var(--acu-text-3);
  line-height: 1.5;
}

@media (max-width: 860px) {
  .acu-v2-worldbook-cache-page__position-grid {
    grid-template-columns: 1fr;
  }
}
</style>
