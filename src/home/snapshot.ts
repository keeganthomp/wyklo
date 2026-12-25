// The server draws the homepage chart before the browser has its size, so candles sit a fixed
// distance apart. `fits` is how many a common phone or laptop shows, and `reach` how far past them the
// scale looks, in candles. See autoscale.ts. `sent` covers wider screens.
export const layouts = {
  phone: { spacing: 8, fits: 36.5, reach: 4, sent: 54 },
  wide: { spacing: 10, fits: 130, reach: 7, sent: 190 },
}
// How many candles rise together.
export const sliceSize = 3
// The same width as the media query in home.css.
export const spacing = (width: number) => (width < 570 ? layouts.phone : layouts.wide).spacing
