/**
 * tests/service/runtime/helpers-context-tags.test.ts
 * 上下文标签提取/过滤 单元测试
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/shared/defaults-json.js', () => ({
  DEFAULT_PLOT_SETTINGS_ACU: {
    contextExtractRules: [{ start: '<plot', end: '</plot>' }],
    contextExtractTags: 'plot',
    contextExcludeRules: [{ start: '<system', end: '</system>' }],
    contextExcludeTags: 'system',
  },
}));

vi.mock('../../../src/shared/utils', () => ({
  normalizeExcludeRules_ACU: (rules: any[], legacyTags?: string) => {
    if (Array.isArray(rules) && rules.length > 0) return rules.filter(Boolean);
    if (legacyTags) {
      return legacyTags.split(',').map(t => t.trim()).filter(Boolean).map(t => ({
        start: `<${t.replace(/[<>]/g, '')}`,
        end: `</${t.replace(/[<>]/g, '')}>`,
      }));
    }
    return [];
  },
  normalizeExtractRules_ACU: (rules: any[], legacyTags?: string) => {
    if (Array.isArray(rules) && rules.length > 0) return rules.filter(Boolean);
    if (legacyTags) {
      return legacyTags.split(',').map(t => t.trim()).filter(Boolean).map(t => ({
        start: `<${t.replace(/[<>]/g, '')}`,
        end: `</${t.replace(/[<>]/g, '')}>`,
      }));
    }
    return [];
  },
}));

import {
  getDefaultPlotContextExtractRules_ACU,
  getDefaultPlotContextExcludeRules_ACU,
  applyExcludeRulesToText_ACU,
  applyContextTagFilters_ACU,
} from '../../../src/service/runtime/helpers-context-tags';

describe('getDefaultPlotContextExtractRules_ACU', () => {
  it('返回默认提取规则', () => {
    const rules = getDefaultPlotContextExtractRules_ACU();
    expect(Array.isArray(rules)).toBe(true);
    expect(rules.length).toBeGreaterThan(0);
  });
});

describe('getDefaultPlotContextExcludeRules_ACU', () => {
  it('返回默认排除规则', () => {
    const rules = getDefaultPlotContextExcludeRules_ACU();
    expect(Array.isArray(rules)).toBe(true);
    expect(rules.length).toBeGreaterThan(0);
  });
});

describe('applyExcludeRulesToText_ACU', () => {
  it('移除匹配的标签块', () => {
    const text = '前缀<system>系统内容</system>后缀';
    const result = applyExcludeRulesToText_ACU(text, {
      excludeRules: [{ start: '<system', end: '</system>' }],
    });
    expect(result).toBe('前缀后缀');
  });
  it('多个排除规则同时生效', () => {
    const text = '<a>内容A</a>中间<b>内容B</b>';
    const result = applyExcludeRulesToText_ACU(text, {
      excludeRules: [
        { start: '<a', end: '</a>' },
        { start: '<b', end: '</b>' },
      ],
    });
    expect(result).not.toContain('内容A');
    expect(result).not.toContain('内容B');
    expect(result).toContain('中间');
  });
  it('无匹配时原文不变', () => {
    const text = '普通文本';
    const result = applyExcludeRulesToText_ACU(text, {
      excludeRules: [{ start: '<x', end: '</x>' }],
    });
    expect(result).toBe('普通文本');
  });
  it('空规则返回原文', () => {
    const text = '普通文本';
    expect(applyExcludeRulesToText_ACU(text, {})).toBe('普通文本');
  });
  it('空文本返回空', () => {
    expect(applyExcludeRulesToText_ACU('', { excludeRules: [{ start: '<a', end: '</a>' }] })).toBe('');
  });
  it('null 文本返回空字符串', () => {
    expect(applyExcludeRulesToText_ACU(null as any, {})).toBe('');
  });
  it('大小写不敏感匹配', () => {
    const text = '前缀<SYSTEM>内容</SYSTEM>后缀';
    const result = applyExcludeRulesToText_ACU(text, {
      excludeRules: [{ start: '<system', end: '</system>' }],
    });
    expect(result).toBe('前缀后缀');
  });
  it('旧标签格式回退', () => {
    const text = '前缀<tag>内容</tag>后缀';
    const result = applyExcludeRulesToText_ACU(text, {
      excludeTags: 'tag',
    });
    expect(result).toBe('前缀后缀');
  });
  it('同一规则匹配多次时全部移除', () => {
    const text = '前缀<thinking>思想1</thinking>正文1<thinking>思想2</thinking>正文2<thinking>思想3</thinking>后缀';
    const result = applyExcludeRulesToText_ACU(text, {
      excludeRules: [{ start: '<thinking>', end: '</thinking>' }],
    });
    expect(result).not.toContain('思想1');
    expect(result).not.toContain('思想2');
    expect(result).not.toContain('思想3');
    expect(result).not.toContain('<thinking>');
    expect(result).not.toContain('</thinking>');
    expect(result).toBe('前缀正文1正文2后缀');
  });
  it('多条规则各出现多次时全部彻底移除', () => {
    const text = '<draft_notes>草稿A</draft_notes>段落1<thinking>思考A</thinking>段落2<draft_notes>草稿B</draft_notes>段落3<thinking>思考B</thinking>';
    const result = applyExcludeRulesToText_ACU(text, {
      excludeRules: [
        { start: '<draft_notes>', end: '</draft_notes>' },
        { start: '<thinking>', end: '</thinking>' },
      ],
    });
    expect(result).not.toContain('草稿');
    expect(result).not.toContain('思考');
    expect(result).toBe('段落1段落2段落3');
  });
  it('未闭合的标签不会清空全部正文', () => {
    const text = '前文<thinking>未闭合的思维链...';
    const result = applyExcludeRulesToText_ACU(text, {
      excludeRules: [{ start: '<thinking>', end: '</thinking>' }],
    });
    expect(result).toBe('前文<thinking>未闭合的思维链...');
  });
  it('思考块内提及 <UpdateVariable> 等被排除标签时不会跨越思考边界误删后续正文（按 defaults 常见规则顺序）', () => {
    const text = [
      '<thinking>',
      'さらに末尾には`<标签触发>`と`<UpdateVariable>`のルールがある。',
      '</thinking>',
      '「好意心领了，学校还有门禁。」<标签触发></标签触发>',
      '<UpdateVariable>',
      '<Analysis>diff</Analysis>',
      '<JSONPatch>[]</JSONPatch>',
      '</UpdateVariable>',
      '<StatusPlaceHolderImpl/>',
    ].join('\n');
    const result = applyExcludeRulesToText_ACU(text, {
      excludeRules: [
        { start: '<UpdateVariable', end: '</UpdateVariable>' },
        { start: '<thinking', end: '</thinking>' },
      ],
    });
    expect(result).toContain('「好意心领了，学校还有门禁。」<标签触发></标签触发>');
    expect(result).toContain('<StatusPlaceHolderImpl/>');
    expect(result).not.toContain('さらに末尾には');
    expect(result).not.toContain('<UpdateVariable>');
    expect(result).not.toContain('<Analysis>');
  });
  it('多个 <thinking> 块中间存在真实被排除块时，两段思考块与真实块分别清除且保留正文', () => {
    const text = [
      '<thinking>参考 <UpdateVariable> 规则</thinking>',
      '正文A',
      '<UpdateVariable>变量1</UpdateVariable>',
      '正文B',
      '<thinking>再确认 <UpdateVariable> 语法</thinking>',
      '正文C',
    ].join('\n');
    const result = applyExcludeRulesToText_ACU(text, {
      excludeRules: [
        { start: '<UpdateVariable', end: '</UpdateVariable>' },
        { start: '<thinking', end: '</thinking>' },
      ],
    });
    expect(result).toBe('正文A\n\n正文B\n\n正文C');
  });
});

describe('applyContextTagFilters_ACU', () => {
  it('先提取后排除', () => {
    const text = '<plot>剧情内容<system>系统</system></plot>其他内容';
    const result = applyContextTagFilters_ACU(text, {
      extractRules: [{ start: '<plot', end: '</plot>' }],
      excludeRules: [{ start: '<system', end: '</system>' }],
    });
    expect(result).toContain('剧情内容');
    expect(result).not.toContain('系统');
    expect(result).not.toContain('其他内容');
  });
  it('思考块中提及 <content> 时不会被提取规则误命中，且提取 <thinking> 本身仍可用', () => {
    const text = '<thinking>提示里提到了 <content> 标签规范</thinking>\n<content>真正的正文</content>';
    expect(applyContextTagFilters_ACU(text, {
      extractRules: [{ start: '<content', end: '</content>' }],
    })).toBe('<content>真正的正文</content>');

    const onlyThinkingInText = '<thinking>先检查 <content> 再输出</thinking>\n无闭合正文';
    expect(applyContextTagFilters_ACU(onlyThinkingInText, {
      extractRules: [{ start: '<content', end: '</content>' }],
    })).toBe('<thinking>先检查 content 再输出</thinking>\n无闭合正文');

    expect(applyContextTagFilters_ACU(text, {
      extractRules: [{ start: '<thinking', end: '</thinking>' }],
    })).toBe('<thinking>提示里提到了 content 标签规范</thinking>');
  });
  it('无规则时返回原文', () => {
    expect(applyContextTagFilters_ACU('原文')).toBe('原文');
  });
});
