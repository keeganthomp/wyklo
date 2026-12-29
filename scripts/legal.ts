import { assets, listed, nameParts } from '../src/market/assets.ts'
import { repository, siteOrigin } from '../src/shared/hosts.ts'
import { closedAlerts, limitOrders, roomTime } from '../src/shared/limits.ts'

const link = (href: string, text: string) => `<a href="${href}">${text}</a>`
const site = siteOrigin.replace('https://', '')
const code = link(repository, 'public code repository')
// Whoever runs the site. Change these two and the governing law when hosting your own copy.
const operator = 'Keegan Thompson'
const email = 'whereiskeegan@gmail.com'
const contact = `Email ${link('mailto:' + email, email)}. Report security problems ${link(repository + '/security/advisories/new', 'privately on GitHub')}.`

const names = new Intl.ListFormat('en-GB', { type: 'conjunction' })
const wrapped = listed.filter((s) => !assets[s].stock && nameParts(s)[1])
const issuers = new Set(listed.filter((s) => assets[s].stock).map((s) => nameParts(s)[1]))

// What wyklo.com does today, in plain words. Change these pages in the same pull request as anything
// that changes what is collected, where it goes or whether real money can move. Set `updated` too.
export const legal = [
  {
    slug: 'terms',
    label: 'Terms',
    caption: 'The rules for using Wyklo',
    title: 'Terms of use',
    updated: '2026-12-28',
    description:
      'The rules for using wyklo.com, a free beta with charts, paper trading and trading from your own wallet. It is not financial advice and comes without guarantees.',
    sections: [
      [
        'Agreement',
        `These terms cover ${site} and its app. “Wyklo”, “we” and “us” mean ${operator}, the individual who runs it. By using the site you agree to these terms. If you don’t agree, please don’t use it. The ${link('/privacy', 'privacy page')} explains what happens to your data, and the ${link('/risks', 'risk page')} explains what can go wrong.`,
      ],
      [
        'What Wyklo is',
        'Wyklo shows prices and charts for crypto and for tokens that track stocks, and lets you practice trades with simulated dollars, trade some markets from your own wallet, set price alerts and share a chart in a room. It is free, has no accounts and is in beta, so it can change, break or stop at any time.',
      ],
      [
        'Paper trading',
        'Paper balances, trades and profits are pretend. They have no cash value and can’t be exchanged for anything.',
      ],
      [
        'Live trading',
        'Live trades use real money from your own wallet. Wyklo prepares each order with a price from Jupiter, an exchange service, and nothing is sent until you approve it in your wallet. Check what the wallet shows you first. A trade that has been sent can’t be canceled or undone, by you or by us.',
        `A live limit order works differently. When you approve one, its money leaves your wallet for an account that Jupiter opens for you and that Privy, a wallet company, manages for Jupiter. They hold it, not you or us, until the order fills, you cancel it or it expires after ${limitOrders.days} days. Jupiter decides how and when an order fills, and canceling depends on their services working.`,
        'We are not a broker, an exchange or a wallet. We never hold your money, and never see your recovery phrase or private key. You are responsible for your wallet, for each order you approve and for any tax you owe.',
        'Wyklo adds no fee of its own. Jupiter’s fee is part of the price you see. Your wallet also pays the network fee and, the first time it holds a token, sometimes a small account cost. When the order ticket says the network fee is on us, Wyklo pays both instead. We may limit or switch off live trading at any time.',
      ],
      [
        'Not financial advice',
        'Nothing here is financial, investment, legal or tax advice, or a suggestion to buy or sell. That includes prices, indicators, alerts, paper results and anything people say or draw in a room. Your decisions are your own.',
      ],
      [
        'Who can use it',
        'You must be at least 18 and allowed to use a service like this where you live. To trade live, that includes buying and selling these tokens, and neither you nor your wallet may be on a sanctions list or in a place under sanctions. We block wallets on the US sanctions list.',
        `Stock tokens have rules of their own, set by their issuers, ${names.format(issuers)}. You may not trade them live if you are a US person, wherever you are, or if you are in a country where the issuer doesn’t offer them. We block those countries by where your connection comes from, and using a VPN to get around that breaks these terms.`,
      ],
      [
        'Fair use',
        'Don’t break the law with Wyklo, disrupt it, get around its limits or access controls, or join rooms you weren’t invited to. Don’t scrape, resell or republish its market data, which belongs to the providers and comes under their terms. Following a link, reading a page or sharing a chart image is fine.',
      ],
      [
        'Chart rooms',
        'You are responsible for what you write, draw and share. Don’t post anything illegal, abusive, misleading or private to someone else, and don’t impersonate anyone. You keep the rights to what you post, and you let us store it and show it to the room until the room is deleted. We don’t review rooms in advance. The host can remove people and what they posted. We may close a room or limit who can start one.',
      ],
      [
        'The open source code',
        `The code is under the ${link('/license.txt', 'MIT license')}, which decides what you can do with it. These terms don’t limit that license. Other people can run their own copies. We don’t run those copies and aren’t responsible for them.`,
      ],
      [
        'Other services',
        'Prices, charts, live orders and hosting depend on other companies, named on the privacy page. They can be wrong, slow or unavailable, and we don’t control them.',
      ],
      [
        'No guarantees',
        'Wyklo is provided as is and as available. As far as the law allows, we make no promises about it, including that it will be accurate, on time, uninterrupted, secure or fit for a particular purpose. Check anything important somewhere else.',
      ],
      [
        'Limits on our responsibility',
        'As far as the law allows, we aren’t liable for trading losses, failed or delayed orders, lost profits, lost data, missed or late alerts, or any indirect loss that comes from using Wyklo or being unable to use it. Some places don’t allow limits like these. Nothing here removes rights or responsibilities that the law says can’t be removed.',
      ],
      [
        'Ending and changing',
        'You can stop using Wyklo at any time. We can change or close it, or block anyone who breaks these terms. If the terms change, we’ll update this page and its date. Every earlier version stays in the repository’s history. Using Wyklo after a change means you accept it.',
      ],
      [
        'Governing law',
        'The laws of Tennessee, USA, govern these terms, and its state and federal courts handle any dispute. If you are a consumer elsewhere, you keep any protection and choice of court that your local law guarantees.',
      ],
      ['Contact', contact],
    ],
  },
  {
    slug: 'privacy',
    label: 'Privacy',
    caption: 'What stays in your browser and what doesn’t',
    title: 'Privacy',
    updated: '2026-12-29',
    description:
      'What wyklo.com stores, what leaves your browser and who receives it. No accounts, no ads and no tracking cookies. Most of your data stays on your device.',
    sections: [
      [
        'The short version',
        'Wyklo has no accounts and shows no ads. We don’t sell your data or follow you around the web. Your paper trades, drawings and alerts stay in your browser unless you share them. Our server keeps something about you only in a chart room, which lasts up to ' +
          `${roomTime.hours} hours, when you send us feedback, when you trade live or when you turn on alerts for when Wyklo is closed. ` +
          `Here, “we” means ${operator}, the individual who runs the site. You can check how it works in the ${code}.`,
      ],
      [
        'What stays in your browser',
        'Your paper balance, trades and limit orders, drawings on your own charts, watchlist, alerts and their history, when you last looked at each market and which events on your drawings you have seen, chart settings, the last name you used in a room and the key to the last room you started. We can’t see or recover them.',
        'If you trade live, your browser also keeps your wallet’s address, what your holdings cost, whether it has limit orders open and a note of your latest order, so it is never sent twice. Clear this site’s data in your browser to delete all of this.',
      ],
      [
        'When you trade live',
        'Your wallet’s public address goes to our server to read your balances and to check it against the US sanctions list, which happens on our server. For stocks, our server also checks which country your connection comes from, and doesn’t store it. When you approve an order, our server also receives the signed order, its market, side and size, and passes the signed order on to Jupiter.',
        'Limit orders skip our server. Your browser sends them straight to Jupiter, along with a message you sign to show the wallet is yours. Jupiter keeps your orders and their history, and Privy manages the account that holds their money. If an answer goes missing, our server looks up the transaction’s public signature.',
        'To make sure no order is sent twice, we store coded fingerprints of it, its public transaction signature and the time. They are deleted automatically after seven days, usually within another day. We don’t store your address or the size, but anyone can look up a signature.',
        'Trades happen on a public blockchain. Anyone can see your address, its balances and every trade, permanently, and nobody can delete them. Your wallet app has its own privacy policy.',
      ],
      [
        'When you share a chart',
        'The link holds what was on your chart: its market, indicators, visible drawings and notes. Anyone with the link can see them. We receive the link when someone opens it or an app previews it, and it can appear in our request logs, but we don’t store it anywhere else.',
      ],
      [
        'What we store for a chart room',
        'The market, the drawings on your chart when you start it, the names people enter, chat messages, drawings, cursor positions and who can draw. If you turn on sharing for your trades, we also store each marker’s market, minute, side and whether it was paper. We never receive your balance or order sizes. To connect people, we also store short connection details. They hold a relay’s address, never yours.',
        `Anyone with the link can join and see the room unless the host closes it to new people, and could save what they see. A room ends after ${roomTime.hours} hours, or sooner if the host ends it. Ending it deletes its contents right away. Otherwise they are deleted automatically after it ends, usually within another day. Removing someone from a room deletes their messages and drawings.`,
      ],
      [
        'When alerts work while Wyklo is closed',
        'This is off until you turn it on. Our server then stores your alerts: each market, target and direction, and the exact amount for an alert on what a sale would bring. It also stores the address your browser gives us for notifications, and each alert that fires until your browser collects it. None of this is linked to a name or a wallet.',
        `Turning it off deletes your alerts and that address right away. If you don’t open Wyklo for ${closedAlerts.days} days, it is deleted automatically, usually within another day. If you clear this site’s data first, we can’t tell which alerts were yours, so they stay until then.`,
        'Notifications reach you through the service your browser uses, run by Apple, Google, Microsoft or Mozilla. The message is encrypted, so that service can’t read it, but it knows when one is sent. The notification shows the market, and anyone who can see your screen can read it.',
      ],
      [
        'When you send feedback',
        'We store your message and the time you sent it, and nothing else about you. If you add an email address, we use it only to reply. We keep feedback for as long as it helps us improve Wyklo, and delete yours if you ask.',
      ],
      [
        'Connections in a room',
        'Cursors travel between browsers through a Cloudflare relay, so they move smoothly without showing anyone in the room your IP address. Cloudflare receives your IP address to do this. What passes through is encrypted between the browsers. If the relay is unavailable, our own server carries the cursors instead.',
      ],
      [
        'When you visit',
        'Like any website, our servers and hosting companies receive your IP address, browser type, the page or data you asked for, and the time. We use this to deliver the site, fix problems and stop abuse. To keep rooms, feedback and alerts fair, the server counts how much each network uses them. It keeps those counts in memory only and never saves them with a room, a message or an alert. Request logs at our host are kept for 30 days. Room invitations sit in a part of the link that browsers don’t send to us.',
      ],
      [
        'Analytics and cookies',
        `We use ${link('https://www.cloudflare.com/web-analytics/', 'Cloudflare Web Analytics')} to count visits and see how fast pages load. It reports pages, referring sites, countries, browsers and device types, without cookies or a profile of you. Wyklo sets no cookies. Cloudflare may set one if it needs to check that a visitor isn’t a bot. A content blocker can turn the analytics off, and Wyklo works the same.`,
      ],
      [
        'Who else receives data',
        'Google Cloud, in the United States, runs our server and stores chart rooms, feedback, the alerts you ask us to watch and the live order records described above. Cloudflare carries traffic to the site, protects it, and provides the analytics and room connections described above.',
        'Jupiter estimates order prices. When you enter an amount on a paper market order, or set an alert on what a sale would bring, your browser asks Jupiter directly. Jupiter receives your IP address, the two tokens and the amount. While Wyklo is closed, our server asks instead, and sends nothing that identifies you. When Wyklo may cover your network fee, our server asks for your live order, with your public address. With a wallet connected for live trading, Jupiter also receives your public address, and the signed order once you approve it. A limit order also tells Jupiter your price, and Jupiter shares what Privy needs to hold the money.',
        'Helius and Birdeye supply market data to our server. Your browser never contacts them. If you trade live, our server asks Helius for your wallet’s balances and how your order ended, so Helius receives your public address and the transaction signature. Otherwise we send them nothing about you.',
        `Each handles data under its own policy: ${link('https://cloud.google.com/terms/cloud-privacy-notice', 'Google Cloud')}, ${link('https://www.cloudflare.com/privacypolicy/', 'Cloudflare')} and ${link('https://developers.jup.ag/docs/legal/privacy-policy', 'Jupiter')}. They may process it outside your country. We may also share data if the law requires it.`,
      ],
      [
        'Your choices',
        'You can use charts and paper trading without giving a name, and turn off trade sharing in a room at any time. A host can end a room to delete it. Depending on where you live, you may have the right to see, correct or delete your data, or to object to its use. With no accounts, we usually can’t tell which data is yours, so we may need details such as the room and the name you used.',
      ],
      ['Children', 'Wyklo is for adults. We don’t knowingly collect data from anyone under 18.'],
      [
        'Changes and contact',
        'If this changes, we’ll update this page and its date. Earlier versions stay in the repository’s history. ' +
          contact,
      ],
    ],
  },
  {
    slug: 'risks',
    label: 'Risks',
    caption: 'What to know before relying on a chart',
    title: 'Risks',
    updated: '2026-12-28',
    description:
      'Crypto can lose all its value, live trades can’t be undone, prices can be late or wrong, and paper results are not real results. Read this before you rely on anything in Wyklo.',
    sections: [
      [
        'Crypto is risky',
        'Prices can move sharply in minutes, at any hour, and a token can lose all its value. Smaller tokens can be hard to sell at the price shown. Never put in money you can’t afford to lose.',
      ],
      [
        'Live trades are final',
        `Live trading uses real money. Once you approve a trade and it is sent, nobody can cancel or reverse it. Only a limit order that hasn’t filled can be canceled. Wyklo is in beta, and a mistake in its code, in Jupiter’s or in your wallet could cost you money. Start small.`,
        'The price can move while you approve. An order carries the least it may return, which can be less than the estimate, and it fails if the market can’t meet that. A failed order can still cost the network fee. Large orders and thinly traded tokens move the price against you.',
        'Sometimes an answer goes missing after an order is sent. Check your wallet’s activity before you try again. Wyklo’s cost and profit figures cover only orders placed in the same browser, so don’t use them for tax.',
      ],
      [
        'Limit orders leave your wallet',
        'While a live limit order is open, Jupiter and Privy hold its money, and neither you nor Wyklo controls it. If either is down, you can’t cancel until it is back. If one of them is hacked, fails or freezes the account, you could lose that money or wait a long time for it. Jupiter calls this service a beta. Only put in what you’d accept that risk for.',
        `The price you set starts the trade. It doesn’t promise what you get. The trade happens at the market, so it can be worse than your price, fill in parts or miss a quick move. After ${limitOrders.days} days an order expires and Jupiter sends the money back. Canceling takes an approval in your wallet, and until you give it the money stays with Jupiter.`,
      ],
      [
        'Your wallet is yours to protect',
        `Anyone with your recovery phrase or private key can take everything, and nobody can get it back. Check that you are on ${site} before you connect, and read each request before you approve it.`,
      ],
      [
        'Prices can be late or wrong',
        'The live price follows one trading pool for each market, while candles and volume combine many pools. Either can lag, have gaps or be corrected later. If a source fails, Wyklo may show saved prices. Prices elsewhere will differ, so check another source before acting on one.',
      ],
      [
        'A dollar here is a USDC',
        `Prices are measured in USDC, which Wyklo counts as one dollar. If USDC moves away from a dollar, the prices shown will be off. ${names.format(wrapped)} follow wrapped tokens that depend on a bridge: ${names.format(wrapped.map((s) => nameParts(s)[1]))}. They can trade away from the native coins, and could lose their value if the bridge fails.`,
        `Stock charts follow tokens issued by ${names.format(issuers)}. A token may not carry the rights of a share, and Wyklo has no connection to the issuers or the companies. These tokens trade around the clock, so prices can drift from the stock market, most of all on nights, weekends and holidays. An issuer can pause trading, freeze or take back its tokens, and may not allow them where you live. A split can leave a paper position or alert out of step with the new price.`,
      ],
      [
        'Paper results aren’t real results',
        'Paper trading leaves out network costs, extra slippage and partial fills, and your orders never move the market. Limits fill only while Wyklo is open in an active tab. Real trades often do worse. A good paper record doesn’t mean you will make money.',
      ],
      [
        'Alerts can miss',
        'Alerts are checked only while Wyklo is open in a visible tab with fresh prices, unless you turn on alerts for when it is closed. Those are checked about once a minute, and alerts on a sale can wait longer. A notification can also be late or never arrive. A quick move can come and go between checks. Don’t use an alert as your only protection on a real position.',
      ],
      [
        'Indicators describe the past',
        'Averages, RSI, MACD and the rest are calculated from past prices. They don’t predict what happens next, and other sites can show different values because their data differs.',
      ],
      [
        'Be careful in rooms',
        'Anyone with the link can join under any name. Trade markers are self-reported and nobody checks them. Treat tips from strangers as possible scams. Wyklo will never ask for your recovery phrase, private key or money.',
      ],
      [
        'Your paper account can disappear',
        'It lives only in this browser. Clearing site data, private browsing or a new device means starting again, and we can’t restore it.',
      ],
      [
        'Not advice',
        `Wyklo gives you information, not recommendations. If you’re unsure, talk to a qualified adviser. The ${link('/terms', 'terms')} apply too.`,
      ],
    ],
  },
]
