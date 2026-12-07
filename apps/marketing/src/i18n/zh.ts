import type { Messages } from "./en";

export const zh: Messages = {
  layout: {
    defaultDescription: "{productName}：面向编程智能体的开源控制中心。",
    homeLabel: "{productName} 首页",
    getProduct: "获取 {productName}",
    language: "语言",
    mitLicensed: "MIT 许可证",
    about: "关于项目",
  },
  home: {
    title: "{productName} | 面向编程智能体的开源控制中心",
    heroTitle: "开源的编程智能体控制中心。",
    attribution: "T3 Code 的独立分支。",
    heroSub:
      "在同一个界面里调度 Claude Code、Codex、Antigravity、OpenCode、Cursor 和 Grok。用你自己的订阅。整个项目都可以 fork。",
    harnessTitle: "自带订阅",
    harnessBody:
      "{productName} 不转售 token。用你现有的凭据接入 Claude Code、Codex、Antigravity、OpenCode、Cursor 或 Grok。我们负责调度，你的套餐还是你的。",
    gitTitle: "一键提交、推送并创建 PR。",
    gitPoints: [
      "自动生成 PR 标题和描述",
      "推送前就地审查 diff",
      "草稿 PR、堆叠 PR、修改 PR",
      "沿用你现有的 GitHub 授权",
    ],
    openTitle: "哪里不喜欢，就 fork 它。",
    openPoints: [
      { lead: "改 UI。", rest: "按你的喜好重新设计每个界面。" },
      { lead: "加智能体。", rest: "接入你自己的工具、模型和工作流。" },
      { lead: "发布你自己的版本。", rest: "自行托管，或以你自己的名义分发。" },
    ],
    browseSource: "浏览源码",
  },
  download: {
    description: "从源代码构建 {productName}。有关环境配置和构建步骤，请参阅开发指南。",
    developmentGuide: "开发指南",
  },
};
