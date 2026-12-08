import type { Messages } from "./en";

export const ptBR: Messages = {
  layout: {
    defaultDescription:
      "{productName}. O painel de controle open source para agentes de programação.",
    homeLabel: "Página inicial do {productName}",
    getProduct: "Obter {productName}",
    language: "Idioma",
    mitLicensed: "Licença MIT",
    about: "Sobre o projeto",
  },
  home: {
    title: "{productName} | O painel de controle open source para agentes de programação",
    heroTitle: "O painel de controle open source para agentes de código.",
    attribution: "Um fork independente do T3 Code.",
    heroSub:
      "Orquestre Claude Code, Codex, Antigravity, OpenCode, Cursor e Grok em um só lugar. Use a sua própria assinatura. Faça um fork do projeto inteiro.",
    harnessTitle: "Traga sua própria assinatura",
    harnessBody:
      "O {productName} não revende tokens. Conecte Claude Code, Codex, Antigravity, OpenCode, Cursor ou Grok com as credenciais que você já tem. Nós orquestramos, você mantém seu plano.",
    gitTitle: "Um botão para fazer commit, push e abrir um PR.",
    gitPoints: [
      "Títulos e descrições de PR gerados automaticamente",
      "Revisão do diff inline antes do push",
      "PRs em rascunho, stacks de PRs e atualização de PRs",
      "Funciona com a sua autenticação atual do GitHub",
    ],
    openTitle: "Se não gostar de algo, faça um fork.",
    openPoints: [
      { lead: "Mude a interface.", rest: "Redesenhe cada tela do seu jeito." },
      { lead: "Adicione um agente.", rest: "Integre suas próprias ferramentas, modelos e fluxos." },
      {
        lead: "Lance sua própria versão.",
        rest: "Hospede por conta própria ou distribua como sua.",
      },
    ],
    browseSource: "Ver o código",
  },
  download: {
    description:
      "Compile {productName} a partir do código-fonte. Consulte o guia de desenvolvimento para configurar o ambiente e fazer a compilação.",
    developmentGuide: "Guia de desenvolvimento",
  },
};
