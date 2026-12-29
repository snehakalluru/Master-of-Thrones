import type { Config } from "tailwindcss";
const config: Config = { content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"], theme: { extend: { colors: { royal: { 950: "#070b14", 900: "#0c1220", 800: "#151e30", gold: "#e8b94f" } }, boxShadow: { gold: "0 0 30px #e8b94f30" } } }, plugins: [] };
export default config;
