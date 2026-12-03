import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import WorkOrderMentionsInbox from "@/components/WorkOrderMentionsInbox";
import StaffNotesUnread from "@/components/StaffNotesUnread";
import ProfileNotificationInbox from "@/components/ProfileNotificationInbox";
import GlobalModalHost from "@/components/GlobalModalHost";
import AskCmpri from "@/components/ask-cmpri/AskCmpri";
import UserPresence from "@/components/UserPresence";
import ModalTheme from "@/components/ModalTheme";
import UiLanguageProvider from "@/components/UiLanguageProvider";
import WeatherManualAlertProvider from "@/components/WeatherManualAlertProvider";
import WeatherSceneHost from "@/components/desktop/WeatherSceneHost";
import { manualWeatherAlertScope } from "@/lib/weather/manual-alert-environment";
import { sitePalette } from "@/lib/ui/site-palette-defaults";
import { modalActionForRoute, modalThemeStyle } from "@/lib/ui/header-palette";
import "./globals.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "CMPRI Engineering",
  applicationName: "CMPRI Engineering",
  description: "Hotel Engineering & Maintenance",
  openGraph: {
    title: "CMPRI Engineering",
    description: "Hotel Engineering & Maintenance",
  },
  twitter: {
    title: "CMPRI Engineering",
    description: "Hotel Engineering & Maintenance",
  },
};

export const viewport: Viewport = {
  themeColor: sitePalette.desktop["tone-1"],
};

const firstPaintModalPalettes = Object.fromEntries([
  "/engineering/employment",
  "/engineering/preventive-maintenance",
  "/profile",
  "/management/users",
].map(path => [
  path,
  Object.entries(modalThemeStyle(modalActionForRoute(path))).filter(([key]) => key.startsWith("--")),
]));

// The document can paint while its React bundles are still downloading.
const firstPaintModalTheme = `(() => {
  const palette = ${JSON.stringify(firstPaintModalPalettes)}[location.pathname.replace(/\\/$/, "")];
  if (!palette) return;
  const root = document.documentElement;
  root.dataset.cmpriModalTheme = "true";
  for (const [key, value] of palette) root.style.setProperty(key, value);
})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="h-full antialiased" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: firstPaintModalTheme }} /></head>
      <body className="min-h-full flex flex-col">
        <UiLanguageProvider>
        <WeatherManualAlertProvider enabled={manualWeatherAlertScope() !== null}>
          <ModalTheme />
          <UserPresence />
          <WeatherSceneHost>{children}</WeatherSceneHost>
        <GlobalModalHost />
        <AskCmpri />
        <StaffNotesUnread />
        <WorkOrderMentionsInbox />
        <ProfileNotificationInbox />
        </WeatherManualAlertProvider>
        </UiLanguageProvider>
      </body>
    </html>
  );
}
