---
title: Fandian Mobile
emoji: 🍱
colorFrom: yellow
colorTo: red
sdk: docker
app_port: 7860
pinned: false
---

# 饭点

> 别翻了，今天吃这顿。

“饭点”是一个 **LLM 辅助的确定性饭点决策引擎**。分类和筛选只用于收窄范围，最终返回具体菜、套餐或品牌入口。

这里不使用“自主 Agent”表述：当前流程是固定的“读取记忆 → 可选模型整理约束 → 本地过滤与打分 → 可选模型写文案”。模型不自主选择工具，也不进行多步规划。

## 已实现

- 本地否定句解析优先于正向关键词。
- 403 个具体选择：313 道具体菜、81 个餐饮/小吃形态、9 个品牌入口。
- 外国料理覆盖西式、日料、韩餐和东南亚等具体菜。
- 台式、港式、川湘、粤式等均作为中国地方菜系处理，不计入外国料理。
- “冷、热、社交、独食、清爽、饱腹、吃面/吃米”等场景语义。
- 一人/多人、形态、菜系、时间、预算都是可跳过筛选；固定档位和不限直接可见。
- 价格、等待、新鲜度、历史反馈、情绪和换餐偏好的可解释打分。
- 模糊输入先追问；“随便”会明确列出采用的默认值。
- 最小 session 会话，支持“太贵了”“不想吃面”“换一个”。
- 无结果时返回预算、等待、辣度的具体放宽选项，并可应用选项重试。
- 接受、拒绝、餐后评价和近期饮食隔离到不同 `userId`。
- `sessionId` 校验当前推荐，防止任意写接受、拒绝或评价事件。
- “全部随便”仍会推荐一个具体结果，不返回大类。
- 用户自己的食堂/菜单信息只在本地细化层使用。
- UGC 可添加、售罄；重复品牌+菜名返回 400。
- 未知热量和糖分保存为 `null`，不伪装成 0。
- 奶茶只选择品牌；只记录次数，不估算糖量或实际摄入。
- `/api/metrics` 提供决策数、接受数、拒绝数、多样性、平均决策耗时。
- LLM 文案必须包含已选中的具体餐食，否则回退本地模板。
- 手机扫码访问，局域网请求必须使用随机生成的访问凭证换取 HttpOnly Cookie。
- CSP、跨站 POST 拒绝、输入大小限制和非法访问限速。

## 启动

需要 Node.js 24 或更高版本。

```powershell
node server.mjs
```

或：

```powershell
.\run.cmd
```

浏览器打开 `http://127.0.0.1:3000`。

首次运行 `run.cmd` 会依据 `package-lock.json` 安装固定版本的二维码依赖。

局域网测试时，在 `.env` 设置 `HOST=0.0.0.0`。在电脑上打开：

```text
http://127.0.0.1:3000/mobile
```

手机连接同一个 Wi-Fi 后扫描二维码。扫码凭证会自动换成浏览器 Cookie，地址栏中不会保留令牌。二维码本身等同于临时访问门票，不要截图转发。

首次访问若被 Windows 防火墙拦截，需要允许 Node.js 在专用网络通信。

`run.cmd` 和 `server.mjs` 都会检查 Node 主版本；`run.cmd` 会预检 3000 端口，服务启动还会处理 `EADDRINUSE` 和 `SIGINT`。

## 手机访问与安全

- `/mobile` 二维码页面只允许在电脑本机打开。
- 局域网请求必须携带有效访问令牌，匿名设备返回 401/403。
- 令牌持久化在 `data/mobile-access-token.txt`，该文件不进入 Git。
- 删除该文件并重启服务，可以轮换全部手机访问权限。
- 浏览器 Cookie 使用 `HttpOnly`、`SameSite=Strict` 和 7 天有效期。
- 本机权限只认可字面回环地址，并拒绝代理转发，避免 DNS 重绑定和反向代理绕过。
- 所有响应带 CSP、禁止 iframe、禁止嗅探 MIME、无 Referrer 等安全头。
- 带 `Origin` 的跨站 POST 会被拒绝；异常扫码尝试会限速。
- 当前局域网传输是 HTTP，只适合可信 Wi-Fi 的课程演示。若部署到公网，必须放在 HTTPS 反向代理之后。

## 模型配置

复制 `.env.example` 为 `.env`：

```dotenv
LLM_API_KEY=你的密钥
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_MODEL=deepseek-chat
LLM_NARRATION=true
```

模型只负责结构化需求解析和推荐文案。过滤、忌口、打分、最终选择和记忆写入都在本地确定性代码中。

## 测试

```powershell
node --test --test-isolation=none
```

测试覆盖：403 项目录、具体菜/形态/品牌、预算时间档位、否定表达、追问与会话、换餐、用户隔离、UGC、metrics 和文案锁菜。

## API 现状

- `POST /api/decide`：支持 `sessionId`、`userId`、追问答案和放宽选项。
- `POST /api/rejudge`：默认本地重算；只有显式传 `useLlm: true` 才调用模型。
- `POST /api/accept`：必须携带当前 `sessionId`、`userId` 和当前推荐 `dishId`。
- `POST /api/rating`：餐后评价 `liked/average/never_again`，同样校验当前推荐。
- `POST /api/dishes`：新增菜品；未知营养允许省略。
- `POST /api/dishes/:id/sold-out`：售罄/恢复。
- `POST /api/profile`：用户偏好、目标、口味和菜系。
- `POST /api/tea/decide`、`POST /api/tea/accept`：按用户隔离的奶茶品牌记录。
- `GET /api/metrics?userId=...`：决策和反馈指标。

## 前端接入

- 浏览器首次打开会生成并持久化本地 `userId`。
- 当前会话的 `sessionId` 会保存到 `localStorage`，支持接着输入“太贵了”“不想吃面”或“换一个”。
- 可选择一人/多人、饭/面/锅/烤/轻食、中外菜系、时间档和预算档。
- 明确说“冷、火锅、西餐、海底捞”等会直接给具体结果。
- 无结果会显示具体放宽按钮，点击后直接继续决策。
- “就选这个”后显示好吃/一般/下次不三档餐后评价。
- 菜单档案只显示菜单内容与售罄/恢复，不展示公共食堂资料。
- 结果卡直接显示具体菜、套餐或品牌入口。
- 技术 metrics 保留在后端 API，不在普通用户界面展示。

## 数据与边界

- 具体菜品来自 HowToCook（Unlicense）和 HowToCookOnMiniprogram（MIT）；通用形态与品牌入口为手工整理。
- 品牌入口不包含附近门店、实时菜单、营业或排队数据。
- 忌口属于硬约束，不会自动放宽；无匹配时只提供用户可自主选择的放宽项。
- 热量和糖分为粗略估算；通用品类不绑定单菜品营养，未知值返回 `null`。
- 奶茶周计数表示“已经选择品牌并确认”的次数，不是实际摄入量。
- 当前不是自主 Agent，也不存在真实天气工具或真实排队数据。

## 文件结构

```text
server.mjs                 HTTP、会话、API、metrics
src/
├─ intake.mjs             自然语言、否定句、餐次推断
├─ meal_decision.mjs      具体菜/形态/品牌的匹配和打分
├─ decision.mjs           硬约束、打分、放宽选项
├─ agent.mjs              固定流程编排、换餐、文案校验
├─ db.mjs                 SQLite、用户隔离、UGC、指标
├─ llm.mjs                OpenAI 兼容模型接口
├─ security.mjs           访问令牌、Cookie、安全头、限速
└─ snack.mjs              奶茶品牌频率记录
data/
├─ seed_food_categories.json 12 个通用食物品类
├─ seed_meal_catalog.json 403 个具体餐食/形态/品牌
├─ seed_dishes.json       38 条通用样例/本地细化数据
├─ seed_tea_brands.json   16 个奶茶品牌
└─ app.db                 运行时数据库，已 gitignore
test/                      P0、Phase 2、工程加固回归
public/                    面向用户的饭点筛选、推荐、评价和菜单管理
```

## 复用来源与许可证

具体菜品目录使用了以下开源数据，许可证与来源会同步写入项目说明：

| 项目 | 许可证 | 用途 |
|---|---|---|
| [ryanuo/whatToEat](https://github.com/ryanuo/whatToEat) | MIT | 筛选与随机交互参考 |
| [streamlit/llm-examples](https://github.com/streamlit/llm-examples) | Apache-2.0 | 会话和反馈设计参考 |
| [openai/openai-cookbook](https://github.com/openai/openai-cookbook) | MIT | function calling 接口参考 |
| [Ritesh2351235/nutrition-ai](https://github.com/Ritesh2351235/nutrition-ai) | MIT | 用户偏好字段参考 |
| [Anduin2017/HowToCook](https://github.com/Anduin2017/HowToCook) | Unlicense | 中式具体菜品、食材和场景特征 |
| [LeeJim/HowToCookOnMiniprogram](https://github.com/LeeJim/HowToCookOnMiniprogram) | MIT | 结构化菜谱数据 |

详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
