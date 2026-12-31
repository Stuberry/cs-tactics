import React from "react";
import { initTheme } from './features/app/theme';
import { warmStartup } from './kernel/startup';
import { createRoot } from "react-dom/client";

async function loadRoot(): Promise<React.ComponentType> {
  return (await import('./screens/App')).App;
}

initTheme();
warmStartup();
void loadRoot().then(Root => {
  createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <Root />
    </React.StrictMode>,
  );
});
