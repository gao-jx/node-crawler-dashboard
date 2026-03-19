# Node.js 工程化爬虫（可直接运行）

这个项目是一个可直接用的 Node.js 爬虫模板，重点是工程能力而不是演示脚本。

已内置：

- 并发抓取（worker pool）
- 全局限速（请求间隔）
- 重试与指数退避
- `robots.txt` 规则校验
- URL 去重与域名白名单
- 断点续跑（状态文件）
- NDJSON 结果落盘（便于后续 ETL / 数据分析）
- 优雅退出（`Ctrl + C` 先保存再退出）

## 1. 安装和启动

```bash
npm install
npm run crawl
```

默认会读取 `crawler.config.json`。

从零新开一轮（忽略旧状态并清空输出）：

```bash
node src/index.js --config crawler.config.json --fresh
```

## 2. 配置说明

配置文件：`crawler.config.json`

```json
{
  "seeds": ["https://quotes.toscrape.com/"],
  "allowedDomains": ["quotes.toscrape.com"],
  "maxPages": 100,
  "concurrency": 5,
  "requestDelayMs": 10000,
  "timeoutMs": 15000,
  "maxRetries": 3,
  "retryBaseDelayMs": 500,
  "maxResponseBytes": 2000000,
  "respectRobotsTxt": true,
  "includeQueryString": false,
  "userAgent": "MyCrawler/1.0 (+https://quotes.toscrape.com/)",
  "outputFile": "./data/pages.ndjson",
  "stateFile": "./data/state.json",
  "checkpointEvery": 10,
  "clearOutputOnStart": false,
  "logLevel": "info"
}
```

最常用字段：

- `seeds`: 起始 URL
- `allowedDomains`: 只抓这些域名
- `maxPages`: 最多抓多少页
- `concurrency`: 并发 worker 数量
- `requestDelayMs`: 请求间隔（毫秒）
- `respectRobotsTxt`: 是否遵循 `robots.txt`
- `outputFile`: 输出文件（NDJSON）
- `stateFile`: 断点文件

## 3. 输出格式

输出文件是 NDJSON，每行一条 JSON，例如：

```json
{"url":"https://quotes.toscrape.com/","fetchedAt":"2026-02-28T12:00:00.000Z","attempts":1,"statusCode":200,"result":"success","contentType":"text/html; charset=utf-8","title":"Quotes to Scrape","description":"","h1":"Quotes to Scrape","textSnippet":"...","outgoingLinks":12,"enqueuedLinks":8}
```

失败和跳过也会记录（如 `blocked_by_robots`、`failed_http_error`）。

## 4. 爬虫核心工作流（你最关心的原理）

1. 从 `seeds` 入队
2. worker 并发取 URL
3. 检查 `robots.txt` 是否允许抓取
4. 按限速规则请求页面，失败则重试
5. 解析 HTML（标题、正文片段、链接）
6. 新链接去重后再入队
7. 持续保存状态，支持中断后续跑

## 5. 常见注意事项

- 请只抓你有权限抓取的网站，并遵守站点 ToS。
- 生产环境建议使用真实可联系的 `userAgent`。
- `concurrency` 和 `requestDelayMs` 不要太激进，避免给目标站造成压力。

## 6. Web 服务 + Vue 单页

启动服务：

```bash
npm run serve
```

打开页面：

- http://localhost:8080

API：

- `GET /api/pages`：返回爬虫结果（JSON）
- `GET /api/stream`：SSE 长连接通道，数据更新时推送 `pages_updated` 事件
- `GET /api/health`：健康检查

前端能力：

- 页面加载时自动拉取全部抓取数据
- 点击“刷新数据”按钮手动刷新
- 建立 SSE 实时通道，`pages.ndjson` 更新后自动刷新页面
