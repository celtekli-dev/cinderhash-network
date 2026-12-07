import "@fontsource-variable/bricolage-grotesque/opsz.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "./styles/globals.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { tr } from "./content/messages/tr";
import { hasApi } from "./lib/api";
import { printSignature } from "./lib/signature";

async function boot(): Promise<void> {
  // Browser-only development: stand in for the Electron preload bridge.
  // `import.meta.env.DEV` is a compile-time constant, so production builds drop this branch and the mock module.
  if (import.meta.env.DEV && !hasApi()) {
    const { installDevMock } = await import("./lib/dev-mock");
    installDevMock();
  }

  printSignature();

  const container = document.getElementById("root");
  if (!container) return;

  if (!hasApi()) {
    // Preload failed: say so plainly instead of showing an empty window.
    const message = document.createElement("p");
    message.className = "grid h-full place-items-center px-8 text-center text-[15px] text-bone";
    message.textContent = tr.common.fatal;
    container.replaceChildren(message);
    return;
  }

  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void boot();
