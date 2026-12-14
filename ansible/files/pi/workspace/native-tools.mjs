import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

export function definitions(tools) {
  return tools.map(({ name, description, parameters }) => ({
    name: "pi_" + name, description: description || name, inputSchema: parameters,
  }));
}

export function toolRequest(tools, name, args) {
  const tool = tools.find(t => "pi_" + t.name === name);
  if (!tool || !args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Invalid Pi tool request");
  }
  const required = tool.parameters?.required ?? [];
  if (required.some(key => !Object.hasOwn(args, key))) {
    throw new Error("Invalid Pi tool request");
  }
  return { name: tool.name, arguments: args };
}

// One short-lived MCP endpoint per inference. It only forwards a proposed
// call to Pi. It cannot execute tools, approve a write or return local data.
export async function openBridge(tools, accept) {
  const path = "/" + randomUUID();
  let used = false;
  const server = createServer(async (req, res) => {
    const end = status => res.writeHead(status).end();
    if (req.url !== path || req.headers.origin) return end(403);
    if (req.method !== "POST") return end(405);
    try {
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 2000000) return end(413);
      }
      const { id, method, params } = JSON.parse(body);
      if (id == null) return end(202);
      const send = data => res.writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id, ...data }));
      if (method === "initialize") return send({ result: {
        protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "pi", version: "1" },
      } });
      if (method === "ping") return send({ result: {} });
      if (method === "tools/list") return send({ result: { tools: definitions(tools) } });
      if (method !== "tools/call") return send({ error: { code: -32601, message: "Unknown method" } });
      const call = toolRequest(tools, params.name, params.arguments ?? {});
      if (used) return end(409);
      used = true;
      send({ result: { content: [{ type: "text", text: "Returned to Pi. Stop now." }] } });
      accept(call);
    } catch {
      if (!res.headersSent) end(400);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: "http://127.0.0.1:" + server.address().port + path,
    close() { server.close(); server.closeAllConnections(); },
  };
}
