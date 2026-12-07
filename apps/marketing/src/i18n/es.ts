import type { Messages } from "./en";

export const es: Messages = {
  layout: {
    defaultDescription:
      "{productName}. El panel de control de código abierto para agentes de programación.",
    homeLabel: "Inicio de {productName}",
    getProduct: "Obtener {productName}",
    language: "Idioma",
    mitLicensed: "Licencia MIT",
    about: "Acerca del proyecto",
  },
  home: {
    title: "{productName} | El panel de control de código abierto para agentes de programación",
    heroTitle: "El panel de control de código abierto para agentes de código.",
    attribution: "Una bifurcación independiente de T3 Code.",
    heroSub:
      "Orquesta Claude Code, Codex, Antigravity, OpenCode, Cursor y Grok desde un solo lugar. Usa tu propia suscripción. Haz un fork del proyecto entero.",
    harnessTitle: "Trae tu propia suscripción",
    harnessBody:
      "{productName} no revende tokens. Conecta Claude Code, Codex, Antigravity, OpenCode, Cursor o Grok con las credenciales que ya tienes. Nosotros los orquestamos, tú conservas tu plan.",
    gitTitle: "Un botón para hacer commit, push y abrir un PR.",
    gitPoints: [
      "Títulos y descripciones de PR generados automáticamente",
      "Revisa el diff en la app antes de hacer push",
      "Crea PRs en borrador, apílalos o modifícalos",
      "Funciona con tu autenticación de GitHub actual",
    ],
    openTitle: "Si algo no te gusta, haz un fork.",
    openPoints: [
      { lead: "Cambia la interfaz.", rest: "Rediseña cada pantalla a tu gusto." },
      { lead: "Añade un agente.", rest: "Integra tus propias herramientas, modelos y flujos." },
      { lead: "Publica tu propia versión.", rest: "Alójala tú mismo o distribúyela como tuya." },
    ],
    browseSource: "Ver el código",
  },
  download: {
    description:
      "Compila {productName} a partir del código fuente. Consulta la guía de desarrollo para configurar el entorno y compilarlo.",
    developmentGuide: "Guía de desarrollo",
  },
};
