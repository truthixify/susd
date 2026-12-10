import { defineConfig, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";
const coordinator = "http://127.0.0.1:4190";
const proxy: ProxyOptions = {
  target: coordinator,
  changeOrigin: true,
  configure(server) {
    server.on("proxyReq", (outgoing, incoming) => {
      if (incoming.headers.origin === "http://" + incoming.headers.host)
        outgoing.setHeader("Origin", coordinator);
    });
  },
};
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5190,
    proxy: { "/api": proxy, "/config": proxy, "/challenge.html": proxy },
  },
});
