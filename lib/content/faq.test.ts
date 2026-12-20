import { describe, expect, it } from 'vitest';
import { faqProblems, faqStructure } from './faq';

const h = (text: string, level: 2 | 3) => ({
  type: 'heading',
  attrs: { level },
  content: text ? [{ type: 'text', text }] : [],
});
const p = (text: string) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
const doc = (...content: unknown[]) => ({ type: 'doc', content });
const codes = (document: unknown) => faqProblems(faqStructure(document)).map((x) => x.code);

describe('faqStructure', () => {
  it('reads groups, questions and their answers', () => {
    const structure = faqStructure(
      doc(p('Intro'), h('Payments', 2), h('Can I pay with cash?', 3), p('Yes, at the door.')),
    );
    expect(structure.groups).toEqual([{ text: 'Payments', anchor: 'payments', questions: 1 }]);
    expect(structure.questions).toEqual([
      {
        text: 'Can I pay with cash?',
        anchor: 'can-i-pay-with-cash',
        group: 0,
        answered: true,
        repeated: false,
        notQuestion: false,
        words: 4,
      },
    ]);
    expect(codes(doc(h('Can I pay with cash?', 3), p('Yes.')))).toEqual([]);
  });

  it('stops on an unanswered question, even with only empty paragraphs', () => {
    expect(codes(doc(h('Do you deliver on holidays?', 3), p(''), h('Next?', 3), p('Yes')))).toEqual(
      ['FAQ_QUESTION_UNANSWERED'],
    );
    expect(codes(doc(h('Last?', 3)))).toEqual(['FAQ_QUESTION_UNANSWERED']);
  });

  it('stops on a repeated question, ignoring case, accents, spaces and the final "?"', () => {
    expect(
      codes(doc(h('Can I pay with cash?', 3), p('Yes'), h('can i  pay with cash', 3), p('Yes'))),
    ).toEqual(['FAQ_QUESTION_REPEATED', 'FAQ_NOT_A_QUESTION']);
  });

  it('stops past 60 questions', () => {
    const many = Array.from({ length: 61 }, (_, i) => [h(`Question ${i}?`, 3), p('Yes')]).flat();
    expect(codes(doc(...many))).toEqual(['FAQ_TOO_MANY_QUESTIONS']);
    expect(codes(doc(...many.slice(2)))).toEqual([]);
  });

  it('warns on a heading that is not a question, a long answer and an empty group', () => {
    const long = Array.from({ length: 201 }, () => 'word').join(' ');
    expect(
      codes(doc(h('Allergies', 3), p('Ask us.'), h('Long?', 3), p(long), h('Payments', 2))),
    ).toEqual(['FAQ_NOT_A_QUESTION', 'FAQ_ANSWER_LONG', 'FAQ_GROUP_EMPTY']);
  });
});
