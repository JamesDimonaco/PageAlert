import type { MetadataRoute } from "next";
import { COMPARE_URL, COMPARISONS } from "@/lib/comparisons";
import { PC_PARTS_URL, PRICE_FACTS } from "@/lib/pc-parts";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    {
      url: "https://pagealert.io",
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 1,
    },
    {
      url: "https://pagealert.io/pricing",
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 0.9,
    },
    {
      url: "https://pagealert.io/connect",
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: PC_PARTS_URL,
      lastModified: new Date(PRICE_FACTS.checked),
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: COMPARE_URL,
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.7,
    },
    ...COMPARISONS.map((c) => ({
      url: `${COMPARE_URL}/${c.slug}`,
      lastModified: new Date(c.checked),
      changeFrequency: "monthly" as const,
      priority: 0.7,
    })),
    {
      url: "https://pagealert.io/changelog",
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 0.6,
    },
    {
      url: "https://pagealert.io/login",
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: "https://pagealert.io/privacy",
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.3,
    },
    {
      url: "https://pagealert.io/terms",
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.3,
    },
  ];
}
