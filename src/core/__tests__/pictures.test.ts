import {siteOf, webPictureOf, webPictures} from '../pictures';
import type {CanvasNode} from '../types';

const at = {x: 0, y: 0, width: 100, height: 100};
const file = (id: string, name: string): CanvasNode => ({id, type: 'file', file: name, ...at});

it('finds the pictures a canvas shows from the web, each once', () => {
  expect(
    webPictures({
      nodes: [
        file('a', 'https://example.com/a.png'),
        file('b', 'photos/b.png'),
        {id: 'g', type: 'group', background: 'http://example.org/back.jpg', ...at},
        file('c', 'HTTPS://EXAMPLE.COM/c.SVG'),
        file('d', 'https://example.com/a.png'),
        file('e', 'https://example.com/page'),
        {id: 'l', type: 'link', url: 'https://example.com/a.png', ...at},
      ],
    }),
  ).toEqual(['https://example.com/a.png', 'http://example.org/back.jpg', 'HTTPS://EXAMPLE.COM/c.SVG']);
  expect(webPictures({})).toEqual([]);
});

it('says nothing of a file’s picture', () => {
  for (const name of ['a.png', '/tmp/a.png', 'file:///tmp/a.png']) expect(webPictureOf(file('a', name))).toBeNull();
});

it('names the site, without what else an address holds', () => {
  expect(siteOf('https://user:word@Example.com:8080/a.png')).toBe('example.com');
  expect(siteOf('http://example.com')).toBe('example.com');
});
