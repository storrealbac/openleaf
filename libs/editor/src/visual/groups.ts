/*
 * Adapted from Overleaf (AGPL-3.0):
 * services/web/frontend/js/features/source-editor/languages/latex/latex-language.ts
 * (the `typeMap` and the `NodeProp.group.add` call), at commit
 * e039ad26c5bf5422eb57b89fc7e57c75055e631d. Changed: only the five groups the visual mode
 * uses; `$CtrlSeq` is told from the node's name (Overleaf reads its own token list); the
 * groups the grammar already gives a node are kept (Overleaf's TODO asks whether they are
 * overridden: they are, NodeProp.group has no `combine`). See NOTICE.md.
 */
import { LanguageSupport } from '@codemirror/language';
import { NodeProp, type NodeType } from '@lezer/common';
import { latex, latexLanguage } from 'codemirror-lang-latex';

const TYPE_MAP: Readonly<Record<string, readonly string[]>> = {
  PartCtrlSeq: ['$SectioningCtrlSeq'],
  ChapterCtrlSeq: ['$SectioningCtrlSeq'],
  SectionCtrlSeq: ['$SectioningCtrlSeq'],
  SubSectionCtrlSeq: ['$SectioningCtrlSeq'],
  SubSubSectionCtrlSeq: ['$SectioningCtrlSeq'],
  ParagraphCtrlSeq: ['$SectioningCtrlSeq'],
  SubParagraphCtrlSeq: ['$SectioningCtrlSeq'],
  HrefCommand: ['$CommandTooltipCommand'],
  Include: ['$CommandTooltipCommand'],
  Input: ['$CommandTooltipCommand'],
  Subfile: ['$CommandTooltipCommand'],
  Ref: ['$CommandTooltipCommand'],
  UrlCommand: ['$CommandTooltipCommand'],
  TextBoldCommand: ['$ToggleTextFormattingCommand'],
  TextItalicCommand: ['$ToggleTextFormattingCommand'],
  TextSmallCapsCommand: ['$OtherTextFormattingCommand'],
  TextTeletypeCommand: ['$OtherTextFormattingCommand'],
  TextMediumCommand: ['$OtherTextFormattingCommand'],
  TextSansSerifCommand: ['$OtherTextFormattingCommand'],
  TextSuperscriptCommand: ['$OtherTextFormattingCommand'],
  TextSubscriptCommand: ['$OtherTextFormattingCommand'],
  StrikeOutCommand: ['$OtherTextFormattingCommand'],
  EmphasisCommand: ['$OtherTextFormattingCommand'],
  UnderlineCommand: ['$OtherTextFormattingCommand'],
};

export function visualGroups(type: NodeType): string[] | undefined {
  const own = type.prop(NodeProp.group) ?? [];
  const added: string[] = [];
  if (type.name === 'CtrlSeq' || type.name.endsWith('CtrlSeq') || type.name.endsWith('CtrlSym')) added.push('$CtrlSeq');
  const mapped = TYPE_MAP[type.name];
  if (mapped) added.push(...mapped);
  return added.length > 0 ? [...own, ...added] : own.length > 0 ? [...own] : undefined;
}

export const latexWithGroups = latexLanguage.configure({ props: [NodeProp.group.add(visualGroups)] });

export function latexSupport(config: Parameters<typeof latex>[0]): LanguageSupport {
  const support = latex(config);
  return new LanguageSupport(latexWithGroups, support.support);
}
