<p align="center">
  <img src="./assets/prod/logo.svg" width="80" height="80" alt="Talos app icon" />
</p>

<h1 align="center">Talos</h1>

<p align="center">An open-source desktop, web, and mobile interface for coding agents.</p>

Talos is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code). It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

Talos runs the agents you already have set up and connected. Start a thread on your desktop, review the changes in its own worktree, and connect from your browser or phone.

## Run Talos

- Check [Talos releases](https://github.com/Tanaykmr/t3code/releases) for fork builds. [Upstream downloads](https://t3.codes/download) and the public `t3` npm package install T3 Code, not Talos.
- To run Talos from this checkout, follow the [development setup](./docs/operations/00_development.md#first-checkout), then run `vp run dev` and open the printed pairing URL.
- To package a native build alongside an existing T3 Code install, set `T3CODE_NATIVE_BRAND=talos` when following the [release instructions](./docs/operations/03_release.md). This selects the isolated Talos identity where supported. Talos display branding does not depend on the switch.
- Sign in to a provider such as [Claude Code](https://claude.com/product/claude-code) or [Codex CLI](https://developers.openai.com/codex/cli) before starting a thread.

The fork preserves compatible CLI commands, connection protocols, and configuration keys. The inherited [user guides](./docs/README.md) describe shared features and may refer to upstream downloads or services by their original names.

## License and contributions

The source is licensed under the [MIT License](./LICENSE). See the [upstream trademark policy](./TRADEMARK.md) for branding and attribution terms.

Open fork-specific reports in [Talos issues](https://github.com/Tanaykmr/t3code/issues). For upstream contributions, read [CONTRIBUTING.md](./CONTRIBUTING.md).
