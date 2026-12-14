import { Banner } from "fumadocs-ui/components/banner";
import { DocsLayout as DocsLayoutUI } from "fumadocs-ui/layouts/docs";
import { ArrowUpRight, Star } from "lucide-react";
import type { ReactNode } from "react";
import { baseOptions } from "@/lib/layout.shared";
import { repositoryUrl } from "@/lib/metadata";
import { source } from "@/lib/source";
import { DOCS_SIDEBAR } from "@/lib/ui";

const DocsLayout: typeof DocsLayoutUI = DocsLayoutUI;

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <>
      <Banner
        id="github-star"
        height="2rem"
        className="w-full gap-2 whitespace-nowrap border-b border-fd-border bg-[#f5f8f3] px-10 text-[13px] font-normal text-fd-muted-foreground dark:bg-[#181e16] max-md:relative max-md:z-auto [&>button]:text-fd-muted-foreground"
      >
        <span className="max-[359px]:hidden">Found this useful?</span>
        <a
          href={repositoryUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-sm font-medium text-[#315526] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-current dark:text-[#b9f899]"
        >
          <Star size={14} aria-hidden="true" />
          Star on GitHub
          <ArrowUpRight size={12} aria-hidden="true" />
        </a>
      </Banner>
      <DocsLayout
        tree={source.pageTree}
        sidebar={DOCS_SIDEBAR}
        containerProps={{ className: "max-md:[--fd-banner-height:0px]" }}
        {...baseOptions()}
      >
        {children}
      </DocsLayout>
    </>
  );
}
