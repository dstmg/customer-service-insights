![运营之旅 · 客服洞察，聊天采集与经营分析](assets/banner.png)

# 运营之旅 · 客服洞察

Chrome 采集工作台与跨类目客服聊天分析 Skill。

**[下载 Chrome 插件 0.9.3](https://github.com/dstmg/customer-service-insights/raw/refs/heads/main/downloads/customer-insights-chrome-0.9.3.zip)** · [安装与使用](workbench/安装与使用.md) · [下载分析 Skill](https://github.com/dstmg/customer-service-insights/raw/refs/heads/main/downloads/customer-chat-review-v15.zip)

## 0.9.3 大包更新

- 工作台支持导入更大的备份。单个 ZIP 和解压后总量均以 **1 GiB（1024 MiB）** 为上限。旧版完整 ZIP 可以直接导入，无需重新采集。
- 大文件自动压缩，导入时显示进度。超过上限仍可下载备份，建议按日期或类别分包后导入。
- 已用 Chrome 和 24.3 万条模拟消息测试下载、导入、直接保存和历史恢复。压缩包约 719 MiB，解压后约 1007 MiB。大包需要较多内存和磁盘空间。

**升级请保留原安装目录，不要卸载。** 等采集结束，解压安装包，把新版「客服洞察工作台」内的文件覆盖到原来含 `manifest.json` 的目录。在 `chrome://extensions` 里点「重新加载」，再刷新生意参谋和工作台页面。确认工作台右上角显示 0.9.3。

**首次安装** 请解压插件安装包，打开 Chrome 扩展管理页，开启开发者模式，点「加载已解压的扩展程序」，选择含 `manifest.json` 的文件夹。

## 使用流程

1. 在工作台导入六类绩效 ZIP，或在生意参谋页面读取范围、加入类别、运行采集。
2. 保存到工作台，核对日期与采集状态，保留 ZIP 备份。
3. 导出脱敏聊天分析包，将其交给支持 Skill 的本机 AI 工具。
4. 用 customer-chat-review Skill 生成带目录的 HTML 报告，查看商品、客服、时段、流失、售后与聊天案例。

插件权限为 storage 和 sycm.taobao.com，扩展内部不调用模型接口。分析 Skill 单独安装，所用模型由分析工具配置。聊天备份可能包含买家和店铺信息，请勿公开分享原始 ZIP。

## 来源与许可证

采集器基于维护者提供的油猴脚本整合修改，维护者已确认允许公开。保留代码中的来源说明。项目采用 MIT 许可证。

## 开发核验

- `node --test tests/workbench.test.js tests/history-core.test.js tests/packed-data.test.js` 检查文件解析、去重和历史快照。
- `node tests/browser-large-zip.mjs` 使用独立浏览器配置和模拟数据。需要 Chrome、Playwright、Python 和足够的本机空间，设置环境变量 `ZIP_STRESS=1` 可测试接近 1 GiB 的六类备份。

合成页面和模拟数据仅验证相应流程。真实采集仍需在有权限的生意参谋账号里验证。
