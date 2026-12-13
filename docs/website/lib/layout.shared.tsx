import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { Book, ExternalLink } from "lucide-react";
import Image from "next/image";
import { repositoryUrl, siteLogo } from "@/lib/metadata";

/**
 * Shared layout configurations
 *
 * you can customise layouts individually from:
 * Home Layout: app/(home)/layout.tsx
 * Docs Layout: app/docs/layout.tsx
 */
export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <>
          <Image
            src={siteLogo}
            alt=""
            width={22}
            height={22}
            className="shrink-0 brightness-[0.45] dark:brightness-100"
            unoptimized
          />
          <span className="whitespace-nowrap text-sm font-semibold tracking-tight text-fd-foreground">
            <span className="font-normal text-fd-muted-foreground">eslint-plugin-</span>baseline-js
          </span>
        </>
      ),
    },
    // see https://fumadocs.dev/docs/ui/navigation/links
    links: [
      {
        text: "Documentation",
        url: "/docs",
        active: "nested-url",
        icon: <Book className="mr-1.5 h-4 w-4" />,
      },
      {
        text: "Web Features",
        url: "https://web-platform-dx.github.io/web-features/",
        external: true,
        icon: <ExternalLink className="mr-1.5 h-4 w-4" />,
        active: "url",
      },
    ],
    githubUrl: repositoryUrl,
  };
}
