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

  it('思考块内包含反引号包裹的 `<thinking>...</thinking>` 自引用时不会提前闭合，后续 `<tableEdit>` 也会被完整剥离', () => {
    const input = [
      '<thinking>',
      '- 确保输出格式为 `<thinking>...</thinking>` 后紧跟 `<content><tableEdit>...</tableEdit></content>`。',
      '</thinking>',
      '<content>',
      '<tableEdit>',
      "UPDATE protagonist_info SET experience = 'ok' WHERE row_id = 1;",
      '</tableEdit>',
      '</content>',
    ].join('\n');

    const result = stripAngleBracketsInsideThinkingBlocks_ACU(input);

    expect(result).toBe([
      '<thinking>',
      '- 确保输出格式为 `thinking.../thinking` 后紧跟 `contenttableEdit.../tableEdit/content`。',
      '</thinking>',
      '<content>',
      '<tableEdit>',
      "UPDATE protagonist_info SET experience = 'ok' WHERE row_id = 1;",
      '</tableEdit>',
      '</content>',
    ].join('\n'));
  });

  it('支持思考块内不带反引号的嵌套同名思考标签、孤立闭合标签，以及跨多段思考块的行内反引号引用', () => {
    const nestedBare = [
      '<thinking>格式为 <thinking>...</thinking> 后跟 <tableEdit>fake</tableEdit></thinking>',
      '<tableEdit>REAL</tableEdit>',
    ].join('\n');
    expect(stripAngleBracketsInsideThinkingBlocks_ACU(nestedBare)).toBe([
      '<thinking>格式为 thinking.../thinking 后跟 tableEditfake/tableEdit</thinking>',
      '<tableEdit>REAL</tableEdit>',
    ].join('\n'));

    const orphanCloseBare = [
      '<thinking>注意结尾写 </thinking> 后再写 <tableEdit>fake</tableEdit>',
      '</thinking>',
      '<tableEdit>REAL</tableEdit>',
    ].join('\n');
    expect(stripAngleBracketsInsideThinkingBlocks_ACU(orphanCloseBare)).toBe([
      '<thinking>注意结尾写 /thinking 后再写 tableEditfake/tableEdit',
      '</thinking>',
      '<tableEdit>REAL</tableEdit>',
    ].join('\n'));

    const multiBlocksWithBacktickUnbalanced = [
      '<thinking>第一段提到 `<thinking>` 和 `<tableEdit>`</thinking>',
      '<story><UpdateVariable>保留正文</UpdateVariable></story>',
      '<thinking>第二段提到 `</thinking>` 和 `<标签触发>`</thinking>',
    ].join('\n');
    expect(stripAngleBracketsInsideThinkingBlocks_ACU(multiBlocksWithBacktickUnbalanced)).toBe([
      '<thinking>第一段提到 `thinking` 和 `tableEdit`</thinking>',
      '<story><UpdateVariable>保留正文</UpdateVariable></story>',
      '<thinking>第二段提到 `/thinking` 和 `标签触发`</thinking>',
    ].join('\n'));
  });
});
