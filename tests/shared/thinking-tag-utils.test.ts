/**
 * tests/shared/thinking-tag-utils.test.ts
 * 思考块内部标签剥离尖括号工具单元测试
 */
import { describe, it, expect } from 'vitest';
import { stripAngleBracketsInsideThinkingBlocks_ACU } from '../../src/shared/thinking-tag-utils';

describe('stripAngleBracketsInsideThinkingBlocks_ACU', () => {
  it('剥离 <thinking> / <think> / <thought> 内部标签的尖括号，并保留外层思考标签与块外真实标签', () => {
    const input = [
      '<thinking>参考 `<alternative_format>` 与 `<标签触发>` と `<UpdateVariable>` 的规则</thinking>',
      '<think>检查 <tableEdit> 和 <keywords>fake</keywords></think>',
      '<thought>确认 <plot>草稿</plot> 格式</thought>',
      '正文内容<标签触发></标签触发><UpdateVariable><Analysis>ok</Analysis></UpdateVariable>',
    ].join('\n');

    const result = stripAngleBracketsInsideThinkingBlocks_ACU(input);

    expect(result).toContain('<thinking>参考 `alternative_format` 与 `标签触发` と `UpdateVariable` 的规则</thinking>');
    expect(result).toContain('<think>检查 tableEdit 和 keywordsfake/keywords</think>');
    expect(result).toContain('<thought>确认 plot草稿/plot 格式</thought>');
    expect(result).toContain('<标签触发></标签触发>');
    expect(result).toContain('<UpdateVariable><Analysis>ok</Analysis></UpdateVariable>');
  });

  it('多个思考块之间夹杂真实标签时，仅处理各自思考块内部而不破坏中间正文标签', () => {
    const input = [
      '<thinking>第一段提及 <UpdateVariable> 规则</thinking>',
      '<story><UpdateVariable>保留这段真实标签</UpdateVariable></story>',
      '<thinking>第二段提及 <标签触发> 规则</thinking>',
    ].join('\n');

    const result = stripAngleBracketsInsideThinkingBlocks_ACU(input);

    expect(result).toBe([
      '<thinking>第一段提及 UpdateVariable 规则</thinking>',
      '<story><UpdateVariable>保留这段真实标签</UpdateVariable></story>',
      '<thinking>第二段提及 标签触发 规则</thinking>',
    ].join('\n'));
  });

  it('支持带属性的开始标签、带空白的结束标签与大小写混写', () => {
    const input = '<THINKING id="1" data-role="cot">提及 <UpdateVariable> 与 <tableEdit></THINKING >\n<THINK>草稿 <plot></think>';
    const result = stripAngleBracketsInsideThinkingBlocks_ACU(input);

    expect(result).toBe('<THINKING id="1" data-role="cot">提及 UpdateVariable 与 tableEdit</THINKING >\n<THINK>草稿 plot</think>');
  });

  it('思考块内部存在嵌套双层尖括号时完整剥离', () => {
    const input = '<thinking>举例 <<UpdateVariable>> 和 <<<tag>>></thinking>';
    expect(stripAngleBracketsInsideThinkingBlocks_ACU(input)).toBe('<thinking>举例 UpdateVariable 和 tag</thinking>');
  });

  it('不会误伤非目标标签名、自闭合思考标签、未闭合思考标签以及孤立的 < 或 -> 比较符号', () => {
    const input = [
      '<thinker>不要动 <UpdateVariable></thinker>',
      '<think-box>不要动 <UpdateVariable></think-box>',
      '<think/><think /><UpdateVariable>保留</UpdateVariable>',
      '<thinking>x -> y 且判断 a < b，提及 <tag></thinking>',
      '<thinking>未闭合思考块 <UpdateVariable>',
    ].join('\n');

    const result = stripAngleBracketsInsideThinkingBlocks_ACU(input);

    expect(result).toContain('<thinker>不要动 <UpdateVariable></thinker>');
    expect(result).toContain('<think-box>不要动 <UpdateVariable></think-box>');
    expect(result).toContain('<think/><think /><UpdateVariable>保留</UpdateVariable>');
    expect(result).toContain('<thinking>x -> y 且判断 a < b，提及 tag</thinking>');
    expect(result).toContain('<thinking>未闭合思考块 <UpdateVariable>');
  });
});
