// FurryAI 体验通道 · Workers AI 版（完全不需要任何 API Key）
// 用法：Cloudflare → Workers & Pages → Create Worker → 粘这段 → 绑定 AI → Deploy
//
// 必须做的绑定（Settings → Bindings）：
//   Workers AI    变量名 AI
// 可选：
//   MODEL         默认 @cf/zai-org/glm-4.7-flash
//   DAILY_LIMIT   每设备每天条数，默认 20
//   QUOTA         KV 命名空间（不绑则不限额）
//   UPSTREAM_KEY  想加一条备用线路时才填（配合 UPSTREAM_BASE）

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-device",
  "Access-Control-Max-Age": "86400"
};

const DEFAULT_MODEL = "@cf/zai-org/glm-4.7-flash";

function json(obj, status) {
  const h = new Headers(CORS);
  h.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(obj), { status: status || 200, headers: h });
}

function today() {
  const t = new Date(Date.now() + 8 * 3600 * 1000);
  return t.toISOString().slice(0, 10);
}

/** Workers AI 的流是 {"response":"..."} 这种，转成 App 认识的 OpenAI 格式 */
function toOpenAI(stream) {
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  let buf = "";
  let sent = false;

  const emit = (controller, text) => {
    if (!text) return;
    sent = true;
    controller.enqueue(enc.encode("data: " + JSON.stringify({ choices: [{ delta: { content: text } }] }) + "\n\n"));
  };
  const handle = (controller, part) => {
    const line = part.split("\n").find(l => l.trim().indexOf("data:") === 0);
    if (!line) return;
    const payload = line.trim().replace(/^data:\s*/, "");
    if (!payload || payload === "[DONE]") return;
    let text = "";
    try {
      const j = JSON.parse(payload);
      if (j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content) return emit(controller, j.choices[0].delta.content);
      if (typeof j.response === "string") text = j.response;
    } catch (e) { }
    emit(controller, text);
  };

  return stream.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      buf += dec.decode(chunk, { stream: true });
      const parts = buf.split("\n\n");
      buf = parts.pop() || "";
      for (const p of parts) handle(controller, p);
    },
    flush(controller) {
      if (buf.trim()) handle(controller, buf);
      controller.enqueue(enc.encode("data: [DONE]\n\n"));
    }
  }));
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    const url = new URL(request.url);
    const model = env.MODEL || DEFAULT_MODEL;
    const limit = Number(env.DAILY_LIMIT || 20);

    if (url.pathname === "/" || url.pathname === "/health") {
      return json({ ok: true, service: "furryai-relay-ai", model: model, limit: limit, backend: env.AI ? "workers-ai" : "none" });
    }
    if (!url.pathname.endsWith("/chat/completions")) return json({ error: "not found" }, 404);
    if (request.method !== "POST") return json({ error: "method not allowed" }, 405);

    const dev = (request.headers.get("x-device") || request.headers.get("cf-connecting-ip") || "anon")
      .replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "anon";
    const qkey = "q:" + dev + ":" + today();
    let used = 0;
    if (env.QUOTA) {
      used = Number(await env.QUOTA.get(qkey)) || 0;
      if (used >= limit) {
        return json({ error: { message: "今日体验额度已用完（每天 " + limit + " 条）。在 FurryAI 里填自己的 Key 就不限。" } }, 429);
      }
    }

    let body;
    try { body = await request.json(); } catch (e) { return json({ error: "bad json" }, 400); }

    const messages = (Array.isArray(body.messages) ? body.messages : []).slice(-12)
      .filter(m => m && ["user", "assistant", "system"].includes(m.role))
      .map(m => ({ role: m.role, content: String(m.content || "").slice(0, 6000) }));

    const wantStream = body.stream !== false;
    const maxTokens = Math.min(Number(body.max_tokens) || 900, 1200);

    // ---------- 主线路：Workers AI（不需要 Key） ----------
    if (env.AI) {
      try {
        const out = await env.AI.run(model, {
          messages: messages,
          stream: wantStream,
          max_tokens: maxTokens,
          temperature: 0.7
        });
        if (env.QUOTA) ctx.waitUntil(env.QUOTA.put(qkey, String(used + 1), { expirationTtl: 172800 }));

        if (wantStream && out instanceof ReadableStream) {
          const h = new Headers(CORS);
          h.set("Content-Type", "text/event-stream; charset=utf-8");
          h.set("Cache-Control", "no-store");
          h.set("X-Quota-Limit", String(limit));
          h.set("X-Quota-Used", String(used + 1));
          h.set("X-Backend", "workers-ai");
          return new Response(toOpenAI(out), { status: 200, headers: h });
        }
        const text = (out && (out.response || out.text)) || "";
        const h = new Headers(CORS);
        h.set("Content-Type", "application/json; charset=utf-8");
        h.set("X-Quota-Limit", String(limit));
        h.set("X-Quota-Used", String(used + 1));
        h.set("X-Backend", "workers-ai");
        return new Response(JSON.stringify({
          id: "chatcmpl-ai", object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }]
        }), { headers: h });
      } catch (e) {
        // 额度用尽 / 模型过载时，如果有备用 Key 就继续往下走
        if (!env.UPSTREAM_KEY) {
          return json({ error: { message: "Workers AI 调用失败：" + String(e && e.message || e) } }, 502);
        }
      }
    }

    // ---------- 备用线路：外部 OpenAI 兼容服务 ----------
    if (!env.UPSTREAM_KEY) return json({ error: { message: "服务端既没有 AI 绑定，也没有 UPSTREAM_KEY" } }, 500);

    const base = (env.UPSTREAM_BASE || "https://open.bigmodel.cn/api/paas/v4").replace(/\/+$/, "");
    const upModel = env.UPSTREAM_MODEL || "glm-4.7-flash";
    const resp = await fetch(base + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + env.UPSTREAM_KEY },
      body: JSON.stringify({ model: upModel, messages: messages, temperature: 0.7, stream: wantStream, max_tokens: maxTokens })
    });
    if (env.QUOTA && resp.ok) ctx.waitUntil(env.QUOTA.put(qkey, String(used + 1), { expirationTtl: 172800 }));

    const h = new Headers(CORS);
    h.set("Content-Type", resp.headers.get("content-type") || "text/event-stream; charset=utf-8");
    h.set("Cache-Control", "no-store");
    h.set("X-Quota-Limit", String(limit));
    h.set("X-Quota-Used", String(resp.ok ? used + 1 : used));
    h.set("X-Backend", "upstream");
    return new Response(resp.body, { status: resp.status, headers: h });
  }
};
