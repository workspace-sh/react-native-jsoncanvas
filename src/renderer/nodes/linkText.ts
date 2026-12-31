/** What a link card says: the site, and its address under it, each cut short to fit across the card. */
export function linkText(url: string, width: number, measure: {site: (text: string) => number; address: (text: string) => number}): {site: string; address: string} {
  const site = url.match(/^https?:\/\/([^/?#]+)/)?.[1] ?? url;
  return {site: cutToFit(site, width, measure.site), address: cutToFit(url, width, measure.address)};
}

function cutToFit(text: string, width: number, measure: (text: string) => number): string {
  if (measure(text) <= width) return text;
  const letters = [...text];
  let fits = 0;
  let over = letters.length;
  while (over - fits > 1) {
    const middle = Math.floor((fits + over) / 2);
    if (measure(letters.slice(0, middle).join('') + '…') <= width) fits = middle;
    else over = middle;
  }
  return letters.slice(0, fits).join('') + '…';
}
