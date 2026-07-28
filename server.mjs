import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";

import { registerTools as registerTradingView } from "./tradingview-tools.mjs";
import { registerTools as registerScreener } from "./screener-tools.mjs";
import { registerTools as registerYahoo } from "./yahoo-tools.mjs";
import { registerTools as registerPrivateCircle } from "./privatecircle-tools.mjs";

const PORT = process.env.PORT ?? 3000;

const SERVICES = [
  { path: "tradingview", name: "tradingview", register: registerTradingView },
  { path: "screener", name: "screener-in", register: registerScreener },
  { path: "yahoo", name: "yahoo-finance", register: registerYahoo },
  { path: "privatecircle", name: "privatecircle", register: registerPrivateCircle },
];

const app = createMcpExpressApp({ host: "0.0.0.0" });

app.get("/health", (_req, res) => res.status(200).json({ status: "ok", services: SERVICES.map((s) => s.name) }));

for (const service of SERVICES) {
  const mcpPath = `/${service.path}/mcp`;

  app.post(mcpPath, async (req, res) => {
    const server = new McpServer({ name: service.name, version: "1.0.0" });
    service.register(server);
    try {
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      res.on("close", () => {
        transport.close();
        server.close();
      });
    } catch (err) {
      console.error(`Error handling MCP request for ${service.name}:`, err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  });

  app.get(mcpPath, (_req, res) => {
    res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
  });

  app.delete(mcpPath, (_req, res) => {
    res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
  });
}

app.listen(PORT, () => {
  console.log(`finance-mcp-hub listening on 0.0.0.0:${PORT}`);
  for (const service of SERVICES) {
    console.log(`  - ${service.name}: /${service.path}/mcp`);
  }
});
