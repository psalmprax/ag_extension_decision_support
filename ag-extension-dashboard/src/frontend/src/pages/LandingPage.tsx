import React from 'react';
import { useMotionValue } from 'framer-motion';
import { Navbar } from './landing/sections/Navbar';
import { Hero } from './landing/sections/Hero';
import { FarmerServices } from './landing/sections/FarmerServices';
import { HowItWorks } from './landing/sections/HowItWorks';
import { Problem } from './landing/sections/Problem';
import { Features } from './landing/sections/Features';
import { TrustAndSafety } from './landing/sections/TrustAndSafety';
import { AgentOS } from './landing/sections/AgentOS';
import { Pipeline } from './landing/sections/Pipeline';
import { Ecosystem } from './landing/sections/Ecosystem';
import { Mission } from './landing/sections/Mission';
import { TalkingAssistant } from './landing/sections/TalkingAssistant';
import { FAQ } from './landing/sections/FAQ';
import { CTA } from './landing/sections/CTA';
import { Footer } from './landing/sections/Footer';
import { useLanguage } from '@/lib/LanguageContext';

// ─── Main component ─────────────────────────────────────────────
// One dark page: what farmers get, how it works, why farmers choose it, who it
// is for, how it stays safe, what organisations get, the data behind it, who it
// supports, questions, the mission, and one call to action. No ambient motion:
// the hero carries the page.

/**
 * A section below the first screen. The browser skips its layout and paint until it comes near the
 * screen (content-visibility), which cuts the work before the page can respond on a slow phone; the
 * section stays in the page, so its id still answers the menu's links and find-in-page still sees it.
 */
function BelowFold({ children }: { children: React.ReactNode }) {
  return <div className="[content-visibility:auto] [contain-intrinsic-size:auto_900px]">{children}</div>;
}

const BELOW_FOLD_SECTIONS = [FarmerServices, HowItWorks, Problem, Features, TrustAndSafety, AgentOS, Pipeline, Ecosystem, FAQ, Mission, CTA];

export function LandingPage() {
  const { t } = useLanguage();
  // Hero accepts motion values for an optional scroll effect; the page holds
  // it still.
  const heroY = useMotionValue(0);
  const heroOpacity = useMotionValue(1);

  return (
    <div className="dark surface-dark relative min-h-screen bg-[#0d1a14] text-[#e6eee9] overflow-x-hidden">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:start-3 focus:z-[9999] focus:px-4 focus:py-2.5 focus:bg-emerald-700 focus:text-white focus:text-sm focus:rounded-md focus:ring-2 focus:ring-white focus:outline-none"
      >
        {t('skip_to_main_content')}
      </a>

      <Navbar />

      <main id="main-content">
        <Hero heroY={heroY} heroOpacity={heroOpacity} />
        {BELOW_FOLD_SECTIONS.map((Section, index) => (
          <BelowFold key={index}>
            <Section />
          </BelowFold>
        ))}
      </main>

      {/* Not in a BelowFold wrapper: content-visibility contains its subtree, so the footer's
          fixed legal-policy pop-up could not cover the screen from inside one. */}
      <Footer />
      <TalkingAssistant />
    </div>
  );
}

export default LandingPage;
