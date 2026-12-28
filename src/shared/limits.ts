// Every limit on chart rooms, visitor traffic, covered accounts and live limit orders, and the only place to change one.
// The server enforces them. The browser and the help pages read the same numbers.

// What one room holds. A full room forgets its oldest messages and refuses more drawings.
export const roomSize = {
  people: 12,
  messages: 80,
  boardBytes: 240_000,
  // Each person's newest shared trades.
  trades: 16,
}
// Anyone with the link can draw, so nobody may fill the room alone. One person has a share,
// guests together leave some for the host, and drawings together leave some for the chat.
export const roomDrawings = {
  person: { count: 100, bytes: 80_000 },
  guests: { count: 200, bytes: 120_000 },
  room: { count: 250, bytes: 145_000 },
}
export const roomText = { name: 24, message: 500 }
export const roomTime = {
  hours: 24,
  // Someone this quiet has left, and a newcomer can have their seat.
  awayMs: 30_000,
}

// So many at once, then one more every so often.
export interface Allowance {
  burst: number
  everyMs: number
}

// Room requests. A network is one home, office or phone, whoever is on it.
export const roomRates = {
  // New rooms, for each network.
  create: { burst: 6, everyMs: 5 * 60_000 },
  // For each room.
  join: { burst: 20, everyMs: 1000 },
  all: { burst: 180, everyMs: 5.5 },
  // Drawing in one room, for each network, however many seats it takes there.
  draw: { burst: 36, everyMs: 100 },
  // For each person.
  sync: { burst: 6, everyMs: 75 },
  chat: { burst: 4, everyMs: 1000 },
  edit: { burst: 18, everyMs: 167 },
  control: { burst: 24, everyMs: 250 },
} satisfies Record<string, Allowance>

// What rooms may cost, in dollars of Firestore use for each server. An allowance refills
// evenly over the day, and running out slows rooms down until it does.
export const roomSpending = {
  serverPerDay: 3,
  networkPerDay: 0.15,
  // The last of the day's money is kept for rooms that are already open.
  keptForOpenRooms: 0.1,
  // List prices in us-central1.
  perRead: 0.03 / 100_000,
  perWrite: 0.09 / 100_000,
}

// The relay that keeps people in a room from seeing each other's address. Its first
// 1,000 GB a month are free, and past this limit rooms use our own server instead.
export const roomRelay = {
  gigabytes: 900,
  // Counted over this many days, whenever the billing month starts.
  days: 31,
  checkMs: 60_000,
  // How long one browser may use it before asking again.
  lifeMs: 2 * 3_600_000,
  // Browsers let in, for each network.
  network: { burst: 24, everyMs: 5 * 60_000 },
}

// Notes people send from the app. A flood from many networks at once stops at the shared limit.
export const feedback = {
  characters: 2000,
  // For each network.
  network: { burst: 5, everyMs: 3_600_000 },
  // For each server, about 100 a day.
  everyone: { burst: 50, everyMs: 15 * 60_000 },
}

// Alerts the server watches for people whose browser is closed.
export const closedAlerts = {
  browsers: 1000,
  // How long it keeps watching for someone who doesn't come back.
  days: 30,
  // Browsers joining, for each network.
  network: { burst: 20, everyMs: 2 * 3_600_000 },
}

// Token accounts Wyklo opens for people on their first buy of a token, at about 0.0008 SOL each. The
// server counts them, about 50 a day once the first ones are used up.
export const coveredAccounts = {
  // For each wallet, about five a day.
  wallet: { burst: 5, everyMs: 5 * 3_600_000 },
  // For each network, about ten a day.
  network: { burst: 10, everyMs: 2.5 * 3_600_000 },
  // For each server.
  everyone: { burst: 30, everyMs: 30 * 60_000 },
} satisfies Record<string, Allowance>

// Traffic to one server.
export const traffic = {
  // For each network.
  networkRooms: { burst: 142, everyMs: 7 },
  networkOpenRooms: 24,
  networkPriceStreams: 60,
  // Past that, or once the server is full, prices come as short visits instead.
  networkPriceVisits: { burst: 120, everyMs: 50 },
  // Batches of charts, sent ahead so that switching never waits.
  networkCharts: { burst: 60, everyMs: 2000 },
  networkCandles: { burst: 600, everyMs: 50 },
  // Reads from our data provider: pages of older candles, and charts nobody has opened yet
  // once the budget runs low.
  networkNewCharts: { burst: 30, everyMs: 60_000 },
  networkNewPages: { burst: 20, everyMs: 20 * 60_000 },
  networkPages: { burst: 300, everyMs: 20 },
  // Real orders, and the balance and order checks around them.
  networkOrders: { burst: 60, everyMs: 500 },
  networkBytesPerSecond: 1024 * 1024,
  // For everyone together.
  rooms: { burst: 500, everyMs: 2 },
  alerts: { burst: 60, everyMs: 20 },
  orders: { burst: 200, everyMs: 10 },
  pages: { burst: 333, everyMs: 3 },
  openRequests: 64,
  openAlerts: 16,
  openOrders: 128,
  priceStreams: 900,
  // Link previews with someone's drawings on them. Past this, they show the plain chart.
  sharedPictures: { burst: 20, everyMs: 500 },
  pageBytesPerSecond: 4 * 1024 * 1024,
  pageBurstSeconds: 2,
} satisfies Record<string, Allowance | number>

// Live limit orders. Jupiter sets the least an order can be and how much SOL its costs need, and wants
// every order to end some day.
export const limitOrders = { days: 30, dollars: 10, lamports: 10_000_000 }
