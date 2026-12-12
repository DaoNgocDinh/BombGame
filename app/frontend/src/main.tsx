import React from "react";
import ReactDOM from "react-dom/client";
import "./App.css";
import "./styles/tokens.css";
import App from "./App";

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Không tìm thấy phần tử gốc #root để khởi chạy BOMBANANA!.");
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
