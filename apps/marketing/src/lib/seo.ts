import { FORK_REPOSITORY_URL, LICENSE_URL, PRODUCT_NAME } from "@t3tools/shared/productBrand";

export type JsonLd = Record<string, unknown>;

const organizationId = (site: URL) => new URL("/#organization", site).href;

export const organizationJsonLd = (site: URL): JsonLd => ({
  "@type": "Organization",
  "@id": organizationId(site),
  name: PRODUCT_NAME,
  url: site.href,
  sameAs: [FORK_REPOSITORY_URL],
});

export const websiteJsonLd = (site: URL): JsonLd => ({
  "@type": "WebSite",
  "@id": new URL("/#website", site).href,
  name: PRODUCT_NAME,
  url: site.href,
  publisher: { "@id": organizationId(site) },
});

export const softwareJsonLd = (site: URL, description: string): JsonLd => ({
  "@type": "SoftwareApplication",
  "@id": new URL("/#software", site).href,
  name: PRODUCT_NAME,
  description,
  url: site.href,
  downloadUrl: new URL("/download", site).href,
  applicationCategory: "DeveloperApplication",
  operatingSystem: "macOS, Windows, Linux, iOS, Android",
  license: LICENSE_URL,
  isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  publisher: { "@id": organizationId(site) },
  sameAs: [FORK_REPOSITORY_URL],
});

export const breadcrumbJsonLd = (
  site: URL,
  items: ReadonlyArray<{ name: string; path: string }>,
): JsonLd => ({
  "@type": "BreadcrumbList",
  itemListElement: items.map((item, index) => ({
    "@type": "ListItem",
    position: index + 1,
    name: item.name,
    item: new URL(item.path, site).href,
  })),
});

export const jsonLdGraph = (nodes: ReadonlyArray<JsonLd>): string =>
  // `<` is escaped so page text inside the graph can never close the script tag.
  JSON.stringify({ "@context": "https://schema.org", "@graph": nodes }).replace(/</g, "\\u003c");
