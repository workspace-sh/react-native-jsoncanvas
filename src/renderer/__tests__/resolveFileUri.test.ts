import {resolveFileUri} from '../utils/resolveFileUri';

describe("where a file card's picture is", () => {
  it('is found from the canvas folder, given as a path or as a URI', () => {
    const uri = 'file:///Users/sam/My%20Work/Plans/A.assets/two%20words.png';
    expect(resolveFileUri('A.assets/two words.png', '/Users/sam/My Work/Plans')).toBe(uri);
    expect(resolveFileUri('A.assets/two words.png', 'file:///Users/sam/My%20Work/Plans/')).toBe(uri);
  });
  it('keeps a name with a hash, a question mark or a percent sign whole', () => {
    expect(resolveFileUri('50% #1?.png', 'file:///w')).toBe('file:///w/50%25%20%231%3F.png');
    expect(resolveFileUri('/w/50% #1?.png')).toBe('file:///w/50%25%20%231%3F.png');
  });
  it('leaves a URI alone, and finds nothing without a folder', () => {
    expect(resolveFileUri('https://example.com/a%20b.png', '/w')).toBe('https://example.com/a%20b.png');
    expect(resolveFileUri('a.png')).toBeNull();
    expect(resolveFileUri('', '/w')).toBeNull();
  });
});
