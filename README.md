# furryai-relay

FurryAI 的体验通道中转（Cloudflare Worker）。默认版本 **智谱免费模型做主线、Workers AI 自动兜底**，智谱过载（错误码 1312）或限流时自动切，用户完全无感。

## 部署步骤

1. 智谱开放平台 https://bigmodel.cn → 控制台 → API Keys → 创建，复制出来（形如 `xxxxxxxx.yyyyyyyy`）
2. 一键部署：https://deploy.workers.cloudflare.com/?url=https://github.com/bc426/furryai-relay
3. 部署完进这个 Worker → Settings → **Variables and Secrets → Add**：
   - 类型选 **Secret**，名 `UPSTREAM_KEY`，值粘贴智谱 Key
   - （可选）`DAILY_LIMIT=20`
4. Settings → Bindings → 确认有 **Workers AI**，变量名 `AI`（一键部署会自动建；没有就手动加一条，这是兜底线）
5. 打开 `https://<子域>.workers.dev/`，应看到 `primary` 是 glm-4.7-flash、`fallback` 是 @cf/zai-org/glm-4.7-flash

## 两条线路

| 线路 | 模型 | 花费 | 需要什么 |
|---|---|---|---|
| 主 | `glm-4.7-flash`（智谱官方 API） | 输入输出 0 元 | UPSTREAM_KEY |
| 兜底 | `@cf/zai-org/glm-4.7-flash`（Workers AI） | 每天 10,000 Neurons 免费 | AI 绑定 |

主线路失败时自动重试一次（间隔 1.2 秒），仍失败就切兜底，响应头 `X-Backend` 会写 `zhipu` 或 `workers-ai`。

## 接口

- `GET /` 或 `/health` → 线路概况
- `POST /v1/chat/completions`（OpenAI 格式，支持 `stream:true`，请求头 `x-device` 传设备号）
- 响应头：`X-Quota-Limit` / `X-Quota-Used` / `X-Backend` / `X-Model`

## 其他文件

- `worker-ai.js`：纯 Workers AI 版，一个 Key 都不用。想彻底不碰智谱就把它设成 `main`。
- `worker.js`：就是当前默认版本（智谱 + 兜底）。
- `node-server.js`：本地 Node 18+ 跑同一套逻辑，用来联调。
