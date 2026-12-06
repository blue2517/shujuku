/**
 * shared/lorebook-position-utils.ts — 世界书条目位置与身份规范化纯工具
 *
 * 零外部依赖：供 service 层和 presentation-v2 Vue 组件共同引用，
 * 不触发架构边界限制，也不受测试中 service/shared utils mock 影响。
 */

export type LorebookPosition_ACU =
  | 'before_character_definition'
  | 'after_character_definition'
  | 'before_example_messages'
  | 'after_example_messages'
  | 'before_author_note'
  | 'after_author_note'
  | 'at_depth_as_system'
  | 'at_depth_as_user'
  | 'at_depth_as_assistant';

export type LorebookPositionType_ACU =
  | 'at_depth'
  | 'before_character_definition'
  | 'after_character_definition'
  | 'before_example_messages'
  | 'after_example_messages'
  | 'before_author_note'
  | 'after_author_note';

export type LorebookDepthRole_ACU = 'system' | 'user' | 'assistant';

export const LOREBOOK_POSITION_TYPE_OPTIONS_ACU: Array<{ value: LorebookPositionType_ACU; label: string }> = [
  { value: 'at_depth', label: '指定深度 (@D)' },
  { value: 'before_character_definition', label: '角色定义前' },
  { value: 'after_character_definition', label: '角色定义后' },
  { value: 'before_example_messages', label: '示例消息前' },
  { value: 'after_example_messages', label: '示例消息后' },
  { value: 'before_author_note', label: '作者注释前' },
  { value: 'after_author_note', label: '作者注释后' },
];

export const LOREBOOK_DEPTH_ROLE_OPTIONS_ACU: Array<{ value: LorebookDepthRole_ACU; label: string }> = [
  { value: 'system', label: '系统 (System)' },
  { value: 'user', label: '用户 (User)' },
  { value: 'assistant', label: '助手 (Assistant)' },
];

const AT_DEPTH_POSITION_SET = new Set<string>([
  'at_depth_as_system',
  'at_depth_as_user',
  'at_depth_as_assistant',
]);

const ROLE_TO_AT_DEPTH_POSITION: Record<LorebookDepthRole_ACU, LorebookPosition_ACU> = {
  system: 'at_depth_as_system',
  user: 'at_depth_as_user',
  assistant: 'at_depth_as_assistant',
};

function parseValidDepthRole_ACU(role: unknown): LorebookDepthRole_ACU | null {
  const raw = String(role ?? '').trim().toLowerCase();
  if (raw === 'system' || raw === 'user' || raw === 'assistant') {
    return raw;
  }
  return null;
}

/**
 * 判断规范化后的位置是否为 @D 指定深度位置。
 */
export function isAtDepthLorebookPosition_ACU(position: unknown): boolean {
  const raw = String(position ?? '').trim().toLowerCase();
  return AT_DEPTH_POSITION_SET.has(raw);
}

/**
 * 规范化 @D 深度位置的消息身份。
 */
export function normalizeLorebookDepthRole_ACU(
  role: unknown,
  fallback: LorebookDepthRole_ACU = 'system',
): LorebookDepthRole_ACU {
  return parseValidDepthRole_ACU(role) ?? fallback;
}

/**
 * 将 UI 拆分的「位置类型 + 身份」组合为 TavernHelper 规范的 LorebookEntry.position。
 */
export function composeLorebookPosition_ACU(
  positionType: unknown,
  role?: unknown,
  fallback: LorebookPosition_ACU = 'at_depth_as_system',
): LorebookPosition_ACU {
  const rawType = String(positionType ?? '').trim().toLowerCase();
  if (rawType === 'at_depth' || rawType.startsWith('at_depth_as_')) {
    const validRole = parseValidDepthRole_ACU(role);
    if (validRole) {
      return ROLE_TO_AT_DEPTH_POSITION[validRole];
    }
    if (AT_DEPTH_POSITION_SET.has(rawType)) {
      return rawType as LorebookPosition_ACU;
    }
    return 'at_depth_as_system';
  }
  return normalizeLorebookPosition_ACU(positionType, fallback) as LorebookPosition_ACU;
}

/**
 * 规范化各种写法/数字枚举/对象写法的世界书位置为 TavernHelper 规范字符串。
 */
export function normalizeLorebookPosition_ACU(
  position: any,
  fallback: string = 'at_depth_as_system',
): string {
  if (position && typeof position === 'object' && 'type' in position) {
    return composeLorebookPosition_ACU(position.type, position.role, fallback as LorebookPosition_ACU);
  }
  const raw = String(position ?? '').trim().toLowerCase();
  if (raw === 'at_depth_as_system' || raw === 'system' || raw === 'at_depth' || raw === '4') {
    return 'at_depth_as_system';
  }
  if (raw === 'at_depth_as_user' || raw === 'user') {
    return 'at_depth_as_user';
  }
  if (raw === 'at_depth_as_assistant' || raw === 'assistant') {
    return 'at_depth_as_assistant';
  }
  if (raw === 'before_char' || raw === 'before_character' || raw === 'before_character_definition' || raw === '0') {
    return 'before_character_definition';
  }
  if (raw === 'after_char' || raw === 'after_character' || raw === 'after_character_definition' || raw === '1') {
    return 'after_character_definition';
  }
  if (raw === 'before_author_note' || raw === 'before_an' || raw === 'an_top' || raw === '2') {
    return 'before_author_note';
  }
  if (raw === 'after_author_note' || raw === 'after_an' || raw === 'an_bottom' || raw === '3') {
    return 'after_author_note';
  }
  if (raw === 'before_example_messages' || raw === 'before_example' || raw === 'before_em' || raw === 'em_top' || raw === '5') {
    return 'before_example_messages';
  }
  if (raw === 'after_example_messages' || raw === 'after_example' || raw === 'after_em' || raw === 'em_bottom' || raw === '6') {
    return 'after_example_messages';
  }
  return fallback;
}

/**
 * 将规范化后的 LorebookEntry.position 拆分为 UI 使用的「位置类型 + 身份」。
 */
export function splitLorebookPosition_ACU(position: unknown): {
  positionType: LorebookPositionType_ACU;
  role: LorebookDepthRole_ACU;
} {
  const normalized = normalizeLorebookPosition_ACU(position, 'at_depth_as_system');
  if (normalized === 'at_depth_as_user') {
    return { positionType: 'at_depth', role: 'user' };
  }
  if (normalized === 'at_depth_as_assistant') {
    return { positionType: 'at_depth', role: 'assistant' };
  }
  if (normalized === 'at_depth_as_system') {
    return { positionType: 'at_depth', role: 'system' };
  }
  return {
    positionType: normalized as LorebookPositionType_ACU,
    role: 'system',
  };
}
