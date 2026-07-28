import { z } from "zod";
import * as cheerio from "cheerio";

const BASE = "https://www.screener.in";
const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
};

async function searchCompany(query) {
  const res = await fetch(`${BASE}/api/company/search/?q=${encodeURIComponent(query)}`, { headers: HEADERS });
  if (!res.ok) throw new Error(`screener.in search failed: ${res.status} ${res.statusText}`);
  return res.json();
}

async function resolveCompany(query) {
  const results = await searchCompany(query);
  if (!results.length) throw new Error(`No screener.in company found for "${query}"`);
  const slugMatch = results.find((r) => r.url.split("/").filter(Boolean)[1]?.toUpperCase() === query.toUpperCase());
  const best = slugMatch ?? results[0];
  return { ...best, alternatives: results.filter((r) => r.id !== best.id) };
}

async function fetchCompanyPage(url) {
  const res = await fetch(`${BASE}${url}`, { headers: HEADERS });
  if (!res.ok) throw new Error(`screener.in page fetch failed: ${res.status} ${res.statusText}`);
  const html = await res.text();
  const idMatch = html.match(/company-(\d+)\//);
  return { $: cheerio.load(html), warehouseId: idMatch ? idMatch[1] : null };
}

function parseTopRatios($) {
  const ratios = {};
  $("#top-ratios > li").each((_, li) => {
    const name = $(li).find(".name").text().trim().replace(/\s+/g, " ");
    const value = $(li).find(".value").text().trim().replace(/\s+/g, " ");
    if (name) ratios[name] = value;
  });
  return ratios;
}

function parseProsCons($) {
  const pros = [];
  const cons = [];
  $("#analysis .pros li").each((_, li) => pros.push($(li).text().trim()));
  $("#analysis .cons li").each((_, li) => cons.push($(li).text().trim()));
  return { pros, cons };
}

function parseGenericTable($, sectionId) {
  const section = $(`#${sectionId}`);
  const table = section.find("table.data-table").first();
  if (!table.length) return null;

  const periods = [];
  table.find("thead th").each((i, th) => {
    if (i === 0) return;
    periods.push($(th).text().trim().replace(/\s+/g, " "));
  });

  const rows = {};
  table.find("tbody tr").each((_, tr) => {
    const cells = $(tr).find("td");
    const label = $(cells[0]).text().trim().replace(/\s+/g, " ").replace(/\s*\+\s*$/, "");
    if (!label) return;
    const values = [];
    cells.each((i, td) => {
      if (i === 0) return;
      values.push($(td).text().trim().replace(/\s+/g, " "));
    });
    rows[label] = Object.fromEntries(periods.map((p, i) => [p, values[i] ?? null]));
  });

  return rows;
}

async function getPeersTable(warehouseId) {
  if (!warehouseId) throw new Error("Could not determine screener.in company id for peers lookup");
  const res = await fetch(`${BASE}/api/company/${warehouseId}/peers/`, { headers: HEADERS });
  if (!res.ok) throw new Error(`screener.in peers fetch failed: ${res.status} ${res.statusText}`);
  const html = await res.text();
  const $ = cheerio.load(html);
  const table = $("table.data-table").first();

  const headers = [];
  table.find("tr").first().find("th").each((_, th) => {
    headers.push($(th).text().trim().replace(/\s+/g, " "));
  });

  const rows = [];
  table.find("tr").slice(1).each((_, tr) => {
    const cells = $(tr).find("td");
    if (!cells.length) return;
    const row = {};
    cells.each((i, td) => {
      row[headers[i] ?? `col_${i}`] = $(td).text().trim().replace(/\s+/g, " ");
    });
    rows.push(row);
  });

  return rows;
}

const STATEMENT_SECTIONS = {
  quarterly: "quarters",
  profit_loss: "profit-loss",
  balance_sheet: "balance-sheet",
  cash_flow: "cash-flow",
  ratios: "ratios",
};

export function registerTools(server) {
  server.tool(
    "search_company",
    "Search screener.in for a company by name, symbol, or ISIN. Returns candidate matches with their screener.in URL and internal id.",
    { query: z.string().describe("Company name or ticker symbol, e.g. 'RELIANCE' or 'Reliance Industries'") },
    async ({ query }) => {
      const results = await searchCompany(query);
      return { content: [{ type: "text", text: JSON.stringify(results, null, 2) }] };
    }
  );

  server.tool(
    "get_company_overview",
    "Get key ratios (P/E, ROE, ROCE, market cap, etc.) and machine-generated pros/cons for a company from screener.in",
    { symbol: z.string().describe("Ticker symbol or company name, e.g. 'RELIANCE' or 'Infosys'") },
    async ({ symbol }) => {
      const company = await resolveCompany(symbol);
      const { $ } = await fetchCompanyPage(company.url);
      const result = {
        name: company.name,
        screener_url: `${BASE}${company.url}`,
        key_ratios: parseTopRatios($),
        ...parseProsCons($),
        note: company.alternatives.length
          ? `Other possible matches: ${company.alternatives.map((a) => a.name).join(", ")}`
          : undefined,
      };
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.tool(
    "get_financials",
    "Get a financial statement table (quarterly results, annual P&L, balance sheet, cash flow, or ratios) for a company from screener.in",
    {
      symbol: z.string().describe("Ticker symbol or company name, e.g. 'RELIANCE'"),
      statement: z
        .enum(["quarterly", "profit_loss", "balance_sheet", "cash_flow", "ratios"])
        .describe("Which statement to fetch"),
    },
    async ({ symbol, statement }) => {
      const company = await resolveCompany(symbol);
      const { $ } = await fetchCompanyPage(company.url);
      const table = parseGenericTable($, STATEMENT_SECTIONS[statement]);
      if (!table) {
        return {
          content: [{ type: "text", text: `No "${statement}" table found for ${company.name} — it may not be available for this company.` }],
          isError: true,
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ name: company.name, statement, data: table }, null, 2) }],
      };
    }
  );

  server.tool(
    "get_shareholding_pattern",
    "Get promoter/FII/DII/public shareholding percentages over time for a company from screener.in",
    {
      symbol: z.string().describe("Ticker symbol or company name, e.g. 'RELIANCE'"),
      period: z.enum(["quarterly", "yearly"]).default("quarterly"),
    },
    async ({ symbol, period }) => {
      const company = await resolveCompany(symbol);
      const { $ } = await fetchCompanyPage(company.url);
      const sectionId = period === "quarterly" ? "quarterly-shp" : "yearly-shp";
      const table = parseGenericTable($, sectionId);
      if (!table) {
        return {
          content: [{ type: "text", text: `No ${period} shareholding data found for ${company.name}.` }],
          isError: true,
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ name: company.name, period, data: table }, null, 2) }],
      };
    }
  );

  server.tool(
    "get_peers",
    "Get peer/competitor comparison (CMP, P/E, market cap, dividend yield, profit growth, etc.) for a company from screener.in",
    { symbol: z.string().describe("Ticker symbol or company name, e.g. 'RELIANCE'") },
    async ({ symbol }) => {
      const company = await resolveCompany(symbol);
      const { warehouseId } = await fetchCompanyPage(company.url);
      const peers = await getPeersTable(warehouseId);
      return {
        content: [{ type: "text", text: JSON.stringify({ name: company.name, peers }, null, 2) }],
      };
    }
  );
}
