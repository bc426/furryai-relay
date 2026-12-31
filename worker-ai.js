// FurryAI 体验通道 · 智谱主线路 + Workers AI 兜底（智谱失败自动切，不需要用户的 Key）
//
// 部署后必须配的（Settings → Variables and Secrets）：
//   UPSTREAM_KEY    智谱 API Key（形如 xxxxxxxx.yyyyyyyy）  ← 必填，加为 Secret
// 可选：
//   UPSTREAM_BASE   默认 https://open.bigmodel.cn/api/paas/v4
//   UPSTREAM_MODEL  默认 glm-4.7-flash（智谱免费档）
//   DAILY_LIMIT     每设备每天条数，默认 20
//   QUOTA           KV 命名空间（不绑则不限额）
//   MODEL           Workers AI 兜底用的模型，默认 @cf/zai-org/glm-4.7-flash
// 兜底线路还需要一个绑定：Settings → Bindings → Workers AI，变量名 AI（不绑则只有智谱一条线）

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-device",
  "Access-Control-Max-Age": "86400"
};

const AI_MODEL = "@cf/zai-org/glm-4.7-flash";
const ZHIPU_BASE = "https://open.bigmodel.cn/api/paas/v4";

function json(obj, status) {
  const h = new Headers(CORS);
  h.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(obj), { status: status || 200, headers: h });
}
function sseHeaders(extra) {
  const h = new Headers(CORS);
  h.set("Content-Type", "text/event-stream; charset=utf-8");
  h.set("Cache-Control", "no-store");
  h.set("X-Accel-Buffering", "no");
  for (const k in extra || {}) h.set(k, String(extra[k]));
  return h;
}
function today() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Workers AI 的流是 {"response":"..."}，转成 App 认识的 OpenAI 格式 */
function toOpenAI(stream) {
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  let buf = "";
  const emit = (c, t) => { if (t) c.enqueue(enc.encode("data: " + JSON.stringify({ choices: [{ delta: { content: t } }] }) + "\n\n")); };
  const handle = (c, part) => {
    const line = part.split("\n").find(l => l.trim().indexOf("data:") === 0);
    if (!line) return;
    const payload = line.trim().replace(/^data:\s*/, "");
    if (!payload || payload === "[DONE]") return;
    try {
      const j = JSON.parse(payload);
      if (j.choices && j.choices[0] && j.choices[0].delta) return emit(c, j.choices[0].delta.content || "");
      if (typeof j.response === "string") return emit(c, j.response);
    } catch (e) { }
  };
  return stream.pipeThrough(new TransformStream({
    transform(chunk, c) {
      buf += dec.decode(chunk, { stream: true });
      const parts = buf.split("\n\n");
      buf = parts.pop() || "";
      for (const p of parts) handle(c, p);
    },
    flush(c) {
      if (buf.trim()) handle(c, buf);
      c.enqueue(enc.encode("data: [DONE]\n\n"));
    }
  }));
}

/** 调智谱；过载(1312)/限流/5xx 会重试一次再放弃 */
async function tryZhipu(env, messages, stream, maxTokens) {
  const base = (env.UPSTREAM_BASE || ZHIPU_BASE).replace(/\/+$/, "");
  const model = env.UPSTREAM_MODEL || "glm-4.7-flash";
  let last = "unknown";
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await sleep(1200);
    let resp;
    try {
      resp = await fetch(base + "/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + env.UPSTREAM_KEY },
        body: JSON.stringify({ model, messages, temperature: 0.7, stream, max_tokens: maxTokens })
      });
    } catch (e) {
      last = "网络异常 " + String(e && e.message || e);
      continue;
    }
    if (resp.status === 429 || resp.status >= 500) { last = "HTTP " + resp.status; continue; }

    const ct = resp.headers.get("content-type") || "";
    if (ct.includes("event-stream")) {
      if (!resp.ok) { last = "HTTP " + resp.status; continue; }
      return { ok: true, kind: "stream", stream: resp.body, model };
    }
    const text = await resp.text();
    let j = null;
    try { j = JSON.parse(text); } catch (e) { }
    if (!resp.ok || (j && j.error)) {
      const code = j && j.error && j.error.code ? String(j.error.code) : "";
      last = (code ? "错误码 " + code + " " : "") + (j && j.error && j.error.message ? j.error.message : "HTTP " + resp.status);
      continue; // 1312 过载 / 1302 限流 都落到这里，重试一次
    }
    const content = (j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || "";
    return { ok: true, kind: "json", content, model };
  }
  return { ok: false, error: last };
}

/** 兜底：Workers AI，不需要 Key */
async function tryAI(env, messages, stream, maxTokens) {
  if (!env.AI) return { ok: false, error: "没有绑定 Workers AI" };
  const model = env.MODEL || AI_MODEL;
  try {
    const out = await env.AI.run(model, { messages, stream: stream, max_tokens: maxTokens, temperature: 0.7 });
    if (stream && out instanceof ReadableStream) return { ok: true, kind: "stream", stream: out, model };
    const content = (out && (out.response || out.text)) || "";
    return { ok: true, kind: "json", content, model };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    const url = new URL(request.url);
    const limit = Number(env.DAILY_LIMIT || 20);

    if (url.pathname === "/" || url.pathname === "/health") {
      return json({
        ok: true, service: "furryai-relay",
        primary: env.UPSTREAM_KEY ? (env.UPSTREAM_MODEL || "glm-4.7-flash") + " @ " + (env.UPSTREAM_BASE || ZHIPU_BASE) : "未配置",
        fallback: env.AI ? (env.MODEL || AI_MODEL) : "未绑定",
        limit
      });
    }
    if (!url.pathname.endsWith("/chat/completions")) return json({ error: "not found" }, 404);
    if (request.method !== "POST") return json({ error: "method not allowed" }, 405);

    const dev = (request.headers.get("x-device") || request.headers.get("cf-connecting-ip") || "anon")
      .replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "anon";
    const qkey = "q:" + dev + ":" + today();
    let used = 0;
    if (env.QUOTA) {
      used = Number(await env.QUOTA.get(qkey)) || 0;
      if (used >= limit) return json({ error: { message: "今日体验额度已用完（每天 " + limit + " 条）。在 FurryAI 里填自己的 Key 就不限。" } }, 429);
    }

    let body;
    try { body = await request.json(); } catch (e) { return json({ error: "bad json" }, 400); }

    const messages = (Array.isArray(body.messages) ? body.messages : []).slice(-12)
      .filter(m => m && ["user", "assistant", "system"].includes(m.role))
      .map(m => ({ role: m.role, content: String(m.content || "").slice(0, 6000) }));
    if (!messages.length) return json({ error: "empty messages" }, 400);

    const wantStream = body.stream !== false;
    const maxTokens = Math.min(Number(body.max_tokens) || 900, 1200);

    const notes = [];
    let out = { ok: false };
    let backend = "";

    if (env.UPSTREAM_KEY) {
      out = await tryZhipu(env, messages, wantStream, maxTokens);
      backend = "zhipu";
      if (!out.ok) notes.push("智谱：" + out.error);
    }
    if (!out.ok) {
      const alt = await tryAI(env, messages, wantStream, maxTokens);
      if (alt.ok) { out = alt; backend = "workers-ai"; notes.push("已自动切到 Workers AI"); }
      else notes.push("Workers AI：" + alt.error);
    }
    if (!out.ok) {
      return json({ error: { message: "体验线路暂时不可用（" + notes.join("；") + "）。可以稍后重试，或在 FurryAI 里填自己的 Key。" } }, 502);
    }

    if (env.QUOTA) ctx.waitUntil(env.QUOTA.put(qkey, String(used + 1), { expirationTtl: 172800 }));

    const meta = { "X-Quota-Limit": limit, "X-Quota-Used": used + 1, "X-Backend": backend, "X-Model": out.model };

    if (out.kind === "stream") {
      const stream = backend === "workers-ai" ? toOpenAI(out.stream) : out.stream;
      return new Response(stream, { status: 200, headers: sseHeaders(meta) });
    }
    const h = new Headers(CORS);
    h.set("Content-Type", "application/json; charset=utf-8");
    for (const k in meta) h.set(k, String(meta[k]));
    return new Response(JSON.stringify({
      id: "chatcmpl-relay", object: "chat.completion", model: out.model,
      choices: [{ index: 0, message: { role: "assistant", content: out.content }, finish_reason: "stop" }]
    }), { headers: h });
  }
};
