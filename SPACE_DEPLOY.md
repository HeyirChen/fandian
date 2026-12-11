# Hugging Face Docker Space 部署

这是一个可公开访问的固定网址部署方式。Space 使用 `Dockerfile` 构建，对外端口为 `7860`。

## 需要配置的 Space Secrets

在 Space 的 **Settings → Variables and secrets** 中添加：

| 名称 | 必需 | 说明 |
|---|---|---|
| `MOBILE_ACCESS_TOKEN` | 是 | 至少 24 个字符的随机访问令牌，部署后保持不变 |
| `LLM_API_KEY` | 否 | 模型 API 密钥；不填时使用本地推荐引擎 |

不要把本地 `.env`、`data/mobile-access-token.txt` 或 API 密钥提交到仓库。

其他运行参数已由容器设置：

```text
HOST=0.0.0.0
PORT=7860
MOBILE_COOKIE_SECURE=true
```

## 公开访问

部署成功后的地址形式为：

```text
https://用户名-空间名.hf.space
```

首次访问使用：

```text
https://用户名-空间名.hf.space/?access=MOBILE_ACCESS_TOKEN
```

服务会立即把查询参数换成 `Secure + HttpOnly + SameSite=Strict` Cookie，并跳转到不带令牌的首页。其他人拿到这个首次访问链接或对应二维码即可使用。

## 免费空间限制

- 空间闲置后会休眠，首次重新打开可能需要等待。
- 免费空间没有持久化磁盘；重建或重启后，新增菜品、评价和历史记录可能恢复为种子数据。
- 推荐引擎、扫码鉴权、CSP、跨站请求防护和输入限制仍然有效。
