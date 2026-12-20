import { countWords } from './document';
import { anchorFor } from './anchors';

/*
 * The FAQ's shape (F15 C §3.4): a Subheading (level 3) starts a question and its answer is every
 * block until the next heading; a Heading (level 2) starts a group. Ids come from `anchorFor`
 * over every heading in order, so they match the page's heading ids.
 */

export const FAQ_MAX_QUESTIONS = 60;
export const FAQ_ANSWER_LONG_WORDS = 200;

export interface FaqQuestion {
  text: string;
  anchor: string;
  /** Index of the group (level-2 heading) it sits under, or null before any group. */
  group: number | null;
  answered: boolean;
  repeated: boolean;
  notQuestion: boolean;
  words: number;
}

export interface FaqGroup {
  text: string;
  anchor: string;
  questions: number;
}

export interface FaqStructure {
  questions: FaqQuestion[];
  groups: FaqGroup[];
}

interface RawNode {
  type?: unknown;
  text?: unknown;
  attrs?: unknown;
  content?: unknown;
}

const nodesOf = (value: unknown): RawNode[] =>
  Array.isArray(value)
    ? value.filter((node): node is RawNode => typeof node === 'object' && node !== null)
    : [];

function textOf(node: RawNode): string {
  if (node.type === 'text' && typeof node.text === 'string') return node.text;
  if (node.type === 'hardBreak') return ' ';
  return nodesOf(node.content)
    .map(textOf)
    .join(node.type === 'listItem' || node.type === 'blockquote' ? ' ' : '');
}

const levelOf = (node: RawNode) =>
  typeof node.attrs === 'object' &&
  node.attrs !== null &&
  (node.attrs as { level?: unknown }).level === 3
    ? 3
    : 2;

/** Lowercased, accents removed, spaces collapsed, a final "?" dropped. */
export const sameQuestionKey = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*\?$/, '');

export function faqStructure(document: unknown): FaqStructure {
  const root = typeof document === 'object' && document !== null ? (document as RawNode) : {};
  const used = new Set<string>();
  const questions: FaqQuestion[] = [];
  const groups: FaqGroup[] = [];
  let answer: string[] | null = null;

  const close = () => {
    const current = questions.at(-1);
    if (current && answer) {
      const text = answer.join(' ').trim();
      current.answered = text.length > 0;
      current.words = countWords(text);
    }
    answer = null;
  };

  for (const node of nodesOf(root.content)) {
    if (node.type === 'heading') {
      close();
      const text = textOf(node).replace(/\s+/g, ' ').trim();
      const anchor = anchorFor(text, used);
      if (levelOf(node) === 2) {
        groups.push({ text, anchor, questions: 0 });
        continue;
      }
      const group = groups.length ? groups.length - 1 : null;
      if (group !== null && groups[group]) groups[group].questions += 1;
      questions.push({
        text,
        anchor,
        group,
        answered: false,
        repeated: false,
        notQuestion: !text.endsWith('?'),
        words: 0,
      });
      answer = [];
      continue;
    }
    if (answer) answer.push(textOf(node));
  }
  close();

  const seen = new Set<string>();
  for (const question of questions) {
    const key = sameQuestionKey(question.text);
    if (seen.has(key)) question.repeated = true;
    seen.add(key);
  }
  return { questions, groups };
}

export type FaqProblem =
  | { code: 'FAQ_QUESTION_UNANSWERED'; level: 'stop'; words: string }
  | { code: 'FAQ_QUESTION_REPEATED'; level: 'stop'; words: string }
  | { code: 'FAQ_TOO_MANY_QUESTIONS'; level: 'stop'; words: string }
  | { code: 'FAQ_NOT_A_QUESTION'; level: 'warning'; words: string }
  | { code: 'FAQ_ANSWER_LONG'; level: 'warning'; words: string }
  | { code: 'FAQ_GROUP_EMPTY'; level: 'warning'; words: string };

/** The FAQ's publish stops and warnings, stops first. */
export function faqProblems(structure: FaqStructure): FaqProblem[] {
  const stops: FaqProblem[] = [];
  const warnings: FaqProblem[] = [];
  if (structure.questions.length > FAQ_MAX_QUESTIONS) {
    stops.push({
      code: 'FAQ_TOO_MANY_QUESTIONS',
      level: 'stop',
      words: `The FAQ can have up to ${FAQ_MAX_QUESTIONS} questions.`,
    });
  }
  for (const question of structure.questions) {
    const shown = question.text || 'A question';
    if (!question.answered) {
      stops.push({
        code: 'FAQ_QUESTION_UNANSWERED',
        level: 'stop',
        words: `'${shown}' has no answer. Write one, or remove the question.`,
      });
    }
    if (question.repeated) {
      stops.push({
        code: 'FAQ_QUESTION_REPEATED',
        level: 'stop',
        words: `'${shown}' is asked twice.`,
      });
    }
    if (question.notQuestion) {
      warnings.push({
        code: 'FAQ_NOT_A_QUESTION',
        level: 'warning',
        words: `'${shown}' doesn't read as a question.`,
      });
    }
    if (question.words > FAQ_ANSWER_LONG_WORDS) {
      warnings.push({
        code: 'FAQ_ANSWER_LONG',
        level: 'warning',
        words: `This answer is ${question.words} words. Short answers are easier to read on a phone.`,
      });
    }
  }
  for (const group of structure.groups) {
    if (group.questions === 0) {
      warnings.push({
        code: 'FAQ_GROUP_EMPTY',
        level: 'warning',
        words: `The '${group.text || 'untitled'}' group has no questions.`,
      });
    }
  }
  return [...stops, ...warnings];
}
