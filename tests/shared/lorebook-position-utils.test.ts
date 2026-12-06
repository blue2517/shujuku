import { describe, it, expect } from 'vitest';
import {
  LOREBOOK_POSITION_TYPE_OPTIONS_ACU,
  LOREBOOK_DEPTH_ROLE_OPTIONS_ACU,
  isAtDepthLorebookPosition_ACU,
  normalizeLorebookDepthRole_ACU,
  composeLorebookPosition_ACU,
  normalizeLorebookPosition_ACU,
  splitLorebookPosition_ACU,
} from '../../src/shared/lorebook-position-utils';

describe('lorebook-position-utils', () => {
  it('exposes all 7 UI position types and 3 depth roles', () => {
    expect(LOREBOOK_POSITION_TYPE_OPTIONS_ACU.map(opt => opt.value)).toEqual([
      'at_depth',
      'before_character_definition',
      'after_character_definition',
      'before_example_messages',
      'after_example_messages',
      'before_author_note',
      'after_author_note',
    ]);
    expect(LOREBOOK_DEPTH_ROLE_OPTIONS_ACU.map(opt => opt.value)).toEqual([
      'system',
      'user',
      'assistant',
    ]);
  });

  it('normalizes all 9 canonical positions, legacy aliases, numeric enums, and object forms', () => {
    expect(normalizeLorebookPosition_ACU('at_depth_as_system')).toBe('at_depth_as_system');
    expect(normalizeLorebookPosition_ACU('at_depth_as_user')).toBe('at_depth_as_user');
    expect(normalizeLorebookPosition_ACU('at_depth_as_assistant')).toBe('at_depth_as_assistant');
    expect(normalizeLorebookPosition_ACU('user')).toBe('at_depth_as_user');
    expect(normalizeLorebookPosition_ACU('assistant')).toBe('at_depth_as_assistant');
    expect(normalizeLorebookPosition_ACU('system')).toBe('at_depth_as_system');
    expect(normalizeLorebookPosition_ACU('at_depth')).toBe('at_depth_as_system');
    expect(normalizeLorebookPosition_ACU('4')).toBe('at_depth_as_system');

    expect(normalizeLorebookPosition_ACU('0')).toBe('before_character_definition');
    expect(normalizeLorebookPosition_ACU('before_char')).toBe('before_character_definition');
    expect(normalizeLorebookPosition_ACU('1')).toBe('after_character_definition');
    expect(normalizeLorebookPosition_ACU('after_char')).toBe('after_character_definition');

    expect(normalizeLorebookPosition_ACU('2')).toBe('before_author_note');
    expect(normalizeLorebookPosition_ACU('before_an')).toBe('before_author_note');
    expect(normalizeLorebookPosition_ACU('an_top')).toBe('before_author_note');
    expect(normalizeLorebookPosition_ACU('3')).toBe('after_author_note');
    expect(normalizeLorebookPosition_ACU('after_an')).toBe('after_author_note');
    expect(normalizeLorebookPosition_ACU('an_bottom')).toBe('after_author_note');

    expect(normalizeLorebookPosition_ACU('5')).toBe('before_example_messages');
    expect(normalizeLorebookPosition_ACU('before_example')).toBe('before_example_messages');
    expect(normalizeLorebookPosition_ACU('before_em')).toBe('before_example_messages');
    expect(normalizeLorebookPosition_ACU('em_top')).toBe('before_example_messages');
    expect(normalizeLorebookPosition_ACU('6')).toBe('after_example_messages');
    expect(normalizeLorebookPosition_ACU('after_example')).toBe('after_example_messages');
    expect(normalizeLorebookPosition_ACU('after_em')).toBe('after_example_messages');
    expect(normalizeLorebookPosition_ACU('em_bottom')).toBe('after_example_messages');

    expect(normalizeLorebookPosition_ACU({ type: 'at_depth', role: 'user' })).toBe('at_depth_as_user');
    expect(normalizeLorebookPosition_ACU({ type: 'at_depth', role: 'assistant' })).toBe('at_depth_as_assistant');
    expect(normalizeLorebookPosition_ACU({ type: 'before_author_note', role: 'user' })).toBe('before_author_note');
    expect(normalizeLorebookPosition_ACU({ type: 'unknown_type', role: 'user' }, 'after_author_note')).toBe('after_author_note');
  });

  it('recognizes at-depth positions accurately', () => {
    expect(isAtDepthLorebookPosition_ACU('at_depth_as_system')).toBe(true);
    expect(isAtDepthLorebookPosition_ACU('at_depth_as_user')).toBe(true);
    expect(isAtDepthLorebookPosition_ACU('at_depth_as_assistant')).toBe(true);
    expect(isAtDepthLorebookPosition_ACU('before_character_definition')).toBe(false);
    expect(isAtDepthLorebookPosition_ACU('before_author_note')).toBe(false);
    expect(isAtDepthLorebookPosition_ACU('after_example_messages')).toBe(false);
  });

  it('splits and composes positionType + role losslessly', () => {
    expect(normalizeLorebookDepthRole_ACU(' USER ')).toBe('user');
    expect(normalizeLorebookDepthRole_ACU('invalid', 'assistant')).toBe('assistant');

    expect(splitLorebookPosition_ACU('at_depth_as_system')).toEqual({ positionType: 'at_depth', role: 'system' });
    expect(splitLorebookPosition_ACU('at_depth_as_user')).toEqual({ positionType: 'at_depth', role: 'user' });
    expect(splitLorebookPosition_ACU('at_depth_as_assistant')).toEqual({ positionType: 'at_depth', role: 'assistant' });
    expect(splitLorebookPosition_ACU('before_author_note')).toEqual({ positionType: 'before_author_note', role: 'system' });

    expect(composeLorebookPosition_ACU('at_depth', 'user')).toBe('at_depth_as_user');
    expect(composeLorebookPosition_ACU('at_depth', 'assistant')).toBe('at_depth_as_assistant');
    expect(composeLorebookPosition_ACU('at_depth', 'system')).toBe('at_depth_as_system');
    expect(composeLorebookPosition_ACU('at_depth_as_user')).toBe('at_depth_as_user');
    expect(composeLorebookPosition_ACU('before_example_messages', 'user')).toBe('before_example_messages');
  });
});
