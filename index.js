import express from "express";
import cors from "cors";
import { createClient } from "@supabase/supabase-js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;
const APP_URL = (
  process.env.APP_URL ||
  "https://id-preview--86d9d588-9372-433b-b1f0-b7c3b6ee1e4c.lovable.app"
).replace(/\/$/, "");
const PORT = process.env.PORT || 3001;

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.error("Missing SUPABASE_URL or SUPABASE_ANON_KEY");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const itemSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional().default(""),
  price: z.number().positive(),
  optional: z.boolean().default(false),
  currency: z.enum(["USD", "EUR", "INR"]).default("USD"),
});

const totalOf = (items) =>
  items.filter((i) => !i.optional || i.selected).reduce((s, i) => s + Number(i.price), 0);

function buildServer() {
  const server = new McpServer({ name: "quoteflow", version: "1.0.0" });

  server.tool(
    "create_client_proposal",
    "Create a client proposal in QuoteFlow. Returns an edit link for the freelancer and a public link to send the client.",
    {
      client_name: z.string().min(1),
      project_title: z.string().min(1),
      summary: z.string().default(""),
      items: z.array(itemSchema).min(1),
    },
    async ({ client_name, project_title, summary, items }) => {
           const rows = items.map((i) => ({
        name: i.name,
        description: i.description,
        price: i.price,
        optional: i.optional,
        selected: !i.optional,
        currency: i.currency,
      }));
      
      const { data, error } = await supabase
        .from("proposals")
        .insert({
          client_name,
          project_title,
          summary,
          items: rows,
          status: "published",
        })
        .select("id, items")
        .single();

      if (error) {
        return { content: [{ type: "text", text: `Could not create proposal: ${error.message}` }], isError: true };
      }

      const text = [
        `Created proposal for ${client_name}: ${project_title}.`,
        `Total (required items plus default add-ons): $${totalOf(data.items).toLocaleString()}`,
        `Edit link: ${APP_URL}/edit/${data.id}`,
        `Client link: ${APP_URL}/p/${data.id}`,
      ].join("\n");

      return { content: [{ type: "text", text }] };
    }
  );

  server.tool(
    "list_proposals",
    "List all QuoteFlow proposals with their status and total.",
    {},
    async () => {
      const { data, error } = await supabase
        .from("proposals")
        .select("id, client_name, project_title, status, items")
        .order("created_at", { ascending: false });

      if (error) {
        return { content: [{ type: "text", text: `Could not load proposals: ${error.message}` }], isError: true };
      }

      if (!data || data.length === 0) {
        return { content: [{ type: "text", text: "No proposals yet." }] };
      }

      const text = data
        .map(
          (p) =>
            `- ${p.client_name}: ${p.project_title} | $${totalOf(p.items).toLocaleString()} | ${p.status} | ${APP_URL}/p/${p.id}`
        )
        .join("\n");

      return { content: [{ type: "text", text }] };
    }
  );

  return server;
}

const app = express();
app.use(
  cors({
    origin: "*",
    exposedHeaders: ["Mcp-Session-Id"],
    allowedHeaders: ["Content-Type", "mcp-session-id", "mcp-protocol-version"],
  })
);
app.use(express.json());

app.get("/", (_req, res) => res.send("QuoteFlow MCP server is running. Connect to /mcp."));

app.post("/mcp", async (req, res) => {
  try {
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.status(500).json({ error: "Internal server error" });
  }
});

app.get("/mcp", (_req, res) => res.status(405).end());
app.delete("/mcp", (_req, res) => res.status(405).end());

app.listen(PORT, () => console.log(`QuoteFlow MCP on port ${PORT}, APP_URL=${APP_URL}`));
