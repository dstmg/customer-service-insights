<p align="center"><img src="assets/logo.png" width="112" height="112" alt="运营之旅客服洞察图标"></p>

# 运营之旅 · 客服洞察

Chrome 采集工作台与跨类目客服聊天分析 Skill。

## 使用流程

1. 在工作台导入六类绩效 ZIP，或在生意参谋页面读取范围、加入类别、运行采集。
2. 保存到工作台，核对日期与采集状态，保留 ZIP 备份。
3. 导出脱敏聊天分析包，将其交给支持 Skill 的本机 AI 工具。
4. 用 customer-chat-review Skill 生成带目录的 HTML 报告，查看商品、客服、时段、流失、售后与聊天案例。

当前工作台版本为 0.9.1。安装见 workbench/安装与使用.md。权限为 storage 与 sycm.taobao.com，扩展内部不调用模型接口。分析工具采用什么模型，由该工具配置决定。

## 文件

- workbench 是 Chrome MV3 工作台。
- 客服聊天分析Skill 是跨类目分析规则与报告模板。
- tests 是本地数据、历史去重和受控浏览器验证。
- original、artifacts、交付包含来源原件或私有验证材料，不能整目录上传。

## 下载与安装

- [Chrome 插件 0.9.1](downloads/customer-insights-chrome-0.9.1.zip)
- [分析 Skill](downloads/customer-chat-review-v15.zip)

插件解压后，Chrome 扩展管理页开启开发者模式并加载含 manifest.json 的目录。Skill 解压后，把 customer-chat-review 文件夹交给支持 Skill 的 AI 工具。

## 来源与许可证

采集器基于维护者提供的油猴脚本整合修改，维护者已确认允许公开。保留代码中的来源说明。项目采用 MIT 许可证。

## 开发核验

运行 npm test，以及 node --test tests/workbench.test.js tests/history-core.test.js。
真实平台采集需要在已登录的生意参谋账号里验证。合成页面与本机 ZIP 测试只验证相应流程。
