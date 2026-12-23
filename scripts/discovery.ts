import { symbols } from '../src/market/assets.ts'
import { frameKeys } from '../src/market/timeline.ts'
import { roomPath } from '../src/rooms/invite.ts'
import { card, drawings, icon } from './cards.ts'

const guides = [
  {
    slug: 'charts',
    label: 'Live charts',
    title: 'How to read a market chart',
    description:
      'Wyklo charts show market prices in dollars. Choose SOL, BTC or ETH and set an interval from one minute to one week.',
    sections: [
      [
        'What does one candle show?',
        'On a 15-minute chart, the body connects the opening and closing prices for those 15 minutes. The thin line marks the high and low. The newest candle can change until the interval ends.',
      ],
      [
        'Which price am I seeing?',
        'BTC and ETH track wrapped assets on Solana. Their prices can differ from native Bitcoin and Ether. The chart shows market history. The price available for your order also depends on its size.',
      ],
      [
        'How do I compare trends?',
        'Open Indicators and select EMA 9 and EMA 21. The shorter average reacts more quickly to recent closes. Change the interval to see how the same move looks over a longer period.',
      ],
    ],
  },
  {
    slug: 'paper-trading',
    label: 'Paper trading',
    title: 'How to practice trading in dollars',
    description:
      'Paper trading lets you simulate buying and selling at market prices without spending money. Wyklo starts in Paper mode and works without a wallet.',
    sections: [
      [
        'How do I place a practice order?',
        'Choose a market, tap Buy and check that Paper is selected. Enter a dollar amount and review the order. For example, at $150 per SOL, a $75 purchase represents half a SOL before any costs.',
      ],
      [
        'Where do my trades go?',
        'Open Portfolio to review your practice trades. You can also show buys and sells on the chart. Paper activity is stored in this browser, so clearing site data can erase it.',
      ],
      [
        'What changes in Live mode?',
        'A simulated fill does not guarantee a live price. Where Live is available, you connect a Solana wallet, review the estimate for your order size and sign in your wallet. Orders settle in USDC. Fees apply.',
      ],
    ],
  },
  {
    slug: 'chart-rooms',
    label: 'Chart rooms',
    title: 'How to share a live chart',
    description:
      'A Wyklo chart room lets people follow one market, chat and draw together in real time. Anyone with the invite link can join without an account.',
    sections: [
      [
        'How do I share one candle?',
        'Tap a candle, open Share and choose Copy chart link. The link includes the market, interval, candle time and pinned price. Skip the tap to share just the market and interval.',
      ],
      [
        'How do I invite someone?',
        'Open Share, choose Start room and enter your host code if prompted. Select Create &amp; copy link and send the invitation to your guests. A room lasts up to 24 hours. The host can end it early.',
      ],
      [
        'How do I see what the host sees?',
        'Choose Follow host to match the visible time range. Pan or zoom to stop following. To point out a candle, tap it and choose Add price to chat. Others can tap the shared price to find that candle.',
      ],
      [
        'Who can draw?',
        'The host sets the market and interval. Guests can follow along and chat right away. The host can give individual guests drawing access and switch them back to view only.',
      ],
      [
        'What does the room invitation reveal?',
        'The preview shows the market and interval when the link was copied. It leaves out names, messages, drawings and trades. Treat the full link as an invitation, including when you paste it into a messaging app.',
      ],
      [
        'What stays private in the room?',
        'Each person decides whether to share trade markers. Balances and order sizes stay private. Direct connections may reveal your IP address to other participants.',
      ],
    ],
  },
]

const pages = [
  {
    slug: '',
    label: 'More chart. Less noise.',
    title: 'Wyklo — Live charts, paper trading and chart rooms',
    description:
      'Follow SOL, BTC and ETH in dollars. Practice trading, share a live chart and draw with friends in your browser. No account required.',
  },
  {
    slug: 'app',
    label: 'Charts and trading',
    title: 'Live market charts and trading | Wyklo',
    description:
      'Open Wyklo to chart markets, buy and sell with simulated dollars or start a live chart room.',
  },
  ...guides,
]

export function discover(
  files: Record<string, [string, string]>,
  css: string,
  origin = '__WYKLO_ORIGIN__',
) {
  const links = guides.map((g) => `<a href="/${g.slug}">${g.label}</a>`).join('')
  const footer = `<footer><a class="brand" href="/">Wyklo</a><div class="guides">${links}</div><a class="open" href="/app">Open app</a></footer>`
  for (const size of [48, 180, 192, 512])
    files['wyklo-' + size + '.png'] = ['image/png', icon(size).toString('base64')]
  const site = { '@type': 'WebSite', '@id': origin + '/#site', url: origin + '/', name: 'Wyklo' }
  function metadata(
    path: string,
    title: string,
    description: string,
    image: string,
    alt: string,
    room = false,
  ) {
    const url = origin + path
    const src = origin + '/' + image
    const entity = {
      '@type': path === '/app' ? 'WebApplication' : path === '/' ? 'WebPage' : 'TechArticle',
      name: title,
      url,
      description,
      image: src,
      isPartOf: { '@id': site['@id'] },
      inLanguage: 'en',
      ...(path === '/app' ? { applicationCategory: 'FinanceApplication', operatingSystem: 'Web' } : {}),
    }
    const tags = {
      'og:site_name': 'Wyklo',
      'og:type': entity['@type'] === 'TechArticle' && !room ? 'article' : 'website',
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
      `<meta name="color-scheme" content="dark"><title>${title}</title><link rel="canonical" href="${url}"><link rel="icon" href="/wyklo.svg" type="image/svg+xml"><link rel="icon" href="/wyklo-48.png" sizes="48x48"><link rel="apple-touch-icon" href="/wyklo-180.png">` +
      Object.entries(tags)
        .map(
          ([key, value]) =>
            `<meta ${key.startsWith('og:') ? 'property' : 'name'}="${key}" content="${value}">`,
        )
        .join('') +
      (room
        ? ''
        : `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': [site, entity] }, null, 1).replaceAll('<', '\\u003c')}</script>`)
    )
  }
  for (const page of pages) {
    const { slug, label, title, description } = page
    const style = slug || 'home'
    const image = 'wyklo-' + style + '.jpg'
    files[image] = ['image/jpeg', card(label, style).toString('base64')]
    const head = metadata('/' + slug, title, description, image, 'Wyklo — ' + label)
    if ('sections' in page) {
      const { main, other, dotted, ring } = drawings[slug]
      const art = `<svg class="drawing" viewBox="0 60 600 300" aria-hidden="true"><path d="${other}"${dotted ? ' stroke-dasharray="0.1 8"' : ''}/><path d="${main}"/><circle cx="${ring[0]}" cy="${ring[1]}" r="5"/></svg>`
      const sections = page.sections.map(([q, a]) => `<h2>${q}</h2><p>${a}</p>`).join('')
      files[slug] = [
        'text/html',
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="preload" as="font" href="/inter-core.woff2" type="font/woff2" crossorigin><script defer src="/ready.js"></script>${head}<link rel="stylesheet" href="/${css}"></head><body>
 <header><a class="brand" href="/">Wyklo</a><a class="open" href="/app">Open app</a></header>
 <main class="guide"><h1>${title}</h1><p>${description}</p>${art}${sections}</main>${footer}</body></html>`,
      ]
    } else {
      const file = files[slug ? 'app.html' : 'index.html']
      file[1] = file[1]
        .replace('<!-- discovery -->', slug ? '<!--meta-->' + head + '<!--/meta-->' : head)
        .replace('<!-- footer -->', footer)
        .replace(/(href|src)="(?!https?:|\/|#)/g, '$1="/')
    }
  }
  // The preview set is bounded by the market catalog. No room state enters the build.
  for (const symbol of symbols)
    for (const frame of frameKeys) {
      const path = roomPath(symbol, frame),
        image = 'room-' + symbol + '-' + frame + '.jpg'
      const label = symbol + '/USD · ' + frame
      files[image] = ['image/jpeg', card(label, 'room').toString('base64')]
      files[path.slice(1)] = [
        'text/html',
        metadata(
          path,
          label + ' — Wyklo chart room',
          'Join the live chart, follow shared drawings and chat with the room.',
          image,
          label + ' chart room on Wyklo',
          true,
        ),
      ]
    }
  files['robots.txt'] = [
    'text/plain',
    `User-agent: *
Allow: /
Disallow: /api/
Disallow: /data/

Sitemap: ${origin}/sitemap.xml
`,
  ]
  files['sitemap.xml'] = [
    'application/xml',
    `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${pages.map((p) => `<url><loc>${origin}/${p.slug}</loc></url>`).join('')}</urlset>`,
  ]
  files['llms.txt'] = [
    'text/plain',
    '# Wyklo\n\n' + pages.map((p) => `- [${p.title}](${origin}/${p.slug}): ${p.description}`).join('\n'),
  ]
}
