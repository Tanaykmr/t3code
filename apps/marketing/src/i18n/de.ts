import type { Messages } from "./en";

export const de: Messages = {
  layout: {
    defaultDescription: "{productName}. Die Open-Source-Steuerzentrale für Coding-Agenten.",
    homeLabel: "Startseite von {productName}",
    getProduct: "{productName} beziehen",
    language: "Sprache",
    mitLicensed: "MIT-lizenziert",
    about: "Über das Projekt",
  },
  home: {
    title: "{productName} | Die Open-Source-Steuerzentrale für Coding-Agenten",
    heroTitle: "Die Open-Source-Steuerzentrale für Coding-Agenten.",
    attribution: "Ein unabhängiger Fork von T3 Code.",
    heroSub:
      "Steuere Claude Code, Codex, Antigravity, OpenCode, Cursor und Grok von einer Oberfläche aus. Nutze dein eigenes Abo. Forke das ganze Ding.",
    harnessTitle: "Bring dein eigenes Abo mit",
    harnessBody:
      "{productName} verkauft keine Tokens weiter. Verbinde Claude Code, Codex, Antigravity, OpenCode, Cursor oder Grok mit den Zugangsdaten, die du schon hast. Wir orchestrieren sie, du behältst dein Abo.",
    gitTitle: "Ein Klick für Commit, Push und PR.",
    gitPoints: [
      "Automatisch generierte PR-Titel und -Beschreibungen",
      "Inline-Diff-Review vor dem Push",
      "Draft-PRs, gestapelte PRs, PRs nachbessern",
      "Funktioniert mit deinem bestehenden GitHub-Login",
    ],
    openTitle: "Wenn dir etwas nicht gefällt, forke es.",
    openPoints: [
      { lead: "Ändere die UI.", rest: "Gestalte jede Oberfläche nach deinem Geschmack." },
      { lead: "Füge einen Agenten hinzu.", rest: "Binde eigene Tools, Modelle und Abläufe ein." },
      {
        lead: "Veröffentliche deinen eigenen Build.",
        rest: "Hoste ihn selbst oder vertreibe ihn als deinen eigenen.",
      },
    ],
    browseSource: "Quellcode ansehen",
  },
  download: {
    description:
      "Erstelle {productName} aus dem Quellcode. Die Entwicklungsanleitung erklärt die Einrichtung und den Build.",
    developmentGuide: "Entwicklungsanleitung",
  },
};
