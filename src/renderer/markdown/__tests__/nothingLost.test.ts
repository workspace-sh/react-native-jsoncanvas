// hast-util-from-html is ESM-only, which ts-jest can't load: a picture is all the HTML here.
jest.mock('hast-util-from-html', () => ({
  fromHtml: () => ({type: 'root', children: [{type: 'element', tagName: 'img', properties: {alt: 'a hill', src: 'x.png'}, children: []}]}),
}));

import {paragraphRuns} from '../paragraphRuns';
import {parseToSegments, toPlainText} from '../parseToSegments';

const drawn = (md: string) =>
  paragraphRuns(parseToSegments(md))
    .map(run => ('lineBreak' in run ? '\n' : run.text))
    .join('');

describe('what a card says is drawn, all of it', () => {
  it('draws a list inside a list, as deep as it goes', () => {
    expect(drawn('- one\n  - two\n    - three\n- four')).toBe('• one\n    • two\n        • three\n• four');
    expect(drawn('1. one\n   1. two\n   2. three\n2. four')).toBe('1. one\n    1. two\n    2. three\n2. four');
    expect(drawn('1. one\n   - two **bold** end\n2. three')).toBe('1. one\n    • two bold end\n2. three');
    expect(drawn('- - deep')).toBe('• \n    • deep');
  });

  it('draws a task as done or not', () => {
    expect(drawn('- [ ] call\n  - [x] find the number\n- buy')).toBe('[ ] call\n    [x] find the number\n• buy');
    expect(drawn('1. [x] first')).toBe('1. [x] first');
  });

  it('draws everything else in a list item, each on a line of its own', () => {
    expect(drawn('- one\n\n  more of it\n- two')).toBe('• one\n    more of it\n• two');
    expect(drawn('- one\n\n  > said **so** then\n\n  ```\n  a\n  b\n  ```\n\n  # Head')).toBe('• one\n    said so then\n    a\n    b\n    Head');
    expect(drawn('- # Head\n- two')).toBe('• Head\n• two');
    expect(drawn('- one\n  - two\n    still two')).toBe('• one\n    • two\n    still two');
  });

  it("draws a table's rows", () => {
    expect(drawn('| who | when |\n|---|---|\n| Jo **B** | |\n| Sam | noon |')).toBe('who | when\nJo B | \nSam | noon');
  });

  it('breaks a line where it is broken', () => {
    // Under it, with no empty line between.
    for (const md of ['one  \ntwo', 'one\\\ntwo', 'one\ntwo', '> one\n> two']) expect(drawn(md)).toBe('one\ntwo');
    expect(drawn('a **b**\n**c** d\n\n# e')).toBe('a b\nc d\n\ne');
    expect(drawn('- one  \n  two')).toBe('• one\ntwo');
  });

  it("says a picture's words, or its file's name", () => {
    expect(drawn('see ![the hill](a/hill.png) here')).toBe('see the hill here');
    expect(drawn('![](a/my%20hill.png?w=2)')).toBe('my hill.png');
    expect(drawn('![][hill]\n\n[hill]: a.png')).toBe('hill');
    expect(drawn('<img src="x.png" alt="a hill">')).toBe('a hill');
  });

  it("keeps a quote's sentence on its line", () => {
    expect(drawn('> only **if** so\n>\n> - one\n>   - two')).toBe('only if so\n• one\n    • two');
  });

  it('is found by its words', () => {
    expect(toPlainText('- one\n  - nested words\n\n| cell |\n|---|\n| value |')).toMatch(/nested words.*cell.*value/);
  });
});
