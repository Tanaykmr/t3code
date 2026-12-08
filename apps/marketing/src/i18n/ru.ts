import type { Messages } from "./en";

export const ru: Messages = {
  layout: {
    defaultDescription:
      "{productName}. Открытый пульт управления ИИ-агентами для программирования.",
    homeLabel: "Главная страница {productName}",
    getProduct: "Получить {productName}",
    language: "Язык",
    mitLicensed: "Лицензия MIT",
    about: "О проекте",
  },
  home: {
    title: "{productName} | Открытый пульт управления ИИ-агентами для программирования",
    heroTitle: "Открытый пульт управления ИИ-агентами для кода.",
    attribution: "Независимый форк T3 Code.",
    heroSub:
      "Управляйте Claude Code, Codex, Antigravity, OpenCode, Cursor и Grok из одного окна. Пользуйтесь своей подпиской. Форкайте всё целиком.",
    harnessTitle: "Со своей подпиской",
    harnessBody:
      "{productName} не перепродаёт токены. Подключайте Claude Code, Codex, Antigravity, OpenCode, Cursor или Grok с учётными данными, которые у вас уже есть. Мы управляем агентами, тариф остаётся вашим.",
    gitTitle: "Одна кнопка для коммита, пуша и PR.",
    gitPoints: [
      "Автоматические заголовки и описания PR",
      "Просмотр диффа перед пушем",
      "Черновые PR, стеки PR, правки PR",
      "Работает с вашей текущей авторизацией GitHub",
    ],
    openTitle: "Что-то не нравится? Форкните.",
    openPoints: [
      { lead: "Измените интерфейс.", rest: "Перерисуйте каждый экран на свой вкус." },
      { lead: "Добавьте агента.", rest: "Подключите свои инструменты, модели и сценарии." },
      { lead: "Выпустите свою сборку.", rest: "Хостите сами или распространяйте как свою." },
    ],
    browseSource: "Исходный код",
  },
  download: {
    description:
      "Соберите {productName} из исходного кода. Инструкции по настройке и сборке приведены в руководстве для разработчиков.",
    developmentGuide: "Руководство для разработчиков",
  },
};
