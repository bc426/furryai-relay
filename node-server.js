// FurryAI 体验通道 · Node.js 版（Cloudflare 被墙时的备选）
// 用法：
//   UPSTREAM_KEY=xxx MODEL=glm-4.7-flash DAILY_LIMIT=20 node node-server.js
// 可选：UPSTREAM_BASE=https://api.siliconflow.cn/v1  PORT=8787
// 需要 Node 18+（用到内置 fetch）。跑起来后地址形如 http://你的IP:8787

const http = require("http");
const crypto = require("crypto");

const KEY = process.env.UPSTREAM_KEY || "";
const BASE = (process.env.UPSTREAM_BASE || "https://open.bigmodel.cn/api/paas/v4").replace(/\/+$/, "");
const MODEL = process.env.MODEL || "glm-4.7-flash";
const LIMIT = Number(process.env.DAILY_LIMIT || 20);
const PORT = Number(process.env.PORT || 8787);

const quota = new Map(); // dev:day -> n
function today() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}
function usedKey(dev) { return dev + ":" + today(); }

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-device",
  "Access-Control-Max-Age": "86400"
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "OPTIONS") { res.writeHead(204, CORS); return res.end(); }

  if (url.pathname === "/" || url.pathname === "/health") {
    res.writeHead(200, Object.assign({ "Content-Type": "application/json; charset=utf-8" }, CORS));
    return res.end(JSON.stringify({ ok: true, service: "furryai-relay-node", model: MODEL, limit: LIMIT }));
  }
  if (!url.pathname.endsWith("/chat/completions")) {
    res.writeHead(404, Object.assign({ "Content-Type": "application/json" }, CORS));
    return res.end(JSON.stringify({ error: "not found" }));
  }
  if (!KEY) {
    res.writeHead(500, Object.assign({ "Content-Type": "application/json" }, CORS));
    return res.end(JSON.stringify({ error: { message: "未配置 UPSTREAM_KEY" } }));
  }

  let raw = "";
  for await (const chunk of req) raw += chunk;
  let body;
  try { body = JSON.parse(raw || "{}"); } catch (e) {
    res.writeHead(400, Object.assign({ "Content-Type": "application/json" }, CORS));
    return res.end(JSON.stringify({ error: "bad json" }));
  }

  const dev = String(req.headers["x-device"] || req.socket.remoteAddress || "anon").replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 40) || "anon";
  const k = usedKey(dev);
  const used = quota.get(k) || 0;
  if (used >= LIMIT) {
    res.writeHead(429, Object.assign({ "Content-Type": "application/json; charset=utf-8" }, CORS));
    return res.end(JSON.stringify({ error: { message: "今日体验额度已用完（每天 " + LIMIT + " 条）。在 FurryAI 里填自己的 Key 就不限。" } }));
  }

  const msgs = (Array.isArray(body.messages) ? body.messages : []).slice(-12)
    .filter(m => m && ["user", "assistant", "system"].includes(m.role))
    .map(m => ({ role: m.role, content: String(m.content || "").slice(0, 6000) }));

  const payload = {
    model: MODEL,
    messages: msgs,
    temperature: 0.7,
    stream: body.stream !== false,
    max_tokens: Math.min(Number(body.max_tokens) || 900, 1200)
  };

  let up;
  try {
    up = await fetch(BASE + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + KEY },
      body: JSON.stringify(payload)
    });
  } catch (e) {
    res.writeHead(502, Object.assign({ "Content-Type": "application/json" }, CORS));
    return res.end(JSON.stringify({ error: String(e && e.message || e) }));
  }

  if (up.ok) quota.set(k, used + 1);

  res.writeHead(up.status, Object.assign({
    "Content-Type": up.headers.get("content-type") || "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Quota-Limit": String(LIMIT),
    "X-Quota-Used": String(up.ok ? used + 1 : used)
  }, CORS));

  if (!up.body) return res.end();
  const reader = up.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    res.write(Buffer.from(value));
  }
  res.end();
});

server.listen(PORT, () => {
  console.log("furryai-relay-node listening on :" + PORT + " model=" + MODEL + " limit=" + LIMIT + "/day");
});
