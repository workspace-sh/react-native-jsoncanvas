import type {FileNode, GroupNode} from '../../core';
import {cardLabel} from '../utils/fileNodeLabel';
import {pictureUri, waitingFor, type RemoteImages} from '../utils/remoteImages';

const at = {x: 0, y: 0, width: 100, height: 100};
const web: FileNode = {id: 'w', type: 'file', file: 'https://example.com/a.png', ...at};
const here: FileNode = {id: 'h', type: 'file', file: 'a b.png', ...at};
const back: GroupNode = {id: 'g', type: 'group', background: 'https://example.com/back.png', ...at};
const may = (yes: boolean, asks = true): RemoteImages => ({mayLoad: () => yes, ...(asks ? {ask: async () => null} : {})});

it('loads nothing from the web until it may', () => {
  for (const node of [web, back]) {
    expect(pictureUri(node, '/folder', undefined)).toBeNull();
    expect(pictureUri(node, '/folder', may(false))).toBeNull();
    expect(waitingFor(node, may(false))).toMatch(/^https:/);
    expect(pictureUri(node, '/folder', may(true))).toMatch(/^https:/);
    expect(waitingFor(node, may(true))).toBeNull();
  }
});

it('asks about each address, not once for all', () => {
  const one: RemoteImages = {mayLoad: url => url.endsWith('/a.png')};
  expect(pictureUri(web, undefined, one)).toBe('https://example.com/a.png');
  expect(pictureUri(back, undefined, one)).toBeNull();
});

it('leaves files alone', () => {
  expect(pictureUri(here, '/folder', undefined)).toBe('file:///folder/a%20b.png');
  expect(waitingFor(here, undefined)).toBeNull();
});

it('says in the card what a tap does, and the site', () => {
  expect(cardLabel(web, 'onReveal', may(false))).toEqual({name: 'Load Image', detail: 'example.com', centred: true});
  expect(cardLabel(web, 'onReveal', may(false, false))).toEqual({name: 'Image Not Loaded', detail: 'example.com', centred: true});
  expect(cardLabel(web, 'onReveal', may(true))).toBeNull();
  expect(cardLabel(here, 'always', undefined)).toEqual({name: 'a b.png', detail: undefined, centred: false});
});

describe('where the host says a picture is', () => {
  const places = new Map<string, string | null>([['a b.png', '/other/a b.png'], ['gone.png', null], ['back.png', 'file:///other/back.png']]);
  const from = (file: string) => places.get(file);
  const image = (file: string): FileNode => ({...here, file});

  it('is where it is loaded from, for a card and for a group', () => {
    expect(pictureUri(here, from, undefined)).toBe('file:///other/a%20b.png');
    expect(pictureUri({...back, background: 'back.png'}, from, undefined)).toBe('file:///other/back.png');
  });

  it('can be nowhere, and then the card says its name', () => {
    expect(pictureUri(image('gone.png'), from, undefined)).toBeNull();
    expect(cardLabel(image('gone.png'), 'onReveal', undefined, from)).toEqual({name: 'gone.png', detail: undefined, centred: true});
    expect(cardLabel(here, 'onReveal', undefined, from)).toBeNull();
    expect(cardLabel(here, 'always', undefined, from)).toEqual({name: 'a b.png', detail: undefined, centred: false});
  });

  it('can be not known yet, and then nothing is said', () => {
    expect(pictureUri(image('later.png'), from, undefined)).toBeUndefined();
    expect(cardLabel(image('later.png'), 'onReveal', undefined, from)).toBeNull();
  });

  it("isn't asked about a picture on the web", () => {
    expect(pictureUri(web, from, may(true))).toBe('https://example.com/a.png');
    expect(pictureUri(web, from, may(false))).toBeNull();
    expect(pictureUri(back, from, may(true))).toBe('https://example.com/back.png');
    expect(cardLabel(web, 'onReveal', may(true), from)).toBeNull();
  });
});
