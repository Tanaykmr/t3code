// Source strings. Every other locale must provide the same shape (see `Messages`).
// `{name}` placeholders are filled at render time and must survive translation.
export const en = {
  layout: {
    defaultDescription: "{productName}. The open-source control plane for coding agents.",
    homeLabel: "{productName} home",
    getProduct: "Get {productName}",
    language: "Language",
    mitLicensed: "MIT licensed",
    about: "About",
  },
  home: {
    title: "{productName} | The open-source control plane for coding agents",
    heroTitle: "The open-source control plane for coding agents.",
    attribution: "An independent fork of T3 Code.",
    heroSub:
      "Orchestrate Claude Code, Codex, Antigravity, OpenCode, Cursor, and Grok from one surface. Bring your own subscription. Fork the whole thing.",
    harnessTitle: "Bring your own sub",
    harnessBody:
      "{productName} doesn't resell tokens. Plug in Claude Code, Codex, Antigravity, OpenCode, Cursor, or Grok with the credentials you already have. We orchestrate them, you keep your plan.",
    gitTitle: "One button to commit, push, and make a PR.",
    gitPoints: [
      "Auto-generated PR titles & bodies",
      "Inline diff review before you push",
      "Draft PRs, stack PRs, amend PRs",
      "Works with your existing GitHub auth",
    ],
    openTitle: "If you don't like something, fork it.",
    openPoints: [
      { lead: "Change the UI.", rest: "Restyle every surface to match your taste." },
      { lead: "Add an agent.", rest: "Wire in your own tools, models, and flows." },
      { lead: "Ship your own build.", rest: "Self-host it or distribute it as your own." },
    ],
    browseSource: "Browse source",
  },
  download: {
    description:
      "Build {productName} from the source code. See the development guide for setup and build instructions.",
    developmentGuide: "Development guide",
  },
};

type Widen<T> = T extends string
  ? string
  : T extends ReadonlyArray<infer Item>
    ? ReadonlyArray<Widen<Item>>
    : { readonly [Key in keyof T]: Widen<T[Key]> };

export type Messages = Widen<typeof en>;
