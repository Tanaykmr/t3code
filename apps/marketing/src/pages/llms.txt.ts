import { FORK_REPOSITORY_URL, LICENSE_URL, PRODUCT_NAME } from "@t3tools/shared/productBrand";
import type { APIRoute } from "astro";
import { DEVELOPMENT_GUIDE_URL, UPSTREAM_REPOSITORY_URL } from "../lib/site";

export const GET: APIRoute = () =>
  new Response(
    `# ${PRODUCT_NAME}

> An open-source control plane for coding agents and an independent fork of T3 Code.

- [${PRODUCT_NAME} source code](${FORK_REPOSITORY_URL})
- [Development guide](${DEVELOPMENT_GUIDE_URL})
- [MIT License](${LICENSE_URL})
- [T3 Code (upstream)](${UPSTREAM_REPOSITORY_URL})
`,
    { headers: { "Content-Type": "text/plain; charset=utf-8" } },
  );
