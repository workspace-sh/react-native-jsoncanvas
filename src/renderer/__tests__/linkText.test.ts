import {linkText} from '../nodes/linkText';

const measure = {site: (t: string) => [...t].length * 10, address: (t: string) => [...t].length * 5};

it('says the site, and the address once', () => {
  expect(linkText('https://example.com/a?b', 400, measure)).toEqual({site: 'example.com', address: 'https://example.com/a?b'});
});
it('cuts either short to fit the card', () => {
  const {site, address} = linkText('https://a-very-long-name.example.com/and/a/path', 100, measure);
  expect(site).toBe('a-very-lo…');
  expect(address).toBe('https://a-very-long…');
});
it('has an address that is no web address as it is', () => {
  expect(linkText('mailto:a@example.com', 400, measure).site).toBe('mailto:a@example.com');
});
