import { z } from "zod";

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
};

// Yahoo's undocumented quote APIs (the same ones the "yfinance" community library
// uses). quoteSummary requires a session cookie + CSRF "crumb"; chart/search do not.
let crumbCache = null; // { cookie, crumb, fetchedAt }
const CRUMB_TTL_MS = 55 * 60 * 1000; // Yahoo crumbs last roughly an hour

async function fetchCrumb() {
  const cookieRes = await fetch("https://fc.yahoo.com", { headers: HEADERS, redirect: "manual" });
  const setCookies = typeof cookieRes.headers.getSetCookie === "function" ? cookieRes.headers.getSetCookie() : [];
  const cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
  if (!cookie) throw new Error("Could not obtain a session cookie from Yahoo Finance");

  const crumbRes = await fetch("https://query2.finance.yahoo.com/v1/test/getcrumb", {
    headers: { ...HEADERS, Cookie: cookie },
  });
  const crumb = (await crumbRes.text()).trim();
  if (!crumb || crumb.includes("{")) throw new Error(`Could not obtain a crumb from Yahoo Finance: ${crumb}`);

  crumbCache = { cookie, crumb, fetchedAt: Date.now() };
  return crumbCache;
}

async function getCrumb() {
  if (crumbCache && Date.now() - crumbCache.fetchedAt < CRUMB_TTL_MS) return crumbCache;
  return fetchCrumb();
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`Yahoo Finance request failed: ${res.status} ${res.statusText}`);
  return res.json();
}

export function registerTools(server) {
  server.tool(
    "search_symbol",
    "Search Yahoo Finance for a ticker symbol by company name or partial symbol",
    { query: z.string().describe("Company name or partial symbol, e.g. 'Apple' or 'AAPL'") },
    async ({ query }) => {
      const data = await fetchJson(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(query)}`);
      const quotes = (data.quotes ?? []).map((q) => ({
        symbol: q.symbol,
        name: q.longname ?? q.shortname,
        exchange: q.exchDisp,
        type: q.typeDisp,
        sector: q.sectorDisp,
        industry: q.industryDisp,
      }));
      return { content: [{ type: "text", text: JSON.stringify(quotes, null, 2) }] };
    }
  );

  server.tool(
    "get_quote",
    "Get the current price, day range, volume, and recent daily bars for a symbol from Yahoo Finance",
    {
      symbol: z.string().describe("Ticker symbol, e.g. 'AAPL' or 'RELIANCE.NS'"),
      range: z.enum(["1d", "5d", "1mo", "6mo", "1y"]).default("5d").describe("How much recent history to include"),
    },
    async ({ symbol, range }) => {
      const interval = range === "1d" ? "5m" : "1d";
      const data = await fetchJson(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`
      );
      const result = data?.chart?.result?.[0];
      if (!result) {
        return { content: [{ type: "text", text: `No data found for "${symbol}". ${data?.chart?.error?.description ?? ""}` }], isError: true };
      }
      const meta = result.meta;
      const timestamps = result.timestamp ?? [];
      const quote = result.indicators?.quote?.[0] ?? {};
      const bars = timestamps.map((t, i) => ({
        time: new Date(t * 1000).toISOString(),
        open: quote.open?.[i],
        high: quote.high?.[i],
        low: quote.low?.[i],
        close: quote.close?.[i],
        volume: quote.volume?.[i],
      }));
      const out = {
        symbol: meta.symbol,
        currency: meta.currency,
        exchange: meta.fullExchangeName,
        regular_market_price: meta.regularMarketPrice,
        previous_close: meta.chartPreviousClose,
        fifty_two_week_high: meta.fiftyTwoWeekHigh,
        fifty_two_week_low: meta.fiftyTwoWeekLow,
        recent_bars: bars,
      };
      return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] };
    }
  );

  server.tool(
    "get_historical_prices",
    "Get historical OHLCV price bars for a symbol from Yahoo Finance over a longer period",
    {
      symbol: z.string().describe("Ticker symbol, e.g. 'AAPL' or 'RELIANCE.NS'"),
      range: z.enum(["1mo", "3mo", "6mo", "1y", "2y", "5y", "10y", "max"]).default("1y"),
      interval: z.enum(["1d", "1wk", "1mo"]).default("1d"),
    },
    async ({ symbol, range, interval }) => {
      const data = await fetchJson(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`
      );
      const result = data?.chart?.result?.[0];
      if (!result) {
        return { content: [{ type: "text", text: `No data found for "${symbol}". ${data?.chart?.error?.description ?? ""}` }], isError: true };
      }
      const timestamps = result.timestamp ?? [];
      const quote = result.indicators?.quote?.[0] ?? {};
      const adjclose = result.indicators?.adjclose?.[0]?.adjclose;
      const bars = timestamps.map((t, i) => ({
        date: new Date(t * 1000).toISOString().slice(0, 10),
        open: quote.open?.[i],
        high: quote.high?.[i],
        low: quote.low?.[i],
        close: quote.close?.[i],
        adj_close: adjclose?.[i],
        volume: quote.volume?.[i],
      }));
      return { content: [{ type: "text", text: JSON.stringify({ symbol, range, interval, bars }, null, 2) }] };
    }
  );

  server.tool(
    "get_fundamentals",
    "Get fundamental data (valuation, financials, key statistics, analyst estimates) for a symbol from Yahoo Finance",
    {
      symbol: z.string().describe("Ticker symbol, e.g. 'AAPL' or 'RELIANCE.NS'"),
      modules: z
        .array(
          z.enum([
            "summaryDetail",
            "defaultKeyStatistics",
            "financialData",
            "price",
            "earnings",
            "earningsHistory",
            "balanceSheetHistory",
            "incomeStatementHistory",
            "cashflowStatementHistory",
            "recommendationTrend",
            "upgradeDowngradeHistory",
            "assetProfile",
          ])
        )
        .default(["summaryDetail", "financialData", "defaultKeyStatistics"])
        .describe("Which Yahoo Finance data modules to fetch"),
    },
    async ({ symbol, modules }) => {
      let attempt = 0;
      let lastErr;
      while (attempt < 2) {
        attempt++;
        try {
          const { crumb, cookie } = await getCrumb();
          const res = await fetch(
            `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${modules.join(",")}&crumb=${encodeURIComponent(crumb)}`,
            { headers: { ...HEADERS, Cookie: cookie } }
          );
          const data = await res.json();
          if (data?.finance?.error || data?.quoteSummary?.error) {
            throw new Error(JSON.stringify(data?.finance?.error ?? data?.quoteSummary?.error));
          }
          const result = data?.quoteSummary?.result?.[0];
          if (!result) {
            return { content: [{ type: "text", text: `No fundamentals found for "${symbol}".` }], isError: true };
          }
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        } catch (err) {
          lastErr = err;
          crumbCache = null; // force refresh and retry once
        }
      }
      return { content: [{ type: "text", text: `Failed to fetch fundamentals for "${symbol}": ${lastErr.message}` }], isError: true };
    }
  );
}
