// FurryAI 内置体验通道（Cloudflare Worker）
// 作用：把上游模型 Key 藏在服务端，App 不需要用户填 Key 也能聊天。
// 部署：Cloudflare → Workers & Pages → Create Worker → 粘贴本文件 → 设置变量 → Deploy
//
// 必填环境变量（Settings → Variables and Secrets）：
//   UPSTREAM_KEY   你的智谱（或任意 OpenAI 兼容服务商）Key，类型选 Secret
// 可选环境变量：
//   UPSTREAM_BASE  默认 https://open.bigmodel.cn/api/paas/v4
//   MODEL          默认 glm-4.7-flash
//   DAILY_LIMIT    每台设备每天可用条数，默认 20
//   QUOTA          KV 命名空间绑定名（不绑定则不限额，仅建议测试时用）

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-device",
  "Access-Control-Max-Age": "86400"
};

function json(obj, status) {
  const h = new Headers(CORS);
  h.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(obj), { status: status || 200, headers: h });
}

function today() {
  // 用 UTC+8 的日期，跟用户本地感受一致
  const t = new Date(Date.now() + 8 * 3600 * 1000);
  return t.toISOString().slice(0, 10);
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    const url = new URL(request.url);
    const limit = Number(env.DAILY_LIMIT || 20);
    const model = env.MODEL || "glm-4.7-flash";

    if (url.pathname === "/" || url.pathname === "/health") {
      return json({ ok: true, service: "furryai-relay", model: model, limit: limit });
    }

    if (!url.pathname.endsWith("/chat/completions")) return json({ error: "not found" }, 404);
    if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
    if (!env.UPSTREAM_KEY) return json({ error: { message: "服务端未配置 UPSTREAM_KEY" } }, 500);

    // 设备标识：App 侧生成的随机串；没有就用 IP 兜底
    const dev = (request.headers.get("x-device") || request.headers.get("cf-connecting-ip") || "anon")
      .replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "anon";
    const key = "q:" + dev + ":" + today();
    let used = 0;

    if (env.QUOTA) {
      used = Number(await env.QUOTA.get(key)) || 0;
      if (used >= limit) {
        return json({ error: { message: "今日体验额度已用完（每天 " + limit + " 条）。在 FurryAI 里填自己的 Key 就不限。" } }, 429);
      }
    }

    let body;
    try {
      body = await request.json();
    } catch (e) {
      return json({ error: "bad json" }, 400);
    }

    // 只放行必要的字段，模型名由服务端决定，防止有人拿它跑别的贵模型
    const msgs = Array.isArray(body.messages) ? body.messages.slice(-12) : [];
    const messages = msgs
      .filter(m => m && (m.role === "user" || m.role === "assistant" || m.role === "system"))
      .map(m => ({ role: m.role, content: String(m.content || "").slice(0, 6000) }));

    const payload = {
      model: model,
      messages: messages,
      temperature: 0.7,
      stream: body.stream !== false,
      max_tokens: Math.min(Number(body.max_tokens) || 900, 1200)
    };

    const upstream = (env.UPSTREAM_BASE || "https://open.bigmodel.cn/api/paas/v4").replace(/\/+$/, "");
    const resp = await fetch(upstream + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + env.UPSTREAM_KEY },
      body: JSON.stringify(payload)
    });

    if (env.QUOTA && resp.ok) {
      ctx.waitUntil(env.QUOTA.put(key, String(used + 1), { expirationTtl: 172800 }));
    }

    const h = new Headers(CORS);
    h.set("Content-Type", resp.headers.get("content-type") || "text/event-stream; charset=utf-8");
    h.set("Cache-Control", "no-store");
    h.set("X-Quota-Limit", String(limit));
    h.set("X-Quota-Used", String(resp.ok ? used + 1 : used));
    return new Response(resp.body, { status: resp.status, headers: h });
  }
};
