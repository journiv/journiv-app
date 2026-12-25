import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.journiv.app",
  appName: "Journiv",
  // Built by `npm run build:native` in ../frontend. Not `dist/`: that one has no
  // Content Security Policy.
  webDir: "../frontend/dist-native",
  // Never change these. Together they are the page's origin: servers allow only
  // `capacitor://localhost` and `https://localhost` (app/core/cors.py), and
  // unsaved drafts on people's phones are stored under it.
  server: {
    iosScheme: "capacitor",
    androidScheme: "https",
    hostname: "localhost",
  },
  ios: {
    contentInset: "never",
    allowsLinkPreview: false,
  },
};

export default config;
