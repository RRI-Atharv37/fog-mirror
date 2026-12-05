import { setDebug } from "./app/debug";
import { startFlow } from "./app/flow";
import "./ui/styles.css";

if (new URLSearchParams(location.search).get("debug") === "1") setDebug(true, { persist: false });

const app = document.getElementById("app");
if (!app) throw new Error("Missing #app element");
startFlow(app);
