import type { Messages } from "./en";

export const fr: Messages = {
  layout: {
    defaultDescription: "{productName}. Le poste de pilotage open source pour agents de codage.",
    homeLabel: "Accueil {productName}",
    getProduct: "Obtenir {productName}",
    language: "Langue",
    mitLicensed: "Licence MIT",
    about: "À propos",
  },
  home: {
    title: "{productName} | Le poste de pilotage open source pour agents de codage",
    heroTitle: "Le poste de pilotage open source pour agents de codage.",
    attribution: "Un fork indépendant de T3 Code.",
    heroSub:
      "Orchestrez Claude Code, Codex, Antigravity, OpenCode, Cursor et Grok depuis une seule interface. Utilisez votre propre abonnement. Forkez tout le projet.",
    harnessTitle: "Apportez votre abonnement",
    harnessBody:
      "{productName} ne revend pas de tokens. Branchez Claude Code, Codex, Antigravity, OpenCode, Cursor ou Grok avec les identifiants que vous avez déjà. Nous les orchestrons, vous gardez votre abonnement.",
    gitTitle: "Un bouton pour commiter, pousser et ouvrir une PR.",
    gitPoints: [
      "Titres et descriptions de PR générés automatiquement",
      "Revue du diff intégrée avant de pousser",
      "PR en brouillon, empilées ou amendées",
      "Fonctionne avec votre authentification GitHub actuelle",
    ],
    openTitle: "Si quelque chose ne vous plaît pas, forkez-le.",
    openPoints: [
      { lead: "Changez l'interface.", rest: "Personnalisez chaque écran à votre goût." },
      { lead: "Ajoutez un agent.", rest: "Branchez vos propres outils, modèles et workflows." },
      {
        lead: "Publiez votre propre version.",
        rest: "Hébergez-la vous-même ou distribuez-la sous votre nom.",
      },
    ],
    browseSource: "Parcourir le code",
  },
  download: {
    description:
      "Compilez {productName} à partir du code source. Le guide de développement explique comment configurer votre environnement et lancer la compilation.",
    developmentGuide: "Guide de développement",
  },
};
