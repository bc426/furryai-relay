# FurryAI 内置体验通道

FurryAI 手机端「免填 Key 体验模式」的服务端中转。模型 Key 只放在 Worker 的 Secret 里，客户端拿不到。

## 一键部署

1. 点 https://deploy.workers.cloudflare.com/?url=https://github.com/bc426/furryai-relay
2. 授权 GitHub、登录 Cloudflare，按提示点 Deploy
3. 部署完到 Worker 的 Settings → Variables and Secrets 加：
   - `UPSTREAM_KEY`（类型 Secret）：你的模型 Key
   - `MODEL`（Text）：`glm-4.7-flash`
   - `DAILY_LIMIT`（Text）：`20`
4. 建一个 KV 命名空间，绑定成 `QUOTA`（不绑则不限额）
5. 打开 `https://furryai-relay.<你的子域>.workers.dev` 看到 `{"ok":true,...}` 即可

## 接口

- `GET /` 或 `GET /health` 健康检查
- `POST /v1/chat/completions` OpenAI 兼容的流式对话；请求头 `x-device` 传设备标识用于计数

## 别的模型

改 `UPSTREAM_BASE` 即可，例如 `https://api.siliconflow.cn/v1`、`https://api.deepseek.com/v1`。
