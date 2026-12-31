import React, {type ReactNode} from 'react';
import {Group} from 'react-native-skia';

/** What's in a card, less where the cards over it cover it (`coveredBy`). */
export function Uncovered({by, children}: {by: readonly string[] | undefined; children: ReactNode}) {
  let shown = <>{children}</>;
  for (const outline of by ?? []) shown = <Group clip={outline} invertClip>{shown}</Group>;
  return shown;
}
