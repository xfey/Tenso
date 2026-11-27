# Tenso

**聊着天，就把事儿办了。**

现在的 AI 工具大多是「单人模式」，但把一个想法做成产品，从来是团队的事。
Tenso 把 AI 拉进你的团队群聊：大家像平时一样抛想法、丢参考图、提修改意见，Tenso 负责梳理需求、主动追问细节、编写代码并跑出可交互的成果——**聊着聊着，网站、工具或原型也就做出来了。**

[下载 macOS App](https://how.tenso.work/start/install-tenso) · [访问官网](https://tenso.work) · [使用帮助](https://how.tenso.work)

<p align="center">
  <a href="assets/tenso-demo.jpg">
    <img src="assets/tenso-demo.jpg" width="680" alt="Tenso 演示：团队在群聊中讨论旅游网站，右侧自动整理项目草稿，一键运行任务。" />
  </a>
</p>

---

## 在 Tenso 里，团队如何一起做产品？

### 1. 从一句话开始，不用再写冗长需求文档

> 「做一个旅游推荐网站」
> 「需要支持机票比价」
> 「手机上的体验也要照顾到」

像平时在群里聊天一样，随时说出想法、丢进参考资料，发个链接就能邀请伙伴加入。

- **自动沉淀项目草稿**：Tenso 会把群里散落的讨论、目标和决定实时整理成清晰草稿，大家随时补充，不用再专门凑一份 PRD。
- **主动发问补齐细节**：遇到模糊的地方，Tenso 会弹出「澄清卡片」向团队确认关键信息，不靠瞎猜盲目开工。
- **上下文人人同步**：聊天记录、需求草稿、执行任务和最终成果都在同一个项目里，新加入的伙伴也能一眼看懂前因后果。

### 2. 点一下「运行」，让讨论变成真实可运行的产品

方向聊清楚后，点击「运行」。Tenso 会自动拆解任务、编写代码、执行检查，并把进度实时同步回群里——团队每个人都能看到正在做什么、哪一步已经完成。

它既适合从零快速搭出新原型，也能直接接手你已有的本地项目。所有代码和文件都真实地生成在发起人的本机目录中，掌控感始终在你手里。

### 3. 哪里要改，直接在页面上点一下批注

成果生成后，直接在成果页里体验真实网页。不用再截图、画红圈、切回群里写小作文——**直接选中页面上想调整的区域**，留下一句「这个按钮大一点」或「这里补上价格信息」，批注就会带着精确的页面位置回到讨论中。

团队确认好方向，再点一次运行，几轮对话就能把产品打磨到位。

<!-- 建议在此放一张「成果页直接点选批注」的截图或短 GIF，这是非常加分的差异化卖点 -->

---

## 电脑、手机，甚至飞书，全员无门槛加入

不需要每个成员都配齐开发环境，每个人都可以用最顺手的方式参与协作：

- **发起人（macOS App）**：负责创建并运行本地项目。App 已内置运行所需的全部工具，无需额外安装 Node.js 或 Git（同时提供 [Linux / CLI](https://how.tenso.work/start/linux-cli) 支持）。
- **协作伙伴（网页 & 手机）**：点开邮件或邀请链接就能加入，随时用浏览器或手机参与讨论、查看进度、在成果页批注，**无需安装任何开发工具**。
- **飞书团队（飞书项目）**：连接飞书账号后自动建群，直接在熟悉的飞书群里和 Tenso 一起讨论，在侧边栏随时查看计划和最新成果。[查看飞书接入指南 →](https://how.tenso.work/feishu/start-a-project)

---

## 给 AI 带上你的资料、技能和趁手的模型

- **文件与图片**：上传需求文档、设计参考图或接口说明，让 Tenso 带着真实背景干活。
- **专业技能（Skills）**：从技能目录安装或导入 Skill，把特定领域的经验与方法带进项目。
- **官方文档检索（连接器 / MCP）**：按需启用 OpenAI、Cloudflare 等官方文档连接器，让 Tenso 边查最新技术资料边写代码。
- **开箱即用，也能自带模型**：直接使用 Tenso 额度即可零配置启动；如果你有自己的模型服务（兼容 OpenAI Responses API），也可以随时接入。

---

## 三步，开启第一个团队项目

1. **安装并登录**：下载 macOS App，使用邮箱登录即可（无需另配 Node.js 或 Git）。
2. **创建项目**：填好项目名，选择「Tenso 工作区」，用自带额度或自定义模型启动。
3. **邀请伙伴开聊**：发个邮件或链接拉上团队，聊清楚要做什么，点击「运行」看想法落地。

> **下载 macOS App**（支持 macOS 13.5 及以上）：[Apple Silicon](https://tenso.work/desktop/Tenso-arm64.dmg) · [Intel](https://tenso.work/desktop/Tenso-x64.dmg)
>
> 更多上手文档：[创建项目指南](https://how.tenso.work/start/create-a-project) · [Linux / CLI 使用指南](https://how.tenso.work/start/linux-cli)

---

## 开始前值得了解的几件事

- **本机运行与在线状态**：任务在项目发起人的电脑上本地执行。多人协作期间，发起人的电脑需要保持在线，并在 Tenso 中保持该项目运行。
- **模型调用计费**：使用 Tenso 额度按平台规则计费；接入自己的 API 时，由对应的模型服务商直接计费。
- **开源与云服务边界**：Tenso 的 macOS App、Web 客户端、本机执行引擎、CLI 及共享组件采用 **Apache-2.0** 协议开源。账号、协作 Relay、额度计费、托管模型网关及飞书集成由 Tenso 官方提供，未包含在本仓库中；客户端登录与协作依赖上述服务，当前仓库不提供完整的自部署方案。

---

## 开源与共建

欢迎阅读源码、改进交互、修复问题，或在 [GitHub Issues](https://github.com/xfey/Tenso/issues) 中向我们分享你的使用体验和建议。

<details>
<summary>开发者指南：源码结构、本地构建与测试</summary>

### 源码结构

| 目录                                           | 用途                                     |
| ---------------------------------------------- | ---------------------------------------- |
| `apps/server`                                  | 本机执行、项目状态、CLI 和 Local Console |
| `apps/desktop`                                 | macOS AppKit／WebKit 壳与开发版构建      |
| `apps/web`                                     | Web、App 内嵌和飞书侧边栏客户端          |
| `packages/shared`                              | 类型、schema、ID 与纯函数                |
| `packages/ui`                                  | 共享组件、样式与设计 token               |
| `packages/api-client`、`packages/relay-client` | API、SSE 与 Host 连接                    |
| `packages/artifact-inspector`                  | 成果预览与批注                           |

部分内部名称仍使用 `tutti`，用于保持包名、数据路径和协议兼容。

### 本地开发

需要 Node.js 24 或 25、npm 11、Git；Host 支持 macOS 与 Linux。
原生依赖没有对应预编译包时，还需要 Python 3 和 C/C++ 构建工具。

```sh
npm ci
npm run check
npm run build
npm run cli -- --help
```

`npm run cli -- <命令>` 运行源码 CLI；`npm run launch -- <项目目录>` 启动项目。
使用源码测试时，将 `TUTTI_HOME` 指向独立目录，并使用仓库外的测试项目，避免影响日常项目。
模型凭据通过产品的配置入口保存，不要放入源码、日志或普通环境变量。

`npm run dev:web` 在 `127.0.0.1:4372` 启动前端开发服务。
它不启动云端服务；完整的浏览器登录、Cookie 和跨域访问还受服务端配置约束。
UI 和协议逻辑可先用单元测试及带模拟 API 的 Playwright 用例开发。

```sh
npx playwright install chromium
npm run test:playwright --workspace @tutti/web
npm run smoke:packed-cli
```

`smoke:packed-cli` 会在临时目录打包、安装并验证本机 CLI，不发布 npm 包。
涉及真实模型调用的 `smoke:codex-*` 需要另行配置账号并可能产生用量，不在默认检查中运行。

### macOS 开发版

在 macOS 13.5 或以上，安装 Xcode Command Line Tools 后运行：

```sh
npm run desktop:build -- --arch arm64
```

Intel 使用 `--arch x64`。输出为 `apps/desktop/dist/<arch>/Tenso.app`。
构建会下载并校验锁定的 Node、Git、Sparkle 及对应第三方源码。
开发版关闭自动更新，不包含生产签名、证书或公证流程；不要覆盖日常使用的正式 App。

</details>

---

## 许可证与安全反馈

- **开源协议**：自有代码采用 [Apache-2.0](LICENSE) 协议；第三方字体、技能、图像标识与依赖详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)，macOS 原生分发的额外说明见 [apps/desktop/THIRD-PARTY.md](apps/desktop/THIRD-PARTY.md)。商标权不随代码许可证授予。
- **隐私与安全**：提交 Issue 时请隐去密钥、会话信息、邀请链接等私人内容；如发现安全漏洞，请私下邮件联系 [hello@tenso.work](mailto:hello@tenso.work)。
