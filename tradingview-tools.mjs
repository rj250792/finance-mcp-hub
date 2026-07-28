import { z } from "zod";

// Public, unauthenticated endpoint used by TradingView's own website widgets
// (the same one the "tradingview-ta" community libraries scrape). No API key exists.
const SCANNERS = ["america", "india", "crypto", "forex", "cfd", "coin", "uk", "europe", "australia"];

const COLUMNS = [
  "close", "change", "volume", "description", "exchange",
  "RSI", "Stoch.K", "Stoch.D", "CCI20", "ADX", "AO", "Mom",
  "MACD.macd", "MACD.signal",
  "EMA10", "SMA10", "EMA20", "SMA20", "EMA50", "SMA50", "EMA200", "SMA200",
  "Recommend.Other", "Recommend.MA", "Recommend.All",
];

function recommendationLabel(score) {
  if (score === null || score === undefined) return "UNKNOWN";
  if (score >= 0.5) return "STRONG_BUY";
  if (score >= 0.1) return "BUY";
  if (score <= -0.5) return "STRONG_SELL";
  if (score <= -0.1) return "SELL";
  return "NEUTRAL";
}

export function registerTools(server) {
  server.tool(
    "get_technical_analysis",
    "Get live quote, technical indicators (RSI, MACD, moving averages, etc.) and a buy/sell/neutral recommendation for a symbol from TradingView's public scanner",
    {
      ticker: z
        .string()
        .describe('Full TradingView ticker in "EXCHANGE:SYMBOL" form, e.g. "NASDAQ:AAPL" or "NSE:RELIANCE"'),
      screener: z
        .enum(SCANNERS)
        .default("america")
        .describe("Which regional scanner to query — use 'india' for NSE/BSE symbols, 'america' for US symbols, 'crypto' for crypto pairs, etc."),
    },
    async ({ ticker, screener }) => {
      let res;
      try {
        res = await fetch(`https://scanner.tradingview.com/${screener}/scan`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            symbols: { tickers: [ticker], query: { types: [] } },
            columns: COLUMNS,
          }),
        });
      } catch (err) {
        return {
          content: [{ type: "text", text: `Network error calling TradingView scanner: ${err.message}${err.cause ? " — cause: " + err.cause : ""}` }],
          isError: true,
        };
      }

      if (!res.ok) {
        return {
          content: [{ type: "text", text: `TradingView scanner request failed: ${res.status} ${res.statusText}` }],
          isError: true,
        };
      }

      const data = await res.json();
      const row = data?.data?.[0];
      if (!row) {
        return {
          content: [{ type: "text", text: `No data returned for "${ticker}" on the "${screener}" scanner. Check the exchange:symbol format.` }],
          isError: true,
        };
      }

      const values = Object.fromEntries(COLUMNS.map((col, i) => [col, row.d[i]]));

      const result = {
        ticker: row.s,
        description: values.description,
        exchange: values.exchange,
        price: values.close,
        change_percent: values.change,
        volume: values.volume,
        indicators: {
          RSI: values.RSI,
          Stoch_K: values["Stoch.K"],
          Stoch_D: values["Stoch.D"],
          CCI20: values.CCI20,
          ADX: values.ADX,
          AO: values.AO,
          Momentum: values.Mom,
          MACD: values["MACD.macd"],
          MACD_signal: values["MACD.signal"],
          EMA10: values.EMA10,
          SMA10: values.SMA10,
          EMA20: values.EMA20,
          SMA20: values.SMA20,
          EMA50: values.EMA50,
          SMA50: values.SMA50,
          EMA200: values.EMA200,
          SMA200: values.SMA200,
        },
        recommendation: {
          overall_score: values["Recommend.All"],
          overall: recommendationLabel(values["Recommend.All"]),
          moving_averages_score: values["Recommend.MA"],
          moving_averages: recommendationLabel(values["Recommend.MA"]),
          oscillators_score: values["Recommend.Other"],
          oscillators: recommendationLabel(values["Recommend.Other"]),
        },
      };

      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );
}
