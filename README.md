# furryai-relay

FurryAI 的体验通道中转（Cloudflare Worker）。**默认版本用 Workers AI，不需要任何 API Key。**

## 一键部署（推荐）

https://deploy.workers.cloudflare.com/?url=https://github.com/bc426/furryai-relay

`wrangler.toml` 已经把 `main` 指向 `worker-ai.js`，并声明了 `[ai] binding = "AI"`，所以点完部署、账号里自动就有模型权限，什么都不用填。

## 手动部署（在 Dashboard 里粘代码）

1. Workers & Pages → Create Worker → Deploy 一个空 Worker
2. Edit code → 全选删掉 → 粘 `worker-ai.js` → Deploy
3. Settings → Bindings → Add → **Workers AI**，变量名必须写 `AI`
4. （可选）Variables 里加 `DAILY_LIMIT=20`；想要硬限额再建个 KV，绑定名 `QUOTA`
5. 打开 `https://<你的子域>.workers.dev/`，看到 `"backend":"workers-ai"` 就通了

## 模型

默认 `@cf/zai-org/glm-4.7-flash`（131K 上下文，价格 $0.0605 / $0.40 每百万 token）。
换模型只改变量 `MODEL`，例如 `@cf/qwen/qwen3.8-27b`、`@cf/openai/gpt-oss-120b`、`@cf/deepseek/deepseek-v4.1-flash-1214`（具体 ID 以 Cloudflare 模型页为准）。

## 额度

Workers AI 免费每天 10,000 Neurons（00:00 UTC 重置）。默认每设备每天 20 条，配合 KV 计数，防被爬。

## 接口

- `GET /` 或 `/health` → `{ok, service, model, limit, backend}`
- `POST /v1/chat/completions`（OpenAI 格式，支持 `stream:true`；请求头带 `x-device`）
- 响应头带 `X-Quota-Limit` / `X-Quota-Used` / `X-Backend`

`worker.js` 是旧的外部 Key 版（智谱/硅基流动等），留着备用：填 `UPSTREAM_KEY` + `UPSTREAM_BASE` 即可；`worker-ai.js` 里也内置了这条备线路，Workers AI 挂掉或有 Key 时会自动切。
