import { createRoot } from "react-dom/client";
import { AppProvider } from "./app-context";
import App from "./App";
import "./styles.css";

// Pas de StrictMode : la carte WebGL ne doit être créée qu'une seule fois.
createRoot(document.getElementById("root")!).render(
  <AppProvider>
    <App />
  </AppProvider>,
);

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => undefined);
}
