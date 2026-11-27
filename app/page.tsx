import { HeroSection } from "@/components/HeroSection";
import { MethodologySection } from "@/components/MethodologySection";
import { SiteFooter } from "@/components/SiteFooter";

export default function HomePage() {
  return (
    <div className="min-h-screen bg-[#1A1E1D] text-[#EBECE8]">
      <main>
        <HeroSection />
        <MethodologySection />
      </main>
      <SiteFooter />
    </div>
  );
}
