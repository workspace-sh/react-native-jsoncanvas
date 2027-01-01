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
