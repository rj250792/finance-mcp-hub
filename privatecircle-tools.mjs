import { z } from "zod";

const BASE = "https://privatecircle.co";

function headers() {
  const sessionId = process.env.PRIVATECIRCLE_SESSION_ID;
  const csrfToken = process.env.PRIVATECIRCLE_CSRF_TOKEN;
  if (!sessionId) throw new Error("PRIVATECIRCLE_SESSION_ID is not set");
  const cookie = csrfToken
    ? `sessionid=${sessionId}; csrftoken=${csrfToken}`
    : `sessionid=${sessionId}`;
  return {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    "Referer": `${BASE}/`,
    "Cookie": cookie,
  };
}

function extractToken(link) {
  const match = link.match(/\/company\/profile(?:_updated)?\/([^/]+)\/?$/);
  return match ? decodeURIComponent(match[1]) : link;
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: headers() });
  if (res.status === 302 || res.url.includes("/?next=")) {
    throw new Error("Not authenticated — PRIVATECIRCLE_SESSION_ID is missing, invalid, or expired. Grab a fresh sessionid cookie from privatecircle.co.");
  }
  if (!res.ok) throw new Error(`PrivateCircle request failed: ${res.status} ${res.statusText}`);
  return res.json();
}

export function registerTools(server) {
  server.tool(
    "search_company",
    "Search PrivateCircle for a company by name. Returns candidates with a token usable in other tools.",
    { query: z.string().describe("Company name, e.g. 'Zepto' or 'Reliance'") },
    async ({ query }) => {
      const data = await fetchJson(`${BASE}/company/company_new/company-autocomplete/?q_term=${encodeURIComponent(query)}`);
      const results = (data.items ?? []).map((item) => ({
        name: item.label,
        id: item.id,
        website: item.website,
        token: extractToken(item.link),
      }));
      return { content: [{ type: "text", text: JSON.stringify(results, null, 2) }] };
    }
  );

  server.tool(
    "get_company_overview",
    "Get company overview (founding date, location, past names, quick facts, classification) plus a financial snapshot (revenue, EBITDA, PAT, CAGR, last valuation) from PrivateCircle. Use the token from search_company.",
    { token: z.string().describe("Company token returned by search_company") },
    async ({ token }) => {
      const [overview, financialSummary, topBar] = await Promise.all([
        fetchJson(`${BASE}/company/profiled-company-updated/${encodeURIComponent(token)}/overview/`),
        fetchJson(`${BASE}/company/profiled-company-updated/${encodeURIComponent(token)}/financial-summary/`),
        fetchJson(`${BASE}/company/profiled-company-updated/${encodeURIComponent(token)}/top-bar/`),
      ]);
      return {
        content: [{ type: "text", text: JSON.stringify({ top_bar: topBar, overview, financial_summary: financialSummary }, null, 2) }],
      };
    }
  );

  server.tool(
    "get_shareholding",
    "Get the shareholding/cap table (shareholder names and stake %) for a company from PrivateCircle. Use the token from search_company.",
    { token: z.string().describe("Company token returned by search_company") },
    async ({ token }) => {
      const data = await fetchJson(`${BASE}/company/profiled-company-updated/${encodeURIComponent(token)}/shareholding-summary/`);
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    }
  );

  server.tool(
    "get_filings",
    "Get recent MCA (Ministry of Corporate Affairs) regulatory filings for a company from PrivateCircle — form types and filing dates. Use the token from search_company.",
    { token: z.string().describe("Company token returned by search_company") },
    async ({ token }) => {
      const data = await fetchJson(`${BASE}/company/profiled-company-updated/${encodeURIComponent(token)}/filings-summary/`);
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    }
  );
}
