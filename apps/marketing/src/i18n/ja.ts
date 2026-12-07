import type { Messages } from "./en";

export const ja: Messages = {
  layout: {
    defaultDescription: "{productName}。オープンソースのコーディングエージェント制御プレーン。",
    homeLabel: "{productName} ホーム",
    getProduct: "{productName} を入手",
    language: "言語",
    mitLicensed: "MIT ライセンス",
    about: "プロジェクトについて",
  },
  home: {
    title: "{productName} | オープンソースのコーディングエージェント制御プレーン",
    heroTitle: "オープンソースのコーディングエージェント制御プレーン。",
    attribution: "T3 Code の独立したフォークです。",
    heroSub:
      "Claude Code、Codex、Antigravity、OpenCode、Cursor、Grok をひとつの画面からオーケストレーション。サブスクリプションは手持ちのものをそのまま。まるごとフォークも自由です。",
    harnessTitle: "サブスクは持ち込みで",
    harnessBody:
      "{productName} はトークンの上乗せ販売を行いません。すでにお持ちの認証情報で、Claude Code、Codex、Antigravity、OpenCode、Cursor、Grok をつなぐだけ。{productName} は制御プレーンのみを提供。プランは今のままで。",
    gitTitle: "ボタンひとつでコミット、プッシュ、PR 作成。",
    gitPoints: [
      "PR のタイトルと本文を自動生成",
      "プッシュ前にインラインで diff をレビュー",
      "ドラフト PR、スタック PR、PR の修正",
      "既存の GitHub 認証をそのまま利用",
    ],
    openTitle: "気に入らなければ、フォークすればいい。",
    openPoints: [
      { lead: "UI を変える。", rest: "あらゆる画面を好みのスタイルに。" },
      { lead: "エージェントを追加する。", rest: "独自のツール、モデル、フローを組み込めます。" },
      {
        lead: "自分のビルドを出す。",
        rest: "セルフホストも、自分のアプリとして配布するのも自由です。",
      },
    ],
    browseSource: "ソースを見る",
  },
  download: {
    description:
      "{productName} はソースコードからビルドできます。セットアップとビルドの手順は開発ガイドをご覧ください。",
    developmentGuide: "開発ガイド",
  },
};
