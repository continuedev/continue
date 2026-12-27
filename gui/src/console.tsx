// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import React from "react";
import ReactDOM from "react-dom/client";
import Layout from "./components/console/Layout";
import "./indexConsole.css";

(() => {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <Layout></Layout>
    </React.StrictMode>,
  );
})();
