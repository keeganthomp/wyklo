import { createHash } from 'node:crypto'
import { studies } from '../src/chart/indicators.ts'
import { drawingModes } from '../src/chart/drawings.ts'
import {
  assetName,
  assets,
  listed,
  marketPath,
  nameParts,
  symbols,
  type Ticker,
} from '../src/market/assets.ts'
import { chartPath } from '../src/chart/location.ts'
import { frameKeys } from '../src/market/timeline.ts'
import { roomPath } from '../src/rooms/invite.ts'
import { missingPage, repository, siteOrigin } from '../src/shared/hosts.ts'
import { creditLink, dataCredit } from '../src/shared/credit.ts'
import { roomSize, roomTime } from '../src/shared/limits.ts'
import { renderIcons } from '../src/ui/icons.ts'
import { card, drawings, icon } from './cards.ts'
import { legal } from './legal.ts'

const day = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' })
const list = new Intl.ListFormat('en-GB', { type: 'conjunction' })
const coins = listed.filter((s) => !assets[s].stock)
const stocks = listed.filter((s) => assets[s].stock)
// Naming every stock would bury the sentence.
const describeMarkets = (name: (symbol: Ticker) => string) =>
  `${coins.map(name).join(', ')} and ${stocks.length} onchain stocks, including ${list.format(stocks.slice(0, 5).map(name))}`
const markets = describeMarkets((s) => s)
// Real money can't trade a stock everywhere, because its issuer decides where.
const whereStocks = 'Stocks can’t be traded live in some countries, including the US and the UK.'
const indicators = list.format(Object.values(studies).map(([name]) => name))
const tools = list.format(
  Object.entries(drawingModes)
    .filter(([key]) => key !== 'cross')
    .map(([, name]) => name),
)

// Change `updated` with a guide's words. Search engines read it as the last meaningful edit.
const guides = [
  {
    slug: 'charts',
    label: 'Live charts',
    caption: 'Candles, indicators and drawing tools',
    title: 'How to read a candlestick chart',
    updated: '2026-12-26',
    description:
      'Each candle shows where a price opened, closed and traveled in one interval. See how to read them, compare trends and mark levels on a live chart.',
    sections: [
      [
        'What does one candle show?',
        'On a 15-minute chart, the body connects the opening and closing prices for those 15 minutes. The thin line marks the high and low. The newest candle can change until the interval ends.',
      ],
      [
        'Which price am I seeing?',
        'BTC, ETH, ZEC and HYPE track wrapped assets on Solana, so their prices can differ from the native coins. Stocks are tokens that follow a share and trade around the clock, so they can drift from the stock market while it is closed. The price available for your order also depends on its size.',
      ],
      [
        'Which markets and intervals are there?',
        `Wyklo charts ${markets} in US dollars. Candles run from one minute to one week: ${frameKeys.join(', ')}.`,
      ],
      [
        'How do I compare trends?',
        'Open Indicators and select EMA 9 and EMA 21. The shorter average reacts more quickly to recent closes. Change the interval to see how the same move looks over a longer period.',
      ],
      [
        'Which indicators can I use?',
        `Wyklo has ${indicators}. Bollinger Bands sit two standard deviations from a 20-period average. MACD is the 12-period EMA minus the 26-period EMA, with a nine-period signal line. RSI uses Wilder smoothing. VWAP restarts at midnight UTC and shows on intraday charts.`,
      ],
      [
        'How do I mark a level?',
        `Open Draw and pick a tool: ${tools}. Lines snap to the nearest candle price. Hold Alt or Option to place them freely. Leave a horizontal line, a trend line or a box and dots show where price met it while you were away.`,
      ],
      [
        'Can I get a price alert?',
        'Yes. Open the bell and set a price, or select a horizontal line and tap the bell beside it. Each alert fires once. Turn on “Alert me when Wyklo is closed” to get a notification with no tab open. On iPhone and iPad, add Wyklo to the Home Screen first.',
      ],
    ],
  },
  {
    slug: 'paper-trading',
    label: 'Paper trading',
    caption: 'Practice with simulated dollars',
    title: 'How to paper trade',
    updated: '2026-12-27',
    description:
      'Paper trading means buying and selling at market prices with simulated money. Wyklo starts you with $10,000 in practice dollars, with no account or wallet.',
    sections: [
      [
        'How do I place a practice order?',
        'Choose a market, tap Buy and check that Paper is selected. Enter a dollar amount and review the order. For example, at $150 per SOL, a $75 purchase represents half a SOL before any costs.',
      ],
      [
        'Can I set a limit order?',
        'Yes. Choose Limit and enter your price. Drag its marker on the chart to try another price, then confirm the update. Limits fill only while Wyklo is open in an active tab.',
      ],
      [
        'How close is it to real trading?',
        'Market orders use an estimated fill for your order size when one is available, and the displayed price otherwise. Paper trading leaves out network costs, extra slippage and partial fills, so real results can be worse.',
      ],
      [
        'Where do my trades go?',
        'Open Portfolio to review your practice trades. You can also show buys and sells on the chart. Paper activity is stored in this browser, so clearing site data can erase it.',
      ],
      [
        'What changes in Live mode?',
        `Live trades real money. Tap Paper in the ticket to switch, connect a Solana wallet, enter an amount and approve each trade in the wallet. Wyklo never holds your money. A market order trades straight from the wallet. While a limit order is open, its money is held by Jupiter, the exchange that fills it. Orders settle in USDC and fees apply. ${whereStocks}`,
      ],
    ],
  },
  {
    slug: 'chart-rooms',
    label: 'Chart rooms',
    caption: 'Follow, chat and draw together',
    title: 'How to share a live chart with friends',
    updated: '2026-12-26',
    description:
      'A Wyklo chart room lets people follow one market, chat and draw together in real time. Anyone with the invite link can join without an account.',
    sections: [
      [
        'How do I share one candle?',
        'Tap a candle, open Share and choose Copy chart link. The link includes the market, interval, candle time and pinned price, and its preview shows the candles and price. Skip the tap to share just the market and interval.',
      ],
      [
        'How do I invite someone?',
        `Choose Start a room. On a phone it’s under Share. On a computer, Wyklo copies the link and shows a code to scan with a phone. On a phone, pick who to send it to. A room holds ${roomSize.people} people and lasts up to ${roomTime.hours} hours. The host can end it early.`,
      ],
      [
        'How do I see what the host sees?',
        'Choose Follow host to match the visible time range. Pan or zoom to stop following. To point out a candle, tap it and choose Add price to chat. Others can tap the shared price to find that candle.',
      ],
      [
        'Who can draw?',
        'Everyone in the room, right away. The host sets the market and interval, and can turn drawing off for anyone.',
      ],
      [
        'What does the room invitation reveal?',
        'The preview shows the market’s candles and price, and the interval when the link was copied. It leaves out names, messages, drawings and trades. Treat the full link as an invitation, including when you paste it into a messaging app.',
      ],
      [
        'What stays private in the room?',
        'Each person decides whether to share trade markers. Balances and order sizes stay private. Nobody in the room sees your IP address, because cursors travel through a relay.',
      ],
    ],
  },
]

const pages = [
  {
    slug: '',
    label: 'Chart together.',
    caption: 'Open source charting platform',
    title: 'Wyklo — Chart together, live',
    description:
      'An open source charting platform. Send a link, see each other’s cursors and draw on the same live chart. Practice on paper or trade from your own wallet. Free, with no account.',
  },
  {
    slug: 'app',
    label: 'Open a live chart',
    caption: 'Indicators, drawing tools and alerts',
    title: 'Live charts in your browser | Wyklo',
    description:
      'Open a live chart in your browser. Add indicators, draw levels, set alerts, practice on paper or trade from your own wallet. No account required.',
  },
  ...guides,
  ...legal,
]

const linkTo = (symbol: Ticker) => `<a href="${marketPath(symbol)}">${symbol}</a>`
const marketLinks = describeMarkets(linkTo)
const copyButton = renderIcons(
  '<button id="copy" aria-label="Copy token address"><i data-i="copy"></i><i data-i="check"></i></button>',
)

const marketPages = listed.map((symbol) => {
  const [name, wrapped] = nameParts(symbol)
  const { stock } = assets[symbol]
  const title = `${name} (${symbol}) price chart in USD | Wyklo`
  const description = `See the live ${symbol} price in US dollars with a 90-day candlestick chart, daily range, volume and change. Free, with no account.`
  const token = stock
    ? `Wyklo follows a token on Solana that ${wrapped} issues to track ${name}. It trades around the clock, so its price can drift from the stock market, most of all while that is closed.`
    : wrapped
      ? `Wyklo follows ${wrapped}, a wrapped version of ${name} on Solana, so its price can differ from native ${name}.`
      : symbol === 'SOL'
        ? 'SOL is the native token of the Solana network. Trading pools use its wrapped form, which is always worth one SOL.'
        : `Wyklo follows ${name} on Solana.`
  const others = listed.filter((other) => other !== symbol).map(linkTo)
  return {
    slug: marketPath(symbol).slice(1),
    label: symbol + '/USD',
    caption: name + ' price chart',
    title,
    description,
    body: `<h1>${name} price chart</h1><!--quote--><a class="start" href="/app#chart=${symbol}:15m">Open live chart</a><h2>Which ${symbol} is this?</h2><p>${token} The token address is <code>${assets[symbol].mint}</code>${copyButton}</p><h2>Where does the price come from?</h2><p>The live price follows one of the deepest ${symbol} trading pools on Solana. Candles and volume combine trades from every pool.${stock ? ' Older candles are adjusted for dividends and splits.' : ''} Prices are in USDC, counted as one dollar.</p><h2>Can I trade ${symbol} here?</h2><p>Yes. <a href="/paper-trading">Paper trading</a> gives you $10,000 in simulated dollars, with no account or wallet. When you’re ready, switch to Live in the app and trade ${symbol} with real money from your own Solana wallet.${stock ? ' ' + whereStocks : ''}</p><h2>Other markets</h2><p class="others">${others.join('')}</p>`,
  }
})

const sketch = ({ main, other, dotted, ring }: (typeof drawings)[string]) =>
  `<svg class="drawing" viewBox="0 60 600 300" aria-hidden="true"><path d="${other}"${dotted ? ' stroke-dasharray="0.1 8"' : ''}/><path d="${main}"/><circle cx="${ring[0]}" cy="${ring[1]}" r="5"/></svg>`

// The line stops at a ring and only dots carry on. It stretches to any screen, so the ring is
// drawn as two round line ends, which keep their shape.
const { main: known, other: unknown, ring: end } = drawings['paper-trading']
const dot = `M${end.map((at) => at.toFixed(1)).join(' ')}h0`
const missing = `<svg class="drawing" viewBox="0 60 600 300" preserveAspectRatio="none" aria-hidden="true"><path d="${unknown}" stroke-dasharray="0.1 8"/><path d="${known}"/><path class="ring" d="${dot}"/><path class="hole" d="${dot}"/></svg><h1>Nothing<br>to chart.</h1><div class="intro"><p>This page doesn’t exist, or it has moved.</p><div class="actions"><a class="start" href="/app">Open charts</a><a class="source" href="/">Go home</a></div></div>`

// Browsers, Cloudflare and link previews keep images by address, so a new drawing needs a new one. Cloudflare
// ignores anything after a question mark, so the version goes in the name. The server takes it off again.
const versioned = (name: string, image: string | Buffer) =>
  name.replace('.', '.' + createHash('sha256').update(image).digest('hex').slice(0, 8) + '.')

export function discover(
  files: Record<string, [string, string]>,
  css: string,
  origin = siteOrigin,
  marketHead = '',
) {
  const nav = (entries: typeof legal) =>
    entries.map((p) => `<a href="/${p.slug}">${p.label}</a>`).join('')
  const footer = `<footer><a class="brand" href="/">Wyklo</a><div class="links"><div class="guides">${nav(guides)}</div><div class="legal">${nav(legal)}</div></div><a class="open" href="/app">Open app</a></footer>`
  for (const size of [48, 180, 192, 512])
    files['wyklo-' + size + '.png'] = ['image/png', icon(size).toString('base64')]
  // Some browsers and feed readers ask for this without reading a page. They all accept a PNG.
  files['favicon.ico'] = files['wyklo-48.png']
  const publisher = { '@id': origin + '/#organization' }
  const site = {
    '@type': 'WebSite',
    '@id': origin + '/#site',
    url: origin + '/',
    name: 'Wyklo',
    publisher,
  }
  const organization = {
    '@type': 'Organization',
    ...publisher,
    name: 'Wyklo',
    url: origin + '/',
    logo: origin + '/wyklo-512.png',
    sameAs: [repository],
  }
  const app = {
    '@type': 'WebApplication',
    '@id': origin + '/#app',
    name: 'Wyklo',
    url: origin + '/app',
    description: pages[0].description,
    applicationCategory: 'FinanceApplication',
    operatingSystem: 'Any',
    browserRequirements: 'Requires JavaScript',
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: 0, priceCurrency: 'USD' },
    license: origin + '/license.txt',
    featureList: guides.map((g) => `${g.label}: ${g.caption}`),
    publisher,
  }
  function addCard(name: string, title: string, style: string, caption: string) {
    const image = card(title, style, caption)
    files[name] = ['image/jpeg', image.toString('base64')]
    return versioned(name, image)
  }
  // Search results and browser tabs show a title alone, so it always carries the name.
  const identity = (title: string) =>
    `<meta name="color-scheme" content="dark"><title>${title.includes('Wyklo') ? title : title + ' | Wyklo'}</title><link rel="icon" href="/wyklo.svg" type="image/svg+xml"><link rel="icon" href="/wyklo-48.png" sizes="48x48"><link rel="apple-touch-icon" href="/wyklo-180.png">`
  const layout = (head: string, body: string, kind = 'guide') =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="preload" as="font" href="/inter-core.woff2" type="font/woff2" crossorigin>${head}<link rel="stylesheet" href="/${css}"></head><body>
 <header><a class="brand" href="/">Wyklo</a><a class="open" href="/app">Open app</a></header>
 <main class="${kind}">${body}</main>${footer}</body></html>`
  function metadata(
    path: string,
    title: string,
    description: string,
    image: string,
    alt: string,
    { room = false, canonical = path } = {},
  ) {
    const url = origin + path
    const src = origin + '/' + image
    const guide = guides.find(({ slug }) => path === '/' + slug)
    const entity = {
      '@type': guide ? 'TechArticle' : 'WebPage',
      name: title,
      url,
      description,
      image: src,
      isPartOf: { '@id': site['@id'] },
      inLanguage: 'en',
      ...(guide
        ? { headline: title, dateModified: guide.updated, author: publisher, publisher }
        : { mainEntity: { '@id': app['@id'] } }),
    }
    const leaf = guide ?? marketPages.find(({ slug }) => path === '/' + slug)
    const trail = leaf && {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Wyklo', item: origin + '/' },
        { '@type': 'ListItem', position: 2, name: leaf.label, item: url },
      ],
    }
    const graph = [site, entity, organization, ...(guide ? [] : [app]), ...(trail ? [trail] : [])]
    const tags = {
      'og:site_name': 'Wyklo',
      'og:type': guide ? 'article' : 'website',
      'og:title': title,
      'og:description': description,
      'og:url': url,
      'og:image': src,
      'og:image:type': 'image/jpeg',
      'og:image:width': '1200',
      'og:image:height': '630',
      'og:image:alt': alt,
      'twitter:card': 'summary_large_image',
      'twitter:title': title,
      'twitter:description': description,
      'twitter:image': src,
      'twitter:image:alt': alt,
      description,
      robots: room ? 'noindex,follow' : 'max-image-preview:large',
    }
    return (
      `${identity(title)}<link rel="canonical" href="${origin + canonical}"><link rel="alternate" type="text/plain" href="/llms.txt" title="Wyklo for AI agents">` +
      Object.entries(tags)
        .map(
          ([key, value]) =>
            `<meta ${key.startsWith('og:') ? 'property' : 'name'}="${key}" content="${value}">`,
        )
        .join('') +
      (room || canonical !== path
        ? ''
        : `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }, null, 1).replaceAll('<', '\\u003c')}</script>`)
    )
  }
  const cards = new Map<string, string>()
  for (const page of marketPages) {
    const image = addCard(page.slug.replace('/', '-') + '.jpg', page.label, 'charts', page.caption)
    cards.set(page.slug, image)
    const head = metadata(
      '/' + page.slug,
      page.title,
      page.description,
      image,
      page.caption + ' on Wyklo',
    )
    // The server puts current figures where the comment is. See server/market/page.ts.
    files[page.slug] = ['text/html', layout(head + marketHead, page.body, 'guide market')]
  }
  for (const page of pages) {
    const { slug, label, caption, title, description } = page
    const style = slug || 'home'
    const image = addCard('wyklo-' + style + '.jpg', label, style, caption)
    const head = metadata('/' + slug, title, description, image, 'Wyklo — ' + label)
    cards.set(slug, image)
    if ('sections' in page) {
      const drawing = drawings[slug]
      const art = drawing
        ? sketch(drawing)
        : `<p class="updated">Last updated ${day.format(new Date(page.updated))}</p>`
      const sections = page.sections
        .map(([heading, ...text]) => `<h2>${heading}</h2>` + text.map((t) => `<p>${t}</p>`).join(''))
        .join('')
      files[slug] = [
        'text/html',
        layout(head, `<h1>${title}</h1><p>${description}</p>${art}${sections}`),
      ]
    } else {
      const file = files[slug ? 'app.html' : 'index.html']
      file[1] = file[1]
        .replace('<!-- discovery -->', slug ? '<!--meta-->' + head + '<!--/meta-->' : head)
        .replace('<!-- footer -->', footer)
        .replace('<!-- markets -->', marketLinks)
        .replace('<!-- where stocks -->', whereStocks)
        .replace('<!-- indicators -->', indicators)
        .replace('<!-- drawing tools -->', tools)
        .replace('<!-- data credit -->', creditLink)
        .replace(/(href|src)="(?!https?:|\/|#)/g, '$1="/')
    }
  }
  files[missingPage] = ['text/html', layout(identity('Page not found | Wyklo'), missing, 'hero missing')]
  // A shared chart opens the app but previews as its market. Search engines are sent to the market's page.
  for (const symbol of symbols) {
    const page = marketPath(symbol).slice(1)
    const canonical = cards.has(page) ? page : 'app'
    for (const frame of frameKeys) {
      const path = chartPath(symbol, frame)
      files[path.slice(1)] = [
        'text/html',
        metadata(
          path,
          `${symbol}/USD · ${frame} chart | Wyklo`,
          `Open this live ${symbol} chart to add indicators, draw levels or chart together with friends. Free, with no account.`,
          cards.get(canonical)!,
          assetName(symbol) + ' price chart on Wyklo',
          { canonical: '/' + canonical },
        ),
      ]
    }
  }
  // The preview set is bounded by the market catalog. No room state enters the build.
  for (const symbol of symbols)
    for (const frame of frameKeys) {
      const path = roomPath(symbol, frame)
      const label = symbol + '/USD · ' + frame
      const image = addCard(
        'room-' + symbol + '-' + frame + '.jpg',
        label,
        'room',
        'Join the live chart',
      )
      files[path.slice(1)] = [
        'text/html',
        metadata(
          path,
          label + ' — Wyklo chart room',
          `You’re invited to a live ${symbol} chart. Follow along, chat and draw together. No account needed.`,
          image,
          label + ' chart room on Wyklo',
          { room: true },
        ),
      ]
    }
  files['robots.txt'] = [
    'text/plain; charset=utf-8',
    `User-agent: *
Allow: /
Disallow: /api/
Disallow: /data/

Sitemap: ${origin}/sitemap.xml
`,
  ]
  files['sitemap.xml'] = [
    'application/xml',
    `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${[...pages, ...marketPages].map((p) => `<url><loc>${origin}/${p.slug}</loc>${'updated' in p ? `<lastmod>${p.updated}</lastmod>` : ''}</url>`).join('')}</urlset>`,
  ]
  const links = (entries: { slug: string; title: string; description: string }[]) =>
    entries.map((p) => `- [${p.title}](${origin}/${p.slug}): ${p.description}`).join('\n')
  files['llms.txt'] = [
    'text/plain; charset=utf-8',
    `# Wyklo

> Wyklo is a free, open source charting platform that runs in the browser. People share a link to look at the same live chart, see each other’s cursors and draw together. They can also follow markets alone, practice trades with simulated dollars or trade from their own wallet. It is in beta.

## What it does

- Charts ${markets} in US dollars. BTC, ETH, ZEC and HYPE follow wrapped tokens on Solana and can differ from native prices. Stocks are tokens that track a share and trade around the clock.
- Intervals: ${frameKeys.join(', ')}
- Indicators: ${indicators}
- Drawing tools: ${tools}. Horizontal lines, trend lines and boxes show where price held them or closed through them while you were away.
- Paper trading: market and limit orders with $10,000 in simulated dollars, saved in the browser.
- Live trading: market and limit orders from a person’s own Solana wallet, approved one by one. Wyklo never holds the money. While a limit order is open, Jupiter does. Wyklo adds no fee of its own. It pays the network fee on market orders, and the ticket says so before anyone signs. Orders under $1 aren’t covered, and neither are limit orders, which need a little SOL. Jupiter’s fee is part of the price. ${whereStocks}
- Price alerts: each fires once, and can send a notification when Wyklo is closed if you turn that on.
- Chart rooms: up to ${roomSize.people} people follow one chart, chat and draw for up to ${roomTime.hours} hours. Anyone can start a room at ${origin}/app?share, and anyone with the link can join without an account.

## What it does not do

- It has no accounts, so nothing syncs between devices.
- It covers stocks only as tokens on Solana. It does not cover forex, run custom indicators or offer a public data API.

## Link to a chart

Use \`${origin}/chart/SYMBOL/INTERVAL\` to open one market. For example, ${origin}${chartPath(symbols[0], '4h')} opens ${symbols[0]} with four-hour candles. The app needs JavaScript. The pages below do not.

## Use Wyklo

${links(pages.filter((p) => !('sections' in p)))}

## Markets

Each page includes the latest price, change and volume in its HTML, with the time they were read. ${dataCredit}.

${links(marketPages)}

## Guides

${links(guides)}

## Terms, privacy and risks

${links(legal)}

## Source

- [GitHub repository](${repository}): Code under the MIT license, setup and data sources
- [AGENTS.md](${repository}/blob/main/AGENTS.md): Commands and conventions for working on the code
`,
  ]
  // Pages, the manifest and notifications all name icons plainly. Version every mention in one place.
  const icons = Object.keys(files)
    .filter((name) => /^wyklo(-\d+)?\.(svg|png)$/.test(name))
    .map((name) => ['/' + name, '/' + versioned(name, files[name][1])])
  for (const file of Object.values(files))
    if (!/^(image|font)\//.test(file[0]))
      for (const [plain, current] of icons) file[1] = file[1].replaceAll(plain, current)
}
