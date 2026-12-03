"use client";

import { useState, type MouseEventHandler, type ReactNode } from "react";
import { useUiLanguage } from "@/components/UiLanguageProvider";
import type { CmpriClientSession } from "@/lib/auth/client-session";
import { isRecognizedChiefEngineer, roleKey } from "@/lib/server/roles";
import { useTopLevelDesktop } from "@/lib/ui/use-top-level-desktop";
import WeatherUtilities from "./WeatherUtilities";

type DashboardTitleBarProps = {
  session: CmpriClientSession;
  className: string;
  identity: ReactNode;
  utilities: ReactNode;
  menu: ReactNode;
  onOpenWeather?: MouseEventHandler<HTMLButtonElement>;
  children?: ReactNode;
};

export default function DashboardTitleBar({
  session, className, identity, utilities, menu, onOpenWeather, children,
}: DashboardTitleBarProps) {
  const { t } = useUiLanguage();
  const frontDesk = roleKey(session.user.role) === "front_desk";
  const topLevel = useTopLevelDesktop();
  const preferenceKey = topLevel && !frontDesk ? `cmpri:dashboard-title-bar:v1:${session.hotelId}:${session.user.id}` : null;
  const [collapsed, setCollapsed] = useState(() => {
    if (preferenceKey) {
      try {
        const saved = window.localStorage.getItem(preferenceKey);
        if (saved === "collapsed" || saved === "expanded") return saved === "collapsed";
      } catch {}
    }
    return !frontDesk && isRecognizedChiefEngineer(session.user);
  });
  const toggleLabel = t(collapsed ? "Expand dashboard title bar" : "Collapse dashboard title bar");

  function toggleTitle() {
    const next = !collapsed;
    setCollapsed(next);
    if (preferenceKey) {
      try {
        window.localStorage.setItem(preferenceKey, next ? "collapsed" : "expanded");
      } catch {}
    }
  }

  return (
    <header data-cmpri-chief-header={collapsed ? "collapsed" : "expanded"} className={className}>
      <div className="cmpri-header-shelf">
        <div id="cmpri-chief-dashboard-title" className="cmpri-header-identity" hidden={collapsed}>
          {identity}
        </div>
        <WeatherUtilities onOpen={onOpenWeather}>{utilities}</WeatherUtilities>
      </div>
      <nav aria-label={t("Open dashboard windows")} className="cmpri-dashboard-menu-rail w-full min-w-0">
        {menu}
        <div data-weather-advisory-heading-host />
      </nav>
      <button className="cmpri-chief-title-toggle" type="button" aria-controls="cmpri-chief-dashboard-title"
        aria-expanded={!collapsed} aria-label={toggleLabel} title={toggleLabel} onClick={toggleTitle}>
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
          <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {children}
    </header>
  );
}
