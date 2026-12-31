import type { MetadataRoute } from "next";

// Lets phones add the site to the Home Screen as an app (iPhone needs this for alerts while the app is closed).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "TradeLens",
    short_name: "TradeLens",
    start_url: "/",
    display: "standalone",
    background_color: "#0b0f14",
    theme_color: "#0b0f14",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
