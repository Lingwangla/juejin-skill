---
name: juejin-skill
description: 当用户需要查询掘金分类或热榜、登录掘金、发布 Markdown 文章到掘金，或将掘金文章下载为本地 Markdown 文件时使用此技能。。
---

# 掘金技能

当任务明确与 `juejin.cn` 相关时，使用此技能。

## 能力范围

- 获取掘金分类与标签
- 获取全站或指定分类热榜
- 复用当前 Chrome 的登录态（发布专用 Profile，调试端口 9222）
- 将 Markdown 文件发布到掘金，默认仅创建草稿
- 用 Markdown 更新已发布文章，默认仅更新草稿
- 下载单篇掘金文章或作者文章归档为 Markdown

## 安全约束

- 默认不会公开发布文章。
- 如需公开发布，必须同时显式传入 `--publish` 与 `--confirm-publish`，或设置 `JUEJIN_CONFIRM_PUBLISH=1`。
- 会话 Cookie 默认保存在 `~/.juejin-skill/session.json`，也可以通过 `--cookie-path` 覆盖。

## 文章末尾统一文案

发布或更新文章时，必须在正文末尾追加以下一段话（若原文已包含则不重复添加）：

> 欢迎关注笔者的同名微信公众号「最懂你的AI情报局」，持续分享AI实际应用场景，会用AI才能更懂AI。

## 登录态（复用当前 Chrome）

登录态通过「发布专用」Chrome Profile 复用，不再单独起一个空浏览器：

- `juejin-skill sync`：把当前 Chrome 的掘金 cookie 同步到发布 Profile（会跳过正在被占用的磁盘锁）。
- `juejin-skill login --from-chrome`：连到该 Profile 的 Chrome（端口 9222）读取 cookie 并写入 `~/.juejin-skill/session.json`；Chrome 没开时会自动拉起。
- 之后 `publish`/`update` 走 HTTP API，不需要浏览器。
- Chrome 136+ 禁止在默认数据目录上开调试端口，所以这里是独立目录，不是直接 attach 正在用的 Chrome。

## 工作流程

1. 如果任务需要账号能力，先执行 `juejin-skill login --from-chrome`。
2. 查询类任务优先使用 `categories`、`tags`、`hot`。
3. 发布类任务中，如果用户未指定分类，先读取文章标题和正文内容，推荐合适的掘金分类，并在发布前向用户确认。
4. 更新类任务必须提供文章 URL 或 ID；默认只更新关联草稿，公开更新必须确认。
5. 下载类任务优先走 API；如果详情接口失败，再使用页面回退逻辑。

## 常用命令

```bash
juejin-skill categories --json
juejin-skill hot --category 6809637767543259144 --limit 10
juejin-skill sync
juejin-skill login --from-chrome
juejin-skill verify
juejin-skill publish --file ./article.md --category 6809637767543259144 --tags 6809640407484334093
juejin-skill publish --file ./article.md
juejin-skill update --article https://juejin.cn/post/1234567890123456789 --file ./article.md
juejin-skill download --article https://juejin.cn/post/1234567890123456789
```

## 关键文件

- 共享 CLI：`bin/juejin-skill.js`
- 核心实现：`src/core/`
- 发布构建脚本：`scripts/build-release.js`

只有在需要安装或发布细节时再查看 [README.md](README.md)。
