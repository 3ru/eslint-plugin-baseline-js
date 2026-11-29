import type { ReactNode } from "react";
import { ParticleField } from "@/components/particle-field";

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <div className="lp-root flex min-h-screen flex-1 flex-col">
      <ParticleField />
      {children}
    </div>
  );
}
